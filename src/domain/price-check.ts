/**
 * Consulta de preços em loja (catálogo 46.11) — terminal de consulta sem login de funcionário.
 *
 * Motivo legal: o Decreto 5.903/2006, art. 7º, obriga quem usa código de barras no lugar da etiqueta de preço a manter
 * leitores de consulta na área de vendas (no máximo 15 m de qualquer produto).
 *
 * Regras (docs/consulta-precos.md):
 *  - o administrador gera um CÓDIGO DE PAREAMENTO curto, de uso único, que expira em poucos minutos; no aparelho,
 *    digita-se o código e ele recebe um TOKEN próprio (cookie httpOnly). No banco ficam só os hashes;
 *  - o token só permite consultar preços daquela filial; revogável, com "visto por último", limite de consultas por minuto
 *    e auditoria de criar, parear, renomear, revogar e configurar;
 *  - REGRA DE OURO: o preço mostrado é o que o PDV cobraria de um cliente não identificado, naquela filial e naquele
 *    momento. A consulta chama a MESMA função do PDV (`pdvPriceBasis` + `priceSale`) e lê o código como o PDV
 *    (`findSkusByCode`, inclusive etiqueta de balança). Nunca há cópia da regra de preço;
 *  - nunca mostra quantidade em estoque, custo, margem ou fornecedor. A disponibilidade é opcional por filial e só diz
 *    "Disponível" ou "Consulte um vendedor".
 */
import crypto from "node:crypto";
import { detId, isConflict, listAll, sha256 } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { scopeStore } from "@/lib/db/scoped-store";
import { BusinessError, assert } from "@/lib/core/errors";
import { requireAction, requirePerm, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { getSetting, setSetting } from "@/lib/core/settings";
import { nowIso } from "@/lib/dates";
import { QTY, roundDiv } from "@/lib/money";
import { decide, loadCompanyModules } from "@/lib/modules/access";
import { pdvPriceBasis, priceSale } from "./sale-pricing";
import { findSkusByCode } from "./sku-lookup";
import { availableMap } from "./stock";
import { promoLiveAt, promoMatches, type PromoRule } from "./promotions-calc";

/** Chave do módulo no catálogo v1 (unidade 46.11 no catálogo v2). */
export const PRICE_CHECK_MODULE = "vendas.consulta_precos";
/** Cookie do aparelho (httpOnly, Secure, SameSite=Strict). */
export const PRICE_CHECK_COOKIE = "ic_consulta_precos";
/** Validade do código de pareamento. */
export const PAIRING_TTL_MINUTES = 10;
/** Consultas por aparelho por minuto (um leitor humano não passa de ~1 por segundo). */
export const QUERIES_PER_MINUTE = 60;
/** Tentativas de pareamento por origem por minuto. */
export const PAIR_ATTEMPTS_PER_MINUTE = 10;
/** Tentativas de pareamento por minuto somando todas as origens. */
export const PAIR_ATTEMPTS_TOTAL_PER_MINUTE = 300;
/** "Visto por último": no máximo uma gravação por minuto por aparelho. */
const LAST_SEEN_EVERY_MS = 60_000;
/** Alfabeto sem caracteres ambíguos (0/O, 1/I/L). */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;

export type Availability = "off" | "simple";

export interface PriceCheckSettings {
  /** "off": nada; "simple": "Disponível" ou "Consulte um vendedor" (nunca a quantidade) */
  availability: Availability;
  /** mensagens da tela de espera, em rodízio */
  messages: string[];
  /** segundos até voltar à tela de espera depois de uma consulta */
  idleSeconds: number;
  /** nome exibido na tela de espera (vazio = nome fantasia da empresa) */
  title: string;
}

export const PRICE_CHECK_DEFAULTS: PriceCheckSettings = {
  availability: "off",
  messages: ["Aproxime o código de barras do leitor para ver o preço."],
  idleSeconds: 12,
  title: "",
};

const SETTING_KEY = "priceCheck.settings";

// ───────────────────────────── Códigos e tokens

/** Código de pareamento legível (XXXX-XXXX), sem caracteres ambíguos. */
export function newPairingCode(): string {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

/** Normaliza o que foi digitado no aparelho (maiúsculas, sem espaço/traço). */
export function normalizePairingCode(raw: string): string {
  return String(raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export const pairingCodeHash = (raw: string) => sha256(`intercert-price-check-pair:${normalizePairingCode(raw)}`);
export const deviceTokenHash = (token: string) => sha256(`intercert-price-check-token:${token}`);

/** Token do aparelho: 32 bytes aleatórios (base64url). Só o hash vai ao banco. */
export function newDeviceToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function looksLikeDeviceToken(v: string | null | undefined): v is string {
  return typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);
}

// ───────────────────────────── Limites por minuto

/**
 * Contador por janela de um minuto numa linha por chave: dentro da janela incrementa com limite; janela vencida
 * recomeça. Devolve false quando passou do limite.
 */
export async function hitRateLimit(store: Store, key: string, max: number, now = Date.now()): Promise<boolean> {
  const id = detId("pcrate", key);
  const expiresAt = new Date(now + 60_000).toISOString();
  const row = await store.get("price_check_rate", id);
  if (!row) {
    try {
      await store.create("price_check_rate", { key, count: 1, expiresAt }, id);
      return true;
    } catch (e) {
      if (!isConflict(e)) throw e;
    }
  } else if (String(row.expiresAt) <= new Date(now).toISOString()) {
    await store.update("price_check_rate", id, { count: 1, expiresAt });
    return true;
  }
  try {
    await store.increment("price_check_rate", id, "count", 1, { max });
    return true;
  } catch (e) {
    if (isConflict(e)) return false;
    throw e;
  }
}

/** Limpeza das janelas vencidas (rotina diária). */
export async function purgeRateRows(store: Store, now = Date.now()): Promise<number> {
  const old = new Date(now - 3600_000).toISOString();
  const rows = await listAll(store, "price_check_rate", { filters: [["lt", "expiresAt", old]] }, 2000);
  for (const r of rows) await store.delete("price_check_rate", r.id);
  return rows.length;
}

// ───────────────────────────── Administração (com login, permissão própria)

function requireManage(ctx: Ctx) {
  requirePerm(ctx, "admin", "view");
  requireAction(ctx, "pricecheck.manage");
}

async function branchOf(ctx: Ctx, branchId: string) {
  const b = await ctx.store.get("branches", branchId);
  assert(b && b.companyId === ctx.companyId, "Selecione uma filial da empresa.");
  return b;
}

async function deviceOf(ctx: Ctx, id: string) {
  const d = await ctx.store.getOrThrow("price_check_devices", id);
  assert(d.companyId === ctx.companyId, "Terminal de outra empresa.");
  return d;
}

/** Situação para a tela: aguardando pareamento, código expirado, ativo ou revogado. */
export function deviceStatus(d: Pick<Doc, "status" | "pairingExpiresAt">, now = nowIso()): "pending" | "expired" | "active" | "revoked" {
  if (d.status === "revoked") return "revoked";
  if (d.status === "active") return "active";
  return d.pairingExpiresAt && String(d.pairingExpiresAt) > now ? "pending" : "expired";
}

export async function listPriceCheckDevices(ctx: Ctx) {
  requireManage(ctx);
  const rows = await listAll(ctx.store, "price_check_devices", { filters: [["eq", "companyId", ctx.companyId]] });
  return rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/**
 * Cadastra um aparelho e gera o código de pareamento (mostrado UMA vez). Repetir com a mesma chave (duplo clique)
 * devolve o mesmo aparelho sem código novo.
 */
export async function createPriceCheckDevice(ctx: Ctx, input: { branchId: string; name: string; idemKey?: string | null }): Promise<{ device: Doc; code: string | null }> {
  requireManage(ctx);
  const name = String(input.name ?? "").trim().slice(0, 120);
  assert(name.length >= 2, "Informe um nome para o aparelho (ex.: Consulta — corredor 3).");
  const branch = await branchOf(ctx, input.branchId);
  const id = input.idemKey ? detId("pcdev", ctx.companyId, input.idemKey) : crypto.randomUUID().replace(/-/g, "");
  const existing = await ctx.store.get("price_check_devices", id);
  if (existing) return { device: existing, code: null };
  const code = newPairingCode();
  const expiresAt = new Date(Date.now() + PAIRING_TTL_MINUTES * 60_000).toISOString();
  let device: Doc;
  try {
    device = await ctx.store.create("price_check_devices", {
      companyId: ctx.companyId, branchId: branch.id, createdBy: ctx.user.id, name, status: "pending", pairingCodeHash: pairingCodeHash(code), pairingExpiresAt: expiresAt, queries: 0,
    }, id);
  } catch (e) {
    if (isConflict(e)) return { device: await ctx.store.getOrThrow("price_check_devices", id), code: null };
    throw e;
  }
  await audit({ ...ctx, branchId: branch.id }, {
    module: "admin", action: "pricecheck.create", entityType: "price_check_device", entityId: device.id,
    summary: `Terminal de consulta de preços "${name}" cadastrado na filial ${branch.name}; código de pareamento gerado (vale ${PAIRING_TTL_MINUTES} minutos)`,
    after: { name, branchId: branch.id, pairingExpiresAt: expiresAt }, related: [`branch:${branch.id}`],
  });
  return { device, code };
}

/** Novo código para um aparelho ainda não pareado (o anterior deixa de valer). */
export async function renewPairingCode(ctx: Ctx, id: string): Promise<{ device: Doc; code: string }> {
  requireManage(ctx);
  const d = await deviceOf(ctx, id);
  assert(d.status === "pending", d.status === "active" ? "Este aparelho já está pareado. Para trocar o aparelho, revogue-o e cadastre outro." : "Aparelho revogado: cadastre outro.");
  const code = newPairingCode();
  const expiresAt = new Date(Date.now() + PAIRING_TTL_MINUTES * 60_000).toISOString();
  const after = await ctx.store.update("price_check_devices", id, { pairingCodeHash: pairingCodeHash(code), pairingExpiresAt: expiresAt });
  await audit({ ...ctx, branchId: d.branchId }, { module: "admin", action: "pricecheck.code", entityType: "price_check_device", entityId: id, summary: `Novo código de pareamento para "${d.name}" (vale ${PAIRING_TTL_MINUTES} minutos)`, after: { pairingExpiresAt: expiresAt } });
  return { device: after, code };
}

export async function renamePriceCheckDevice(ctx: Ctx, id: string, name: string) {
  requireManage(ctx);
  const d = await deviceOf(ctx, id);
  const n = String(name ?? "").trim().slice(0, 120);
  assert(n.length >= 2, "Informe um nome para o aparelho.");
  if (n === d.name) return d;
  const after = await ctx.store.update("price_check_devices", id, { name: n });
  await audit({ ...ctx, branchId: d.branchId }, { module: "admin", action: "pricecheck.update", entityType: "price_check_device", entityId: id, summary: `Terminal de consulta renomeado: "${d.name}" → "${n}"`, before: { name: d.name }, after: { name: n } });
  return after;
}

/** Revoga: o token e o código deixam de valer na hora (o aparelho volta para a tela de pareamento). */
export async function revokePriceCheckDevice(ctx: Ctx, id: string, reason?: string | null) {
  requireManage(ctx);
  const d = await deviceOf(ctx, id);
  if (d.status === "revoked") return d;
  const after = await ctx.store.update("price_check_devices", id, { status: "revoked", tokenHash: null, pairingCodeHash: null, revokedAt: nowIso(), revokedBy: ctx.user.id, revokeReason: reason?.trim().slice(0, 300) || null });
  await audit({ ...ctx, branchId: d.branchId }, { module: "admin", action: "pricecheck.revoke", entityType: "price_check_device", entityId: id, summary: `Terminal de consulta "${d.name}" revogado`, reason: reason ?? null });
  return after;
}

export async function priceCheckSettings(store: Store, companyId: string, branchId: string | null): Promise<PriceCheckSettings> {
  const raw = await getSetting<Partial<PriceCheckSettings> | null>(store, companyId, branchId, SETTING_KEY, null);
  return normalizeSettings(raw ?? {});
}

export function normalizeSettings(raw: Partial<PriceCheckSettings>): PriceCheckSettings {
  const availability: Availability = raw.availability === "simple" ? "simple" : "off";
  const messages = (Array.isArray(raw.messages) ? raw.messages : PRICE_CHECK_DEFAULTS.messages).map((m) => String(m ?? "").trim().slice(0, 140)).filter(Boolean).slice(0, 5);
  const idle = Number(raw.idleSeconds);
  return {
    availability,
    messages: messages.length ? messages : PRICE_CHECK_DEFAULTS.messages,
    idleSeconds: Number.isFinite(idle) ? Math.min(60, Math.max(5, Math.round(idle))) : PRICE_CHECK_DEFAULTS.idleSeconds,
    title: String(raw.title ?? "").trim().slice(0, 80),
  };
}

export async function savePriceCheckSettings(ctx: Ctx, branchId: string, input: Partial<PriceCheckSettings>) {
  requireManage(ctx);
  const branch = await branchOf(ctx, branchId);
  if (input.availability != null) assert(["off", "simple"].includes(input.availability), "Opção de disponibilidade inválida.");
  const before = await priceCheckSettings(ctx.store, ctx.companyId, branch.id);
  const after = normalizeSettings(input);
  await setSetting(ctx.store, ctx.companyId, branch.id, SETTING_KEY, after, ctx.user.id);
  await audit({ ...ctx, branchId: branch.id }, { module: "admin", action: "pricecheck.settings", entityType: "branch", entityId: branch.id, summary: `Tela da consulta de preços configurada na filial ${branch.name}`, before, after });
  return after;
}

// ───────────────────────────── Aparelho (sem login): pareamento e sessão

export class PriceCheckError extends BusinessError {}

/** Contexto do aparelho: Store restrito à empresa, filial do aparelho e um "usuário" sem permissão alguma. */
export function deviceCtx(store: Store, device: Doc, ip?: string | null): Ctx {
  return {
    store: scopeStore(store, device.companyId),
    companyId: device.companyId,
    branchId: device.branchId,
    ip: ip ?? undefined,
    user: { id: `price_check:${device.id}`, name: `Consulta de preços — ${device.name}`, email: "", isAdmin: false, permissions: {}, actions: [], discountLimitBps: 0, branchIds: [device.branchId], companyIds: [device.companyId] },
  };
}

/** A empresa contratou e está ativa? (sem o módulo, o aparelho mostra o aviso e não consulta). */
export async function moduleOpen(store: Store, companyId: string): Promise<boolean> {
  const company = await store.get("companies", companyId);
  if (!company || company.status === "inactive" || company.status === "suspended") return false;
  return decide(await loadCompanyModules(store, companyId), PRICE_CHECK_MODULE, company.kind ?? "retail").level === "full";
}

/**
 * Pareamento pelo aparelho: confere o código (hash, não usado, não vencido), cria o token e apaga o código. Limite de
 * tentativas por origem. Devolve o token em claro (vai só para o cookie).
 */
export async function pairDevice(store: Store, input: { code: string; origin: string; ip?: string | null; userAgent?: string | null }): Promise<{ token: string; device: Doc }> {
  // por origem e também no total (a origem vem de cabeçalho que o cliente pode trocar)
  const allowed = (await hitRateLimit(store, `pair:${sha256(input.origin || "?")}`, PAIR_ATTEMPTS_PER_MINUTE)) && (await hitRateLimit(store, "pair:*", PAIR_ATTEMPTS_TOTAL_PER_MINUTE));
  if (!allowed) throw new PriceCheckError("Muitas tentativas. Aguarde um minuto e digite o código de novo.", "rate_limited");
  const code = normalizePairingCode(input.code);
  if (code.length !== CODE_LENGTH) throw new PriceCheckError("Código inválido. Ele tem 8 letras e números, como ABCD-2345.", "invalid_code");
  const hits = await listAll(store, "price_check_devices", { filters: [["eq", "pairingCodeHash", pairingCodeHash(code)]] }, 2);
  const d = hits[0];
  if (!d || d.status !== "pending") throw new PriceCheckError("Código não encontrado. Confira o código mostrado em Administração → Terminais → Consulta de preços.", "invalid_code");
  if (!d.pairingExpiresAt || String(d.pairingExpiresAt) <= nowIso()) throw new PriceCheckError("Código vencido. Gere um novo código na administração.", "expired_code");
  // módulo fechado: não consome o código (senão o aparelho ficaria "ativo" sem ninguém ter o token)
  if (!(await moduleOpen(store, d.companyId))) throw new PriceCheckError("A consulta de preços não está habilitada para esta loja.", "module_disabled");
  // o código vale uma vez só, mesmo com duas tentativas simultâneas: a primeira a criar a marca leva
  try {
    await store.create("price_check_rate", { key: `claim:${d.pairingCodeHash}`, count: 1, expiresAt: new Date(Date.now() + 60_000).toISOString() }, detId("pcclaim", String(d.pairingCodeHash)));
  } catch (e) {
    if (isConflict(e)) throw new PriceCheckError("Código não encontrado. Confira o código mostrado em Administração → Terminais → Consulta de preços.", "invalid_code");
    throw e;
  }
  const token = newDeviceToken();
  const at = nowIso();
  const device = await store.update("price_check_devices", d.id, { status: "active", tokenHash: deviceTokenHash(token), pairingCodeHash: null, pairingExpiresAt: null, pairedAt: at, lastSeenAt: at, userAgent: input.userAgent?.slice(0, 200) ?? null });
  await audit(deviceCtx(store, device, input.ip), { module: "admin", action: "pricecheck.pair", entityType: "price_check_device", entityId: d.id, summary: `Aparelho pareado como terminal de consulta "${d.name}"`, after: { userAgent: input.userAgent?.slice(0, 200) ?? null } });
  return { token, device };
}

/** Aparelho pelo token do cookie (ativo) — null quando não existe, foi revogado ou o token é inválido. */
export async function deviceFromToken(store: Store, token: string | null | undefined): Promise<Doc | null> {
  if (!looksLikeDeviceToken(token)) return null;
  const hits = await listAll(store, "price_check_devices", { filters: [["eq", "tokenHash", deviceTokenHash(token)]] }, 2);
  const d = hits[0];
  return d && d.status === "active" ? d : null;
}

/** Marca "visto por último" (no máximo uma gravação por minuto). */
export async function touchDevice(store: Store, d: Doc, now = Date.now()) {
  if (d.lastSeenAt && now - Date.parse(String(d.lastSeenAt)) < LAST_SEEN_EVERY_MS) return;
  await store.update("price_check_devices", d.id, { lastSeenAt: new Date(now).toISOString() }).catch(() => undefined);
}

// ───────────────────────────── Consulta

export interface PriceOffer {
  kind: "wholesale" | "promo_qty" | "buy_x_pay_y";
  /** quantidade a partir da qual vale (milésimos) */
  minQty: number;
  /** preço por unidade nessa quantidade (centavos), pelo PDV — arredondado para exibir */
  unitPrice: number;
  /** total exato que o PDV cobra pela quantidade mínima (centavos) */
  total: number;
  label: string;
  validTo: string | null;
}

export type PriceCheckResult =
  | { found: false; message: string }
  | {
      found: true;
      skuId: string;
      productId: string;
      name: string;
      unitCode: string;
      /** preço por unidade (1 un ou 1 kg) que o PDV cobra agora, já com promoção de 1 unidade */
      price: number;
      /** preço de tabela, quando a promoção o reduz ("de … por …") */
      regularPrice: number | null;
      promo: { name: string; validTo: string | null } | null;
      offers: PriceOffer[];
      /** etiqueta de balança: peso (milésimos) e total que o PDV cobraria pela etiqueta */
      scale: { qty: number; total: number } | null;
      /** código da embalagem (09.21): unidade da caixa, unidades do produto por caixa (milésimos) e total que o PDV cobraria */
      pack?: { unit: string; qty: number; total: number } | null;
      availability: "available" | "ask" | null;
      imageFileId: string | null;
    };

const NOT_FOUND = "Produto não encontrado. Procure um vendedor ou confira o código.";

function qtyLabel(qty: number, unitCode: string) {
  const n = qty / QTY;
  const v = Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/0+$/, "").replace(".", ",");
  return `${v} ${unitCode.toLowerCase()}`;
}

/** Total que o PDV cobraria por `qty` do SKU agora (cliente não identificado) — a MESMA função da venda. */
export async function pdvQuote(ctx: Ctx, skuId: string, qty: number, at?: Date | string) {
  const branch = await ctx.store.getOrThrow("branches", ctx.branchId!);
  const basis = await pdvPriceBasis(ctx.store, ctx.companyId, branch, { occurredAt: at ?? null });
  const r = await priceSale(ctx, { branchId: branch.id, priceTableId: basis.priceTableId, items: [{ skuId, qty }], promotions: basis.promotions, clock: basis.clock });
  const line = r.lines[0];
  return { total: r.calc.total, line, basis, priceDoc: r.prices[0] };
}

/** Consulta de um código lido no aparelho. Nunca devolve estoque em quantidade, custo, margem ou fornecedor. */
export async function lookupPrice(ctx: Ctx, rawCode: string, opts: { at?: Date | string } = {}): Promise<PriceCheckResult> {
  const code = String(rawCode ?? "").trim().slice(0, 64);
  // aceita o que o PDV aceita (qualquer texto imprimível); só recusa vazio e caracteres de controle
  if (!code || /[\u0000-\u001f\u007f]/.test(code)) return { found: false, message: NOT_FOUND };
  const branchId = ctx.branchId!;
  const branch = await ctx.store.getOrThrow("branches", branchId);
  const basis = await pdvPriceBasis(ctx.store, ctx.companyId, branch, { occurredAt: opts.at ?? null });
  const { hit, scale, pack } = await findSkusByCode(ctx.store, { companyId: ctx.companyId, branchId, priceTableId: basis.priceTableId, code });
  if (scale && !scale.ok) return { found: false, message: scale.error };
  const sku = hit.find((k) => k.active !== false && k.companyId === ctx.companyId);
  if (!sku || hit.filter((k) => k.active !== false).length !== 1) return { found: false, message: NOT_FOUND };
  const product = await ctx.store.get("products", sku.productId);
  if (!product || product.active === false || product.status === "inactive" || product.status === "draft" || (product.availablePdv === false && product.type !== "service")) return { found: false, message: NOT_FOUND };

  let base;
  try {
    base = await pdvQuote(ctx, sku.id, QTY, opts.at);
  } catch (e) {
    // sem preço vigente ou fora do PDV: o caixa também não venderia — nunca mostrar um preço que o PDV não cobra
    if (e instanceof BusinessError) return { found: false, message: "Preço não disponível para este produto. Procure um vendedor." };
    throw e;
  }
  const unitCode = String(sku.unitCode ?? product.unitCode ?? "UN");
  const price = base.total;
  const tablePrice = base.priceDoc?.listPrice ?? base.line.listPrice;
  const regularPrice = tablePrice > price ? tablePrice : null;
  const live = (r: PromoRule) => promoLiveAt(r, basis.clock, branchId) && promoMatches(r, { skuId: sku.id, productId: product.id, categoryId: product.categoryId ?? null });
  const rules = basis.promotions.filter(live);
  const promoRule = base.line.promoId ? rules.find((r) => r.id === base.line.promoId) : null;
  const promo = base.line.promoId ? { name: String(base.line.promoName ?? promoRule?.name ?? "Promoção"), validTo: promoRule?.validTo ?? null } : null;

  // ofertas por quantidade: cada uma conferida pelo PDV na quantidade mínima (a regra que vence lá é a que aparece)
  const offers: PriceOffer[] = [];
  const tryOffer = async (kind: PriceOffer["kind"], minQty: number, label: (unit: number) => string, validTo: string | null, ruleId?: string) => {
    if (!(minQty > QTY) || offers.some((o) => o.minQty === minQty)) return;
    const q = await pdvQuote(ctx, sku.id, minQty, opts.at).catch(() => null);
    if (!q) return;
    if (ruleId && q.line.promoId !== ruleId) return;
    const unit = roundDiv(q.total * QTY, minQty);
    if (unit >= price) return;
    offers.push({ kind, minQty, unitPrice: unit, total: q.total, label: label(unit), validTo });
  };
  const doc = base.priceDoc?.priceId ? await ctx.store.get("prices", base.priceDoc.priceId) : null;
  if (doc?.wholesalePrice && doc.wholesaleMinQty) await tryOffer("wholesale", doc.wholesaleMinQty, () => `A partir de ${qtyLabel(doc.wholesaleMinQty, unitCode)}`, doc.validTo ?? null);
  for (const r of rules) {
    if (r.kind === "min_qty" && r.minQty) await tryOffer("promo_qty", r.minQty, () => `${r.name}: a partir de ${qtyLabel(r.minQty!, unitCode)}`, r.validTo ?? null, r.id);
    if (r.kind === "buy_x_pay_y" && r.buyQty && r.payQty != null) await tryOffer("buy_x_pay_y", r.buyQty, () => `Leve ${r.buyQty! / QTY}, pague ${r.payQty! / QTY}`, r.validTo ?? null, r.id);
  }
  offers.sort((a, b) => a.minQty - b.minQty);

  let scaleOut: { qty: number; total: number } | null = null;
  if (scale?.ok) {
    const q = await pdvQuote(ctx, sku.id, scale.qty, opts.at);
    scaleOut = { qty: scale.qty, total: q.total };
  }

  let packOut: { unit: string; qty: number; total: number } | null = null;
  if (pack) {
    const q = await pdvQuote(ctx, sku.id, pack.factor, opts.at);
    packOut = { unit: pack.unit, qty: pack.factor, total: q.total };
  }

  let availability: "available" | "ask" | null = null;
  const settings = await priceCheckSettings(ctx.store, ctx.companyId, branchId);
  if (settings.availability === "simple" && product.type !== "service") {
    const a = (await availableMap(ctx.store, branchId, [sku.id])).get(sku.id)?.available ?? 0;
    availability = a > 0 ? "available" : "ask";
  }
  return {
    found: true, skuId: sku.id, productId: product.id, name: String(sku.name ?? product.name), unitCode, price, regularPrice, promo, offers, scale: scaleOut, ...(packOut ? { pack: packOut } : {}), availability,
    imageFileId: product.imageFileId ?? null,
  };
}

/** Consulta pelo aparelho: limite por minuto, contador e "visto por último". */
export async function deviceLookup(store: Store, device: Doc, code: string, opts: { ip?: string | null; at?: Date | string } = {}): Promise<PriceCheckResult | { found: false; message: string; code: "rate_limited" }> {
  if (!(await hitRateLimit(store, `dev:${device.id}`, QUERIES_PER_MINUTE))) return { found: false, code: "rate_limited", message: "Muitas consultas seguidas. Aguarde alguns segundos." };
  const ctx = deviceCtx(store, device, opts.ip);
  const r = await lookupPrice(ctx, code, { at: opts.at });
  await store.increment("price_check_devices", device.id, "queries", 1).catch(() => undefined);
  await touchDevice(store, device);
  return r;
}
