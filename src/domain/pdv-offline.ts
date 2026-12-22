/**
 * PDV sem internet (unidade 07.18, módulo v1 `vendas.pdv_offline`) — lado do servidor.
 *
 * Fluxo: com internet, o caixa baixa o "pacote" do terminal (itens com preço da tabela da filial, promoções, balança e
 * meios de pagamento aceitos sem internet), válido por 24 horas e preso ao caixa aberto. Sem internet, as vendas ficam no
 * próprio aparelho (IndexedDB) com uma chave de idempotência. Quando a internet volta, cada venda é enviada e o servidor
 * conclui a venda pela regra do PDV on-line (`prepareSale`/`finalizeSale`, com o instante original). Se o total do
 * servidor não for o que o caixa cobrou, se faltar estoque, se o caixa estiver fechado ou se a venda sair da janela de
 * 24 horas, a venda vira PENDÊNCIA DE SINCRONIZAÇÃO para o gerente: tentar de novo, aceitar o valor cobrado (desconto ou
 * acréscimo no total, com a autorização do gerente) ou descartar com motivo. Nada é gravado em silêncio.
 *
 * Bloqueios: filial com NFC-e real (provedor diferente da simulação) não vende sem internet até a fase 3 (contingência
 * off-line da NFC-e no caixa). Meios aceitos sem internet: dinheiro e cartão em maquininha avulsa (sem TEF integrado);
 * Pix, crediário, boleto, vale-crédito e meios que exigem cliente ficam bloqueados.
 *
 * Dados pessoais (LGPD): o CPF na nota fica só até a venda ser concluída ou descartada; depois é apagado do registro.
 */
import { detId, isConflict, listAll } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import { BusinessError, assert } from "@/lib/core/errors";
import { requireAction, requirePerm, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { getSetting, setSetting } from "@/lib/core/settings";
import { DEFAULT_TZ, addDays, nowIso, toLocalDate } from "@/lib/dates";
import { formatMoney, QTY } from "@/lib/money";
import { onlyDigits } from "@/lib/core/text";
import { resolvePrices } from "./pricing";
import { livePromotionRules } from "./promotions";
import { scaleConfig } from "./scale";
import { currentSession } from "./cash";
import { getFiscalConfig } from "./fiscal/service";
import { finalizeSale, prepareSale, MAX_SALE_LINES, type FinalizeSaleInput } from "./sales";
import type { OfflineItem, OfflineMethod, OfflinePackage, OfflineSale } from "./pdv-offline-calc";

export const PDV_OFFLINE_MODULE = "vendas.pdv_offline";
/** Tempo máximo sem internet: o pacote vale 24 horas a partir do download. */
export const OFFLINE_MAX_HOURS = 24;
/** Tipos de meio de pagamento aceitos sem internet (cartão só em maquininha avulsa, sem integração). */
export const OFFLINE_METHOD_KINDS = ["cash", "debit", "credit"] as const;
/** Limite de itens no pacote (cadastros maiores: o pacote leva os primeiros, por nome). */
export const MAX_PACKAGE_ITEMS = 20000;
/** Vendas por envio de sincronização. */
export const MAX_SYNC_BATCH = 20;
const SETTINGS_KEY = "pdvOffline.settings";
const IDEM_RE = /^[A-Za-z0-9_-]{16,80}$/;

export interface PdvOfflineSettings {
  enabled: boolean;
  /** Pix sem internet ("Pix a conferir"): recurso próprio, desligado por padrão. */
  pixEnabled: boolean;
  /** Valor máximo por venda em centavos — sem valor o Pix sem internet não liga. */
  pixMaxPerSale: number;
}

/** Referência gravada quando o caixa não anotou o código do comprovante. */
export const OFFLINE_PIX_NO_RECEIPT = "Pix a conferir";

export class PdvOfflineError extends BusinessError {}

/** Pendência: venda feita sem internet em filial que emite NFC-e (só o gerente decide). */
export const NFCE_BRANCH = "nfce_branch";

// ───────────────────────────── Configuração por filial

export async function pdvOfflineSettings(store: Ctx["store"], companyId: string, branchId: string | null): Promise<PdvOfflineSettings> {
  const raw = await getSetting<Partial<PdvOfflineSettings>>(store, companyId, branchId, SETTINGS_KEY, {});
  const max = Number.isSafeInteger(raw?.pixMaxPerSale) && (raw!.pixMaxPerSale as number) > 0 ? (raw!.pixMaxPerSale as number) : 0;
  return { enabled: raw?.enabled === true, pixEnabled: raw?.pixEnabled === true && max > 0, pixMaxPerSale: max };
}

export async function savePdvOfflineSettings(ctx: Ctx, branchId: string, input: Partial<PdvOfflineSettings>) {
  requireAction(ctx, "pdv.offline_manage");
  const branch = await ctx.store.getOrThrow("branches", branchId);
  assert(branch.companyId === ctx.companyId, "Filial de outra empresa.");
  const before = await pdvOfflineSettings(ctx.store, ctx.companyId, branchId);
  // o Pix sem internet tem tela e auditoria próprias (savePdvOfflinePix): ligar ou desligar a venda sem internet não mexe nele
  const next: PdvOfflineSettings = { enabled: input.enabled === true, pixEnabled: before.pixEnabled, pixMaxPerSale: before.pixMaxPerSale };
  await setSetting(ctx.store, ctx.companyId, branchId, SETTINGS_KEY, next, ctx.user.id);
  await audit(ctx, { module: "pdv", action: "pdv_offline.settings", entityType: "branch", entityId: branchId, summary: `Venda sem internet ${next.enabled ? "ligada" : "desligada"} na filial ${branch.name}`, before: { enabled: before.enabled }, after: { enabled: next.enabled } });
  return next;
}

/**
 * Pix no PDV sem internet (decisão do titular, etapa 8): recurso próprio, desligado em todas as empresas. Para ligar, a
 * loja define o valor máximo por venda; acima dele o caixa não registra Pix sem internet. O cliente paga na chave ou no
 * QR Code fixo da loja e o caixa registra como "Pix a conferir". Depende do Pix integrado, que é quem faz a conferência
 * de 24 horas e o casamento com o Mercado Pago ou com o extrato (pix-offline.ts).
 */
export async function savePdvOfflinePix(ctx: Ctx, branchId: string, input: { enabled: boolean; maxPerSale?: number | null }) {
  requireAction(ctx, "pdv.offline_manage");
  const branch = await ctx.store.getOrThrow("branches", branchId);
  assert(branch.companyId === ctx.companyId, "Filial de outra empresa.");
  const before = await pdvOfflineSettings(ctx.store, ctx.companyId, branchId);
  let max = before.pixMaxPerSale;
  if (input.enabled) {
    max = Number(input.maxPerSale ?? 0);
    assert(Number.isSafeInteger(max) && max > 0, "Informe o valor máximo por venda para ligar o Pix sem internet.", "pix_offline_max_required");
    const { PIX_FEATURE, pixOn } = await import("./payments/pix-integrated");
    assert(await pixOn(ctx.store, ctx.companyId, branchId, PIX_FEATURE), "Ligue antes o Pix integrado (Administração › Parâmetros › Recursos): é ele que confere o “Pix a conferir” em 24 horas.", "pix_feature_off");
  }
  const next: PdvOfflineSettings = { enabled: before.enabled, pixEnabled: input.enabled === true, pixMaxPerSale: max };
  await setSetting(ctx.store, ctx.companyId, branchId, SETTINGS_KEY, next, ctx.user.id);
  await audit(ctx, {
    module: "pdv", action: "pdv_offline.pix_settings", entityType: "branch", entityId: branchId,
    summary: next.pixEnabled ? `Pix sem internet ligado na filial ${branch.name}, até ${formatMoney(max)} por venda` : `Pix sem internet desligado na filial ${branch.name}`,
    before: { pixEnabled: before.pixEnabled, pixMaxPerSale: before.pixMaxPerSale }, after: { pixEnabled: next.pixEnabled, pixMaxPerSale: next.pixMaxPerSale },
  });
  return next;
}

/** Pix sem internet vale agora nesta filial? (ligado, com valor máximo e com o Pix integrado ligado) */
export async function offlinePixLimit(store: Ctx["store"], companyId: string, branchId: string): Promise<number> {
  const st = await pdvOfflineSettings(store, companyId, branchId);
  if (!st.pixEnabled) return 0;
  const { PIX_FEATURE, pixOn } = await import("./payments/pix-integrated");
  return (await pixOn(store, companyId, branchId, PIX_FEATURE)) ? st.pixMaxPerSale : 0;
}

/** Meio Pix que o caixa pode registrar sem internet como "Pix a conferir". */
export function isOfflinePixMethod(m: Doc): boolean {
  return m.active !== false && m.availablePdv !== false && m.kind === "pix" && !m.requiresCustomer;
}

/** Filial com NFC-e real (não simulada): sem internet só na fase 3 (contingência off-line da NFC-e). */
export async function realNfceBranch(store: Ctx["store"], companyId: string, branchId: string): Promise<boolean> {
  const cfg = await getFiscalConfig(store, companyId, branchId);
  // a mesma regra da emissão (createDocument): a NFC-e só deixa de sair quando está explicitamente desmarcada
  return Boolean(cfg && cfg.nfceEnabled !== false && cfg.provider !== "simulated");
}

/** Motivo para a filial não poder vender sem internet (null = pode). */
export async function offlineBlockReason(store: Ctx["store"], companyId: string, branchId: string): Promise<string | null> {
  if (!(await pdvOfflineSettings(store, companyId, branchId)).enabled) return "A venda sem internet não está ligada nesta filial. O gerente liga em PDV → Sem internet.";
  if (await realNfceBranch(store, companyId, branchId)) return "Esta filial emite NFC-e de verdade: o caixa não vende sem internet. A saída é a internet reserva: toda loja com NFC-e precisa de um chip ou roteador 4G para o caixa continuar vendendo e emitindo a nota quando a internet principal cair. Se a loja não emite NFC-e, desmarque “Habilitar NFC-e” em Fiscal › Configurações fiscais › aba “NF-e, NFC-e e NFS-e”.";
  return null;
}

/** Motivo gravado no preparo do caixa revogado porque a filial passou a emitir NFC-e. */
export const REVOKED_NFCE = "nfce_enabled";

/** Aviso ao operador quando o preparo do caixa foi revogado. */
export const REVOKED_NFCE_MESSAGE = "O preparo deste caixa foi cancelado: esta filial passou a emitir NFC-e, e venda com NFC-e precisa de internet. Venda pelo PDV on-line. Se a internet cair, use a internet reserva da loja (chip ou roteador 4G).";

/**
 * Revoga o preparo (pacote) dos caixas das filiais que emitem NFC-e de verdade. Chamada depois de gravar a configuração
 * fiscal: ao habilitar a NFC-e, o caixa preparado antes deixa de valer (senão seria venda sem nota por até 24 horas).
 * `branchId` nulo = configuração da empresa (vale para toda filial sem configuração própria).
 */
export async function revokeOfflinePackagesForNfce(ctx: Ctx, branchId: string | null): Promise<number> {
  const now = nowIso();
  const live = (await listAll(ctx.store, "pdv_offline_packages", { filters: [["eq", "companyId", ctx.companyId]] }))
    .filter((p) => !p.revokedAt && String(p.expiresAt) > now && p.branchId && (!branchId || p.branchId === branchId));
  if (!live.length) return 0;
  let total = 0;
  for (const b of new Set(live.map((p) => String(p.branchId)))) {
    if (!(await realNfceBranch(ctx.store, ctx.companyId, b))) continue;
    const mine = live.filter((p) => p.branchId === b);
    for (const p of mine) await ctx.store.update("pdv_offline_packages", p.id, { revokedAt: now, revokedReason: REVOKED_NFCE });
    total += mine.length;
    await audit(ctx, { module: "pdv", action: "pdv_offline.revoke", entityType: "branch", entityId: b, branchId: b, summary: `Preparo de ${mine.length} caixa(s) para vender sem internet revogado: a filial passou a emitir NFC-e`, after: { packageIds: mine.map((p) => p.id), reason: REVOKED_NFCE } });
  }
  return total;
}

/** Situação do preparo guardado no aparelho, para o PDV sem internet conferir a cada contato com o servidor. */
export async function offlinePackageStatus(ctx: Ctx, terminalId: string, packageId: string): Promise<{ status: "valid" | "revoked" | "expired" | "unknown"; message: string | null }> {
  requirePerm(ctx, "pdv", "create");
  requireAction(ctx, "pdv.offline");
  const pkg = packageId ? await ctx.store.get("pdv_offline_packages", packageId) : null;
  if (!pkg || pkg.companyId !== ctx.companyId || pkg.terminalId !== terminalId) return { status: "unknown", message: null };
  // a revogação gravada e a regra viva (filial com NFC-e) dão o mesmo resultado: o aparelho descarta o preparo
  if (pkg.revokedAt || (pkg.branchId && (await realNfceBranch(ctx.store, ctx.companyId, pkg.branchId)))) return { status: "revoked", message: REVOKED_NFCE_MESSAGE };
  if (String(pkg.expiresAt) <= nowIso()) return { status: "expired", message: null };
  return { status: "valid", message: null };
}

/** Meio de pagamento aceito sem internet. */
export function isOfflineMethod(m: Doc): boolean {
  return m.active !== false && m.availablePdv !== false && (OFFLINE_METHOD_KINDS as readonly string[]).includes(m.kind) && !m.requiresCustomer && !m.integrationId;
}

// ───────────────────────────── Pacote do terminal

/** Pacote para vender sem internet neste terminal: exige caixa aberto pelo próprio operador. */
export async function buildOfflinePackage(ctx: Ctx, terminalId: string): Promise<OfflinePackage> {
  requirePerm(ctx, "pdv", "create");
  requireAction(ctx, "pdv.offline");
  const branchId = ctx.branchId;
  assert(branchId, "Selecione uma filial.");
  const terminal = await ctx.store.getOrThrow("terminals", terminalId);
  assert(terminal.companyId === ctx.companyId && terminal.branchId === branchId, "Terminal de outra filial.");
  assert(terminal.active !== false, "Terminal inativo.");
  const block = await offlineBlockReason(ctx.store, ctx.companyId, branchId);
  // código próprio quando o motivo é a NFC-e: o aparelho descarta o preparo que tiver guardado
  if (block) throw new PdvOfflineError(block, (await pdvOfflineSettings(ctx.store, ctx.companyId, branchId)).enabled && (await realNfceBranch(ctx.store, ctx.companyId, branchId)) ? "offline_blocked_nfce" : "offline_blocked");
  const session = await currentSession(ctx, terminalId);
  if (!session) throw new PdvOfflineError("Abra o caixa deste terminal antes de preparar a venda sem internet.", "cash_closed");
  if (session.operatorId !== ctx.user.id) throw new PdvOfflineError("O caixa deste terminal foi aberto por outro operador: prepare a venda sem internet no terminal do seu caixa.", "cash_operator_mismatch");

  const [branch, company] = await Promise.all([ctx.store.getOrThrow("branches", branchId), ctx.store.getOrThrow("companies", ctx.companyId)]);
  const priceTableId = branch.defaultPriceTableId ?? null;
  const products = new Map((await listAll(ctx.store, "products", { filters: [["eq", "companyId", ctx.companyId]] })).map((p) => [p.id, p]));
  const sellable = (p: Doc | undefined) => p && p.active !== false && p.status !== "inactive" && p.status !== "draft" && (p.availablePdv !== false || p.type === "service");
  const skus = (await listAll(ctx.store, "skus", { filters: [["eq", "companyId", ctx.companyId]] }))
    .filter((k) => k.active !== false && sellable(products.get(k.productId)))
    .sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")))
    .slice(0, MAX_PACKAGE_ITEMS);

  // embalagens com código de barras (09.21/46.08): só produto sem variação; vão no item para a leitura sem internet
  const packsByProduct = new Map<string, Array<{ barcode: string; unit: string; factor: number }>>();
  for (const c of await listAll(ctx.store, "unit_conversions", { filters: [["eq", "companyId", ctx.companyId]] })) {
    if (!c.barcode || !(c.factor > QTY)) continue;
    packsByProduct.set(c.productId, [...(packsByProduct.get(c.productId) ?? []), { barcode: String(c.barcode), unit: String(c.fromUnit), factor: Number(c.factor) }]);
  }
  const skuCount = new Map<string, number>();
  for (const k of skus) skuCount.set(k.productId, (skuCount.get(k.productId) ?? 0) + 1);

  const items: OfflineItem[] = [];
  for (let i = 0; i < skus.length; i += 500) {
    const part = skus.slice(i, i + 500);
    const prices = await resolvePrices(ctx.store, { companyId: ctx.companyId, branchId, priceTableId, items: part.map((k) => ({ skuId: k.id, qty: QTY })) });
    const docs = new Map((await listAll(ctx.store, "prices", { filters: [["eq", "id", prices.map((p) => p.priceId).filter(Boolean) as string[]]] })).map((d) => [d.id, d]));
    part.forEach((k, n) => {
      const pr = prices[n];
      if (!(pr.listPrice > 0)) return; // sem preço vigente o PDV também não vende
      const doc = pr.priceId ? docs.get(pr.priceId) : null;
      const product = products.get(k.productId)!;
      items.push({
        skuId: k.id, productId: product.id, categoryId: product.categoryId ?? null, name: String(k.name ?? product.name), sku: String(k.sku ?? ""),
        unitCode: String(k.unitCode ?? product.unitCode ?? "UN"), barcode: k.barcode || null, extraBarcodes: Array.isArray(k.extraBarcodes) ? k.extraBarcodes.map(String) : [],
        gtin: product.gtin || null, listPrice: pr.listPrice, wholesalePrice: doc?.wholesalePrice ?? null, wholesaleMinQty: doc?.wholesaleMinQty ?? null, service: product.type === "service",
        ...(packsByProduct.has(product.id) && skuCount.get(product.id) === 1 ? { packs: packsByProduct.get(product.id) } : {}),
      });
    });
  }

  // promoções vigentes hoje e amanhã (o pacote vale 24 h); o relógio do aparelho aplica dia, hora e validade
  const day = toLocalDate(nowIso());
  const rules = new Map<string, any>();
  for (const d of [day, addDays(day, 1)]) for (const r of await livePromotionRules(ctx.store, ctx.companyId, branchId, d)) rules.set(r.id, r);

  const cfg = await scaleConfig(ctx.store, ctx.companyId, branchId);
  const plu: Record<string, string> = {};
  if (cfg.enabled) {
    const inPkg = new Map(items.map((i) => [i.productId, [] as OfflineItem[]]));
    for (const i of items) inPkg.get(i.productId)!.push(i);
    for (const p of products.values()) {
      const list = inPkg.get(p.id);
      if (p.plu != null && list?.length === 1) plu[String(p.plu)] = list[0].skuId;
    }
  }

  const pixMax = await offlinePixLimit(ctx.store, ctx.companyId, branchId);
  const methods: OfflineMethod[] = (await listAll(ctx.store, "payment_methods", { filters: [["eq", "companyId", ctx.companyId]] }))
    .filter((m) => isOfflineMethod(m) || (pixMax > 0 && isOfflinePixMethod(m)))
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    .map((m) => ({ id: m.id, name: m.name, kind: m.kind, allowsChange: Boolean(m.allowsChange), maxInstallments: m.maxInstallments ?? 1, ...(m.kind === "pix" ? { toVerify: true } : {}) }));

  const issuedAt = nowIso();
  const expiresAt = new Date(Date.parse(issuedAt) + OFFLINE_MAX_HOURS * 3600_000).toISOString();
  const doc = await ctx.store.create("pdv_offline_packages", {
    companyId: ctx.companyId, branchId, createdBy: ctx.user.id, terminalId, sessionId: session.id, operatorId: ctx.user.id, issuedAt, expiresAt, itemCount: items.length, priceTableId,
    ...(pixMax > 0 ? { pixMaxPerSale: pixMax } : {}),
  });
  await audit(ctx, { module: "pdv", action: "pdv_offline.package", entityType: "terminal", entityId: terminalId, summary: `Pacote para vender sem internet baixado no terminal ${terminal.name} (${items.length} itens, válido até ${expiresAt.slice(0, 16).replace("T", " ")} UTC)`, after: { packageId: doc.id, sessionId: session.id, itemCount: items.length } });
  return {
    id: doc.id, version: 1, companyId: ctx.companyId, companyName: String(company.tradeName ?? company.name ?? ""), branchId, branchName: String(branch.name ?? ""),
    terminalId, terminalName: String(terminal.name ?? ""), sessionId: session.id, operator: { id: ctx.user.id, name: ctx.user.name }, issuedAt, expiresAt, priceTableId, items,
    promotions: { rules: [...rules.values()], tz: DEFAULT_TZ, branchId }, scale: { enabled: cfg.enabled, layout: String(cfg.layout), content: cfg.content, plu }, methods,
    ...(pixMax > 0 ? { pix: { maxPerSale: pixMax } } : {}),
  };
}

// ───────────────────────────── Sincronização

export type SyncResult = { idemKey: string; status: "synced" | "pending" | "discarded"; saleId: string | null; saleNumber: number | null; message: string | null };

function cleanSale(raw: any): OfflineSale {
  const s = raw ?? {};
  const str = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : null);
  const int = (v: unknown) => (Number.isSafeInteger(v) ? (v as number) : NaN);
  const idemKey = String(s.idemKey ?? "");
  if (!IDEM_RE.test(idemKey)) throw new PdvOfflineError("Venda sem internet com chave inválida.", "invalid_offline_sale");
  const items = Array.isArray(s.items) ? s.items : [];
  const payments = Array.isArray(s.payments) ? s.payments : [];
  if (!items.length || items.length > MAX_SALE_LINES || !payments.length || payments.length > 10) throw new PdvOfflineError("Venda sem internet incompleta.", "invalid_offline_sale");
  const sale: OfflineSale = {
    idemKey, packageId: String(s.packageId ?? ""), terminalId: String(s.terminalId ?? ""), occurredAt: String(s.occurredAt ?? ""),
    items: items.map((i: any) => ({
      skuId: String(i?.skuId ?? ""), qty: int(i?.qty),
      scale: i?.scale && typeof i.scale.barcode === "string" ? { barcode: i.scale.barcode.slice(0, 20), content: i.scale.content === "value" ? "value" : "weight", labelValue: Number.isSafeInteger(i.scale.labelValue) ? i.scale.labelValue : null } : null,
    })),
    payments: payments.map((p: any) => ({
      methodId: String(p?.methodId ?? ""), amount: int(p?.amount), received: Number.isSafeInteger(p?.received) ? p.received : null, installments: Number.isSafeInteger(p?.installments) ? p.installments : null,
      nsu: str(p?.nsu, 40), authCode: str(p?.authCode, 40), cardBrand: str(p?.cardBrand, 30), reference: str(p?.reference, 60)?.trim() || null,
    })),
    cpfOnInvoice: s.cpfOnInvoice ? onlyDigits(String(s.cpfOnInvoice)).slice(0, 14) || null : null,
    expectedTotal: int(s.expectedTotal),
  };
  if (sale.items.some((i) => !i.skuId || !(i.qty > 0)) || sale.payments.some((p) => !p.methodId || !(p.amount > 0)) || !(sale.expectedTotal >= 0) || Number.isNaN(Date.parse(sale.occurredAt))) {
    throw new PdvOfflineError("Venda sem internet com dados inválidos.", "invalid_offline_sale");
  }
  // o "valor cobrado" é o que foi pago: os pagamentos somam exatamente o total registrado no aparelho
  if (sale.payments.reduce((a, p) => a + p.amount, 0) !== sale.expectedTotal) throw new PdvOfflineError("Venda sem internet com pagamentos diferentes do total cobrado.", "invalid_offline_sale");
  return sale;
}

const recordId = (companyId: string, idemKey: string) => detId("pdvoffsale", `${companyId}:${idemKey}`);
const toResult = (d: Doc): SyncResult => ({ idemKey: d.idemKey, status: d.status, saleId: d.saleId ?? null, saleNumber: d.saleNumber ?? null, message: d.message ?? null });

/** Entrada da venda no formato do PDV on-line (cliente não identificado, sem desconto manual). */
function saleInput(sale: OfflineSale, extra: Partial<FinalizeSaleInput> = {}, pixIds?: Set<string>): FinalizeSaleInput {
  return {
    idemKey: `offline:${sale.idemKey}`, alreadyDelivered: true, terminalId: sale.terminalId, occurredAt: sale.occurredAt, cpfOnInvoice: sale.cpfOnInvoice ?? null,
    items: sale.items.map((i) => ({ skuId: i.skuId, qty: i.qty })),
    payments: sale.payments.map((p) => ({ methodId: p.methodId, amount: p.amount, received: p.received ?? undefined, installments: p.installments ?? undefined, nsu: p.nsu, authCode: p.authCode, cardBrand: p.cardBrand, ...(pixIds?.has(p.methodId) ? { reference: p.reference || OFFLINE_PIX_NO_RECEIPT } : {}) })),
    notes: `Venda feita sem internet em ${sale.occurredAt.slice(0, 16).replace("T", " ")} UTC (sincronizada depois).`,
    ...extra,
  };
}

/** Problema que impede concluir já (vira pendência) — null quando a venda pode ser concluída. */
async function precheck(ctx: Ctx, sale: OfflineSale, pkg: Doc | null, opts: { nfceAck?: boolean } = {}): Promise<{ code: string; message: string; serverTotal?: number } | null> {
  // filial que emite NFC-e: a venda feita sem internet (sem nota na hora) nunca entra calada — só com a decisão do gerente
  if (!opts.nfceAck) {
    const afterRevoke = Boolean(pkg && pkg.revokedReason === REVOKED_NFCE && pkg.revokedAt && Date.parse(sale.occurredAt) >= Date.parse(pkg.revokedAt));
    const branchId = pkg?.branchId ?? ctx.branchId ?? null;
    if (afterRevoke || (branchId && (await realNfceBranch(ctx.store, ctx.companyId, branchId)))) {
      return { code: NFCE_BRANCH, message: `Esta filial emite NFC-e, e esta venda foi feita sem internet em ${sale.occurredAt.slice(0, 16).replace("T", " ")} UTC, sem nota na hora. Ela não entrou sozinha. Confira com o contador e escolha: “Concluir e emitir a NFC-e agora” (a nota sai com a data e a hora de agora, não as da venda) ou “Descartar”.` };
    }
  }
  if (!pkg) return { code: "package_unknown", message: "Pacote do caixa não encontrado." };
  const t = Date.parse(sale.occurredAt);
  if (t < Date.parse(pkg.issuedAt) - 60_000 || t > Date.parse(pkg.expiresAt) || t > Date.now() + 5 * 60_000) {
    return { code: "outside_window", message: `Venda fora da janela de ${OFFLINE_MAX_HOURS} horas do pacote (${String(pkg.issuedAt).slice(0, 16).replace("T", " ")} a ${String(pkg.expiresAt).slice(0, 16).replace("T", " ")} UTC).` };
  }
  const session = await currentSession(ctx, sale.terminalId);
  if (session && pkg.sessionId && session.id !== pkg.sessionId) {
    return { code: "session_changed", message: "O caixa em que a venda foi feita já foi fechado e outro foi aberto neste terminal: confira o dinheiro antes de concluir (a venda entraria no caixa atual)." };
  }
  const methods = await listAll(ctx.store, "payment_methods", { filters: [["eq", "id", [...new Set(sale.payments.map((p) => p.methodId))]]] });
  // Pix a conferir: só quando o pacote do caixa saiu com o Pix sem internet ligado, e até o valor máximo por venda dele
  const pixMax = Number(pkg.pixMaxPerSale ?? 0);
  const isPix = (m: Doc | undefined) => Boolean(m && pixMax > 0 && isOfflinePixMethod(m));
  const bad = sale.payments.find((p) => { const m = methods.find((x) => x.id === p.methodId); return !m || m.companyId !== ctx.companyId || !(isOfflineMethod(m) || isPix(m)); });
  if (bad) return { code: "method_blocked", message: pixMax > 0 ? "Forma de pagamento não aceita sem internet (só dinheiro, cartão em maquininha avulsa e Pix a conferir)." : "Forma de pagamento não aceita sem internet (só dinheiro e cartão em maquininha avulsa)." };
  const pixTotal = sale.payments.filter((p) => isPix(methods.find((x) => x.id === p.methodId))).reduce((a, p) => a + p.amount, 0);
  if (pixTotal > pixMax) return { code: "pix_over_limit", message: `Pix sem internet de ${formatMoney(pixTotal)} acima do valor máximo por venda (${formatMoney(pixMax)}).` };
  if (pixTotal > 0) {
    // o "Pix a conferir" só se sustenta com o Pix integrado ligado: é ele que faz a conferência de 24 horas e o
    // casamento. Se foi desligado depois que o caixa foi preparado, a venda espera na pendência até religarem.
    const { PIX_FEATURE, pixOn } = await import("./payments/pix-integrated");
    if (!(await pixOn(ctx.store, ctx.companyId, pkg.branchId ?? ctx.branchId ?? null, PIX_FEATURE))) {
      return { code: "pix_feature_off", message: "Venda com Pix a conferir, mas o Pix integrado foi desligado depois que o caixa foi preparado. Ligue o Pix integrado de novo (Administração › Parâmetros › Recursos) e clique em “Tentar de novo”: é ele que confere esse Pix em 24 horas." };
    }
  }
  return null;
}

/** Decisões que o gerente pode tomar sobre uma pendência (lista fechada). */
export const RESOLVE_ACTIONS = ["retry", "accept_charged", "discard", "conclude_nfce"] as const;

/** Pendências que "Aceitar o valor cobrado" não resolve: a regra barrada não é de preço. */
export const OFFLINE_HARD_BLOCKS: ReadonlySet<string> = new Set(["method_blocked", "pix_over_limit", "pix_feature_off", NFCE_BRANCH]);

/** Conclui (ou registra como pendência) uma venda feita sem internet. Idempotente pela chave da venda. */
export async function syncOfflineSale(ctx: Ctx, raw: unknown): Promise<SyncResult> {
  requirePerm(ctx, "pdv", "create");
  requireAction(ctx, "pdv.offline");
  const sale = cleanSale(raw);
  const id = recordId(ctx.companyId, sale.idemKey);
  const existing = await ctx.store.get("pdv_offline_sales", id);
  if (existing) return toResult(existing);
  // sem filial a pendência ficaria invisível para o gerente: a venda fica no aparelho até o envio na filial certa
  if (!ctx.branchId) throw new PdvOfflineError("Escolha a filial do caixa no ERP (não o consolidado) para enviar as vendas feitas sem internet.", "branch_required");
  const pkg = sale.packageId ? await ctx.store.get("pdv_offline_packages", sale.packageId) : null;
  if (pkg && (pkg.companyId !== ctx.companyId || pkg.terminalId !== sale.terminalId || pkg.branchId !== ctx.branchId)) {
    throw new PdvOfflineError("Venda de outro caixa ou de outra filial: sincronize no aparelho e na filial em que ela foi feita.", "offline_other_terminal");
  }
  const problem = await precheck(ctx, sale, pkg);
  return conclude(ctx, id, sale, pkg, problem, null);
}

/** Meios Pix entre os pagamentos da venda (para gravar a referência do "Pix a conferir"). */
async function offlinePixIds(ctx: Ctx, sale: OfflineSale): Promise<Set<string>> {
  const methods = await listAll(ctx.store, "payment_methods", { filters: [["eq", "id", [...new Set(sale.payments.map((p) => p.methodId))]]] });
  return new Set(methods.filter((m) => m.companyId === ctx.companyId && m.kind === "pix").map((m) => m.id));
}

/** Venda já concluída para esta chave (ex.: duas abas enviando ao mesmo tempo). */
const existingSale = (ctx: Ctx, sale: OfflineSale) => ctx.store.get("sales", detId("sale", `offline:${sale.idemKey}`));

async function conclude(ctx: Ctx, id: string, sale: OfflineSale, pkg: Doc | null, problem: { code: string; message: string; serverTotal?: number } | null, extra: Partial<FinalizeSaleInput> | null, resolution?: { by: Ctx; action: string; reason: string | null }): Promise<SyncResult> {
  let saleDoc: Doc | null = await existingSale(ctx, sale);
  if (saleDoc) problem = null;
  let serverTotal: number | null = problem?.serverTotal ?? null;
  if (!problem && !saleDoc) {
    try {
      const input = saleInput(sale, extra ?? {}, await offlinePixIds(ctx, sale));
      const prep = await prepareSale(ctx, input);
      serverTotal = prep.calc.total;
      if (prep.calc.total !== sale.expectedTotal && !extra) {
        problem = { code: "price_difference", message: `O caixa cobrou ${formatMoney(sale.expectedTotal)}, mas pela regra atual do PDV a venda dá ${formatMoney(prep.calc.total)}.` };
      } else {
        saleDoc = await finalizeSale(ctx, input);
      }
    } catch (e) {
      if (!(e instanceof BusinessError)) throw e;
      problem = { code: e.code ?? "sale_error", message: e.message };
    }
  }
  if (!saleDoc) {
    saleDoc = await existingSale(ctx, sale);
    if (saleDoc) problem = null;
  }
  const at = nowIso();
  const base = {
    companyId: ctx.companyId, branchId: ctx.branchId, createdBy: ctx.user.id, terminalId: sale.terminalId, packageId: pkg?.id ?? (sale.packageId || null), sessionId: pkg?.sessionId ?? null,
    idemKey: sale.idemKey, occurredAt: sale.occurredAt, operatorId: ctx.user.id, expectedTotal: sale.expectedTotal, serverTotal,
  };
  const data: Record<string, unknown> = saleDoc
    ? { ...base, status: "synced", saleId: saleDoc.id, saleNumber: saleDoc.number ?? null, problem: null, message: null, payload: { ...sale, cpfOnInvoice: null }, syncedAt: at }
    : { ...base, status: "pending", saleId: null, saleNumber: null, problem: problem!.code, message: problem!.message.slice(0, 500), payload: sale };
  let doc: Doc;
  const current = await ctx.store.get("pdv_offline_sales", id);
  if (current) {
    // nova tentativa de uma pendência (resolução do gerente)
    const patch: Record<string, unknown> = { ...data, branchId: current.branchId ?? data.branchId, operatorId: current.operatorId, createdBy: current.createdBy, attempts: (current.attempts ?? 1) + 1 };
    if (resolution) Object.assign(patch, { resolvedBy: resolution.by.user.id, resolvedAt: at, resolution: resolution.action, reason: resolution.reason });
    doc = await ctx.store.update("pdv_offline_sales", id, patch);
  } else {
    try {
      doc = await ctx.store.create("pdv_offline_sales", { ...data, attempts: 1 }, id);
    } catch (e) {
      if (!isConflict(e)) throw e;
      return toResult((await ctx.store.get("pdv_offline_sales", id))!);
    }
  }
  if (saleDoc) {
    await audit(resolution?.by ?? ctx, {
      module: "pdv", action: resolution ? "pdv_offline.resolve" : "pdv_offline.sync", entityType: "sale", entityId: saleDoc.id,
      summary: `Venda nº ${saleDoc.number} feita sem internet e sincronizada — ${formatMoney(saleDoc.total ?? serverTotal ?? 0)}${resolution ? ` (${resolution.action === "accept_charged" ? "valor cobrado aceito pelo gerente" : resolution.action === "conclude_nfce" ? "filial com NFC-e: concluída por decisão do gerente" : "nova tentativa do gerente"})` : ""}`,
      after: { idemKey: sale.idemKey, occurredAt: sale.occurredAt, expectedTotal: sale.expectedTotal, serverTotal, reason: resolution?.reason ?? null },
    });
  } else {
    await audit(resolution?.by ?? ctx, {
      module: "pdv", action: "pdv_offline.pending", entityType: "pdv_offline_sale", entityId: doc.id,
      summary: `Venda feita sem internet ficou pendente: ${problem!.message}`.slice(0, 480),
      after: { idemKey: sale.idemKey, occurredAt: sale.occurredAt, expectedTotal: sale.expectedTotal, serverTotal, problem: problem!.code },
    });
  }
  return toResult(doc);
}

/** Lote de sincronização vindo do aparelho (em ordem; cada venda independente). */
export async function syncOfflineBatch(ctx: Ctx, sales: unknown[]): Promise<Array<SyncResult | { idemKey: string; status: "error"; message: string }>> {
  assert(Array.isArray(sales) && sales.length <= MAX_SYNC_BATCH, `Envie no máximo ${MAX_SYNC_BATCH} vendas por vez.`);
  const out: Array<SyncResult | { idemKey: string; status: "error"; message: string }> = [];
  for (const s of sales) {
    try {
      out.push(await syncOfflineSale(ctx, s));
    } catch (e) {
      if (!(e instanceof BusinessError)) throw e;
      out.push({ idemKey: String((s as any)?.idemKey ?? "").slice(0, 80), status: "error", message: e.message });
    }
  }
  return out;
}

// ───────────────────────────── Pendências (gerente)

export async function listOfflineSales(ctx: Ctx, opts: { status?: "pending" | "synced" | "discarded" | null; limit?: number } = {}) {
  requireAction(ctx, "pdv.offline_manage");
  const filters: any[] = [["eq", "companyId", ctx.companyId]];
  if (ctx.branchId) filters.push(["eq", "branchId", ctx.branchId]);
  if (opts.status) filters.push(["eq", "status", opts.status]);
  const rows = await listAll(ctx.store, "pdv_offline_sales", { filters }, opts.limit ?? 500);
  return rows.sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)));
}

/**
 * Resolve uma pendência: `retry` (conclui de novo pela regra atual — ex.: depois de abrir o caixa ou acertar o estoque),
 * `accept_charged` (conclui com o valor que o caixa cobrou: a diferença entra como desconto ou acréscimo no total, com a
 * autorização do gerente) ou `discard` (não registra a venda; motivo obrigatório — o dinheiro recebido é tratado à parte).
 */
export async function resolveOfflineSale(ctx: Ctx, id: string, input: { action: "retry" | "accept_charged" | "discard" | "conclude_nfce"; reason?: string | null }): Promise<SyncResult> {
  requireAction(ctx, "pdv.offline_manage");
  requirePerm(ctx, "pdv", "create");
  // a ação vem do navegador: só as da lista valem (valor desconhecido não pode cair numa conclusão sem conferência)
  assert((RESOLVE_ACTIONS as readonly string[]).includes(input.action), "Ação inválida para a pendência.");
  const rec = await ctx.store.getOrThrow("pdv_offline_sales", id);
  assert(rec.companyId === ctx.companyId, "Registro de outra empresa.");
  // sempre na filial da pendência (no consolidado a venda não conclui e a pendência não pode mudar de filial)
  assert(ctx.branchId && (!rec.branchId || rec.branchId === ctx.branchId), "Pendência de outra filial: escolha a filial dela no topo da tela.");
  if (rec.status !== "pending") return toResult(rec);
  const reason = (input.reason ?? "").trim().slice(0, 300) || null;
  const sale = rec.payload as OfflineSale;
  const pkgDoc = rec.packageId ? await ctx.store.get("pdv_offline_packages", rec.packageId) : null;
  // a venda pode já ter sido concluída por outro envio simultâneo: nesse caso só marca como sincronizada
  if (await existingSale(ctx, sale)) return conclude(ctx, id, sale, pkgDoc, null, null);
  if (input.action === "discard") {
    assert(reason, "Informe o motivo do descarte.");
    const doc = await ctx.store.update("pdv_offline_sales", id, { status: "discarded", payload: { ...sale, cpfOnInvoice: null }, resolvedBy: ctx.user.id, resolvedAt: nowIso(), resolution: "discard", reason });
    await audit(ctx, { module: "pdv", action: "pdv_offline.discard", entityType: "pdv_offline_sale", entityId: id, summary: `Venda feita sem internet descartada (${formatMoney(sale.expectedTotal)}): ${reason}`, before: { status: "pending", problem: rec.problem }, after: { status: "discarded", reason } });
    return toResult(doc);
  }
  const pkg = rec.packageId ? await ctx.store.get("pdv_offline_packages", rec.packageId) : null;
  // filial com NFC-e: a decisão do gerente fica gravada na pendência (quem, quando e por quê) e vale para as próximas tentativas
  let nfceAck = Boolean(rec.nfceAckAt);
  if (input.action === "conclude_nfce") {
    assert(reason, "Informe o motivo para concluir a venda feita sem internet nesta filial com NFC-e.");
    assert(nfceAck || rec.problem === NFCE_BRANCH, "Esta pendência não é de filial com NFC-e: use “Tentar de novo”, “Aceitar valor cobrado” ou “Descartar”.");
    if (!nfceAck) {
      await ctx.store.update("pdv_offline_sales", id, { nfceAckBy: ctx.user.id, nfceAckAt: nowIso() });
      await audit(ctx, { module: "pdv", action: "pdv_offline.nfce_ack", entityType: "pdv_offline_sale", entityId: id, summary: `Gerente decidiu concluir venda feita sem internet em filial com NFC-e (${formatMoney(sale.expectedTotal)}): ${reason}`, after: { idemKey: sale.idemKey, occurredAt: sale.occurredAt, reason } });
      nfceAck = true;
    }
    return conclude(ctx, id, sale, pkg, await precheck(ctx, sale, pkg, { nfceAck }), null, { by: ctx, action: input.action, reason });
  }
  let extra: Partial<FinalizeSaleInput> | null = null;
  if (input.action === "accept_charged") {
    assert(reason, "Informe o motivo para aceitar o valor cobrado.");
    const prep = await prepareSale(ctx, saleInput(sale));
    const diff = sale.expectedTotal - prep.calc.total;
    extra = diff < 0 ? { globalDiscount: -diff } : diff > 0 ? { surcharge: diff } : {};
    extra.notes = `${saleInput(sale).notes} Valor cobrado sem internet aceito por ${ctx.user.name}: ${reason}`;
  }
  // a janela de 24 h e o meio de pagamento continuam valendo também na nova tentativa
  const problem = input.action === "retry" ? await precheck(ctx, sale, pkg, { nfceAck }) : null;
  if (input.action === "accept_charged") {
    const p = await precheck(ctx, sale, pkg, { nfceAck });
    if (p && OFFLINE_HARD_BLOCKS.has(p.code)) return conclude(ctx, id, sale, pkg, p, null, { by: ctx, action: input.action, reason });
  }
  return conclude(ctx, id, sale, pkg, problem, extra, { by: ctx, action: input.action, reason });
}

/** Resumo para o PDV e o painel: pendências da filial. */
export async function offlinePendingCount(store: Ctx["store"], companyId: string, branchId: string): Promise<number> {
  return (await listAll(store, "pdv_offline_sales", { filters: [["eq", "companyId", companyId], ["eq", "branchId", branchId], ["eq", "status", "pending"]] }, 1000)).length;
}
