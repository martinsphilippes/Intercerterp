import crypto from "node:crypto";
import { detId, isConflict, listAll } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import { unscoped } from "@/lib/db/scoped-store";
import { nowIso, today } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { BusinessError, assert } from "@/lib/core/errors";
import { requireAction, systemCtx, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { isFeatureOn } from "@/lib/core/settings";
import { openSecret, sealSecret, secretKeySource } from "@/lib/auth/secret-box";
import { getIntegration, logIntegration } from "../integrations";
import { MercadoPagoProvider, pixProviderFrom, type PaymentProvider, type ProviderCharge } from "./providers";

/**
 * Pix integrado (Etapa 7, grupo 6 — 36.04 com 07.13, 18.06, 18.12 e 19.10). Regras do titular:
 *  - o dinheiro cai direto na conta da loja, com a credencial da PRÓPRIA loja (Mercado Pago da loja); a Intercert não
 *    recebe nem repassa dinheiro de cliente — o ERP só cria a cobrança e consulta a situação;
 *  - a credencial fica cifrada no cofre (mesma tabela e chave do cofre fiscal) e nunca volta à tela, ao log nem à
 *    auditoria; a tela só sabe se está definida e quando foi gravada;
 *  - só o aviso do provedor CONFERIDO dá o pagamento como recebido: o corpo do aviso nunca é aceito como prova — o ERP
 *    consulta o pagamento no provedor com a credencial da loja (e confere a assinatura quando a loja cadastrou o
 *    segredo). Cada pagamento é aplicado uma vez (baixa com chave única);
 *  - tudo começa desligado (`feature.pixIntegrado`, `feature.cobrancaPix`, `feature.conciliacaoPix`).
 */

export const PIX_FEATURE = "pixIntegrado";
export const PIX_CHARGE_FEATURE = "cobrancaPix";
export const PIX_RECONCILE_FEATURE = "conciliacaoPix";

export type PixSecretKind = "pix_access_token" | "pix_webhook_secret";
export const PIX_SECRET_LABEL: Record<PixSecretKind, string> = { pix_access_token: "Credencial de acesso do Mercado Pago da loja", pix_webhook_secret: "Segredo da assinatura dos avisos" };

const scopeKey = (companyId: string, branchId: string | null) => `${companyId}|${branchId ?? "*"}`;
const secretId = (companyId: string, branchId: string | null, kind: PixSecretKind) => detId("fiscalsecret", `${scopeKey(companyId, branchId)}|${kind}`);

export async function pixOn(store: Store, companyId: string, branchId: string | null, feature: string = PIX_FEATURE) {
  return isFeatureOn(store, companyId, branchId, feature, false);
}

// ───────────────────────────── Cofre da credencial

/** Grava (cifrada) a credencial da loja. O valor nunca é devolvido, registrado nem auditado. */
export async function savePixSecret(ctx: Ctx, branchId: string | null, kind: PixSecretKind, value: string) {
  requireAction(ctx, "pix.configure");
  assert(kind in PIX_SECRET_LABEL, "Tipo de credencial inválido.");
  const v = String(value ?? "").trim();
  assert(v.length >= 8 && v.length <= 500, `${PIX_SECRET_LABEL[kind]}: informe o valor completo.`);
  assert(!/\s/.test(v), `${PIX_SECRET_LABEL[kind]}: o valor não pode ter espaços.`);
  if (branchId) {
    const b = await ctx.store.get("branches", branchId);
    assert(b && b.companyId === ctx.companyId, "Filial não encontrada nesta empresa.");
  }
  assert(secretKeySource() !== "missing", "Chave de cifra não configurada no servidor: a credencial não foi gravada.");
  const id = secretId(ctx.companyId, branchId, kind);
  const data = { companyId: ctx.companyId, branchId, scopeKey: scopeKey(ctx.companyId, branchId), kind, sealed: sealSecret(v), updatedBy: ctx.user.id, sealedAt: nowIso() };
  const before = await ctx.store.get("fiscal_secrets", id);
  if (before) await ctx.store.update("fiscal_secrets", id, data);
  else {
    try {
      await ctx.store.create("fiscal_secrets", { ...data, createdBy: ctx.user.id }, id);
    } catch (e) {
      if (!isConflict(e)) throw e;
      await ctx.store.update("fiscal_secrets", id, data);
    }
  }
  await audit(ctx, { module: "finance", action: "pix.secret_save", entityType: "pix_secret", entityId: id, summary: `${PIX_SECRET_LABEL[kind]} ${before ? "substituída" : "gravada"} no cofre (cifrada)`, after: { kind, scope: branchId ? "filial" : "empresa" }, branchId });
}

export async function removePixSecret(ctx: Ctx, branchId: string | null, kind: PixSecretKind) {
  requireAction(ctx, "pix.configure");
  const id = secretId(ctx.companyId, branchId, kind);
  const before = await ctx.store.get("fiscal_secrets", id);
  if (!before || before.companyId !== ctx.companyId) return false;
  await ctx.store.delete("fiscal_secrets", id);
  await audit(ctx, { module: "finance", action: "pix.secret_remove", entityType: "pix_secret", entityId: id, summary: `${PIX_SECRET_LABEL[kind]} removida do cofre`, after: { kind }, branchId });
  return true;
}

/** Estado para a tela — nunca o valor. Filial primeiro, depois empresa. */
export async function pixSecretStatus(store: Store, companyId: string, branchId: string | null, kind: PixSecretKind) {
  for (const [scope, b] of [["branch", branchId], ["company", null]] as const) {
    if (scope === "branch" && !b) continue;
    const d = await store.get("fiscal_secrets", secretId(companyId, b, kind));
    if (d && d.companyId === companyId) return { defined: true, scope, sealedAt: (d.sealedAt as string) ?? null, readable: openSecret(d.sealed) != null };
  }
  return { defined: false, scope: null as "branch" | "company" | null, sealedAt: null as string | null, readable: false };
}

async function resolvePixSecret(store: Store, companyId: string, branchId: string | null, kind: PixSecretKind): Promise<string | null> {
  for (const b of branchId ? [branchId, null] : [null]) {
    const d = await store.get("fiscal_secrets", secretId(companyId, b, kind));
    if (d && d.companyId === companyId) {
      const v = openSecret(d.sealed);
      if (v != null) return v;
    }
  }
  return null;
}

/** Provedor com a credencial da loja guardada no cofre — só com o Pix integrado ligado. Sem isso: null (como antes). */
export async function vaultPixProvider(store: Store, companyId: string, branchId: string | null): Promise<PaymentProvider | null> {
  if (!(await pixOn(store, companyId, branchId))) return null;
  const token = await resolvePixSecret(store, companyId, branchId, "pix_access_token");
  return token ? new MercadoPagoProvider(token) : null;
}

/** Provedor da loja: cofre (Pix integrado) e, sem ele, o vínculo da Central de integrações (como antes). */
export async function storePixProvider(store: Store, companyId: string, branchId: string | null): Promise<PaymentProvider | null> {
  return (await vaultPixProvider(store, companyId, branchId)) ?? pixProviderFrom(await getIntegration(store, companyId, branchId, "pix"));
}

// ───────────────────────────── Endereço dos avisos (um por empresa)

/** Cria (ou devolve) o endereço de avisos da empresa. A chave do endereço não é credencial: todo aviso é conferido no provedor. */
export async function ensurePixEndpoint(ctx: Ctx) {
  requireAction(ctx, "pix.configure");
  const cur = (await listAll(ctx.store, "pix_endpoints", { filters: [["eq", "companyId", ctx.companyId]] })).find((e) => !e.revokedAt);
  if (cur) return cur;
  const key = crypto.randomBytes(24).toString("hex");
  const doc = await ctx.store.create("pix_endpoints", { companyId: ctx.companyId, branchId: null, key, createdBy: ctx.user.id, revokedAt: null }, detId("pixep", key));
  await audit(ctx, { module: "finance", action: "pix.endpoint_create", entityType: "pix_endpoint", entityId: doc.id, summary: "Endereço de avisos do Pix criado" });
  return doc;
}

export async function revokePixEndpoint(ctx: Ctx, id: string) {
  requireAction(ctx, "pix.configure");
  const e = await ctx.store.getOrThrow("pix_endpoints", id);
  assert(e.companyId === ctx.companyId, "Endereço de outra empresa.");
  if (e.revokedAt) return e;
  const after = await ctx.store.update("pix_endpoints", id, { revokedAt: nowIso() });
  await audit(ctx, { module: "finance", action: "pix.endpoint_revoke", entityType: "pix_endpoint", entityId: id, summary: "Endereço de avisos do Pix revogado (avisos nele passam a ser recusados)" });
  return after;
}

export const pixNotificationPath = (key: string) => `/api/pix/notificacao/${key}`;

// ───────────────────────────── Assinatura do aviso (Mercado Pago)

/** Tolerância do carimbo de tempo da assinatura (aviso antigo reenviado = recusado). */
const SIGNATURE_MAX_AGE_MS = 10 * 60 * 1000;

/**
 * Assinatura do aviso do Mercado Pago: cabeçalho `x-signature: ts=<ms|s>,v1=<hmac>` com
 * HMAC-SHA256(segredo, `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`).
 */
export function verifyMpSignature(headers: Headers, dataId: string, secret: string, now = Date.now()): boolean {
  const sig = headers.get("x-signature") ?? "";
  const reqId = headers.get("x-request-id") ?? "";
  const parts = Object.fromEntries(sig.split(",").map((p) => p.split("=").map((x) => x.trim()) as [string, string]));
  const ts = parts.ts ?? "";
  const v1 = (parts.v1 ?? "").toLowerCase();
  if (!/^\d{9,13}$/.test(ts) || !/^[0-9a-f]{64}$/.test(v1)) return false;
  const tsMs = ts.length > 11 ? Number(ts) : Number(ts) * 1000;
  if (Math.abs(now - tsMs) > SIGNATURE_MAX_AGE_MS) return false;
  const manifest = `id:${dataId.toLowerCase()};${reqId ? `request-id:${reqId};` : ""}ts:${ts};`;
  const expected = crypto.createHmac("sha256", secret).update(manifest).digest("hex");
  return crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(v1, "hex"));
}

// ───────────────────────────── Aplicar um pagamento conferido no provedor

export type PixOutcome = "confirmed" | "settled" | "already" | "not_paid" | "amount_mismatch" | "unknown_reference" | "duplicate";

/** Registro do evento (sem dados do pagador): chave única por pagamento × situação → repetição não tem efeito novo. */
async function recordEvent(store: Store, data: { companyId: string; branchId: string | null; providerId: string; reference: string | null; status: string; outcome: PixOutcome; via: "notification" | "query"; amount: number | null; targetType: string | null; targetId: string | null }) {
  const id = detId("pixev", data.companyId, data.providerId, data.status);
  try {
    await store.create("pix_events", { ...data, at: nowIso(), createdBy: "system" }, id);
    return true;
  } catch (e) {
    if (!isConflict(e)) throw e;
    return false;
  }
}

/**
 * Aplica a situação CONFERIDA no provedor (`charge` veio de uma consulta com a credencial da loja, nunca do corpo do
 * aviso). Cobrança do PDV (07.13): passa a "confirmada" para o caixa concluir a venda. Cobrança de título (18.06):
 * baixa a parcela uma única vez (chave `pix-<referência>`).
 */
export async function applyProviderCharge(ctx: Ctx, charge: ProviderCharge, via: "notification" | "query"): Promise<{ outcome: PixOutcome; targetType: string | null; targetId: string | null }> {
  const reference = charge.reference ?? null;
  const fresh = await recordEvent(ctx.store, { companyId: ctx.companyId, branchId: ctx.branchId, providerId: charge.providerId, reference, status: charge.status, outcome: "confirmed", via, amount: charge.amount ?? null, targetType: null, targetId: null });
  const finish = async (outcome: PixOutcome, targetType: string | null, targetId: string | null) => {
    await ctx.store.update("pix_events", detId("pixev", ctx.companyId, charge.providerId, charge.status), { outcome, targetType, targetId }).catch(() => undefined);
    return { outcome, targetType, targetId };
  };
  if (!reference) return finish("unknown_reference", null, null);
  const intent = (await listAll(ctx.store, "payment_intents", { filters: [["eq", "companyId", ctx.companyId], ["eq", "reference", reference]] }))[0];
  if (intent) {
    if (charge.status !== "confirmed") {
      if (["pending", "unknown"].includes(intent.status) && charge.status !== "pending" && charge.status !== "unknown") await ctx.store.update("payment_intents", intent.id, { status: charge.status, providerId: charge.providerId, lastCheckedAt: nowIso() });
      return finish("not_paid", "payment_intent", intent.id);
    }
    if (charge.amount != null && charge.amount !== intent.amount) return finish("amount_mismatch", "payment_intent", intent.id);
    if (intent.status === "confirmed") return finish(fresh ? "already" : "duplicate", "payment_intent", intent.id);
    await ctx.store.update("payment_intents", intent.id, { status: "confirmed", providerId: charge.providerId, lastCheckedAt: nowIso(), confirmedVia: via, errorMessage: null });
    await audit(ctx, { module: "pdv", action: "pix.confirm", entityType: "payment_intent", entityId: intent.id, summary: `Pix ${reference} de ${formatMoney(intent.amount)} confirmado pelo provedor (${via === "notification" ? "aviso conferido" : "consulta"})`, related: intent.cartId ? [`cart:${intent.cartId}`] : [] });
    return finish("confirmed", "payment_intent", intent.id);
  }
  const pc = (await listAll(ctx.store, "pix_charges", { filters: [["eq", "companyId", ctx.companyId], ["eq", "reference", reference]] }))[0];
  if (!pc) return finish("unknown_reference", null, null);
  if (charge.status !== "confirmed") {
    if (pc.status === "pending" && ["cancelled", "expired", "failed"].includes(charge.status)) await ctx.store.update("pix_charges", pc.id, { status: charge.status, lastCheckedAt: nowIso() });
    return finish("not_paid", "pix_charge", pc.id);
  }
  if (charge.amount != null && charge.amount !== pc.amount) {
    await ctx.store.update("pix_charges", pc.id, { errorMessage: `Valor pago no provedor (${formatMoney(charge.amount)}) difere da cobrança (${formatMoney(pc.amount)}): confira e baixe manualmente.`, lastCheckedAt: nowIso() });
    return finish("amount_mismatch", "pix_charge", pc.id);
  }
  if (pc.settlementId) return finish(fresh ? "already" : "duplicate", "pix_charge", pc.id);
  const { settleInstallment, settlementPostCommit } = await import("../finance");
  const inst = await ctx.store.getOrThrow("installments", pc.installmentId);
  const settleCtx: Ctx = { ...ctx, branchId: pc.branchId ?? ctx.branchId };
  const principal = Math.min(pc.amount, inst.balance);
  if (principal <= 0) {
    await ctx.store.update("pix_charges", pc.id, { status: "confirmed", providerId: charge.providerId, paidAt: nowIso(), errorMessage: "Pago no provedor, mas a parcela já estava quitada: confira (possível pagamento em dobro).", lastCheckedAt: nowIso() });
    return finish("amount_mismatch", "pix_charge", pc.id);
  }
  const st = await settleInstallment(settleCtx, { installmentId: inst.id, date: today(), principal, methodId: pc.methodId ?? null, methodKind: "pix", accountId: pc.accountId, reference: `Pix ${charge.providerId}`, notes: `Cobrança Pix ${reference} confirmada pelo provedor`, idemKey: `pix-${reference}` });
  await settlementPostCommit(settleCtx, st).catch(() => undefined);
  await ctx.store.update("pix_charges", pc.id, { status: "confirmed", providerId: charge.providerId, paidAt: nowIso(), settlementId: st.id, lastCheckedAt: nowIso(), errorMessage: null });
  await audit(ctx, { module: "finance", action: "pix.settle", entityType: "pix_charge", entityId: pc.id, summary: `Cobrança Pix ${reference} paga — parcela baixada em ${formatMoney(principal)} (${via === "notification" ? "aviso conferido no provedor" : "consulta ao provedor"})`, related: [`title:${pc.titleId}`, `installment:${pc.installmentId}`] });
  return finish("settled", "pix_charge", pc.id);
}

// ───────────────────────────── Aviso do provedor (rota /api/pix/notificacao/<chave>)

export interface NotificationResult {
  status: number;
  body: { ok: boolean; outcome?: string; error?: string };
}

/**
 * Trata o aviso: endereço válido → recurso ligado → (assinatura, se a loja cadastrou o segredo) → CONSULTA do pagamento
 * no provedor com a credencial da loja → aplica uma vez. Nunca registra o corpo do aviso (pode ter dados do pagador).
 */
export async function handlePixNotification(store: Store, key: string, headers: Headers, rawBody: string, url: URL): Promise<NotificationResult> {
  if (!/^[0-9a-f]{48}$/.test(key)) return { status: 404, body: { ok: false } };
  const ep = await unscoped(store).get("pix_endpoints", detId("pixep", key));
  if (!ep || ep.key !== key || ep.revokedAt) return { status: 404, body: { ok: false } };
  const companyId = ep.companyId as string;
  const ctx = systemCtx(store, companyId, ep.branchId ?? null);
  // recurso desligado: responde 200 para o provedor não insistir, sem nenhum efeito
  if (!(await pixOn(ctx.store, companyId, null))) return { status: 200, body: { ok: true, outcome: "ignored" } };
  if (rawBody.length > 16 * 1024) return { status: 413, body: { ok: false } };
  let body: any = {};
  try {
    body = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    body = {};
  }
  const type = String(body?.type ?? url.searchParams.get("type") ?? url.searchParams.get("topic") ?? "");
  const dataId = String(body?.data?.id ?? url.searchParams.get("data.id") ?? url.searchParams.get("id") ?? "").trim();
  if (type && type !== "payment") return { status: 200, body: { ok: true, outcome: "ignored" } };
  if (!/^[0-9A-Za-z_-]{1,40}$/.test(dataId)) return { status: 400, body: { ok: false, error: "Aviso sem identificador do pagamento." } };
  const secret = await resolvePixSecret(ctx.store, companyId, null, "pix_webhook_secret");
  const log = (status: "success" | "failure" | "info", message: string) => logIntegration(ctx.store, { companyId, branchId: null, kind: "pix", action: "notification", status, message }).catch(() => undefined);
  if (secret && !verifyMpSignature(headers, dataId, secret)) {
    await log("failure", `Aviso do pagamento ${dataId} recusado: assinatura ausente, inválida ou antiga.`);
    return { status: 401, body: { ok: false } };
  }
  const provider = await vaultPixProvider(ctx.store, companyId, null);
  if (!provider?.findById) {
    await log("failure", `Aviso do pagamento ${dataId} não conferido: credencial da loja ausente no cofre.`);
    return { status: 503, body: { ok: false, error: "Credencial da loja não configurada." } };
  }
  let charge: ProviderCharge | null;
  try {
    charge = await provider.findById(dataId);
  } catch (e: any) {
    // provedor fora do ar: nada é dado como pago; o provedor reenvia o aviso
    await log("failure", `Consulta do pagamento ${dataId} falhou: ${String(e?.message ?? e).slice(0, 200)}`);
    return { status: 503, body: { ok: false } };
  }
  if (!charge) {
    await log("info", `Aviso do pagamento ${dataId}: pagamento não encontrado no provedor com a credencial da loja.`);
    return { status: 200, body: { ok: true, outcome: "unknown_reference" } };
  }
  const r = await applyProviderCharge(ctx, charge, "notification");
  await log(r.outcome === "amount_mismatch" ? "failure" : "success", `Aviso do pagamento ${charge.providerId} conferido no provedor (${charge.status}): ${r.outcome}.`);
  return { status: 200, body: { ok: true, outcome: r.outcome } };
}

/** Consulta no provedor uma cobrança (PDV ou título) pela referência e aplica o resultado — usada pela conciliação. */
export async function recheckReference(ctx: Ctx, reference: string): Promise<PixOutcome | "provider_error" | "not_found"> {
  const provider = await storePixProvider(ctx.store, ctx.companyId, ctx.branchId);
  if (!provider) throw new BusinessError("Pix sem credencial configurada para consultar o provedor.", "pix_not_configured");
  let charge: ProviderCharge | null;
  try {
    charge = await provider.findByReference(reference);
  } catch {
    return "provider_error";
  }
  if (!charge) return "not_found";
  return (await applyProviderCharge(ctx, { ...charge, reference: charge.reference ?? reference }, "query")).outcome;
}


// ───────────────────────────── Pix recebidos na conta da loja (Pix da venda feita sem internet — pix-offline.ts)

/**
 * Pix aprovados no Mercado Pago da loja num intervalo, só com a credencial da PRÓPRIA loja guardada no cofre (nunca a
 * de variável de ambiente do vínculo antigo, que pode não ser da loja). `null` = sem credencial da loja no cofre: não
 * há onde procurar. Falha do provedor: lança o erro.
 */
export async function storeReceivedPix(store: Store, companyId: string, branchId: string | null, range: { from: string; to: string }) {
  const provider = await vaultPixProvider(store, companyId, branchId);
  return provider instanceof MercadoPagoProvider ? provider.listApprovedPix(range) : null;
}
