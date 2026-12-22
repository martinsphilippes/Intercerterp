import { GOODS_LEFT_DISCARD_TEXT, GOODS_LEFT_TEXT, heldWithoutNote, offlineKey, offlineQrOn } from "./nfce-rules";
import { detId, isConflict, listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { nowIso, today, toLocalDate } from "@/lib/dates";
import { pct, roundDiv, QTY, allocate, formatMoney } from "@/lib/money";
import { BusinessError, assert } from "@/lib/core/errors";
import { requireAction, requireBranch, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { enqueue, registerJob } from "@/lib/core/jobs";
import { notify, resolveOccurrence } from "@/lib/core/notify";
import { saveFile, readFile } from "@/lib/core/files";
import { nextNumber } from "@/lib/core/numbering";
import { featureDefault, getSetting, isFeatureOn } from "@/lib/core/settings";
import { isValidCnpj, isValidCpf, onlyDigits } from "@/lib/core/text";
import { fiscalProviderFrom, TPAG, type FiscalModel, type FiscalProvider, type ProviderResult } from "./providers";
import { cscRefProblem, fiscalTokenRefProblem, logIntegration } from "../integrations";
import type { SupplierReturnPlan } from "../supplier-returns";
import { computeItemReform, ibsCbsKind, isReformActive, fiscalDate, reformActiveForDoc, reformParamsFor, reformPayloadItem, reformPayloadTotals, reformXmlItem, reformXmlTotals, type ItemReform, type ReformParams, withDatedRate } from "./reform";
import { reformRateFor, RATES_START, type DatedRate } from "./reform-rates";
import { fillNfseCodes, applyNfseReform, nfseReformActive, nfseReformCodes, nfseReformIssues, nfseReformMunicipal, nfseReformNacional, pisCofinsEnded, withoutPisCofins, type NfseReformCodes } from "./nfse-reform";
import { isValidGtin, ST_CODES } from "../products";
import { completePayloadItem, completePayloadTotals, completeTotals, completeXmlItem, completeXmlTotals, computeItemComplete, loadCompleteSettings, natureFor, natureGroupFor, NATURES_FEATURE, simplesCreditMessage, type ItemComplete, type OperationNature } from "./tax-complete";
import { computeItemIpi, ipiInIcmsBase, isValidIpiCst, IPI_TAXED_CST, type ItemIpi } from "./ipi";

/**
 * Documentos fiscais (Telas 30–35).
 * Estados: draft → queued → processing → authorized | rejected | denied | error ; authorized → cancelled.
 * "pending" = aguardando cadastro/configuração (não transmitido). Nenhum estado é presumido:
 * só "authorized" com retorno do provedor; documentos de simulação ficam marcados (isSimulated).
 * A referência (`ref`) é única e estável: retransmissões, consultas e cancelamentos usam sempre a mesma.
 */

export const DOC_STATUS_LABEL: Record<string, string> = {
  draft: "Rascunho",
  pending: "Pendente de cadastro/configuração",
  queued: "Na fila de envio",
  processing: "Processando",
  authorized: "Autorizado",
  rejected: "Rejeitado",
  denied: "Denegado",
  cancelled: "Cancelado",
  error: "Erro de comunicação",
  unused: "Inutilizado",
  discarded: "Descartado (não transmitido)",
};

export const MODEL_LABEL: Record<string, string> = { nfe: "NF-e", nfce: "NFC-e", nfse: "NFS-e" };

export const PURPOSE_LABEL: Record<string, string> = { normal: "Normal", complementar: "Complementar", ajuste: "Ajuste", devolucao: "Devolução" };
export const PRESENCE_LABEL: Record<string, string> = {
  "0": "0 — Não se aplica",
  "1": "1 — Operação presencial",
  "2": "2 — Internet",
  "3": "3 — Teleatendimento",
  "4": "4 — Entrega em domicílio (NFC-e)",
  "5": "5 — Presencial fora do estabelecimento",
  "9": "9 — Outros (não presencial)",
};
export const FREIGHT_MODE_LABEL: Record<string, string> = {
  "0": "0 — Por conta do emitente (CIF)",
  "1": "1 — Por conta do destinatário (FOB)",
  "2": "2 — Por conta de terceiros",
  "3": "3 — Próprio, por conta do remetente",
  "4": "4 — Próprio, por conta do destinatário",
  "9": "9 — Sem frete",
};
export const ORIGIN_LABEL: Record<string, string> = {
  sale: "Venda",
  transfer: "Transferência",
  purchase_order: "Pedido de compra (devolução a fornecedor)",
  receipt: "Recebimento (devolução a fornecedor)",
  sales_document: "Pedido de venda",
  online_order: "Pedido on-line (loja virtual)",
  return: "Devolução de venda",
  manual: "Operação avulsa",
  service: "Serviço",
  disable: "Inutilização",
};

/** Registro de inutilização: não é documento transmissível nem descartável — repete-se o pedido de inutilização. */
const DISABLE_RECORD_MSG = "Registro de inutilização de numeração: não pode ser descartado, consultado nem retransmitido como documento. Repita o pedido em NF-e/NFC-e → Inutilizar numeração (mesma faixa) para obter o resultado.";

/** Estados em que o documento ainda pode ser corrigido e retransmitido com a mesma referência. */
export const RETRANSMITTABLE = ["rejected", "error", "pending", "draft", "queued"];
/** Estados finais (não mudam mais pelo provedor, exceto cancelamento de autorizado). */
export const FINAL = ["authorized", "cancelled", "unused", "discarded", "denied"];
/** Estados em que o documento não está mais ativo para a operação de origem (permite nova emissão). */
export const INACTIVE = ["cancelled", "denied", "unused", "discarded"];
/** Origens que são operações (uma operação → um documento fiscal ativo). */
export const OPERATION_ORIGINS = ["sale", "transfer", "return", "purchase_order"];

/**
 * Ações que alteram um documento fiscal exigem a empresa e a FILIAL do documento como contexto ativo
 * (o consolidado é somente consulta). Tarefas em segundo plano usam o contexto da filial do documento.
 */
export function assertDocScope(ctx: Ctx, doc: Doc) {
  assert(doc.companyId === ctx.companyId, "Documento de outra empresa.");
  const branchId = requireBranch(ctx);
  assert(doc.branchId === branchId, "Documento de outra filial: selecione a filial do documento no topo da tela para agir sobre ele.", "branch_mismatch");
}

const fiscalScope = (companyId: string, branchId: string | null) => `${companyId}|${branchId ?? "*"}`;

export async function getFiscalConfig(store: Store, companyId: string, branchId: string | null): Promise<Doc | null> {
  if (branchId) {
    const b = await store.get("fiscal_configs", detId("fiscalcfg", fiscalScope(companyId, branchId)));
    if (b) return b;
  }
  return store.get("fiscal_configs", detId("fiscalcfg", fiscalScope(companyId, null)));
}

/** Mensagem acionável quando o provedor não pode ser iniciado por falta de credencial. */
export function credentialMessage(cfg: Doc | null) {
  if (!cfg) return "Configuração fiscal não cadastrada.";
  // caminho SEFAZ direto (aditivo): a credencial é o certificado A1 da própria empresa
  if (cfg.provider === "sefaz" || cfg.provider === "nfse_nacional") return "Certificado A1 não carregado: envie o .pfx em Fiscal → Configurações → Certificado e grave a senha cifrada.";
  if (cfg.tokenRef === "") return "Vínculo de credencial removido: vincule a variável do token na Central de integrações.";
  // nome gravado antes da validação (ex.: segredo do sistema): tratado como não configurado — a variável nunca é lida
  const refProblem = cfg.provider === "focusnfe" ? fiscalTokenRefProblem(cfg.tokenRef || "FOCUSNFE_TOKEN") : null;
  if (refProblem) return `${refProblem} Vincule novamente o token na Central de integrações.`;
  return `Credencial do provedor ausente: defina a variável de ambiente ${cfg.tokenRef || "FOCUSNFE_TOKEN"} no servidor.`;
}

/** Situação MEDIDA da conexão: sem teste registrado é sempre "configurada sem teste" (nunca presumida). */
export function measuredStatus(cfg: Doc | null): string {
  if (!cfg) return "not_configured";
  if (!cfg.lastTestAt) return "configured_untested";
  return cfg.connectionStatus ?? "configured_untested";
}

export function providerFor(store: Store, cfg: Doc | null) {
  return fiscalProviderFrom(cfg, store);
}

export async function saveFiscalConfig(ctx: Ctx, branchId: string | null, data: Record<string, any>) {
  requireAction(ctx, "fiscal.configure");
  // multiempresa: filial de outra empresa (ou inexistente) não vira configuração órfã nesta
  if (branchId) {
    const b = await ctx.store.get("branches", branchId);
    assert(b && b.companyId === ctx.companyId, "Filial não encontrada nesta empresa.");
  }
  // nomes de variáveis de credencial: só variáveis do provedor (o valor do token é enviado à Focus NFe), nunca do sistema
  if ("tokenRef" in data && data.tokenRef !== "" && data.tokenRef != null) {
    const p = fiscalTokenRefProblem(data.tokenRef);
    assert(!p, p ?? "", "secret_ref");
  }
  // etapa 11: variável da chave de produção da Focus (opcional) — mesma regra de nome da variável de sempre
  if ("tokenRefProducao" in data && data.tokenRefProducao) {
    const p = fiscalTokenRefProblem(data.tokenRefProducao);
    assert(!p, p ?? "", "secret_ref");
  }
  if ("cscTokenRef" in data && data.cscTokenRef) {
    const p = cscRefProblem(data.cscTokenRef);
    assert(!p, p ?? "", "secret_ref");
  }
  // modo piloto (fase 7): só homologação enquanto durar
  if ("environment" in data) await (await import("../release/pilot")).assertNoProductionDuringPilot(ctx.store, ctx.companyId, data.environment);
  const sk = fiscalScope(ctx.companyId, branchId);
  const id = detId("fiscalcfg", sk);
  const before = await ctx.store.get("fiscal_configs", id);
  // configuração que valia para esta filial (a própria ou a herdada da empresa), para saber se havia fila retida
  const effective = before ?? (await getFiscalConfig(ctx.store, ctx.companyId, branchId));
  const patch: Record<string, any> = { ...data, companyId: ctx.companyId, branchId, scopeKey: sk };
  const connChanged =
    !before ||
    ["provider", "environment", "tokenRef", "simulateOutage"].some((k) => k in data && before[k] !== data[k]) ||
    ("tokenRefProducao" in data && (before.tokenRefProducao ?? null) !== (data.tokenRefProducao ?? null)) ||
    // etapa 9, item 2.4: trocar a versão do QR Code da NFC-e pede teste novo (o teste confere o CSC da versão 2)
    ("nfceQrV2" in data && Boolean(before.nfceQrV2) !== Boolean(data.nfceQrV2));
  if (connChanged) {
    patch.connectionStatus = "configured_untested";
    patch.lastTestResult = "Configuração alterada — execute o teste de conexão.";
  }
  if ("contingency" in data) patch.contingencySince = data.contingency ? (before?.contingency ? before.contingencySince : nowIso()) : null;
  let doc: Doc;
  if (before) doc = await ctx.store.update("fiscal_configs", id, patch);
  else {
    // configuração própria da filial nasce herdando a da empresa (nunca incompleta)
    const parent = branchId ? await ctx.store.get("fiscal_configs", detId("fiscalcfg", fiscalScope(ctx.companyId, null))) : null;
    const inherited: Record<string, any> = {};
    if (parent) for (const [k, v] of Object.entries(parent)) if (!["id", "createdAt", "updatedAt", "branchId", "scopeKey", "createdBy", "certificate", "lastTestAt", "lastTestResult", "connectionStatus"].includes(k)) inherited[k] = v;
    try {
      doc = await ctx.store.create("fiscal_configs", { ...inherited, ...patch, createdBy: ctx.user.id }, id);
    } catch (e) {
      if (!isConflict(e)) throw e;
      doc = await ctx.store.update("fiscal_configs", id, patch);
    }
  }
  // modo piloto ligado ao mesmo tempo (conferido de novo depois de gravar): a produção não fica
  if (data.environment === "producao") {
    const pilot = await import("../release/pilot");
    if (await pilot.pilotActive(ctx.store, ctx.companyId)) {
      await ctx.store.update("fiscal_configs", id, { environment: "homologacao" });
      await pilot.assertNoProductionDuringPilot(ctx.store, ctx.companyId, "producao");
    }
  }
  await audit(ctx, { module: "fiscal", action: "config.save", entityType: "fiscal_config", entityId: id, summary: `Configuração fiscal ${branchId ? "da filial" : "da empresa"} atualizada`, before, after: doc, branchId });
  // saída da contingência (ou troca da fila manual pela contingência com QR Code): a fila retida é transmitida
  if (effective?.contingency && (data.contingency === false || (offlineQrOn(doc) && !offlineQrOn(effective)))) await releaseContingencyQueue(ctx, branchId, offlineQrOn(doc));
  // filial que passa a emitir NFC-e: o caixa preparado para vender sem internet deixa de valer
  if ("nfceEnabled" in data || "provider" in data) await (await import("../pdv-offline")).revokeOfflinePackagesForNfce(ctx, branchId);
  return doc;
}

export async function testFiscalConnection(ctx: Ctx, branchId: string | null) {
  const cfg = await getFiscalConfig(ctx.store, ctx.companyId, branchId);
  assert(cfg, "Configuração fiscal não cadastrada.");
  const provider = providerFor(ctx.store, cfg);
  let result: { ok: boolean; message: string };
  const t0 = Date.now();
  if (!provider) result = { ok: false, message: credentialMessage(cfg) };
  else {
    try {
      const branch = branchId ? await ctx.store.get("branches", branchId) : null;
      const company = await ctx.store.get("companies", ctx.companyId);
      result = await provider.test(onlyDigits(branch?.cnpj ?? company?.cnpj));
    } catch (e: any) {
      result = { ok: false, message: `Falha de conexão: ${e.message}` };
    }
  }
  const status = result.ok ? (provider?.simulated ? "simulated" : "operational") : provider ? "error" : "not_configured";
  await ctx.store.update("fiscal_configs", cfg.id, { lastTestAt: nowIso(), lastTestResult: result.message.slice(0, 500), connectionStatus: status });
  await logIntegration(ctx.store, { companyId: ctx.companyId, branchId, kind: "fiscal_nfe", action: "test", status: result.ok ? "success" : "failure", message: result.message, durationMs: Date.now() - t0 });
  await audit(ctx, { module: "fiscal", action: "config.test", entityType: "fiscal_config", entityId: cfg.id, summary: `Teste de conexão fiscal: ${result.ok ? "aceito" : "falhou"} — ${result.message}`.slice(0, 480), result: result.ok ? "success" : "failure", branchId });
  return { ...result, status };
}

// ───────────────────────────── Numeração

export function numberKey(companyId: string, branchId: string | null, model: string, series: string) {
  return `fiscalnum:${companyId}:${branchId ?? "*"}:${model}:${series}`;
}

/** Atribui número (NF-e/NFC-e) ou RPS (NFS-e) na primeira transmissão; retransmissões mantêm o mesmo número. */
async function ensureNumber(ctx: Ctx, doc: Doc, cfg: Doc | null): Promise<Doc> {
  if (doc.model === "nfse") {
    if (doc.rpsNumber) return doc;
    const rps = await nextNumber(ctx.store, `rps:${doc.branchId}`);
    return ctx.store.update("fiscal_documents", doc.id, { rpsNumber: rps, rpsSeries: doc.rpsSeries ?? String(cfg?.nfseSeries ?? "1") });
  }
  if (doc.number) return doc;
  const series = String(doc.series ?? (doc.model === "nfce" ? (cfg?.nfceSeries ?? 1) : (cfg?.nfeSeries ?? 1)));
  const n = await nextNumber(ctx.store, numberKey(doc.companyId, doc.branchId, doc.model, series));
  return ctx.store.update("fiscal_documents", doc.id, { number: n, series });
}

// ───────────────────────────── Tributação

export interface TaxInfo {
  cfop: string;
  cstCsosn: string;
  icmsRateBps: number;
  /** percentual de redução da base do ICMS (CST 20) cadastrado no grupo tributário */
  icmsBaseReductionBps: number;
  pisCst: string;
  pisRateBps: number;
  cofinsCst: string;
  cofinsRateBps: number;
  groupId: string | null;
  groupName: string | null;
  groupIssue: string | null;
  /** carga tributária aproximada (Lei 12.741/2012) — percentual parametrizado no grupo ou na configuração */
  approxTaxBps: number;
  /** reforma tributária (FIS-19): CST/cClassTrib e alíquotas do IBS/CBS/IS — usados só com a adesão vigente */
  reform: ReformParams | null;
  /** grupo tributário resolvido (tributação completa — MVA, ST, alíquotas por UF) */
  group?: Doc | null;
  /** IPI do grupo tributário (02.07): CST, alíquota e enquadramento legal */
  ipiCst?: string | null;
  ipiRateBps?: number | null;
  ipiEnq?: string | null;
}

export type OperationKind = "sale" | "sale_return" | "supplier_return" | "transfer" | "purchase" | "other";

/** CFOP padrão por natureza da operação (sobreponível por item). Regra assumida — validar com a contabilidade. */
export function defaultCfop(kind: OperationKind, interstate: boolean, g: Doc | null): string {
  const st = String(g?.cfopInternal ?? "").startsWith("54") || ["500", "60", "10", "30", "70"].includes(String(g?.cstCsosn ?? ""));
  const p = interstate ? "6" : "5";
  const e = interstate ? "2" : "1";
  switch (kind) {
    case "sale":
      return (interstate ? g?.cfopInterstate : g?.cfopInternal) || `${p}102`;
    case "sale_return":
      return interstate ? (g?.cfopReturn ? "2" + String(g.cfopReturn).slice(1) : `${e}202`) : g?.cfopReturn || `${e}202`;
    case "supplier_return":
      return st ? `${p}411` : `${p}202`;
    case "transfer":
      return st ? `${p}409` : `${p}152`;
    case "purchase":
      return st ? `${e}403` : `${e}102`;
    default:
      return (interstate ? g?.cfopInterstate : g?.cfopInternal) || "";
  }
}

function groupValidity(g: Doc | null, ref = today()): string | null {
  if (!g) return null;
  if (g.active === false) return `Grupo tributário "${g.name}" inativo.`;
  if (g.validFrom && g.validFrom > ref) return `Grupo tributário "${g.name}" vigente somente a partir de ${g.validFrom.split("-").reverse().join("/")}.`;
  if (g.validTo && g.validTo < ref) return `Grupo tributário "${g.name}" com vigência encerrada em ${g.validTo.split("-").reverse().join("/")}.`;
  return null;
}

/**
 * Natureza de operação (FIS-11/07 — só com `feature.naturezasOperacao` e a natureza escolhida): o grupo dedicado à
 * natureza (`tax_groups.operationKey`) vale para todos os itens sem grupo manual; sem grupo dedicado, o grupo do produto
 * continua valendo, com o CFOP e o CST/CSOSN padrão da natureza quando cadastrados. Prioridade: item (manual) → grupo da
 * natureza → natureza (CFOP/CST) → produto → grupo do produto/padrão.
 */
interface NatureResolution {
  nature: OperationNature;
  group: Doc | null;
}

async function taxFor(store: Store, product: Doc, company: Doc, cfg: Doc | null, opts: { interstate: boolean; kind: OperationKind; taxGroupId?: string | null; nature?: NatureResolution | null; date: string }): Promise<TaxInfo> {
  const nat = opts.nature ?? null;
  const natGroup = !opts.taxGroupId && nat?.group ? nat.group : null;
  const groupId = opts.taxGroupId || natGroup?.id || product.taxGroupId || cfg?.defaultTaxGroupId || null;
  const g = natGroup ?? (groupId ? await store.get("tax_groups", groupId) : null);
  const simples = ["simples", "mei"].includes(company.regime);
  const cfopFromProduct = opts.kind === "sale" && !natGroup ? product.cfop : null;
  // natureza sem grupo dedicado: CFOP/CST padrão da natureza (o grupo escolhido manualmente no item prevalece)
  const natDefaults = nat && !natGroup && !opts.taxGroupId;
  const natCfop = natDefaults ? (opts.interstate ? nat.nature.cfopInterstate : nat.nature.cfopInternal) : null;
  const natCst = natDefaults ? (simples ? nat.nature.cstSimples : nat.nature.cstNormal) : null;
  return {
    cfop: natCfop || cfopFromProduct || defaultCfop(opts.kind, opts.interstate, g),
    cstCsosn: natCst || (natGroup ? natGroup.cstCsosn : product.cstCsosn || g?.cstCsosn) || "",
    icmsRateBps: g?.icmsRateBps ?? 0,
    icmsBaseReductionBps: g?.icmsBaseReductionBps ?? 0,
    pisCst: g?.pisCst || (simples ? "49" : "01"),
    pisRateBps: g?.pisRateBps ?? 0,
    cofinsCst: g?.cofinsCst || (simples ? "49" : "01"),
    cofinsRateBps: g?.cofinsRateBps ?? 0,
    groupId: g?.id ?? null,
    groupName: g?.name ?? null,
    groupIssue: groupValidity(g),
    approxTaxBps: g?.approxTaxBps ?? cfg?.approxTaxBps ?? 0,
    reform: reformParamsFor(product, g, opts.date),
    group: g,
    ipiCst: g?.ipiCst ?? null,
    ipiRateBps: g?.ipiRateBps ?? null,
    ipiEnq: g?.ipiEnq ?? null,
  };
}

export interface DocItem {
  seq: number;
  skuId?: string | null;
  productId?: string | null;
  code: string;
  description: string;
  ncm: string;
  cest?: string | null;
  cfop: string;
  unit: string;
  qty: number;
  unitPrice: number;
  gross: number;
  discount: number;
  freight: number;
  insurance?: number;
  other: number;
  total: number;
  origin: string;
  cstCsosn: string;
  icmsRateBps: number;
  /** redução da base do ICMS aplicada (CST 20) */
  icmsBaseReductionBps?: number;
  icmsBase: number;
  icms: number;
  pisCst: string;
  pisBase?: number;
  pisRateBps?: number;
  pis: number;
  cofinsCst: string;
  cofinsBase?: number;
  cofinsRateBps?: number;
  cofins: number;
  taxGroupId?: string | null;
  taxGroupName?: string | null;
  taxGroupIssue?: string | null;
  /** valor aproximado dos tributos (Lei 12.741/2012) */
  approxTax?: number;
  /** valores sobrepostos manualmente no formulário (preservados ao atualizar do cadastro) */
  overrides?: { cfop?: string; cstCsosn?: string; taxGroupId?: string };
  /** pedido do cliente (FIS-05, origem documento comercial): número do pedido (xPed) e item do pedido (nItemPed) */
  xPed?: string | null;
  nItemPed?: number | null;
  /** rastreabilidade do lote (EST-02): nLote, qLote (milésimos), dFab e dVal (AAAA-MM-DD) */
  rastro?: FiscalRastro[] | null; /** combo em componentes (09.09): SKU do kit de origem */ kitOf?: string | null;
  /** reforma tributária (FIS-19): IBS/CBS/IS do item — presente SOMENTE com a adesão vigente e o grupo com CST do IBS/CBS */
  ibsCbs?: ItemReform | null;
  /**
   * tributação completa (Fase 7 — FIS-12/13/16): FCP, ICMS-ST, DIFAL, crédito do Simples e avisos — presente SOMENTE com
   * os recursos ligados e algo calculado
   */
  tc?: ItemComplete | null;
  /** IPI (02.07): presente SOMENTE em NF-e do regime normal com CST do IPI no grupo tributário */
  ipi?: ItemIpi | null;
}

export interface FiscalRastro {
  nLote: string;
  qLote: number;
  dFab: string | null;
  dVal: string | null;
}

export function computeTotals(items: DocItem[], extra: { freight?: number; insurance?: number; other?: number } = {}) {
  const products = items.reduce((a, i) => a + i.gross, 0);
  const discount = items.reduce((a, i) => a + i.discount, 0);
  // acessórios: o rateio nos itens prevalece; sem rateio, vale o total informado (mesma regra para os três)
  const freight = items.reduce((a, i) => a + (i.freight ?? 0), 0) || (extra.freight ?? 0);
  const insurance = items.reduce((a, i) => a + (i.insurance ?? 0), 0) || (extra.insurance ?? 0);
  const other = items.reduce((a, i) => a + (i.other ?? 0), 0) || (extra.other ?? 0);
  // tributação completa: ICMS-ST e FCP-ST somam no total da nota (vNF); DIFAL e crédito do Simples não
  const tc = completeTotals(items);
  // IPI (02.07): soma no total da nota (vNF); sem IPI, os totais ficam como antes
  const ipi = items.reduce((a, i) => a + (i.ipi?.value ?? 0), 0);
  const ipiBase = items.reduce((a, i) => a + (i.ipi?.base ?? 0), 0);
  return {
    products,
    discount,
    freight,
    insurance,
    other,
    icmsBase: items.reduce((a, i) => a + i.icmsBase, 0),
    icms: items.reduce((a, i) => a + i.icms, 0),
    pis: items.reduce((a, i) => a + i.pis, 0),
    cofins: items.reduce((a, i) => a + i.cofins, 0),
    approxTax: items.reduce((a, i) => a + (i.approxTax ?? 0), 0),
    total: products - discount + freight + insurance + other + (tc ? tc.icmsSt + tc.fcpSt : 0) + ipi,
    ...(ipi || items.some((i) => i.ipi) ? { ipi, ipiBase } : {}),
    ...(tc ? { icmsStBase: tc.icmsStBase, icmsSt: tc.icmsSt, fcp: tc.fcp, fcpSt: tc.fcpSt, fcpUfDest: tc.fcpUfDest, icmsUfDest: tc.icmsUfDest, icmsUfRemet: tc.icmsUfRemet, credSn: tc.credSn } : {}),
  };
}

export interface ItemLine {
  skuId: string;
  qty: number;
  unitPrice: number;
  discount: number;
  description?: string;
  cfopOverride?: string;
  cstOverride?: string;
  taxGroupId?: string | null;
  /** pedido do cliente (xPed/nItemPed) — somente quando a NF-e fatura um pedido de venda */
  xPed?: string | null;
  nItemPed?: number | null;
  /** lotes que saíram no item (produto com controle de lote) */
  rastro?: FiscalRastro[] | null; /** combo em componentes (09.09): SKU do kit de origem */ kitOf?: string | null;
}

/** Destinatário para a tributação completa (UF, indicador de IE e consumidor final). */
export interface BuildRecipient {
  uf?: string | null;
  ie?: string | null;
  ieIndicator?: string | null;
  finalConsumer?: boolean | null;
}

/**
 * PIS/COFINS deixam de existir para fatos a partir de 01/01/2027 (LC 214/2025, art. 542). Em nota de empresa que aderiu à
 * reforma, o item leva só o CST 08 (sem incidência), sem base nem valor — hipótese a validar com o contador (§88): a NT
 * 2025.002 dispensa os grupos em 2027, mas a Focus NFe ainda exige o CST.
 */
const ENDED_CST = "08";
const NO_PIS_COFINS = { pisCst: ENDED_CST, pisRateBps: 0, cofinsCst: ENDED_CST, cofinsRateBps: 0 };

/** O item só perde PIS/COFINS quando leva o IBS/CBS no lugar: sem a classificação, fica como na empresa sem adesão (com aviso). */
const replacesPisCofins = (r: { cst: string } | null | undefined) => Boolean(r && ibsCbsKind(r.cst) !== "unsupported");

/** Item pela regra da data do documento (2027 em diante): alíquotas da tabela e sem PIS/COFINS. */
function itemAtRate(i: DocItem, rate: DatedRate, simples: boolean, params: ReformParams | null): DocItem {
  // Simples em 2027: o grupo é outro (cAtivSN), que o ERP ainda não monta — sai sem o grupo, que não é exigido até a obrigação
  if (simples) {
    const { ibsCbs: _drop, ...rest } = i;
    return rest as DocItem;
  }
  const r = i.ibsCbs;
  const p = r ? { cst: r.cst, cClassTrib: r.cClassTrib, ibsRateBps: 0, cbsRateBps: 0, isRateBps: r.isRateBps ?? 0, redBps: r.redBps } : params;
  if (!p || !replacesPisCofins(p)) return i;
  return { ...i, ...NO_PIS_COFINS, pisBase: 0, pis: 0, cofinsBase: 0, cofins: 0, ibsCbs: computeItemReform({ total: i.total, icms: i.icms }, withDatedRate(p, rate)) };
}

/** Há uma cópia assinada desta nota guardada e não recusada: é ela que será reenviada, então os dados da nota não mudam. */
async function signedCopyKept(store: Store, doc: Doc): Promise<boolean> {
  const st = doc.model === "nfse" ? await store.get("fiscal_nfsen_state", detId("nfsenstate", doc.ref)) : await store.get("fiscal_sefaz_state", detId("sefazstate", doc.ref));
  return Boolean(st && st.status !== "rejected");
}

/** Nota montada em 2026 e emitida em 2027 (rascunho, fila): passa para a regra da data de emissão antes do envio. */
async function applyReformDate(ctx: Ctx, doc: Doc, company: Doc, active: boolean): Promise<Doc> {
  const old = (doc.items ?? []) as DocItem[];
  if (!active || doc.model === "nfse" || !old.length) return doc;
  const date = await fiscalDate(ctx.store, doc.branchId, doc.issuedAt);
  const rate = await reformRateFor(ctx.store, date);
  if (!rate) return doc;
  const simples = ["simples", "mei"].includes(company.regime);
  const items: DocItem[] = [];
  for (const i of old) {
    // montada antes do início da adesão: a classificação vem agora do produto e do grupo tributário
    const product = !simples && !i.ibsCbs && i.productId ? await ctx.store.get("products", i.productId) : null;
    const group = product && i.taxGroupId ? await ctx.store.get("tax_groups", i.taxGroupId) : null;
    items.push(itemAtRate(i, rate, simples, product ? reformParamsFor(product, group, date) : null));
  }
  const sig = (l: DocItem[]) => JSON.stringify(l.map((i) => [i.pisCst, i.pis, i.cofinsCst, i.cofins, i.ibsCbs ? [i.ibsCbs.base, i.ibsCbs.ibsUfRateBps, i.ibsCbs.ibsMunRateBps, i.ibsCbs.cbsRateBps] : null]));
  if (sig(items) === sig(old)) return doc;
  const updated = await ctx.store.update("fiscal_documents", doc.id, { items, ...(doc.totals ? { totals: { ...doc.totals, pis: items.reduce((a, i) => a + i.pis, 0), cofins: items.reduce((a, i) => a + i.cofins, 0) } } : {}) });
  await addEvent(ctx, doc.id, "reform_date", doc.status, "Tributos ajustados para a data de emissão da nota (regra de 2027: IBS/CBS por data, sem PIS/COFINS).");
  return updated;
}

/** Constrói itens fiscais a partir de linhas (venda, pedido ou formulário). Frete/seguro/outras despesas rateados (maior resto). */
export async function buildItems(
  ctx: Ctx,
  lines: ItemLine[],
  opts: {
    interstate?: boolean;
    freight?: number;
    insurance?: number;
    other?: number;
    branchId: string | null;
    kind?: OperationKind;
    /** Fase 7 (usados só com os recursos ligados): modelo, destinatário e natureza de operação */
    model?: "nfe" | "nfce";
    recipient?: BuildRecipient | null;
    operationKey?: string | null;
    /** tipo da nota (tpNF): o IPI (02.07) só sai em nota de saída; ausente = saída, salvo natureza de entrada */
    operationType?: "saida" | "entrada";
    /** data do documento (regras da reforma por data); ausente = hoje */
    date?: string;
  },
): Promise<DocItem[]> {
  lines = await (await import("../composition-plus")).expandComboLines(ctx, lines, opts.branchId); const company = await ctx.store.getOrThrow("companies", ctx.companyId);
  const cfg = await getFiscalConfig(ctx.store, ctx.companyId, opts.branchId);
  const simplesCo = ["simples", "mei"].includes(company.regime);
  // tributação completa (FIS-12/13/16) e naturezas (FIS-11/07): recursos desligados por padrão — sem eles, nada muda
  const tcs = await loadCompleteSettings(ctx.store, ctx.companyId, opts.branchId, simplesCo);
  let natureRes: NatureResolution | null = null;
  if (opts.operationKey && (await isFeatureOn(ctx.store, ctx.companyId, opts.branchId, NATURES_FEATURE, featureDefault(NATURES_FEATURE, false)))) {
    const nature = await natureFor(ctx.store, ctx.companyId, opts.branchId, opts.operationKey);
    if (nature) natureRes = { nature, group: await natureGroupFor(ctx.store, ctx.companyId, nature.key, simplesCo) };
  }
  const kind: OperationKind = natureRes?.nature.kind ?? opts.kind ?? "sale";
  let emitUf: string | null = null;
  if (tcs?.taxOn) {
    const br = opts.branchId ? await ctx.store.get("branches", opts.branchId) : null;
    emitUf = br?.uf ?? br?.address?.uf ?? company.address?.uf ?? null;
  }
  const rcp = opts.recipient ?? null;
  const nonContributor = Boolean(rcp && String(rcp.ieIndicator ?? (rcp.ie && rcp.ie !== "ISENTO" ? "1" : rcp.ie === "ISENTO" ? "2" : "9")) === "9");
  // reforma tributária: grupos IBS/CBS/IS calculados só com a adesão vigente (recurso + configuração + data)
  const date = opts.date ?? (await fiscalDate(ctx.store, opts.branchId));
  const reformOn = await isReformActive(ctx.store, ctx.companyId, opts.branchId, cfg, date);
  // documento de 2027 em diante com adesão: alíquotas por data e sem PIS/COFINS (§88); até 31/12/2026, null = nada muda
  const rate = reformOn ? await reformRateFor(ctx.store, date) : null;
  const grossList = lines.map((l) => roundDiv(l.unitPrice * l.qty, QTY));
  const weights = grossList.map((g, i) => Math.max(0, g - lines[i].discount));
  const freightAlloc = allocate(opts.freight ?? 0, weights);
  const insAlloc = allocate(opts.insurance ?? 0, weights);
  const otherAlloc = allocate(opts.other ?? 0, weights);
  const out: DocItem[] = [];
  for (const [idx, l] of lines.entries()) {
    const sku = await ctx.store.getOrThrow("skus", l.skuId);
    assert(sku.companyId === ctx.companyId, `Produto do item ${idx + 1} pertence a outra empresa.`);
    const product = await ctx.store.getOrThrow("products", sku.productId);
    const taxBase = await taxFor(ctx.store, product, company, cfg, { interstate: Boolean(opts.interstate), kind, taxGroupId: l.taxGroupId, nature: natureRes, date });
    const tax = rate && !simplesCo && replacesPisCofins(taxBase.reform) ? { ...taxBase, ...NO_PIS_COFINS } : taxBase;
    const gross = grossList[idx];
    assert(l.discount >= 0 && l.discount <= gross, `Desconto do item ${idx + 1} inválido.`);
    const net = gross - l.discount + freightAlloc[idx] + insAlloc[idx] + otherAlloc[idx];
    const cst = l.cstOverride || tax.cstCsosn;
    const normal = !["simples", "mei"].includes(company.regime) && ["00", "20"].includes(cst);
    // IPI (02.07): só NF-e do regime normal com CST do IPI no grupo; entra na base do ICMS para consumidor final/não contribuinte
    // devoluções e entradas ficam como antes (o IPI devolvido usa outro grupo da NF-e — fora deste ajuste)
    const outbound = (natureRes?.nature.operationType ?? opts.operationType ?? "saida") === "saida";
    const ipi = outbound && ["sale", "transfer", "other"].includes(kind) ? computeItemIpi({ model: opts.model ?? "nfe", simples: simplesCo, cst: tax.ipiCst, rateBps: tax.ipiRateBps, enq: tax.ipiEnq, net }) : null;
    if (ipi?.value && ipiInIcmsBase({ finalConsumer: Boolean(rcp?.finalConsumer), nonContributor })) ipi.inIcmsBase = true;
    const icmsNet = net + (ipi?.inIcmsBase ? ipi.value : 0);
    // CST 20: base reduzida pelo percentual do grupo tributário (pRedBC)
    let redBps = normal && cst === "20" ? tax.icmsBaseReductionBps : 0;
    let icmsBase = normal ? icmsNet - pct(icmsNet, redBps) : 0;
    let icmsRateBps = tax.icmsRateBps;
    let icms = normal ? pct(icmsBase, tax.icmsRateBps) : 0;
    let pisBase = net;
    let cofinsBase = net;
    let pis = tax.pisRateBps ? pct(net, tax.pisRateBps) : 0;
    let cofins = tax.cofinsRateBps ? pct(net, tax.cofinsRateBps) : 0;
    let tc: ItemComplete | null = null;
    if (tcs) {
      // tributação completa (recurso ligado): ICMS próprio 10/70, interestadual 4/7/12%, ST/MVA, FCP, DIFAL, PIS/COFINS sem ICMS, crédito do Simples
      const r = computeItemComplete(
        {
          net,
          cst,
          simples: simplesCo,
          model: opts.model ?? "nfe",
          saida: !["purchase", "sale_return"].includes(kind),
          interstate: Boolean(opts.interstate),
          emitUf,
          destUf: rcp?.uf ?? null,
          origin: product.origin ?? "0",
          nonContributor,
          finalConsumer: Boolean(rcp?.finalConsumer),
          group: tax.group ?? null,
          icmsRateBps: tax.icmsRateBps,
          icmsBaseReductionBps: tax.icmsBaseReductionBps,
          pisRateBps: tax.pisRateBps,
          cofinsRateBps: tax.cofinsRateBps,
          ...(ipi?.value ? { ipi: ipi.value } : {}),
        },
        tcs,
      );
      ({ icmsBase, icmsRateBps, icms, pisBase, pis, cofinsBase, cofins, tc } = r);
      redBps = r.icmsBaseReductionBps;
    }
    const overrides: DocItem["overrides"] = {};
    if (l.cfopOverride) overrides.cfop = l.cfopOverride;
    if (l.cstOverride) overrides.cstCsosn = l.cstOverride;
    if (l.taxGroupId) overrides.taxGroupId = l.taxGroupId;
    out.push({
      seq: idx + 1,
      skuId: sku.id,
      productId: product.id,
      code: sku.sku,
      description: (l.description || sku.name || product.name).slice(0, 120),
      ncm: onlyDigits(product.ncm),
      cest: product.cest ?? null,
      cfop: l.cfopOverride || tax.cfop,
      unit: sku.unitCode ?? product.unitCode ?? "UN",
      qty: l.qty,
      unitPrice: l.unitPrice,
      gross,
      discount: l.discount,
      freight: freightAlloc[idx],
      insurance: insAlloc[idx],
      other: otherAlloc[idx],
      total: net,
      origin: product.origin ?? "0",
      cstCsosn: cst,
      icmsRateBps,
      icmsBaseReductionBps: redBps,
      icmsBase,
      icms,
      pisCst: tax.pisCst,
      pisBase: tax.pisCst === ENDED_CST && rate ? 0 : pisBase,
      pisRateBps: tax.pisRateBps,
      pis,
      cofinsCst: tax.cofinsCst,
      cofinsBase: tax.cofinsCst === ENDED_CST && rate ? 0 : cofinsBase,
      cofinsRateBps: tax.cofinsRateBps,
      cofins,
      taxGroupId: tax.groupId,
      taxGroupName: tax.groupName,
      taxGroupIssue: tax.groupIssue,
      approxTax: tax.approxTaxBps ? pct(net, tax.approxTaxBps) : 0,
      overrides,
      ...(l.xPed ? { xPed: String(l.xPed).slice(0, 15), nItemPed: l.nItemPed ?? null } : {}),
      ...(l.rastro?.length ? { rastro: l.rastro.slice(0, 500) } : {}), ...(l.kitOf ? { kitOf: l.kitOf } : {}),
      // IBS/CBS/IS (função separada, depois de ICMS/PIS/COFINS — que não mudam): só com a adesão vigente
      ...(reformOn && tax.reform && !(rate && simplesCo) ? { ibsCbs: computeItemReform({ total: net, icms, pis, cofins }, withDatedRate(tax.reform, rate)) } : {}),
      ...(tc ? { tc } : {}),
      ...(ipi ? { ipi } : {}),
    });
  }
  return out;
}

/** Pendências de cadastro que impedem a transmissão (verificadas antes de enviar). */
export function validateDocument(doc: Doc, company: Doc, branch: Doc | null): string[] {
  const issues: string[] = [];
  const emit = onlyDigits(branch?.cnpj ?? company.cnpj);
  if (!emit) issues.push("CNPJ do emitente não cadastrado (Fiscal → Configurações → Emitente).");
  else if (!isValidCnpj(emit)) issues.push("CNPJ do emitente inválido.");
  if (doc.model !== "nfse") {
    if (!branch?.ie && !company.ie) issues.push("Inscrição estadual do emitente não cadastrada.");
    if (!(doc.items ?? []).length) issues.push("Documento sem itens.");
    for (const it of doc.items ?? []) {
      if (!/^\d{8}$/.test(it.ncm ?? "")) issues.push(`Item ${it.seq} (${it.code}): NCM ausente ou inválido — corrija no cadastro do produto.`);
      if (!/^\d{4}$/.test(it.cfop ?? "")) issues.push(`Item ${it.seq} (${it.code}): CFOP ausente.`);
      else if (doc.operationType === "entrada" ? !/^[123]/.test(it.cfop) : !/^[567]/.test(it.cfop)) issues.push(`Item ${it.seq} (${it.code}): CFOP ${it.cfop} incompatível com operação de ${doc.operationType ?? "saída"}.`);
      if (!it.cstCsosn) issues.push(`Item ${it.seq} (${it.code}): CST/CSOSN ausente (grupo tributário).`);
      else if (it.cstCsosn === "20" && it.icmsBase > 0 && !((it.icmsBaseReductionBps ?? 0) > 0))
        issues.push(`Item ${it.seq} (${it.code}): CST 20 exige o percentual de redução da base do ICMS no grupo tributário — cadastre-o e use “Atualizar do cadastro”.`);
      for (const [label, cst, rate, value] of [["PIS", it.pisCst, it.pisRateBps, it.pis], ["COFINS", it.cofinsCst, it.cofinsRateBps, it.cofins]] as const) {
        if (cst === "03") issues.push(`Item ${it.seq} (${it.code}): ${label} CST 03 (por quantidade) não é suportado — use CST 01/02 com alíquota no grupo tributário.`);
        else if (["01", "02"].includes(cst) && !((rate ?? 0) > 0) && !((value ?? 0) > 0))
          issues.push(`Item ${it.seq} (${it.code}): ${label} CST ${cst} exige alíquota no grupo tributário.`);
      }
      if (it.taxGroupIssue) issues.push(`Item ${it.seq} (${it.code}): ${it.taxGroupIssue}`);
      if (it.qty <= 0) issues.push(`Item ${it.seq} (${it.code}): quantidade inválida.`);
    }
    if (doc.model === "nfe") {
      const r = doc.recipient ?? {};
      const rd = onlyDigits(r.doc);
      if (!rd) issues.push("Destinatário sem CPF/CNPJ.");
      else if (rd.length === 11 ? !isValidCpf(rd) : rd.length === 14 ? !isValidCnpj(rd) : true) issues.push("CPF/CNPJ do destinatário inválido.");
      if (!r.name) issues.push("Nome/razão social do destinatário não informado.");
      if (!r.address?.uf || !r.address?.cityCode || !r.address?.street) issues.push("Endereço do destinatário incompleto (logradouro, município IBGE e UF são obrigatórios na NF-e).");
      if (doc.purpose === "devolucao" && !(doc.service?.referencedKeys ?? []).length) issues.push("NF-e de devolução sem chave de acesso referenciada.");
      const pays = (doc.payments ?? []) as Array<{ kind: string; amount: number }>;
      const paid = pays.filter((p) => p.kind !== "none").reduce((a, p) => a + p.amount, 0);
      const noPayment = pays.some((p) => p.kind === "none");
      if (!noPayment && paid !== (doc.totals?.total ?? 0)) issues.push(`Pagamentos (${formatMoney(paid)}) diferem do total da nota (${formatMoney(doc.totals?.total ?? 0)}).${doc.totals?.ipi ? ` O total inclui o IPI destacado (${formatMoney(doc.totals.ipi)}): informe os pagamentos com o IPI.` : ""}`);
      for (const it of (doc.items ?? []) as DocItem[]) if (it.ipi && !isValidIpiCst(it.ipi.cst, doc.operationType === "entrada" ? "entrada" : "saida")) issues.push(`Item ${it.seq} (${it.code}): CST do IPI ${it.ipi.cst} inválido — use 50, 51, 52, 53, 54, 55 ou 99 (saída). Corrija no grupo tributário.`);
    }
  } else {
    const s = doc.service ?? {};
    if (!s.serviceListItem) issues.push("Item da lista de serviços (LC 116) não informado.");
    if (!s.description) issues.push("Discriminação do serviço não informada.");
    if (!(s.amount > 0)) issues.push("Valor dos serviços deve ser maior que zero.");
    if (!branch?.im && !company.im) issues.push("Inscrição municipal do prestador não cadastrada.");
    if (!branch?.cityCode) issues.push("Código IBGE do município do prestador não cadastrado na filial.");
    const rd = onlyDigits(doc.recipient?.doc);
    if (rd && (rd.length === 11 ? !isValidCpf(rd) : rd.length === 14 ? !isValidCnpj(rd) : true)) issues.push("CPF/CNPJ do tomador inválido.");
    if (s.issWithheld && rd.length !== 14) issues.push("ISS retido exige tomador pessoa jurídica (CNPJ).");
  }
  return issues;
}

/** CFOP de saída com substituição tributária (exigem CEST no item). */
const ST_CFOPS = new Set(["5401", "5402", "5403", "5405", "6401", "6402", "6403", "6404"]);

export interface WarningContext {
  /** adesão vigente à reforma tributária (avisos de CST/cClassTrib do IBS/CBS) */
  reformOn?: boolean;
  /** produtos e SKUs dos itens (conferência de GTIN) */
  products?: Map<string, Doc>;
  skus?: Map<string, Doc>;
}

/**
 * Avisos prévios (FIS-26/FIS-27) — NÃO impedem a transmissão: apontam causas comuns de rejeição da SEFAZ para correção
 * antes do envio (o catálogo de rejeições da ajuda explica cada código). As pendências obrigatórias continuam em
 * `validateDocument`.
 */
export function validateWarnings(doc: Doc, company: Doc, branch: Doc | null, c: WarningContext = {}): string[] {
  const out: string[] = [];
  if (doc.model === "nfse") return out;
  const simples = ["simples", "mei"].includes(company.regime);
  const emitUf = branch?.uf ?? branch?.address?.uf ?? company.address?.uf ?? null;
  const destUf = doc.model === "nfe" ? (doc.recipient?.address?.uf ?? null) : null;
  const entrada = doc.operationType === "entrada";
  for (const it of (doc.items ?? []) as DocItem[]) {
    const tag = `Item ${it.seq} (${it.code})`;
    const ncm = it.ncm ?? "";
    const chapter = Number(ncm.slice(0, 2));
    if (/^\d{8}$/.test(ncm) && (chapter < 1 || chapter > 97 || chapter === 77))
      out.push(`${tag}: NCM ${ncm} não existe na tabela TIPI (capítulo ${ncm.slice(0, 2)}) — a SEFAZ rejeita (778). Corrija no cadastro do produto.`);
    const cst = it.cstCsosn ?? "";
    const st = ST_CODES.has(cst) || ST_CFOPS.has(it.cfop);
    if (st && !it.cest) out.push(`${tag}: mercadoria com substituição tributária (CST/CSOSN ${cst || "—"}, CFOP ${it.cfop}) sem CEST — rejeição 806. Informe o CEST no cadastro do produto.`);
    else if (it.cest && !/^\d{7}$/.test(String(it.cest))) out.push(`${tag}: CEST ${it.cest} inválido (7 dígitos).`);
    if (/^\d{4}$/.test(it.cfop ?? "")) {
      const d = it.cfop[0];
      if (doc.model === "nfce" && d !== "5") out.push(`${tag}: NFC-e só admite operação interna (CFOP 5xxx); CFOP ${it.cfop} é rejeitado (725).`);
      else if (doc.model === "nfe" && emitUf && destUf) {
        const exterior = destUf === "EX";
        const inter = !exterior && destUf !== emitUf;
        const expected = exterior ? (entrada ? "3" : "7") : inter ? (entrada ? "2" : "6") : entrada ? "1" : "5";
        if (["1", "2", "3", "5", "6", "7"].includes(d) && d !== expected) {
          const where = exterior ? "no exterior" : inter ? `em outra UF (${emitUf} → ${destUf})` : `na mesma UF (${emitUf})`;
          const code = !exterior && !inter && ["2", "6"].includes(d) ? " — rejeição 523" : inter && ["1", "5"].includes(d) ? " — rejeição 524" : "";
          out.push(`${tag}: CFOP ${it.cfop} incompatível com destinatário ${where}; o esperado é ${expected}xxx${code}.`);
        }
      }
    }
    if (cst) {
      if (simples && cst.length === 2) out.push(`${tag}: CST ${cst} (regime normal) em empresa do Simples Nacional — use CSOSN (rejeição 590).`);
      else if (!simples && cst.length === 3) out.push(`${tag}: CSOSN ${cst} (Simples Nacional) em empresa do regime normal — use CST do ICMS (rejeição 591).`);
    }
    const product = it.productId ? c.products?.get(it.productId) : null;
    const sku = it.skuId ? c.skus?.get(it.skuId) : null;
    for (const code of [product?.gtin, sku?.barcode]) {
      const g = String(code ?? "").trim();
      if (/^\d+$/.test(g) && [8, 12, 13, 14].includes(g.length) && !isValidGtin(g)) out.push(`${tag}: GTIN/EAN ${g} com dígito verificador inválido — rejeição 611. Corrija o código de barras ou deixe sem GTIN.`);
    }
    // tributação completa (Fase 7): o que não pôde ser calculado (MVA/alíquota da UF ausentes, pCredSN não informado)
    for (const w of it.tc?.warnings ?? []) out.push(`${tag}: ${w}`);
    if (c.reformOn) {
      const r = it.ibsCbs;
      if (!r && simples && today() >= RATES_START) out.push(`${tag}: empresa do Simples Nacional — em 2027 a NF-e/NFC-e do Simples usa um grupo próprio de IBS/CBS, que o ERP ainda não monta. A nota sai sem o grupo; converse com a contabilidade.`);
      else if (!r) out.push(`${tag}: empresa aderiu à reforma tributária, mas o item não tem CST/cClassTrib do IBS/CBS (cadastre no grupo tributário e use “Atualizar do cadastro”).`);
      else {
        if (!r.cClassTrib) out.push(`${tag}: cClassTrib do IBS/CBS ausente (CST ${r.cst}) — informe no grupo tributário ou no produto.`);
        else if (!r.cClassTrib.startsWith(r.cst)) out.push(`${tag}: cClassTrib ${r.cClassTrib} não pertence ao CST ${r.cst} do IBS/CBS.`);
        if (ibsCbsKind(r.cst) === "unsupported") out.push(`${tag}: CST ${r.cst} do IBS/CBS exige grupo específico (alíquota fixa, diferimento, monofásico, crédito ou ajuste) que o ERP ainda não calcula — só CST e cClassTrib são enviados; valide com a contabilidade.`);
        if ((r.isRateBps ?? 0) > 0) out.push(`${tag}: Imposto Seletivo informado — o IS só é exigido a partir de 2027 e usa o mesmo CST/cClassTrib do grupo (hipótese a validar).`);
      }
    }
  }
  return [...new Set(out)];
}

const money = (c: number) => Number((c / 100).toFixed(2));
const qtyNum = (m: number) => Number((m / QTY).toFixed(4));

/**
 * PIS/COFINS do item no payload: os MESMOS valores calculados e exibidos no ERP.
 * CST 01/02 (PISAliq/COFINSAliq) e 49–99 (PISOutr/COFINSOutr) levam base, alíquota e valor;
 * CST 04–09 (não tributados) levam só o CST. Documentos antigos sem alíquota gravada: alíquota derivada do valor.
 */
function contribFields(prefix: "pis" | "cofins", i: DocItem): Record<string, any> {
  const cst = prefix === "pis" ? i.pisCst : i.cofinsCst;
  const value = (prefix === "pis" ? i.pis : i.cofins) ?? 0;
  const out: Record<string, any> = { [`${prefix}_situacao_tributaria`]: cst };
  const n = Number(cst);
  if (!(["01", "02"].includes(cst) || (n >= 49 && n <= 99))) return out;
  const base = (prefix === "pis" ? i.pisBase : i.cofinsBase) ?? i.total;
  const rateBps = (prefix === "pis" ? i.pisRateBps : i.cofinsRateBps) ?? (base ? roundDiv(value * 10000, base) : 0);
  out[`${prefix}_base_calculo`] = money(rateBps || value ? base : 0);
  out[`${prefix}_aliquota_porcentual`] = rateBps / 100;
  out[`${prefix}_valor`] = money(value);
  return out;
}

/** Converte o documento interno para o payload da Focus NFe (também usado pelo simulador). */
/**
 * `opts.reform`: adesão à reforma vigente (decidida por quem transmite — `reformActiveForDoc`); sem ela os grupos
 * IBS/CBS/IS nunca saem, mesmo que o item os tenha calculado.
 */
export function toProviderPayload(doc: Doc, company: Doc, branch: Doc | null, cfg: Doc | null, opts: { reform?: boolean } = {}): Record<string, any> {
  const emitCnpj = onlyDigits(branch?.cnpj ?? company.cnpj);
  if (doc.model === "nfse") {
    const s = doc.service;
    const r = doc.recipient ?? {};
    const rdoc = onlyDigits(r.doc);
    if ((s.standard ?? cfg?.nfseStandard) === "nacional") {
      // NFS-e padrão nacional (DPS) — /v2/nfsen
      return {
        data_emissao: doc.issuedAt ?? nowIso(),
        data_competencia: s.competence,
        codigo_municipio_emissora: branch?.cityCode,
        cnpj_prestador: emitCnpj,
        inscricao_municipal_prestador: branch?.im ?? company.im,
        codigo_opcao_simples_nacional: ["simples", "mei"].includes(company.regime) ? (company.regime === "mei" ? 2 : 3) : 1,
        ...(rdoc.length === 14 ? { cnpj_tomador: rdoc } : rdoc ? { cpf_tomador: rdoc } : {}),
        razao_social_tomador: r.name,
        inscricao_municipal_tomador: r.im || undefined,
        email_tomador: r.email || undefined,
        codigo_municipio_tomador: r.address?.cityCode,
        cep_tomador: onlyDigits(r.address?.zip) || undefined,
        logradouro_tomador: r.address?.street,
        numero_tomador: r.address?.number,
        bairro_tomador: r.address?.district,
        codigo_municipio_prestacao: s.serviceCityCode ?? branch?.cityCode,
        codigo_tributacao_nacional_iss: s.nationalCode || onlyDigits(s.serviceListItem).padEnd(6, "0"),
        codigo_tributacao_municipal_iss: s.municipalCode || undefined,
        descricao_servico: s.description,
        valor_servico: money(s.amount),
        desconto_incondicionado: money(s.unconditionalDiscount ?? 0),
        tributacao_iss: Number(s.issExigibility ?? 1),
        tipo_retencao_iss: s.issWithheld ? 2 : 1,
        percentual_aliquota_iss: s.issRateBps / 100,
        valor_inss: money(s.inss ?? 0),
        valor_ir: money(s.ir ?? 0),
        valor_csll: money(s.csll ?? 0),
        ...(opts.reform && String(s.competence ?? "") >= RATES_START ? {} : { valor_pis: money(s.pis ?? 0), valor_cofins: money(s.cofins ?? 0) }),
        item_lista_servico: s.serviceListItem,
        prestador: { cnpj: emitCnpj },
        servico: { item_lista_servico: s.serviceListItem, valor_servicos: money(s.amount) },
        tomador: rdoc.length === 14 ? { cnpj: rdoc } : rdoc ? { cpf: rdoc } : {},
        ...(opts.reform && s.ibsCbs ? nfseReformNacional(s, rdoc) : {}),
      };
    }
    return {
      data_emissao: doc.issuedAt ?? nowIso(),
      natureza_operacao: s.nature ?? "1",
      optante_simples_nacional: ["simples", "mei"].includes(company.regime),
      prestador: { cnpj: emitCnpj, inscricao_municipal: branch?.im ?? company.im, codigo_municipio: branch?.cityCode },
      tomador: {
        ...(rdoc.length === 14 ? { cnpj: rdoc } : rdoc ? { cpf: rdoc } : {}),
        razao_social: r.name,
        email: r.email || undefined,
        inscricao_municipal: r.im || undefined,
        endereco: r.address ? { logradouro: r.address.street, numero: r.address.number, bairro: r.address.district, codigo_municipio: r.address.cityCode, uf: r.address.uf, cep: onlyDigits(r.address.zip) } : undefined,
      },
      servico: {
        aliquota: s.issRateBps / 100,
        discriminacao: s.description,
        iss_retido: Boolean(s.issWithheld),
        item_lista_servico: s.serviceListItem,
        codigo_tributario_municipio: s.municipalCode || undefined,
        codigo_cnae: s.cnae || undefined,
        codigo_municipio: s.serviceCityCode ?? branch?.cityCode,
        exigibilidade_iss: Number(s.issExigibility ?? 1),
        valor_servicos: money(s.amount),
        desconto_incondicionado: money(s.unconditionalDiscount ?? 0),
        valor_deducoes: money(s.deductions ?? 0),
        base_calculo: money(s.base ?? s.amount),
        valor_iss: money(s.iss),
        valor_iss_retido: s.issWithheld ? money(s.iss) : undefined,
        valor_pis: s.withhold?.pis ? money(s.pis ?? 0) : undefined,
        valor_cofins: s.withhold?.cofins ? money(s.cofins ?? 0) : undefined,
        valor_inss: s.withhold?.inss ? money(s.inss ?? 0) : undefined,
        valor_ir: s.withhold?.ir ? money(s.ir ?? 0) : undefined,
        valor_csll: s.withhold?.csll ? money(s.csll ?? 0) : undefined,
        valor_liquido: money(s.net ?? s.amount),
        ...(opts.reform && s.ibsCbs ? nfseReformMunicipal(s) : {}),
      },
    };
  }
  const r = doc.recipient ?? null;
  const rdoc = onlyDigits(r?.doc);
  const t = doc.totals;
  const emitUf = branch?.uf ?? company.address?.uf;
  const payload: Record<string, any> = {
    natureza_operacao: doc.nature ?? "Venda de mercadoria",
    data_emissao: doc.issuedAt ?? nowIso(),
    tipo_documento: doc.operationType === "entrada" ? 0 : 1,
    finalidade_emissao: { normal: 1, complementar: 2, ajuste: 3, devolucao: 4 }[doc.purpose as string] ?? 1,
    cnpj_emitente: onlyDigits(branch?.cnpj ?? company.cnpj),
    presenca_comprador: doc.model === "nfce" ? Number(doc.presence ?? 1) : Number(doc.presence ?? cfg?.defaultPresence ?? 1),
    consumidor_final: doc.model === "nfce" || !r?.ie || r?.finalConsumer ? 1 : 0,
    local_destino: doc.model === "nfce" || !r?.address?.uf || r.address.uf === emitUf ? 1 : 2,
    modalidade_frete: Number(doc.transport?.mode ?? 9),
    valor_frete: money(t.freight),
    valor_seguro: money(t.insurance ?? 0),
    valor_outras_despesas: money(t.other ?? 0),
    valor_desconto: money(t.discount),
    valor_produtos: money(t.products),
    valor_total: money(t.total),
    items: (doc.items as DocItem[]).map((i) => ({
      numero_item: i.seq,
      codigo_produto: i.code,
      descricao: i.description,
      cfop: i.cfop,
      codigo_ncm: i.ncm,
      cest: i.cest || undefined,
      unidade_comercial: i.unit,
      quantidade_comercial: qtyNum(i.qty),
      valor_unitario_comercial: money(i.unitPrice),
      unidade_tributavel: i.unit,
      quantidade_tributavel: qtyNum(i.qty),
      valor_unitario_tributavel: money(i.unitPrice),
      valor_bruto: money(i.gross),
      valor_desconto: i.discount ? money(i.discount) : undefined,
      valor_frete: i.freight ? money(i.freight) : undefined,
      valor_seguro: i.insurance ? money(i.insurance) : undefined,
      valor_outras_despesas: i.other ? money(i.other) : undefined,
      icms_origem: Number(i.origin ?? 0),
      icms_situacao_tributaria: i.cstCsosn,
      icms_modalidade_base_calculo: ["00", "20", "10", "70"].includes(i.cstCsosn) && i.icmsBase ? 3 : undefined,
      icms_reducao_base_calculo: ["20", "70"].includes(i.cstCsosn) && i.icmsBase ? (i.icmsBaseReductionBps ?? 0) / 100 : undefined,
      icms_base_calculo: i.icmsBase ? money(i.icmsBase) : undefined,
      icms_aliquota: i.icmsBase ? i.icmsRateBps / 100 : undefined,
      icms_valor: i.icms ? money(i.icms) : undefined,
      // tributação completa (Fase 7): FCP, ICMS-ST/FCP-ST, ICMSUFDest (DIFAL) e crédito do Simples — só itens com os campos
      ...completePayloadItem(i.tc),
      ...ipiPayloadItem(i.ipi),
      ...contribFields("pis", i),
      ...contribFields("cofins", i),
      valor_total_tributos: i.approxTax ? money(i.approxTax) : undefined,
      inclui_no_total: 1,
      // xPed / nItemPed (pedido de venda do cliente — FIS-05)
      ...(i.xPed ? { pedido_compra: i.xPed, ...(i.nItemPed ? { numero_item_pedido_compra: i.nItemPed } : {}) } : {}),
      // rastro do lote (EST-02): nLote, qLote, dFab, dVal
      ...(i.rastro?.length ? { rastros: i.rastro.map((r) => ({ numero_lote: r.nLote, quantidade_lote: qtyNum(r.qLote), ...(r.dFab ? { data_fabricacao: r.dFab } : {}), ...(r.dVal ? { data_validade: r.dVal } : {}) })) } : {}),
      // reforma tributária (FIS-19): grupos IBS/CBS/IS — somente com a adesão vigente
      ...(opts.reform && i.ibsCbs ? reformPayloadItem(i.ibsCbs) : {}),
    })),
    formas_pagamento: (doc.payments ?? []).map((p: any) => ({ forma_pagamento: TPAG[p.kind] ?? "99", valor_pagamento: p.kind === "none" ? 0 : money(p.amount) })),
  };
  if (doc.number) payload.numero = doc.number;
  if (doc.series) payload.serie = doc.series;
  if (t.approxTax) payload.valor_total_tributos = money(t.approxTax);
  if (t.ipi) payload.valor_ipi = money(t.ipi);
  // totais IBS/CBS/IS (não somam em valor_total — vNF — no período de teste)
  if (opts.reform) Object.assign(payload, reformPayloadTotals(doc.items ?? []));
  // totais de ST/FCP/DIFAL (vazio sem itens da tributação completa)
  Object.assign(payload, completePayloadTotals(doc.items ?? []));
  if (doc.exitAt && doc.model === "nfe") payload.data_entrada_saida = doc.exitAt;
  if (r) {
    if (rdoc.length === 14) payload.cnpj_destinatario = rdoc;
    else if (rdoc) payload.cpf_destinatario = rdoc;
    if (r.name) payload.nome_destinatario = r.name;
    if (doc.model === "nfe") {
      payload.indicador_inscricao_estadual_destinatario = Number(r.ieIndicator ?? (r.ie && r.ie !== "ISENTO" ? 1 : r.ie === "ISENTO" ? 2 : 9));
      if (r.ie && r.ie !== "ISENTO") payload.inscricao_estadual_destinatario = r.ie;
      if (r.address) {
        payload.logradouro_destinatario = r.address.street;
        payload.numero_destinatario = r.address.number || "S/N";
        if (r.address.complement) payload.complemento_destinatario = r.address.complement;
        payload.bairro_destinatario = r.address.district;
        payload.municipio_destinatario = r.address.cityName;
        payload.uf_destinatario = r.address.uf;
        payload.cep_destinatario = onlyDigits(r.address.zip);
        payload.codigo_municipio_destinatario = r.address.cityCode;
      }
      if (r.email) payload.email_destinatario = r.email;
    }
  }
  if (doc.transport?.carrierName) {
    payload.nome_transportador = doc.transport.carrierName;
    const cd = onlyDigits(doc.transport.carrierDoc);
    if (cd.length === 14) payload.cnpj_transportador = cd;
    else if (cd) payload.cpf_transportador = cd;
    if (doc.transport.carrierUf) payload.uf_transportador = doc.transport.carrierUf;
  }
  if (doc.transport?.vehiclePlate) {
    payload.veiculo_placa = String(doc.transport.vehiclePlate).toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (doc.transport.vehicleUf) payload.veiculo_uf = doc.transport.vehicleUf;
  }
  if (doc.transport?.volumes)
    payload.volumes = [{ quantidade: doc.transport.volumes, especie: doc.transport.species || undefined, peso_bruto: doc.transport.grossWeightKg || undefined, peso_liquido: doc.transport.netWeightKg || undefined }];
  if (doc.service?.referencedKeys?.length) payload.notas_referenciadas = doc.service.referencedKeys.map((k: string) => ({ chave_nfe: k }));
  // crédito do Simples (FIS-13): mensagem obrigatória somada às informações complementares
  const credMsg = doc.model === "nfe" ? simplesCreditMessage(doc.items ?? []) : null;
  if (doc.service?.additionalInfo || credMsg) payload.informacoes_adicionais_contribuinte = [doc.service?.additionalInfo, credMsg].filter(Boolean).join(" ");
  return payload;
}

// ───────────────────────────── Criação

export interface DocEffects {
  /** baixa (saída) ou entrada de estoque na autorização */
  stock?: boolean;
  /** título a receber (saída) / a pagar (entrada) na autorização */
  financial?: boolean;
  warehouseId?: string | null;
  dueDate?: string | null;
  paymentTermId?: string | null;
  categoryId?: string | null;
  /** valor do título (NFS-e: líquido); padrão = total do documento */
  amount?: number | null;
  appliedAt?: string | null;
  reversedAt?: string | null;
  movements?: number;
  titleId?: string | null;
  note?: string | null;
  /** devolução a fornecedor pelo recebimento: linhas devolvidas e abatimento no pagar (resultado após a autorização) */
  supplierReturn?: SupplierReturnPlan | null;
  /** kits (CAD-12) movimentados pelos componentes: seq do item → componentes por unidade (usado também no estorno) */
  kits?: Record<string, Array<{ skuId: string; qty: number }>> | null;
}

export interface CreateDocInput {
  model: FiscalModel;
  ref: string;
  branchId: string;
  originType: string;
  originId?: string | null;
  operationId?: string | null;
  nature?: string;
  purpose?: "normal" | "devolucao" | "complementar" | "ajuste";
  operationType?: "saida" | "entrada";
  presence?: string | null;
  recipient?: Record<string, any> | null;
  partyType?: string | null;
  partyId?: string | null;
  items?: DocItem[];
  totals?: ReturnType<typeof computeTotals>;
  payments?: Array<{ kind: string; amount: number }>;
  transport?: Record<string, any> | null;
  service?: Record<string, any> | null;
  terminalId?: string | null;
  series?: string | null;
  status?: "draft" | "queued";
  effects?: DocEffects | null;
  competenceDate?: string | null;
  exitAt?: string | null;
  /** natureza de operação cadastrada (FIS-11/07) — gravada só quando escolhida */
  operationKey?: string | null;
  total: number;
}

export async function createDocument(ctx: Ctx, input: CreateDocInput) {
  const id = detId("fiscaldoc", input.ref);
  const existing = await ctx.store.get("fiscal_documents", id);
  if (existing) {
    if (existing.companyId !== ctx.companyId) throw new BusinessError("Referência de documento fiscal já utilizada por outra empresa.", "conflict");
    return existing;
  }
  const br = await ctx.store.get("branches", input.branchId);
  assert(br && br.companyId === ctx.companyId, "Filial emitente não pertence à empresa ativa.");
  const cfg = await getFiscalConfig(ctx.store, ctx.companyId, input.branchId);
  const provider = providerFor(ctx.store, cfg);
  const enabled = input.model === "nfse" ? cfg?.nfseEnabled : input.model === "nfce" ? cfg?.nfceEnabled : cfg?.nfeEnabled;
  let status: string = input.status ?? "queued";
  let statusMessage: string | null = null;
  if (!cfg || !provider || enabled === false) {
    status = input.status === "draft" ? "draft" : "pending";
    statusMessage = !cfg
      ? "Configuração fiscal da filial não cadastrada (Fiscal → Configurações)."
      : enabled === false
        ? `Emissão de ${MODEL_LABEL[input.model]} desabilitada na configuração fiscal.`
        : credentialMessage(cfg);
  }
  // contingência com QR Code (SEFAZ direto): a nota segue para a emissão off-line, não fica retida
  const contingency = input.model === "nfce" && status === "queued" && Boolean(cfg?.contingency) && !offlineQrOn(cfg);
  if (contingency) statusMessage = "Cliente SEM nota válida. Contingência ativa: transmissão retida na fila até a normalização (Fiscal → NFC-e → Pendências).";
  const series = input.series ?? (input.model === "nfce" ? (cfg?.nfceSeries ?? 1) : input.model === "nfe" ? (cfg?.nfeSeries ?? 1) : null);
  let doc: Doc;
  try {
    doc = await ctx.store.create(
      "fiscal_documents",
      {
        companyId: ctx.companyId,
        branchId: input.branchId,
        createdBy: ctx.user.id,
        model: input.model,
        environment: provider?.simulated ? "simulacao" : (cfg?.environment ?? "homologacao"),
        provider: cfg?.provider ?? null,
        ref: input.ref,
        series: series != null ? String(series) : null,
        status,
        statusMessage,
        originType: input.originType,
        originId: input.originId ?? null,
        operationId: input.operationId ?? null,
        nature: input.nature ?? (input.model === "nfse" ? "Prestação de serviço" : "Venda de mercadoria"),
        purpose: input.purpose ?? "normal",
        operationType: input.operationType ?? "saida",
        presence: input.presence ?? (input.model === "nfce" ? "1" : (cfg?.defaultPresence ?? "1")),
        recipient: input.recipient ?? null,
        recipientName: input.recipient?.name ?? null,
        recipientDoc: onlyDigits(input.recipient?.doc) || null,
        partyType: input.partyType ?? null,
        partyId: input.partyId ?? null,
        items: input.items ?? [],
        totals: input.totals ?? null,
        payments: input.payments ?? [],
        transport: input.transport ?? null,
        service: input.service ?? null,
        effects: input.effects ?? null,
        competenceDate: input.competenceDate ?? null,
        exitAt: input.exitAt ?? null,
        ...(input.operationKey ? { operationKey: input.operationKey } : {}),
        issuedAt: nowIso(),
        attempts: 0,
        isSimulated: Boolean(provider?.simulated),
        contingency,
        total: input.total,
        terminalId: input.terminalId ?? null,
        operatorId: ctx.user.id,
        correctionCount: 0,
      },
      id,
    );
  } catch (e) {
    if (!isConflict(e)) throw e;
    const again = await ctx.store.get("fiscal_documents", id);
    if (!again) throw new BusinessError("Referência de documento fiscal já utilizada.", "conflict");
    return again;
  }
  await addEvent(ctx, doc.id, "created", status, statusMessage ?? `${MODEL_LABEL[input.model]} criada (${DOC_STATUS_LABEL[status]})`);
  await audit(ctx, {
    module: "fiscal",
    action: "document.create",
    entityType: "fiscal_document",
    entityId: doc.id,
    summary: `${MODEL_LABEL[input.model]} criada (${DOC_STATUS_LABEL[status]}) — ${formatMoney(input.total)}`,
    related: [input.originId ? `${input.originType}:${input.originId}` : "", input.partyId ? `${input.partyType}:${input.partyId}` : ""].filter(Boolean),
    branchId: input.branchId,
  });
  if (status === "queued" && !contingency) await enqueue(ctx.store, { type: "fiscal.transmit", payload: { documentId: doc.id, branchId: input.branchId }, dedupeKey: `fiscal-transmit:${doc.id}:1`, companyId: ctx.companyId });
  if (status === "pending") await raiseFiscalIssue(ctx, doc, statusMessage!);
  await syncOrigin(ctx, doc);
  // limite contratado de documentos fiscais: decisão do titular — nunca bloqueia a emissão legal, só avisa o Interos
  try {
    const { noteFiscalDocumentUsage } = await import("../licensing/limits");
    await noteFiscalDocumentUsage(ctx.store, ctx.companyId);
  } catch (e) {
    console.error("[licença] aviso de limite fiscal não registrado", e);
  }
  return doc;
}

export async function addEvent(ctx: Ctx, documentId: string, type: string, status: string, message: string, request?: unknown, response?: unknown, protocol?: string) {
  const { sanitize } = await import("@/lib/core/audit");
  const doc = await ctx.store.get("fiscal_documents", documentId);
  await ctx.store.create("fiscal_events", {
    companyId: ctx.companyId,
    branchId: doc?.branchId ?? ctx.branchId,
    createdBy: ctx.user.id,
    documentId,
    type,
    status,
    seq: Date.now(),
    message: (message ?? "").slice(0, 4000),
    request: request ? sanitize(request) : null,
    response: response ? sanitize(response) : null,
    protocol: protocol ?? null,
    occurredAt: nowIso(),
  });
}

export async function raiseFiscalIssue(ctx: Ctx, doc: Doc, message: string) {
  await notify(ctx.store, {
    companyId: ctx.companyId,
    branchId: doc.branchId,
    type: "fiscal_rejected",
    priority: "high",
    title: `${MODEL_LABEL[doc.model]} ${doc.number ? "nº " + doc.number : doc.ref} com pendência`,
    body: message.slice(0, 500),
    link: `/fiscal/${doc.model}/${doc.id}`,
    originType: "fiscal_document",
    originId: doc.id,
    occurrenceKey: `fiscal:${doc.id}`,
    audience: { action: "fiscal.issue" },
  }).catch(() => undefined);
}

/** Mantém a situação fiscal da origem (venda) alinhada ao documento. */
async function syncOrigin(ctx: Ctx, doc: Doc) {
  // NF-e da venda: só espelha quando ela substitui a NFC-e pelo valor (a NF-e avulsa da venda segue como sempre)
  if (doc.originType === "sale" && doc.originId && (doc.model === "nfce" || (doc.model === "nfe" && (await ctx.store.get("sales", doc.originId))?.noteModel === "nfe"))) {
    await ctx.store.update("sales", doc.originId, { fiscalStatus: doc.status, fiscalDocumentId: doc.id }).catch(() => undefined);
  }
  if (doc.originType === "return" && doc.originId) {
    await ctx.store.update("returns", doc.originId, { fiscalDocumentId: doc.id }).catch(() => undefined);
  }
  // pedido on-line (§49): autorização libera a expedição; cancelamento devolve o pedido a "pago — a faturar"
  if (doc.originType === "online_order" && doc.originId && doc.model === "nfe") {
    const { syncOrderFromNfe } = await import("../ecommerce/fiscal");
    await syncOrderFromNfe(ctx, doc).catch(async (e: any) => {
      await addEvent(ctx, doc.id, "online_order", doc.status, `Falha ao atualizar o pedido on-line: ${e?.message ?? e}`);
    });
  }
  // pedido de venda (FIS-05): autorização fatura as quantidades do pedido; cancelamento as devolve ao saldo (idempotente)
  if (doc.originType === "sales_document" && doc.originId && doc.model === "nfe") {
    const { syncBillingFromNfe } = await import("../sales-documents");
    await syncBillingFromNfe(ctx, doc.id).catch(async (e: any) => {
      await addEvent(ctx, doc.id, "sales_document", doc.status, `Falha ao atualizar o pedido de venda: ${e?.message ?? e}`);
    });
  }
}

/** Rastro (lotes) de cada item de venda a partir do movimento de saída do item (produto com controle de lote). */
export async function withSaleRastro(store: Store, saleId: string, saleItems: Doc[], lines: ItemLine[]): Promise<ItemLine[]> {
  const { rastroOf, saleMovementId } = await import("../lots");
  const out: ItemLine[] = [];
  for (const [idx, l] of lines.entries()) {
    const it = saleItems[idx];
    const rastro = it?.warehouseId ? rastroOf(await store.get("stock_movements", saleMovementId(saleId, it.seq))) : [];
    out.push(rastro.length ? { ...l, rastro } : l);
  }
  return out;
}

export async function createNfceForSale(ctx: Ctx, saleId: string) {
  const sale = await ctx.store.getOrThrow("sales", saleId);
  const items = await listAll(ctx.store, "sale_items", { filters: [["eq", "saleId", saleId]], orderBy: [{ field: "seq" }] });
  const payments = await listAll(ctx.store, "sale_payments", { filters: [["eq", "saleId", saleId]] });
  const docItems = await buildItems(
    ctx,
    await withSaleRastro(ctx.store, saleId, items, items.map((i) => ({ skuId: i.skuId, qty: i.qty, unitPrice: i.unitPrice, discount: (i.itemDiscount ?? 0) + (i.globalDiscount ?? 0), description: i.description }))),
    { branchId: sale.branchId, other: items.reduce((a, i) => a + (i.surcharge ?? 0), 0), kind: "sale", model: "nfce" },
  );
  const totals = computeTotals(docItems);
  const c = sale.customerSnapshot;
  const terminal = sale.terminalId ? await ctx.store.get("terminals", sale.terminalId) : null;
  // pagamentos proporcionais ao total fiscal (troco não compõe o valor)
  const pays = payments.filter((p) => !["cancelled", "refunded"].includes(p.status)).map((p) => ({ kind: p.methodKind, amount: p.amount }));
  const paySum = pays.reduce((a, p) => a + p.amount, 0);
  if (paySum !== totals.total && pays.length) {
    const alloc = allocate(totals.total, pays.map((p) => p.amount));
    pays.forEach((p, i) => (p.amount = alloc[i]));
  }
  return createDocument(ctx, {
    model: "nfce",
    ref: `nfce-${saleId}`,
    branchId: sale.branchId,
    originType: "sale",
    originId: saleId,
    operationId: saleId,
    recipient: c?.doc ? { name: c.name, doc: c.doc, email: c.email } : null,
    partyType: sale.customerId ? "customer" : null,
    partyId: sale.customerId ?? null,
    items: docItems,
    totals,
    payments: pays,
    terminalId: sale.terminalId,
    series: terminal?.nfceSeries ? String(terminal.nfceSeries) : null,
    total: totals.total,
  });
}

/** NF-e avulsa autorizada da venda (a venda não aponta para ela quando não substitui a NFC-e pelo valor). */
export async function saleNfeAuthorized(ctx: Ctx, sale: Doc): Promise<Doc | null> {
  const docs = await listAll(ctx.store, "fiscal_documents", { filters: [["eq", "originType", "sale"], ["eq", "originId", sale.id], ["eq", "model", "nfe"]] });
  return docs.find((d) => d.companyId === sale.companyId && d.status === "authorized") ?? null;
}

/** NF-e de devolução (entrada, finalidade 4) referenciando o documento da venda — criada como rascunho. */
export async function createReturnDocumentDraft(ctx: Ctx, returnId: string) {
  const ret = await ctx.store.getOrThrow("returns", returnId);
  const sale = await ctx.store.getOrThrow("sales", ret.saleId);
  const linked = sale.fiscalDocumentId ? await ctx.store.get("fiscal_documents", sale.fiscalDocumentId) : null;
  const original = linked?.status === "authorized" ? linked : await saleNfeAuthorized(ctx, sale);
  if (!original || original.status !== "authorized") return null; // sem documento autorizado não há o que referenciar
  const ritems = await listAll(ctx.store, "return_items", { filters: [["eq", "returnId", returnId]] });
  const docItems = await buildItems(
    ctx,
    ritems.map((r) => ({ skuId: r.skuId, qty: r.qty, unitPrice: r.unitPrice, discount: Math.max(0, roundDiv(r.unitPrice * r.qty, QTY) - r.total) })),
    { branchId: ret.branchId, kind: "sale_return", ...(original.model === "nfe" ? { interstate: String(original.items?.[0]?.cfop ?? "").startsWith("6") } : {}) },
  );
  const totals = computeTotals(docItems);
  const c = sale.customerSnapshot;
  const customer = sale.customerId ? await ctx.store.get("customers", sale.customerId) : null;
  const addr = customer?.addresses?.[0] ?? c?.address ?? null;
  const doc = await createDocument(ctx, {
    model: "nfe",
    ref: `nfe-dev-${returnId}`,
    branchId: ret.branchId,
    originType: "return",
    originId: returnId,
    operationId: sale.id,
    nature: "Devolução de venda",
    purpose: "devolucao",
    operationType: "entrada",
    recipient: c ? { name: customer?.name ?? c.name, doc: customer?.doc ?? c.doc, email: customer?.email ?? c.email, address: addr, ie: customer?.ie ?? c.ie, ieIndicator: customer?.ieIndicator } : null,
    partyType: sale.customerId ? "customer" : null,
    partyId: sale.customerId ?? null,
    items: docItems,
    totals,
    payments: [{ kind: "none", amount: 0 }],
    service: { referencedKeys: original.accessKey ? [original.accessKey] : [] },
    status: "draft",
    total: totals.total,
    effects: { stock: false, financial: false, note: "Estoque e reembolso já tratados pela devolução de venda." },
  });
  await ctx.store.update("returns", returnId, { fiscalDocumentId: doc.id });
  return doc;
}

/** NFC-e autorizada depois de a devolução já ter sido registrada: prepara agora o rascunho da nota de entrada que faltou. */
async function draftPendingReturns(ctx: Ctx, nfce: Doc) {
  const returns = await listAll(ctx.store, "returns", { filters: [["eq", "saleId", nfce.originId]] });
  for (const r of returns) {
    if (r.fiscalDocumentId || r.companyId !== nfce.companyId || r.effectsStatus !== "done") continue;
    // NF-e emitida depois da devolução já saiu sem os itens devolvidos: não há entrada a emitir
    if (nfce.model === "nfe" && String(r.createdAt) < String(nfce.createdAt)) continue;
    try {
      await createReturnDocumentDraft(ctx, r.id);
    } catch (e: any) {
      await audit(ctx, { module: "fiscal", action: "return.document", entityType: "return", entityId: r.id, summary: `Documento fiscal de devolução não preparado: ${e.message}`, result: "failure", branchId: nfce.branchId });
    }
  }
}

// ───────────────────────────── Efeitos (operação avulsa) — aplicados uma única vez na autorização

async function applyDocumentEffects(ctx: Ctx, doc: Doc) {
  const eff: DocEffects = doc.effects ?? {};
  if ((!eff.stock && !eff.financial && !eff.supplierReturn) || eff.appliedAt) return;
  const patch: DocEffects = { ...eff };
  const sign = doc.operationType === "entrada" ? 1 : -1;
  // devolução a fornecedor pelo recebimento: saída própria ("supplier_return") pelo custo médio vigente
  const supplierReturnOut = doc.originType === "receipt" && sign < 0;
  const label = `${MODEL_LABEL[doc.model]} nº ${doc.number ?? doc.rpsNumber ?? doc.ref}`;
  if (eff.stock && doc.model !== "nfse") {
    const { defaultWarehouse, postMovements } = await import("../stock");
    const wid = eff.warehouseId || (await defaultWarehouse(ctx.store, doc.branchId)).id;
    const items = (doc.items as DocItem[]).filter((i) => i.skuId);
    // kit (CAD-12): o documento leva o kit como um item; o estoque movimenta os componentes (pelo custo médio)
    const { docKitComponents, kitExpand } = await import("../product-components");
    const kits = supplierReturnOut ? {} : await docKitComponents(ctx.store, items);
    const movs = await postMovements(
      ctx,
      items.flatMap((i) =>
        kitExpand(kits[String(i.seq)], i.qty, {
          warehouseId: wid,
          skuId: i.skuId!,
          qty: sign * i.qty,
          type: sign > 0 ? ("manual_in" as const) : supplierReturnOut ? ("supplier_return" as const) : ("manual_out" as const),
          unitCost: sign > 0 ? roundDiv(i.total * QTY, i.qty) : null,
          originType: "fiscal_document",
          originId: doc.id,
          operationId: doc.id,
          reason: `${label} — ${doc.nature}`,
          idemKey: `fiscaldoc:${doc.id}:${i.seq}`,
          allowNegative: true,
        }),
      ),
    );
    if (Object.keys(kits).length) patch.kits = kits;
    patch.warehouseId = wid;
    patch.movements = movs.length || items.length;
  }
  if (eff.financial) {
    const { createTitle, buildSchedule } = await import("../finance");
    const amount = eff.amount ?? doc.total;
    const kind = doc.operationType === "entrada" ? "payable" : "receivable";
    const term = eff.paymentTermId ? await ctx.store.get("payment_terms", eff.paymentTermId) : null;
    const installments = term ? buildSchedule(amount, term as any) : [{ dueDate: eff.dueDate || today(), amount }];
    const catKey = kind === "receivable" ? (doc.model === "nfse" ? "finance.category.services" : "finance.category.sales") : "finance.category.purchases";
    const categoryId = eff.categoryId ?? (await getSetting<string | null>(ctx.store, ctx.companyId, doc.branchId, catKey, null)) ?? (await getSetting<string | null>(ctx.store, ctx.companyId, doc.branchId, "finance.category.sales", null));
    if (amount > 0) {
      const title = await createTitle(ctx, {
        kind,
        partyType: doc.partyType === "supplier" ? "supplier" : doc.partyType === "customer" ? "customer" : "other",
        partyId: doc.partyId ?? null,
        partyName: doc.recipientName ?? null,
        description: `${label} — ${doc.nature}`,
        documentNumber: String(doc.number ?? doc.rpsNumber ?? ""),
        originType: "fiscal_document",
        originId: doc.id,
        installments,
        categoryId,
        idemKey: `fiscaldoc:${doc.id}`,
        branchId: doc.branchId,
        competenceDate: doc.competenceDate ?? undefined,
      });
      patch.titleId = title.id;
      await ctx.store.update("fiscal_documents", doc.id, { titleId: title.id });
    }
  }
  let srNote = "";
  if (eff.supplierReturn) {
    // abatimento no título a pagar do recebimento / crédito com o fornecedor — uma única vez (marcador determinístico)
    const { applySupplierReturnFinance } = await import("../supplier-returns");
    const result = await applySupplierReturnFinance(ctx, doc);
    patch.supplierReturn = { ...eff.supplierReturn, result };
    if (result) srNote = [result.abated > 0 ? `Abatido ${formatMoney(result.abated)} do contas a pagar` : "", result.credited > 0 ? `crédito com o fornecedor ${formatMoney(result.credited)}` : "", result.unmatched > 0 ? `${formatMoney(result.unmatched)} sem compensação financeira` : ""].filter(Boolean).join(", ");
  }
  patch.appliedAt = nowIso();
  await ctx.store.update("fiscal_documents", doc.id, { effects: patch });
  await addEvent(ctx, doc.id, "effects", "authorized", [eff.stock && doc.model !== "nfse" ? `Estoque: ${patch.movements} movimento(s) de ${sign > 0 ? "entrada" : "saída"}` : "", eff.financial ? `Título ${doc.operationType === "entrada" ? "a pagar" : "a receber"} gerado` : "", srNote].filter(Boolean).join(" · ") || "Sem efeitos de estoque/financeiro");
  await audit(ctx, { module: "fiscal", action: "document.effects", entityType: "fiscal_document", entityId: doc.id, summary: `Efeitos da ${label} aplicados (estoque: ${eff.stock ? "sim" : "não"}, financeiro: ${eff.financial ? "sim" : "não"})`, related: patch.titleId ? [`title:${patch.titleId}`] : [], branchId: doc.branchId });
}

async function reverseDocumentEffects(ctx: Ctx, doc: Doc, reason: string) {
  const eff: DocEffects = doc.effects ?? {};
  if (eff.reversedAt) return;
  const notes: string[] = [];
  if (eff.supplierReturn) {
    // pelo marcador do abatimento (independe de appliedAt): estorna baixas de abatimento e cancela o crédito
    const { reverseSupplierReturnFinance } = await import("../supplier-returns");
    const sr = await reverseSupplierReturnFinance(ctx, doc, reason);
    if (sr) notes.push(...sr);
  }
  if (!eff.appliedAt) {
    if (notes.length) await addEvent(ctx, doc.id, "effects_reversal", "cancelled", `Efeitos revertidos: ${notes.join(" · ")}`);
    return;
  }
  if (eff.stock && doc.model !== "nfse") {
    const { postMovements } = await import("../stock");
    const sign = doc.operationType === "entrada" ? -1 : 1;
    const items = (doc.items as DocItem[]).filter((i) => i.skuId);
    // devolução a fornecedor: volta ao estoque pelo custo com que saiu (estorno próprio, recompõe o custo médio)
    const supplierReturnBack = doc.originType === "receipt" && sign > 0;
    const outCost = new Map<number, number | null>();
    if (supplierReturnBack) for (const i of items) outCost.set(i.seq, (await ctx.store.get("stock_movements", detId("mov", `fiscaldoc:${doc.id}:${i.seq}`)))?.unitCost ?? null);
    const { kitExpand } = await import("../product-components");
    await postMovements(
      ctx,
      items.flatMap((i) =>
        kitExpand(eff.kits?.[String(i.seq)], i.qty, {
          warehouseId: eff.warehouseId!,
          skuId: i.skuId!,
          qty: sign * i.qty,
          type: supplierReturnBack ? ("supplier_return_cancel" as const) : sign > 0 ? ("manual_in" as const) : ("manual_out" as const),
          ...(supplierReturnBack ? { unitCost: outCost.get(i.seq) ?? null } : {}),
          originType: "fiscal_document_cancel",
          originId: doc.id,
          operationId: doc.id,
          reason: `Cancelamento ${MODEL_LABEL[doc.model]} nº ${doc.number}: ${reason}`.slice(0, 290),
          idemKey: `fiscaldoc-cancel:${doc.id}:${i.seq}`,
          allowNegative: true,
        }),
      ),
    );
    notes.push("estoque estornado");
  }
  if (eff.titleId) {
    const { cancelTitle } = await import("../finance");
    try {
      await cancelTitle(ctx, eff.titleId, `Cancelamento do documento fiscal: ${reason}`);
      notes.push("título cancelado");
    } catch (e: any) {
      notes.push(`título NÃO cancelado: ${e.message}`);
      await notify(ctx.store, { companyId: ctx.companyId, branchId: doc.branchId, type: "info", priority: "high", title: `Título do documento ${MODEL_LABEL[doc.model]} nº ${doc.number ?? ""} exige ação`, body: `O documento foi cancelado, mas o título possui baixas: ${e.message}`, link: `/financeiro/${doc.operationType === "entrada" ? "pagar" : "receber"}/${eff.titleId}`, originType: "fiscal_document", originId: doc.id, occurrenceKey: `fiscal-title:${doc.id}`, audience: { action: "finance.reverse" } }).catch(() => undefined);
    }
  }
  await ctx.store.update("fiscal_documents", doc.id, { effects: { ...eff, reversedAt: nowIso() } });
  await addEvent(ctx, doc.id, "effects_reversal", "cancelled", `Efeitos revertidos: ${notes.join(" · ") || "—"}`);
}

// ───────────────────────────── Transmissão / retorno

async function applyResult(ctx: Ctx, doc: Doc, r: ProviderResult, eventType: string, provider: FiscalProvider) {
  const map: Record<string, string> = { processing: "processing", authorized: "authorized", rejected: "rejected", denied: "denied", cancelled: "cancelled", error: "error", unused: "unused" };
  const status = map[r.status] ?? "error";
  const patch: Record<string, any> = {
    status,
    statusCode: r.statusCode ?? null,
    statusMessage: r.message ?? null,
    lastAttemptAt: nowIso(),
  };
  // SEFAZ direto: o ambiente do documento é o da transmissão de verdade (o rascunho pode ter nascido em outro ambiente)
  // Focus NFe (etapa 10): o ambiente é o da instância que transmitiu (a configuração pode ter mudado depois do rascunho)
  const sentEnv = provider.id === "sefaz" ? (r.raw as any)?.environment : provider.id === "focusnfe" ? (provider as { environment?: string }).environment : null;
  if ((sentEnv === "producao" || sentEnv === "homologacao") && sentEnv !== doc.environment && ["authorized", "rejected", "denied", "processing"].includes(status)) patch.environment = sentEnv;
  // Focus: registra o ambiente do envio de verdade (só no envio; consulta não grava) — base da prova e do aviso
  if (provider.id === "focusnfe" && eventType === "send" && (sentEnv === "producao" || sentEnv === "homologacao")) patch.sentEnvironment = sentEnv;
  if (r.accessKey) patch.accessKey = r.accessKey;
  if (r.number && (doc.model === "nfse" || !doc.number)) patch.number = r.number;
  if (r.series && !doc.series) patch.series = r.series;
  if (r.protocol) patch.protocol = r.protocol;
  if (r.verificationCode) patch.verificationCode = r.verificationCode;
  if (r.qrCodeUrl) patch.qrCodeUrl = r.qrCodeUrl;
  if (r.danfePath) patch.danfeUrl = provider.fileUrl(r.danfePath);
  if (r.xmlPath) patch.xmlUrl = provider.fileUrl(r.xmlPath);
  if (r.contingency) patch.contingency = true;
  if (status === "authorized" && !doc.authorizedAt) patch.authorizedAt = nowIso();
  if (status === "cancelled") patch.cancelledAt = nowIso();
  const updated = await ctx.store.update("fiscal_documents", doc.id, patch);
  await addEvent(ctx, doc.id, eventType, status, r.message ?? DOC_STATUS_LABEL[status], undefined, r.raw, r.protocol);
  // primeira nota de produção de cada UF no SEFAZ direto: avisa o administrador da plataforma (nunca derruba a emissão)
  if ((provider.id === "sefaz" || provider.id === "focusnfe") && (provider.id === "sefaz" ? ((r.raw as any)?.environment ?? updated.environment) : updated.sentEnvironment) === "producao") await (await import("./production-release")).noteProductionResult(ctx, updated, r).catch(() => undefined);
  // Arquivo XML autorizado: guarda cópia no armazenamento próprio (contabilidade/backup)
  if (status === "authorized" && r.xmlPath && !doc.xmlFileId && !provider.simulated) {
    try {
      const xml = await provider.download(r.xmlPath);
      const f = await saveFile(ctx, { bucket: "documents", name: `${updated.accessKey ?? doc.ref}.xml`, mime: "application/xml", data: xml, entityType: "fiscal_document", entityId: doc.id, kind: "xml", branchId: doc.branchId });
      await ctx.store.update("fiscal_documents", doc.id, { xmlFileId: f.id });
    } catch (e: any) {
      await addEvent(ctx, doc.id, "download", "error", `XML não baixado: ${e.message}`);
    }
  }
  if (status === "authorized" && provider.simulated && !doc.xmlFileId) {
    const xml = Buffer.from(simulatedXml(updated, { reform: await reformActiveForDoc(ctx.store, updated, await getFiscalConfig(ctx.store, ctx.companyId, doc.branchId)) }));
    const f = await saveFile(ctx, { bucket: "documents", name: `SIMULACAO-${updated.accessKey ?? doc.ref}.xml`, mime: "application/xml", data: xml, entityType: "fiscal_document", entityId: doc.id, kind: "xml", branchId: doc.branchId });
    await ctx.store.update("fiscal_documents", doc.id, { xmlFileId: f.id });
  }
  if (status === "rejected" && doc.cancelRequestedAt) {
    // origem já cancelada: documento rejeitado não precisa ser corrigido — descarta
    const disc = await ctx.store.update("fiscal_documents", doc.id, { status: "discarded", statusMessage: `Descartado: origem cancelada e documento rejeitado (${r.message ?? ""}).` });
    await addEvent(ctx, doc.id, "discard", "discarded", "Origem cancelada; documento rejeitado descartado.");
    await resolveOccurrence(ctx.store, `fiscal:${doc.id}`);
    await syncOrigin(ctx, disc);
    return disc;
  }
  if (["rejected", "denied", "error"].includes(status)) await raiseFiscalIssue(ctx, updated, r.message ?? DOC_STATUS_LABEL[status]);
  if (["authorized", "cancelled", "unused", "discarded"].includes(status)) await resolveOccurrence(ctx.store, `fiscal:${doc.id}`);
  if (status === "authorized" && (updated.model === "nfce" || updated.model === "nfe") && updated.originType === "sale" && doc.status !== "authorized") await draftPendingReturns(ctx, updated);
  if (status === "authorized") {
    try {
      await applyDocumentEffects(ctx, await ctx.store.getOrThrow("fiscal_documents", doc.id));
    } catch (e: any) {
      await addEvent(ctx, doc.id, "effects", "error", `Falha ao aplicar efeitos: ${e.message}`);
      await raiseFiscalIssue(ctx, updated, `Documento autorizado, mas os efeitos (estoque/financeiro) falharam: ${e.message}`);
    }
    // envio automático do XML ao destinatário (parâmetro da configuração fiscal)
    const cfgAuto = await getFiscalConfig(ctx.store, ctx.companyId, doc.branchId);
    const to = updated.recipient?.email;
    if (cfgAuto?.autoEmail && to && !doc.authorizedAt && !doc.cancelRequestedAt) {
      await enqueue(ctx.store, { type: "fiscal.email", payload: { documentId: doc.id, to, branchId: doc.branchId }, dedupeKey: `fiscal-email:${doc.id}:auto`, companyId: ctx.companyId });
    }
    // origem cancelada enquanto processava: cancela após a autorização
    if (doc.cancelRequestedAt) {
      await enqueue(ctx.store, { type: "fiscal.cancel", payload: { documentId: doc.id, justification: doc.cancelReason ?? "Cancelamento solicitado pela origem da operação.", branchId: doc.branchId }, dedupeKey: `fiscal-cancel:${doc.id}`, companyId: ctx.companyId });
    }
  }
  await syncOrigin(ctx, updated);
  return ctx.store.getOrThrow("fiscal_documents", doc.id);
}

/** XML de simulação; `opts.reform` (adesão vigente) inclui os grupos IBS/CBS/IS dos itens que os têm. */
export function simulatedXml(doc: Doc, opts: { reform?: boolean } = {}) {
  const esc = (s: any) => String(s ?? "").replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);
  const items = (doc.items ?? []).map((i: any) => `    <item n="${i.seq}" codigo="${esc(i.code)}" ncm="${esc(i.ncm)}" cfop="${esc(i.cfop)}" qtd="${i.qty / QTY}" valor="${(i.total / 100).toFixed(2)}"${i.xPed ? ` xPed="${esc(i.xPed)}"${i.nItemPed ? ` nItemPed="${i.nItemPed}"` : ""}` : ""}>${esc(i.description)}${(i.rastro ?? []).map((r: FiscalRastro) => `<rastro nLote="${esc(r.nLote)}" qLote="${r.qLote / QTY}"${r.dFab ? ` dFab="${r.dFab}"` : ""}${r.dVal ? ` dVal="${r.dVal}"` : ""}/>`).join("")}${opts.reform && i.ibsCbs ? reformXmlItem(i.ibsCbs) : ""}${completeXmlItem(i.tc)}${i.ipi ? `<ipi cst="${esc(i.ipi.cst)}" cEnq="${esc(i.ipi.enq)}" vBC="${(i.ipi.base / 100).toFixed(2)}" pIPI="${(i.ipi.rateBps / 100).toFixed(2)}" vIPI="${(i.ipi.value / 100).toFixed(2)}"/>` : ""}</item>`).join("\n");
  const credMsg = doc.model === "nfe" ? simplesCreditMessage(doc.items ?? []) : null;
  const s = doc.service;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- SIMULAÇÃO INTERCERT — DOCUMENTO SEM VALIDADE FISCAL. Não substitui o XML autorizado pela SEFAZ/prefeitura. -->
<documentoSimulado modelo="${doc.model}" ref="${esc(doc.ref)}" numero="${doc.number ?? ""}" serie="${esc(doc.series)}" chave="${esc(doc.accessKey)}" protocolo="${esc(doc.protocol)}" ambiente="simulacao">
  <emissao>${esc(doc.issuedAt)}</emissao>
  <autorizacao>${esc(doc.authorizedAt ?? nowIso())}</autorizacao>
  <destinatario nome="${esc(doc.recipientName)}" doc="${esc(doc.recipientDoc)}"/>
  <natureza>${esc(doc.nature)}</natureza>
${s ? `  <servico item="${esc(s.serviceListItem)}" rps="${esc(doc.rpsNumber)}" valor="${((s.amount ?? 0) / 100).toFixed(2)}" iss="${((s.iss ?? 0) / 100).toFixed(2)}" liquido="${((s.net ?? 0) / 100).toFixed(2)}">${esc(s.description)}</servico>\n${s.ibsCbs ? `  <reformaServico nbs="${esc(s.nbs)}" cIndOp="${esc(s.indOp)}">${reformXmlItem(s.ibsCbs)}</reformaServico>\n` : ""}` : ""}  <itens>
${items}
  </itens>
${opts.reform ? reformXmlTotals(doc.items ?? []) : ""}${completeXmlTotals(doc.items ?? [])}${credMsg ? `  <infCpl>${esc(credMsg)}</infCpl>\n` : ""}  <total>${((doc.total ?? 0) / 100).toFixed(2)}</total>
</documentoSimulado>`;
}

async function providerForDoc(ctx: Ctx, doc: Doc) {
  const cfg = await getFiscalConfig(ctx.store, ctx.companyId, doc.branchId);
  const provider = providerFor(ctx.store, cfg ? ({ ...cfg, provider: doc.provider ?? cfg.provider } as Doc) : null);
  return { cfg, provider };
}

/** Referência inexistente no provedor (nunca recebida): não há autorização possível para ela. */
const refNotFound = (q: ProviderResult) => q.status === "error" && (q.httpStatus === 404 || q.statusCode === "404");

/**
 * Documento já enviado (attempts > 0) pode estar autorizado no provedor mesmo com erro/timeout local:
 * consulta a referência ANTES de qualquer decisão (reenviar, rebaixar para pendente, descartar).
 *  - "active": o provedor tem o documento (autorizado/processando/cancelado/denegado) — resultado aplicado;
 *  - "absent": certeza de que não há autorização (nunca enviado, rejeitado ou referência inexistente);
 *  - "unknown": não foi possível confirmar (sem credencial, indisponível) — nada pode ser descartado.
 */
async function probeSent(ctx: Ctx, doc: Doc, cfg: Doc | null, provider: FiscalProvider | null): Promise<{ doc: Doc; state: "active" | "absent" | "unknown" }> {
  if (!((doc.attempts ?? 0) > 0)) return { doc, state: "absent" };
  if (!provider) return { doc, state: "unknown" };
  let q: ProviderResult;
  try {
    q = await provider.query(doc.model, doc.ref, { nfseStandard: cfg?.nfseStandard });
  } catch {
    return { doc, state: "unknown" };
  }
  if (["authorized", "processing", "cancelled", "denied"].includes(q.status)) return { doc: await applyResult(ctx, doc, q, "query", provider), state: "active" };
  if (q.status === "rejected" || refNotFound(q)) return { doc, state: "absent" };
  return { doc, state: "unknown" };
}

/** Outro documento ATIVO (autorizado ou em processamento no provedor) para a mesma operação de origem. */
async function activeSibling(ctx: Ctx, doc: Doc): Promise<Doc | null> {
  if (!doc.originId || !OPERATION_ORIGINS.includes(doc.originType)) return null;
  const sibs = await listAll(ctx.store, "fiscal_documents", { filters: [["eq", "originType", doc.originType], ["eq", "originId", doc.originId]] });
  return sibs.find((d) => d.id !== doc.id && d.companyId === doc.companyId && ["authorized", "processing"].includes(d.status)) ?? null;
}

/** Envio considerado interrompido (sem gravar a tentativa) após este intervalo — o provedor responde em até 30 s. */
const SEND_CLAIM_STALE_MS = 5 * 60000;
/** Espera máxima da tarefa por um mesmo detentor do envio: além disso para de reagendar e alerta (nunca reagenda sem fim). */
const SEND_BUSY_MAX_WAIT_MS = 3 * SEND_CLAIM_STALE_MS;

/** Marca de tempo vencida (ou inválida, ou adiantada além da validade — relógio fora de sincronia): não segura o envio. */
function claimExpired(iso: unknown) {
  const t = new Date(String(iso ?? "")).getTime();
  return !Number.isFinite(t) || Math.abs(Date.now() - t) > SEND_CLAIM_STALE_MS;
}

type SendClaim = { kind: "ok" } | { kind: "busy"; holder: string } | { kind: "done" } | { kind: "skip" };

/**
 * Reivindicação única da tentativa de envio (id determinístico por documento + nº da tentativa):
 * envios concorrentes do mesmo documento não disputam numeração nem perdem a contagem de tentativas.
 * Reivindicação parada sem registrar a tentativa — "failed" (falha antes do registro: nada foi enviado) ou "running"
 * além da validade (processo interrompido) — é retomada por um único processo: a retomada é reivindicada por um registro
 * próprio (id por documento + tentativa + episódio). Retomada também parada além da validade, e "abandoned" (versão
 * anterior: quem a abandonou seguiu para a tentativa seguinte), consomem a tentativa ("skip": a próxima tentativa passa
 * pela mesma reivindicação/retomada única — sem envio em paralelo a ela). "busy" só enquanto o detentor está na validade.
 */
async function claimSend(ctx: Ctx, docId: string, attempt: number): Promise<SendClaim> {
  const id = detId("fiscalsend", docId, attempt);
  try {
    await ctx.store.create("operations", { companyId: ctx.companyId, type: "fiscal.send", status: "running", entityType: "fiscal_document", entityId: docId, createdBy: ctx.user.id, result: { claimedAt: nowIso() } }, id);
    return { kind: "ok" };
  } catch (e) {
    if (!isConflict(e)) throw e;
  }
  const claim = await ctx.store.get("operations", id);
  if (!claim) return { kind: "busy", holder: id };
  if (claim.status === "done") {
    // tentativa concluída por outro processo: devolve a situação atual; sem registro no documento, a tentativa está consumida
    const cur = await ctx.store.get("fiscal_documents", docId);
    return (cur?.attempts ?? 0) >= attempt ? { kind: "done" } : { kind: "skip" };
  }
  if (claim.status === "abandoned") return { kind: "skip" };
  const claimedAt = claim.result?.claimedAt ?? claim.createdAt;
  let episode: Array<string | number> | null = null;
  if (claim.status === "failed") episode = [Number(claim.result?.failures ?? 1)];
  else if (claim.status === "running" && claimExpired(claimedAt)) episode = ["stale", String(claimedAt)];
  if (!episode) return { kind: "busy", holder: `${id}:${claimedAt}` };
  const retakeId = detId("fiscalsend-retake", docId, attempt, ...episode);
  try {
    await ctx.store.create("operations", { companyId: ctx.companyId, type: "fiscal.send_retake", status: "done", entityType: "fiscal_document", entityId: docId, createdBy: ctx.user.id, result: { retakenAt: nowIso(), from: claim.status } }, retakeId);
  } catch (e2) {
    if (!isConflict(e2)) throw e2;
    // outro processo já retomou este episódio: aguarda enquanto a retomada está na validade; parada além dela, consome a tentativa
    const retake = await ctx.store.get("operations", retakeId);
    if (retake && claimExpired(retake.result?.retakenAt ?? retake.createdAt)) return { kind: "skip" };
    return { kind: "busy", holder: retakeId };
  }
  await ctx.store.update("operations", id, { status: "running", error: null, result: { ...(claim.result ?? {}), claimedAt: nowIso(), retakes: Number(claim.result?.retakes ?? 0) + 1 } });
  return { kind: "ok" };
}

/**
 * Transmite (ou consulta antes de reenviar) o documento. `onBusy`: chamado quando outro processo detém o envio desta
 * tentativa (com a identificação do detentor) — a tarefa em segundo plano reagenda em vez de concluir.
 */
export async function transmitDocument(ctx: Ctx, documentId: string, opts: { onBusy?: (holder: string) => void; offlineReason?: string } = {}) {
  let doc = await ctx.store.getOrThrow("fiscal_documents", documentId);
  assert(doc.companyId === ctx.companyId, "Documento de outra empresa.");
  if (FINAL.includes(doc.status)) return doc;
  // registro de inutilização não é transmitido como documento (repita a inutilização da faixa)
  if (doc.originType === "disable") return doc;
  const company = await ctx.store.getOrThrow("companies", doc.companyId);
  const branch = doc.branchId ? await ctx.store.get("branches", doc.branchId) : null;
  const { cfg, provider } = await providerForDoc(ctx, doc);
  // Já enviado antes (ex.: timeout): consulta a referência antes de reenviar ou rebaixar a situação
  const probe = await probeSent(ctx, doc, cfg, provider);
  if (probe.state === "active") {
    if (probe.doc.status === "processing") {
      const n = Date.now();
      await enqueue(ctx.store, { type: "fiscal.query", payload: { documentId: doc.id, branchId: doc.branchId }, dedupeKey: `fiscal-query:${doc.id}:${n}`, companyId: ctx.companyId, runAt: new Date(n + 20000).toISOString() });
    }
    return probe.doc;
  }
  const absent = probe.state === "absent";
  /** Não transmite: "pendente" só quando é certo que não há autorização no provedor; senão permanece em erro (consulta antes de descartar). */
  const hold = async (message: string) => {
    const status = absent ? "pending" : "error";
    const msg = absent ? message : `${message} Documento já enviado antes e sem confirmação do provedor: consulte a situação antes de descartar.`;
    // fora da fila retida: a marca de contingência (retenção interna, nunca enviado) deixa de valer
    const leftQueue = (doc.attempts ?? 0) === 0 && doc.contingency ? { contingency: false } : {};
    doc = await ctx.store.update("fiscal_documents", doc.id, { status, statusMessage: msg.slice(0, 4000), ...leftQueue });
    await addEvent(ctx, doc.id, "validation", status, msg);
    await raiseFiscalIssue(ctx, doc, msg);
    await syncOrigin(ctx, doc);
    return doc;
  };
  // origem cancelada antes da autorização: nunca reenvia — descarta se confirmado que não há autorização
  if (doc.cancelRequestedAt) {
    if (absent) {
      const disc = await ctx.store.update("fiscal_documents", doc.id, { status: "discarded", statusMessage: "Descartado: operação de origem cancelada e documento sem autorização no provedor." });
      await addEvent(ctx, doc.id, "discard", "discarded", "Origem cancelada; consulta ao provedor confirmou que não há autorização — documento descartado.");
      await resolveOccurrence(ctx.store, `fiscal:${doc.id}`);
      await syncOrigin(ctx, disc);
      return disc;
    }
    doc = await ctx.store.update("fiscal_documents", doc.id, { status: "error", statusMessage: "Operação de origem cancelada: aguardando confirmar a situação no provedor antes de descartar (nova consulta automática)." });
    await addEvent(ctx, doc.id, "query", "error", "Situação no provedor não confirmada; o documento não será reenviado. Nova consulta agendada.");
    const n = Date.now();
    await enqueue(ctx.store, { type: "fiscal.transmit", payload: { documentId: doc.id, branchId: doc.branchId }, dedupeKey: `fiscal-transmit:${doc.id}:cancelcheck-${Math.floor(n / 300000)}`, companyId: ctx.companyId, runAt: new Date(n + 5 * 60000).toISOString() });
    await syncOrigin(ctx, doc);
    return doc;
  }
  if (!cfg || !provider) return hold(credentialMessage(cfg));
  // cópia assinada guardada (ou envio sem resposta confirmada): a nota segue exatamente como está
  const frozen = !absent || (await signedCopyKept(ctx.store, doc));
  if (!frozen) doc = await fillNfseCodes(ctx, doc, cfg);
  const issues = [...validateDocument(doc, company, branch), ...(frozen ? [] : await nfseReformIssues(ctx.store, doc, cfg))];
  if (issues.length) return hold(issues.join(" "));
  // uma operação → um documento fiscal ativo (ex.: NFC-e liberada da contingência depois de NF-e autorizada para a mesma venda)
  const dup = await activeSibling(ctx, doc);
  if (dup)
    return hold(
      `Já existe ${MODEL_LABEL[dup.model]} ${dup.number ? "nº " + dup.number : dup.ref} ${DOC_STATUS_LABEL[dup.status].toLowerCase()} para esta operação (${ORIGIN_LABEL[doc.originType] ?? doc.originType}). Cancele-a antes de transmitir este documento, ou descarte este documento.`,
    );
  // etapa 10, item c — trava de produção na Focus NFe: a mesma regra de liberação do SEFAZ direto (por filial e modelo)
  if (provider.id === "focusnfe") {
    const { focusProductionRefusal, emitterCnpj } = await import("./production-release");
    const refused = await focusProductionRefusal(ctx.store, { companyId: ctx.companyId, branchId: doc.branchId ?? null, model: doc.model, environment: (provider as { environment?: string }).environment, cnpj: emitterCnpj(company, branch) });
    if (refused) {
      await audit(ctx, { module: "fiscal", action: "document.production_refused", entityType: "fiscal_document", entityId: doc.id, summary: `Emissão em produção pela Focus NFe recusada: ${refused.message}`.slice(0, 480), result: "failure", branchId: doc.branchId });
      return hold(refused.message);
    }
  }
  // contingência com QR Code: só para NFC-e que comprovadamente não está na SEFAZ, pela configuração da filial ou por
  // pedido nesta nota (com XML anterior gravado, o provedor segue o caminho normal — nunca duas notas)
  const offlineReason = doc.model === "nfce" && absent && provider.issueOffline ? (opts.offlineReason ?? (offlineQrOn(cfg) ? (cfg.contingencyReason ?? "SEFAZ indisponível") : null)) : null;
  // verificação prévia de disponibilidade (parâmetro): não envia se o último teste (≤10 min) falhou ou o novo teste falhar
  if (cfg.checkAvailability && !offlineReason) {
    const fresh = cfg.lastTestAt && Date.now() - new Date(cfg.lastTestAt).getTime() < 10 * 60000;
    let ok = fresh ? !["error", "unavailable", "not_configured"].includes(cfg.connectionStatus) : true;
    let msg = cfg.lastTestResult ?? "";
    if (!fresh) {
      try {
        const r = await provider.test(onlyDigits(branch?.cnpj ?? company.cnpj));
        ok = r.ok;
        msg = r.message;
      } catch (e: any) {
        ok = false;
        msg = e.message;
      }
      await ctx.store.update("fiscal_configs", cfg.id, { lastTestAt: nowIso(), lastTestResult: msg.slice(0, 500), connectionStatus: ok ? (provider.simulated ? "simulated" : "operational") : "error" });
    }
    if (!ok) {
      doc = await ctx.store.update("fiscal_documents", doc.id, { status: "error", statusMessage: `Verificação prévia: serviço indisponível — documento não enviado (${msg}).`.slice(0, 1000), lastAttemptAt: nowIso() });
      await addEvent(ctx, doc.id, "validation", "error", `Verificação de disponibilidade falhou: ${msg}`);
      await raiseFiscalIssue(ctx, doc, `Serviço fiscal indisponível na verificação prévia: ${msg}`);
      await syncOrigin(ctx, doc);
      const n = Date.now();
      await enqueue(ctx.store, { type: "fiscal.transmit", payload: { documentId: doc.id, branchId: doc.branchId }, dedupeKey: `fiscal-transmit:${doc.id}:avail-${Math.floor(n / 60000)}`, companyId: ctx.companyId, runAt: new Date(n + 5 * 60000).toISOString() });
      return doc;
    }
  }
  // reivindicação da tentativa: só um processo numera e envia; os demais devolvem a situação atual
  let attempt = (doc.attempts ?? 0) + 1;
  for (let skipped = 0; ; skipped++) {
    if (skipped >= 50) throw new BusinessError("Não foi possível reservar uma tentativa de envio para o documento (tentativas anteriores interrompidas). Tente novamente.", "send_claim");
    const c = await claimSend(ctx, doc.id, attempt);
    if (c.kind === "ok") break;
    if (c.kind === "busy") opts.onBusy?.(c.holder);
    if (c.kind !== "skip") return ctx.store.getOrThrow("fiscal_documents", doc.id);
    attempt++;
  }
  const claimId = detId("fiscalsend", doc.id, attempt);
  let payload: ReturnType<typeof toProviderPayload>;
  try {
    doc = await ensureNumber(ctx, doc, cfg);
    doc = await refreshNfceIssueTime(ctx, doc, absent);
    const reform = doc.model === "nfse" ? await nfseReformActive(ctx.store, doc, cfg) : await reformActiveForDoc(ctx.store, doc, cfg);
    if (!frozen) doc = doc.model === "nfse" ? await applyNfseReform(ctx, doc, reform) : await applyReformDate(ctx, doc, company, reform);
    payload = toProviderPayload(doc, company, branch, cfg, { reform });
    // retenção interna da contingência termina no primeiro envio: "contingência" passa a refletir só o retorno do provedor
    await ctx.store.update("fiscal_documents", doc.id, { status: "processing", attempts: attempt, lastAttemptAt: nowIso(), ...((doc.attempts ?? 0) === 0 && doc.contingency ? { contingency: false } : {}) });
  } catch (e: any) {
    // falha antes de registrar a tentativa (nada enviado): libera a reivindicação para a próxima execução reaproveitá-la
    const claim = await ctx.store.get("operations", claimId).catch(() => null);
    await ctx.store
      .update("operations", claimId, { status: "failed", error: String(e?.message ?? e).slice(0, 2000), result: { ...(claim?.result ?? {}), failures: Number(claim?.result?.failures ?? 0) + 1, failedAt: nowIso() } })
      .catch(() => undefined);
    throw e;
  }
  const t0 = Date.now();
  let r: ProviderResult;
  try {
    r = offlineReason ? await provider.issueOffline!(doc.ref, payload, offlineReason) : await provider.send(doc.model, doc.ref, payload, { nfseStandard: cfg.nfseStandard });
  } catch (e: any) {
    r = { status: "error", message: `Falha de comunicação: ${e.message}` };
  }
  await logIntegration(ctx.store, { companyId: ctx.companyId, branchId: doc.branchId, kind: doc.model === "nfse" ? "fiscal_nfse" : "fiscal_nfe", action: `send_${doc.model}`, status: r.status === "error" ? "failure" : "success", message: `${doc.ref}: ${r.message ?? r.status}`, durationMs: Date.now() - t0 });
  const current = await ctx.store.getOrThrow("fiscal_documents", doc.id);
  await addEvent(ctx, doc.id, "request", "processing", `Envio nº ${attempt} ao provedor (${provider.simulated ? "simulação" : provider.id})`, payload);
  const updated = await applyResult(ctx, current, r, "send", provider);
  await ctx.store.update("operations", claimId, { status: "done", result: { status: updated.status } }).catch(() => undefined);
  if (updated.status === "processing" || updated.status === "error") {
    const next = (updated.attempts ?? attempt) + 1;
    await enqueue(ctx.store, {
      type: updated.status === "processing" ? "fiscal.query" : "fiscal.transmit",
      payload: { documentId: doc.id, branchId: doc.branchId },
      dedupeKey: `fiscal-${updated.status === "processing" ? "query" : "transmit"}:${doc.id}:${next}`,
      companyId: ctx.companyId,
      runAt: new Date(Date.now() + Math.min(300, next * next * 5) * 1000).toISOString(),
    });
  }
  return updated;
}

/** Atraso a partir do qual a NFC-e nunca enviada recebe a hora do envio (a SEFAZ recusa a normal com mais de 5 min: 704). */
const NFCE_STALE_MS = 2 * 60000;

/**
 * Hora de emissão da NFC-e que esperou para sair (fila manual, falha antes do envio, tarefa atrasada) ou que foi recusada
 * e vai de novo com XML novo: passa a ser a do envio de verdade. A hora da venda não muda e a anterior fica no histórico.
 * Nunca muda se a nota pode estar na SEFAZ, se há XML assinado que será reenviado igual, ou se foi emitida em
 * contingência off-line: a hora faz parte do DANFCE que está com o cliente.
 */
async function refreshNfceIssueTime(ctx: Ctx, doc: Doc, absent: boolean): Promise<Doc> {
  if (doc.model !== "nfce" || !absent) return doc;
  if (offlineKey(doc) || (doc.contingency && (doc.attempts ?? 0) > 0)) return doc;
  if (doc.provider === "sefaz") {
    const st = await ctx.store.get("fiscal_sefaz_state", detId("sefazstate", doc.ref));
    if (st && (st.status !== "rejected" || Number(st.data?.tpEmis) === 9)) return doc;
  }
  const before = doc.issuedAt ? new Date(doc.issuedAt).getTime() : 0;
  if (Date.now() - before <= NFCE_STALE_MS) return doc;
  const updated = await ctx.store.update("fiscal_documents", doc.id, { issuedAt: nowIso() });
  await addEvent(ctx, doc.id, "issue_time", doc.status, `Hora de emissão atualizada para a do envio (antes: ${doc.issuedAt ?? "—"}). A hora da venda não muda.`);
  return updated;
}

/** Emite com QR Code a NFC-e que está só guardada na fila (a mercadoria vai sair). */
export async function issueHeldOffline(ctx: Ctx, documentId: string) {
  requireAction(ctx, "fiscal.issue");
  const doc = await ctx.store.getOrThrow("fiscal_documents", documentId);
  assertDocScope(ctx, doc);
  const { cfg, provider } = await providerForDoc(ctx, doc);
  assert(heldWithoutNote(doc), "Só a NFC-e ainda não enviada e não emitida pode ser emitida com QR Code.");
  assert(provider?.issueOffline, "A emissão com QR Code em contingência só existe no caminho “SEFAZ direto”.");
  await audit(ctx, { module: "fiscal", action: "document.issue_offline", entityType: "fiscal_document", entityId: doc.id, summary: "NFC-e da fila emitida em contingência com QR Code", branchId: doc.branchId });
  let busy = false;
  const r = await transmitDocument(ctx, doc.id, { offlineReason: cfg?.contingencyReason || "SEFAZ indisponível", onBusy: () => (busy = true) });
  assert(!busy, "Esta nota já está sendo enviada por outra tarefa. Aguarde alguns segundos e consulte a situação.", "send_busy");
  return r;
}

/** Consulta manual/por tarefa: exige permissão de emissão e o documento da empresa/filial ativas (a consulta altera a situação e aplica efeitos). */
export async function queryDocument(ctx: Ctx, documentId: string) {
  requireAction(ctx, "fiscal.issue");
  const doc = await ctx.store.getOrThrow("fiscal_documents", documentId);
  assertDocScope(ctx, doc);
  assert(doc.originType !== "disable", DISABLE_RECORD_MSG, "disable_record");
  return queryLoaded(ctx, doc);
}

async function queryLoaded(ctx: Ctx, doc: Doc) {
  const { cfg, provider } = await providerForDoc(ctx, doc);
  assert(provider, "Provedor fiscal indisponível (configuração ou credencial ausente).");
  if ((doc.attempts ?? 0) === 0) throw new BusinessError("Documento ainda não foi transmitido ao provedor — não há o que consultar.", "not_sent");
  let r: ProviderResult;
  try {
    r = await provider!.query(doc.model, doc.ref, { nfseStandard: cfg?.nfseStandard });
  } catch (e: any) {
    r = { status: "error", message: `Falha na consulta: ${e.message}` };
  }
  // consulta sem resposta válida (comunicação/referência inexistente) não rebaixa documento autorizado, cancelado ou rejeitado
  if (r.status === "error" && [...FINAL, "rejected"].includes(doc.status)) {
    await addEvent(ctx, doc.id, "query", doc.status, `Consulta sem resposta válida (situação mantida): ${r.message}`);
    return doc;
  }
  const updated = await applyResult(ctx, doc, r, "query", provider!);
  if (updated.status === "processing") {
    const n = Date.now();
    await enqueue(ctx.store, { type: "fiscal.query", payload: { documentId: doc.id, branchId: doc.branchId }, dedupeKey: `fiscal-query:${doc.id}:${n}`, companyId: ctx.companyId, runAt: new Date(n + 20000).toISOString() });
  }
  return updated;
}

/** Retransmissão manual: reenfileira com a mesma referência (sem novo documento). Mesmas checagens de "Transmitir". */
export async function retransmit(ctx: Ctx, documentId: string) {
  requireAction(ctx, "fiscal.issue");
  const doc = await ctx.store.getOrThrow("fiscal_documents", documentId);
  assertDocScope(ctx, doc);
  assert(doc.originType !== "disable", DISABLE_RECORD_MSG, "disable_record");
  assert(RETRANSMITTABLE.includes(doc.status), `Documento ${DOC_STATUS_LABEL[doc.status]} não pode ser retransmitido.`);
  // mesma checagem de estoque do "Transmitir" (submitDraft) para NF-e que baixa estoque na autorização
  if (doc.model === "nfe" && doc.effects?.stock && !doc.effects?.appliedAt && doc.operationType !== "entrada" && ["draft", "pending", "rejected"].includes(doc.status)) await checkStockForEffects(ctx, doc);
  await ctx.store.update("fiscal_documents", doc.id, { status: "queued" });
  await addEvent(ctx, doc.id, "retry", "queued", `Retransmissão solicitada por ${ctx.user.name} (mesma referência ${doc.ref})`);
  await audit(ctx, { module: "fiscal", action: "document.retransmit", entityType: "fiscal_document", entityId: doc.id, summary: `${MODEL_LABEL[doc.model]} ${doc.number ? "nº " + doc.number : doc.ref} retransmitida (mesma referência)`, branchId: doc.branchId, related: doc.originId ? [`${doc.originType}:${doc.originId}`] : [] });
  return transmitDocument(ctx, doc.id);
}

/** Retransmissão/consulta em lote (fila de pendentes e contingência) da filial ativa. Nunca cria documento novo. */
export async function retransmitBatch(ctx: Ctx, input: { model: FiscalModel; branchId?: string | null; ids?: string[] }) {
  requireAction(ctx, "fiscal.issue");
  const branchId = requireBranch(ctx);
  assert(!input.branchId || input.branchId === branchId, "Documento de outra filial: selecione a filial no topo da tela.", "branch_mismatch");
  const filters: any[] = [["eq", "companyId", ctx.companyId], ["eq", "branchId", branchId], ["eq", "model", input.model], ["eq", "status", ["queued", "error", "pending", "processing"]]];
  let docs = (await listAll(ctx.store, "fiscal_documents", { filters })).filter((d) => d.originType !== "disable");
  if (input.ids?.length) docs = docs.filter((d) => input.ids!.includes(d.id));
  const out: Array<{ id: string; before: string; after: string }> = [];
  for (const d of docs) {
    try {
      const r = d.status === "processing" ? await queryDocument(ctx, d.id) : await retransmit(ctx, d.id);
      out.push({ id: d.id, before: d.status, after: r.status });
    } catch (e: any) {
      out.push({ id: d.id, before: d.status, after: `falha: ${e.message}` });
    }
  }
  await audit(ctx, { module: "fiscal", action: "document.batch_retransmit", entityType: "fiscal_document", entityId: null, summary: `Retransmissão em lote de ${MODEL_LABEL[input.model]}: ${out.length} documento(s)`, after: { results: out.slice(0, 50) }, branchId });
  return out;
}

async function releaseContingencyQueue(ctx: Ctx, branchId: string | null, withQr = false) {
  const filters: any[] = [["eq", "companyId", ctx.companyId], ["eq", "model", "nfce"], ["eq", "status", "queued"], ["eq", "contingency", true]];
  if (branchId) filters.push(["eq", "branchId", branchId]);
  const docs = await listAll(ctx.store, "fiscal_documents", { filters });
  for (const d of docs) {
    await addEvent(ctx, d.id, "contingency_release", "queued", withQr ? "Contingência com QR Code ativada: a nota que estava na fila será emitida." : "Contingência encerrada: documento liberado para transmissão.");
    await enqueue(ctx.store, { type: "fiscal.transmit", payload: { documentId: d.id, branchId: d.branchId }, dedupeKey: `fiscal-transmit:${d.id}:release-${Date.now()}`, companyId: ctx.companyId });
  }
  return docs.length;
}

/** Prazo de cancelamento (parametrizável): NF-e em horas, NFC-e em minutos a partir da autorização. */
export function cancelWindow(doc: Doc, cfg: Doc | null): { allowed: boolean; until: string | null; reason?: string } {
  if (doc.status !== "authorized") return { allowed: false, until: null, reason: `Documento ${DOC_STATUS_LABEL[doc.status] ?? doc.status}.` };
  if (doc.model === "nfse") return { allowed: true, until: null };
  const base = new Date(doc.authorizedAt ?? doc.issuedAt).getTime();
  const ms = doc.model === "nfce" ? (cfg?.nfceCancelMinutes ?? 30) * 60000 : (cfg?.nfeCancelHours ?? 24) * 3600000;
  const until = new Date(base + ms).toISOString();
  if (Date.now() > base + ms)
    return { allowed: false, until, reason: `Prazo de cancelamento encerrado em ${new Date(until).toLocaleString("pt-BR", { timeZone: process.env.APP_TIMEZONE || "America/Sao_Paulo" })}. Emita NF-e de devolução/entrada para estornar a operação.` };
  return { allowed: true, until };
}

/** `goodsLeft` (NFC-e): resposta da tela a “a mercadoria já saiu?”. Se saiu, o cancelamento é recusado em qualquer prazo. */
export async function cancelDocument(ctx: Ctx, documentId: string, justification: string, opts: { goodsLeft?: boolean } = {}) {
  requireAction(ctx, "fiscal.cancel");
  const doc0 = await ctx.store.getOrThrow("fiscal_documents", documentId);
  assertDocScope(ctx, doc0);
  // pedido de inutilização com erro pode ter sido homologado: a consulta por referência de documento não o comprova
  assert(doc0.originType !== "disable", DISABLE_RECORD_MSG, "disable_record");
  assert(justification?.trim().length >= 15, "Justificativa deve ter ao menos 15 caracteres.");
  assert(justification.trim().length <= 255, "Justificativa deve ter no máximo 255 caracteres.");
  let doc = doc0;
  // rejeição é retorno definitivo; nunca enviado não existe no provedor
  let absent = (doc.attempts ?? 0) === 0 || doc.status === "rejected";
  if (!absent && !FINAL.includes(doc.status)) {
    // já enviado (pendente, na fila, erro ou processando): confirma a situação no provedor ANTES de descartar (pode ter sido autorizado)
    const { cfg, provider } = await providerForDoc(ctx, doc);
    const p = await probeSent(ctx, doc, cfg, provider);
    doc = p.doc;
    if (p.state === "unknown") throw new BusinessError("Não foi possível confirmar a situação do documento no provedor. Consulte novamente antes de cancelar/descartar.", "unknown_state");
    if (p.state === "absent") absent = true;
    else if (doc.status === "processing") throw new BusinessError("Documento em processamento no provedor: aguarde o retorno e consulte antes de cancelar/descartar.", "unknown_state");
    else if (doc.status === "authorized")
      throw new BusinessError(`O provedor informou que o documento está AUTORIZADO (protocolo ${doc.protocol ?? "—"}); a situação foi atualizada. Para anulá-lo, use “Cancelar” dentro do prazo.`, "authorized_at_provider");
  }
  if (absent && !FINAL.includes(doc.status) && doc.status !== "processing" && !doc.protocol) {
    // nota com QR Code já impressa e depois recusada: com a mercadoria na rua, corrige e reenvia — nunca descarta
    assert(!(offlineKey(doc) && opts.goodsLeft), GOODS_LEFT_DISCARD_TEXT, "goods_left");
    const updated = await ctx.store.update("fiscal_documents", doc.id, { status: "discarded", statusMessage: `Descartado sem autorização: ${justification}`, cancelReason: justification });
    await addEvent(ctx, doc.id, "discard", "discarded", justification);
    await resolveOccurrence(ctx.store, `fiscal:${doc.id}`);
    await audit(ctx, { module: "fiscal", action: "document.discard", entityType: "fiscal_document", entityId: doc.id, summary: `${MODEL_LABEL[doc.model]} ${doc.number ? "nº " + doc.number : doc.ref} descartada (não autorizada)${doc.number ? " — número deve ser inutilizado" : ""}`, reason: justification, branchId: doc.branchId });
    await syncOrigin(ctx, updated);
    return updated;
  }
  if (doc.status === "cancelled") return doc;
  const { cfg, provider } = await providerForDoc(ctx, doc);
  assert(!(doc.model === "nfce" && opts.goodsLeft), GOODS_LEFT_TEXT, "goods_left");
  const w = cancelWindow(doc, cfg);
  assert(w.allowed, `Documento não pode ser cancelado: ${w.reason}`, "cancel_window");
  assert(provider, "Provedor fiscal indisponível para cancelamento.");
  let r: ProviderResult;
  try {
    r = await provider!.cancel(doc.model, doc.ref, justification.trim(), { nfseStandard: cfg?.nfseStandard });
  } catch (e: any) {
    r = { status: "error", message: `Falha de comunicação: ${e.message}` };
  }
  await logIntegration(ctx.store, { companyId: ctx.companyId, branchId: doc.branchId, kind: doc.model === "nfse" ? "fiscal_nfse" : "fiscal_nfe", action: `cancel_${doc.model}`, status: r.status === "cancelled" ? "success" : "failure", message: `${doc.ref}: ${r.message ?? r.status}` });
  if (r.status !== "cancelled") {
    await addEvent(ctx, doc.id, "cancel", "error", r.message ?? "Cancelamento não homologado", { justificativa: justification }, r.raw);
    throw new BusinessError(`Cancelamento não homologado: ${r.message ?? r.status}. O documento permanece autorizado.`, "cancel_failed");
  }
  await ctx.store.update("fiscal_documents", doc.id, { cancelReason: justification.trim() });
  if (doc.model === "nfce" && opts.goodsLeft === false) await addEvent(ctx, doc.id, "goods_check", "authorized", `${ctx.user.name} declarou que a mercadoria não saiu da loja.`);
  const updated = await applyResult(ctx, doc, r, "cancel", provider!);
  await reverseDocumentEffects(ctx, updated, justification);
  await audit(ctx, { module: "fiscal", action: "document.cancel", entityType: "fiscal_document", entityId: doc.id, summary: `${MODEL_LABEL[doc.model]} nº ${doc.number ?? doc.rpsNumber ?? ""} cancelada`, reason: justification, related: doc.originId ? [`${doc.originType}:${doc.originId}`] : [], branchId: doc.branchId });
  return ctx.store.getOrThrow("fiscal_documents", doc.id);
}

/** Solicitado pela origem (ex.: venda cancelada): cancela se autorizado, descarta se não transmitido. */
export async function requestCancelForOrigin(ctx: Ctx, originType: string, originId: string, justification: string) {
  const docs = await listAll(ctx.store, "fiscal_documents", { filters: [["eq", "originType", originType], ["eq", "originId", originId]] });
  const just = justification.trim().padEnd(15, ".").slice(0, 255);
  for (const d of docs) {
    if (INACTIVE.includes(d.status)) continue;
    if (d.status === "authorized") {
      await ctx.store.update("fiscal_documents", d.id, { cancelRequestedAt: nowIso(), cancelReason: just });
      await enqueue(ctx.store, { type: "fiscal.cancel", payload: { documentId: d.id, justification: just, branchId: d.branchId }, dedupeKey: `fiscal-cancel:${d.id}`, companyId: ctx.companyId });
      await addEvent(ctx, d.id, "cancel_request", "queued", "Cancelamento solicitado pela origem (operação cancelada) — enfileirado.");
      await notify(ctx.store, { companyId: ctx.companyId, branchId: d.branchId, type: "fiscal_rejected", priority: "high", title: `Cancelar ${MODEL_LABEL[d.model]} nº ${d.number}`, body: "Operação de origem cancelada: o cancelamento fiscal foi enfileirado. Acompanhe o retorno.", link: `/fiscal/${d.model}/${d.id}`, originType: "fiscal_document", originId: d.id, occurrenceKey: `fiscal:${d.id}`, audience: { action: "fiscal.cancel" } }).catch(() => undefined);
    } else if (d.status === "processing" || ((d.attempts ?? 0) > 0 && ["error", "pending", "queued"].includes(d.status))) {
      // já enviado: pode estar autorizado — a transmissão consulta a referência primeiro e descarta só se confirmado que não há autorização
      await ctx.store.update("fiscal_documents", d.id, { cancelRequestedAt: nowIso(), cancelReason: just });
      if (d.status !== "processing") await enqueue(ctx.store, { type: "fiscal.transmit", payload: { documentId: d.id, branchId: d.branchId }, dedupeKey: `fiscal-transmit:${d.id}:cancelcheck`, companyId: ctx.companyId });
      const msg = d.status === "processing"
        ? "Origem cancelada durante o processamento: o cancelamento será enfileirado automaticamente após a autorização."
        : "Origem cancelada após envio sem retorno confirmado: a situação será consultada no provedor — se autorizado, será cancelado; se não, descartado.";
      await addEvent(ctx, d.id, "cancel_request", d.status, msg);
      await raiseFiscalIssue(ctx, d, `Operação cancelada com o documento ainda sem situação final. ${msg}`);
    } else {
      await ctx.store.update("fiscal_documents", d.id, { status: "discarded", statusMessage: "Descartado: origem cancelada antes da autorização.", cancelReason: just });
      await addEvent(ctx, d.id, "discard", "discarded", "Origem cancelada antes da autorização.");
      await resolveOccurrence(ctx.store, `fiscal:${d.id}`);
    }
  }
  if (originType === "sale") {
    const sale = await ctx.store.get("sales", originId);
    const any = sale?.noteModel === "nfe" ? docs.find((d) => d.id === sale.fiscalDocumentId) : docs.find((d) => d.model === "nfce");
    if (any) await syncOrigin(ctx, await ctx.store.getOrThrow("fiscal_documents", any.id));
  }
}

export async function correctionLetter(ctx: Ctx, documentId: string, text: string) {
  requireAction(ctx, "fiscal.issue");
  const doc = await ctx.store.getOrThrow("fiscal_documents", documentId);
  assertDocScope(ctx, doc);
  assert(doc.model === "nfe", "Carta de correção aplica-se somente à NF-e.");
  assert(doc.status === "authorized", "Somente NF-e autorizada aceita carta de correção.");
  const t = text?.trim() ?? "";
  assert(t.length >= 15, "A correção deve ter ao menos 15 caracteres.");
  assert(t.length <= 1000, "A correção deve ter no máximo 1.000 caracteres.");
  assert((doc.correctionCount ?? 0) < 20, "Limite de 20 cartas de correção por NF-e atingido.");
  const { provider } = await providerForDoc(ctx, doc);
  assert(provider, "Provedor fiscal indisponível.");
  let r: ProviderResult & { sequence?: number };
  try {
    r = await provider!.correction(doc.ref, t);
  } catch (e: any) {
    r = { status: "error", message: `Falha de comunicação: ${e.message}` };
  }
  const seq = r.sequence ?? (doc.correctionCount ?? 0) + 1;
  await addEvent(ctx, doc.id, "cce", r.status === "authorized" ? "authorized" : "rejected", r.message ?? "", { correcao: t, sequencia: seq }, r.raw, r.protocol);
  if (r.status !== "authorized") throw new BusinessError(`CC-e não registrada: ${r.message}`);
  await ctx.store.update("fiscal_documents", doc.id, { correctionCount: seq });
  await audit(ctx, { module: "fiscal", action: "document.cce", entityType: "fiscal_document", entityId: doc.id, summary: `CC-e nº ${seq} registrada na NF-e nº ${doc.number}`, after: { text: t, protocol: r.protocol }, branchId: doc.branchId });
  return ctx.store.getOrThrow("fiscal_documents", doc.id);
}

export async function disableNumbers(ctx: Ctx, input: { branchId: string; model: "nfe" | "nfce"; series: string; from: number; to: number; justification: string }): Promise<Doc> {
  requireAction(ctx, "fiscal.cancel");
  assert(input.branchId === requireBranch(ctx), "Inutilização deve ser feita na filial ativa: selecione a filial no topo da tela.", "branch_mismatch");
  assert(Number.isInteger(input.from) && Number.isInteger(input.to) && input.from > 0 && input.to >= input.from, "Faixa de numeração inválida.");
  assert(input.to - input.from < 1000, "Faixa máxima de 1.000 números por pedido.");
  assert(input.justification?.trim().length >= 15, "Justificativa deve ter ao menos 15 caracteres.");
  const ref = `inut-${input.model}-${input.branchId}-${input.series}-${input.from}-${input.to}`;
  const id = detId("fiscaldoc", ref);
  const existing = await ctx.store.get("fiscal_documents", id);
  // repetir uma inutilização já homologada é idempotente: não consulta o provedor nem sobrescreve o protocolo,
  // mas completa a marcação dos documentos da faixa (ex.: execução anterior interrompida depois da homologação)
  if (existing?.status === "unused") {
    await markRangeUnused(ctx, existing, input);
    return existing;
  }
  // faixa que se sobrepõe a uma inutilização já homologada
  const homologated = await listAll(ctx.store, "fiscal_documents", { filters: [["eq", "companyId", ctx.companyId], ["eq", "branchId", input.branchId], ["eq", "model", input.model], ["eq", "series", input.series], ["eq", "originType", "disable"], ["eq", "status", "unused"]] });
  const overlap = homologated.find((d) => (d.service?.disableFrom ?? d.number) <= input.to && (d.service?.disableTo ?? d.number) >= input.from);
  assert(!overlap, `Faixa já inutilizada em parte: ${overlap?.service?.disableFrom ?? overlap?.number}–${overlap?.service?.disableTo ?? overlap?.number} (protocolo ${overlap?.protocol ?? "—"}). Informe somente números ainda não inutilizados.`);
  // números já autorizados/cancelados não podem ser inutilizados; documentos enviados sem retorno exigem consulta antes
  const inRange = await listAll(ctx.store, "fiscal_documents", { filters: [["eq", "companyId", ctx.companyId], ["eq", "branchId", input.branchId], ["eq", "model", input.model], ["eq", "series", input.series], ["between", "number", input.from, input.to]] });
  const docs = inRange.filter((d) => d.originType !== "disable");
  const used = docs.filter((d) => ["authorized", "cancelled", "processing", "denied"].includes(d.status));
  assert(!used.length, `Números já utilizados na faixa: ${used.map((d) => d.number).join(", ")}.`);
  const unsure = docs.filter((d) => (d.attempts ?? 0) > 0 && ["error", "queued", "pending"].includes(d.status));
  assert(!unsure.length, `Números enviados ao provedor sem retorno confirmado: ${unsure.map((d) => d.number).join(", ")}. Consulte a situação desses documentos antes de inutilizar.`, "unknown_state");
  const cfg = await getFiscalConfig(ctx.store, ctx.companyId, input.branchId);
  const provider = providerFor(ctx.store, cfg);
  assert(provider, "Provedor fiscal indisponível.");
  const branch = await ctx.store.getOrThrow("branches", input.branchId);
  // etapa 10, item c — inutilização em produção pela Focus NFe: mesma trava da emissão (nada é enviado sem liberação)
  if (provider!.id === "focusnfe") {
    assert(input.model === "nfe" || input.model === "nfce", "Modelo inválido: a inutilização é da NF-e ou da NFC-e.");
    const { focusProductionRefusal, emitterCnpj } = await import("./production-release");
    const company = await ctx.store.get("companies", ctx.companyId);
    const refused = await focusProductionRefusal(ctx.store, { companyId: ctx.companyId, branchId: input.branchId, model: input.model, environment: (provider as { environment?: string }).environment, cnpj: emitterCnpj(company, branch) });
    if (refused) {
      await audit(ctx, { module: "fiscal", action: "numbers.disable_refused", entityType: "fiscal_config", entityId: cfg?.id ?? input.branchId, summary: `Inutilização ${MODEL_LABEL[input.model]} série ${input.series} nº ${input.from}–${input.to} pela Focus NFe recusada: ${refused.message}`.slice(0, 480), reason: input.justification, result: "failure", branchId: input.branchId });
      throw new BusinessError(refused.message, refused.code);
    }
  }
  let r: ProviderResult;
  try {
    r = await provider!.disable({ cnpj: onlyDigits(branch.cnpj), series: input.series, from: input.from, to: input.to, justification: input.justification.trim(), model: input.model });
  } catch (e: any) {
    r = { status: "error", message: `Falha de comunicação: ${e.message}` };
  }
  const data = {
    status: r.status === "unused" ? "unused" : r.status === "error" ? "error" : "rejected",
    statusMessage: `Inutilização ${input.from}–${input.to}: ${r.message ?? r.status}`,
    protocol: r.protocol ?? existing?.protocol ?? null,
    attempts: (existing?.attempts ?? 0) + 1,
    lastAttemptAt: nowIso(),
  };
  const doc = existing
    ? await ctx.store.update("fiscal_documents", id, data)
    : await ctx.store.create(
        "fiscal_documents",
        {
          companyId: ctx.companyId, branchId: input.branchId, createdBy: ctx.user.id, model: input.model, environment: provider!.simulated ? "simulacao" : cfg?.environment, provider: cfg?.provider,
          ref, series: input.series, number: input.from, originType: "disable", nature: `Inutilização de numeração ${input.from}–${input.to}`, issuedAt: nowIso(),
          isSimulated: provider!.simulated, total: 0, items: [], payments: [], cancelReason: input.justification.trim(), service: { disableFrom: input.from, disableTo: input.to }, ...data,
        },
        id,
      );
  await addEvent(ctx, doc.id, "disable", doc.status, r.message ?? "", input, r.raw, r.protocol);
  await audit(ctx, { module: "fiscal", action: "numbers.disable", entityType: "fiscal_document", entityId: doc.id, summary: `Inutilização ${MODEL_LABEL[input.model]} série ${input.series} nº ${input.from}–${input.to}: ${DOC_STATUS_LABEL[doc.status]}`, reason: input.justification, branchId: input.branchId, result: doc.status === "unused" ? "success" : "failure" });
  if (doc.status !== "unused") throw new BusinessError(`Inutilização não homologada: ${r.message ?? r.status}`);
  await markRangeUnused(ctx, doc, input, docs);
  return doc;
}

/**
 * Documentos não autorizados com número da faixa inutilizada saem da retransmissão (o número não pode mais ser usado).
 * Idempotente: já marcados são ignorados. Documentos enviados sem retorno confirmado (ou em processamento) nunca são
 * marcados automaticamente — podem estar autorizados no provedor.
 */
async function markRangeUnused(ctx: Ctx, disableDoc: Doc, input: { branchId: string; model: string; series: string; from: number; to: number }, inRange?: Doc[]) {
  const docs =
    inRange ??
    (await listAll(ctx.store, "fiscal_documents", { filters: [["eq", "companyId", ctx.companyId], ["eq", "branchId", input.branchId], ["eq", "model", input.model], ["eq", "series", input.series], ["between", "number", input.from, input.to]] })).filter(
      (d) => d.originType !== "disable",
    );
  const msg = `Número inutilizado (protocolo ${disableDoc.protocol ?? "—"}).`;
  for (const d of docs) {
    if (d.status === "unused" || d.status === "processing") continue;
    if (FINAL.includes(d.status) && d.status !== "discarded") continue;
    if ((d.attempts ?? 0) > 0 && ["error", "queued", "pending"].includes(d.status)) continue;
    const upd = await ctx.store.update("fiscal_documents", d.id, { status: "unused", statusMessage: msg });
    await addEvent(ctx, d.id, "disable", "unused", `${msg} Inutilização ${input.from}–${input.to}.`);
    await resolveOccurrence(ctx.store, `fiscal:${d.id}`);
    await syncOrigin(ctx, upd);
  }
}

/** Números atribuídos e nunca autorizados (descartados) — candidatos à inutilização. */
export async function numberingGaps(ctx: Ctx, branchId: string, model: "nfe" | "nfce") {
  const docs = await listAll(ctx.store, "fiscal_documents", { filters: [["eq", "companyId", ctx.companyId], ["eq", "branchId", branchId], ["eq", "model", model], ["notNull", "number"]] });
  const disabled = docs.filter((d) => d.originType === "disable" && d.status === "unused");
  const isDisabled = (series: string, n: number) => disabled.some((d) => d.series === series && n >= (d.service?.disableFrom ?? d.number) && n <= (d.service?.disableTo ?? d.number));
  return docs
    .filter((d) => d.originType !== "disable" && ["discarded", "rejected"].includes(d.status) && !d.protocol && !isDisabled(d.series, d.number))
    .map((d) => ({ id: d.id, series: d.series, number: d.number, status: d.status }))
    .sort((a, b) => a.number - b.number);
}

// ───────────────────────────── E-mail (resultado real do canal)

export async function shareByEmail(ctx: Ctx, documentId: string, to: string) {
  requireAction(ctx, "fiscal.issue");
  const doc = await ctx.store.getOrThrow("fiscal_documents", documentId);
  assertDocScope(ctx, doc);
  assert(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to?.trim() ?? ""), "Informe um e-mail válido.");
  assert(["authorized", "cancelled"].includes(doc.status), "Somente documentos autorizados (ou cancelados) podem ser enviados.");
  const company = await ctx.store.getOrThrow("companies", ctx.companyId);
  const attachments: Array<{ filename: string; content: Buffer }> = [];
  if (doc.xmlFileId) {
    try {
      const f = await readFile(ctx, doc.xmlFileId);
      attachments.push({ filename: f.meta.name, content: f.data });
    } catch {
      /* segue sem anexo */
    }
  }
  const esc = (s: any) => String(s ?? "").replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]!);
  const label = `${MODEL_LABEL[doc.model]} nº ${doc.number ?? "—"}${doc.series ? ` série ${doc.series}` : ""}`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
${doc.isSimulated ? '<p style="background:#fdf4ff;border:1px solid #f0abfc;padding:8px;color:#701a75"><b>SIMULAÇÃO — SEM VALOR FISCAL.</b> Documento gerado por provedor de simulação.</p>' : ""}
<p>${esc(company.tradeName || company.name)} enviou o documento fiscal <b>${esc(label)}</b>${doc.status === "cancelled" ? " (CANCELADO)" : ""}.</p>
<ul><li>Emissão: ${esc(new Date(doc.issuedAt).toLocaleString("pt-BR"))}</li><li>Valor: ${esc(formatMoney(doc.total))}</li>${doc.accessKey ? `<li>Chave de acesso: ${esc(doc.accessKey)}</li>` : ""}${doc.protocol ? `<li>Protocolo: ${esc(doc.protocol)}</li>` : ""}${doc.verificationCode ? `<li>Código de verificação: ${esc(doc.verificationCode)}</li>` : ""}</ul>
${doc.qrCodeUrl && !doc.isSimulated ? `<p>Consulta: <a href="${esc(doc.qrCodeUrl)}">${esc(doc.qrCodeUrl)}</a></p>` : ""}${doc.danfeUrl && !doc.isSimulated ? `<p>DANFE/DANFSE (PDF do provedor): <a href="${esc(doc.danfeUrl)}">abrir</a></p>` : ""}
<p style="color:#666;font-size:12px">${attachments.length ? "XML em anexo." : "XML não disponível no armazenamento."}</p></div>`;
  const { sendEmail } = await import("@/lib/core/email");
  const r = await sendEmail(ctx.companyId, { to: to.trim(), subject: `${doc.isSimulated ? "[SIMULAÇÃO] " : ""}${label} — ${company.tradeName || company.name}`, html, attachments });
  await addEvent(ctx, doc.id, "email", r.delivered ? "authorized" : "error", r.delivered ? `E-mail entregue ao canal ${r.channel} para ${to}` : `E-mail NÃO enviado (${r.channel}): ${r.message ?? "falha"}`, { to });
  if (r.delivered) await ctx.store.update("fiscal_documents", doc.id, { lastEmailTo: to.trim() });
  await audit(ctx, { module: "fiscal", action: "document.email", entityType: "fiscal_document", entityId: doc.id, summary: `${label} ${r.delivered ? "enviada" : "não enviada"} por e-mail para ${to}`, result: r.delivered ? "success" : "failure", branchId: doc.branchId });
  return r;
}

// ───────────────────────────── NFS-e

export { calcNfse, type NfseCalcInput } from "./calc";
import { calcNfse, type NfseCalcInput } from "./calc";

export interface NfseInput {
  branchId: string;
  recipient: Record<string, any>;
  customerId?: string | null;
  serviceProductId?: string | null;
  competence: string;
  description: string;
  serviceListItem: string;
  municipalCode?: string;
  nationalCode?: string;
  cnae?: string;
  serviceCityCode?: string;
  issExigibility?: string;
  calc: NfseCalcInput;
  /** reforma tributária (§88) — só quando o bloco foi enviado; ausente = códigos mantidos */
  reform?: NfseReformCodes | null;
  createReceivable?: { dueDate: string; categoryId?: string | null } | null;
  asDraft?: boolean;
  idemKey: string;
}

function nfseService(raw: NfseInput, standard: string, ended: boolean, before: Record<string, any> | null = null) {
  const input = ended ? { ...raw, calc: withoutPisCofins(raw.calc) } : raw;
  const disc = input.calc.unconditionalDiscount ?? 0;
  assert(input.calc.amount > 0, "Informe o valor dos serviços.");
  assert(disc >= 0 && disc <= input.calc.amount, "Desconto incondicionado não pode exceder o valor dos serviços.");
  assert((input.calc.deductions ?? 0) >= 0, "Deduções inválidas.");
  for (const v of [input.calc.issRateBps, input.calc.pisBps ?? 0, input.calc.cofinsBps ?? 0, input.calc.inssBps ?? 0, input.calc.irBps ?? 0, input.calc.csllBps ?? 0]) assert(Number.isInteger(v) && v >= 0 && v <= 10000, "Alíquotas devem estar entre 0% e 100%.");
  const c = calcNfse(input.calc);
  return {
    competence: input.competence,
    description: input.description,
    serviceListItem: input.serviceListItem,
    municipalCode: input.municipalCode || null,
    nationalCode: input.nationalCode || null,
    cnae: input.cnae || null,
    serviceCityCode: input.serviceCityCode || null,
    issExigibility: input.issExigibility ?? "1",
    amount: input.calc.amount,
    unconditionalDiscount: input.calc.unconditionalDiscount ?? 0,
    deductions: input.calc.deductions ?? 0,
    issRateBps: input.calc.issRateBps,
    issWithheld: input.calc.issWithheld,
    rates: { pisBps: input.calc.pisBps ?? 0, cofinsBps: input.calc.cofinsBps ?? 0, inssBps: input.calc.inssBps ?? 0, irBps: input.calc.irBps ?? 0, csllBps: input.calc.csllBps ?? 0 },
    withhold: input.calc.withhold ?? {},
    standard,
    productId: input.serviceProductId ?? null,
    ...nfseReformCodes(input.reform, before),
    ...c,
  };
}

export async function createNfse(ctx: Ctx, input: NfseInput) {
  requireAction(ctx, "fiscal.issue");
  assert(input.branchId === requireBranch(ctx), "A NFS-e deve ser emitida pela filial ativa: selecione a filial no topo da tela.", "branch_mismatch");
  assert(input.calc.amount > 0, "Informe o valor dos serviços.");
  assert(input.description?.trim(), "Informe a discriminação do serviço.");
  assert(/^\d{4}-\d{2}-\d{2}$/.test(input.competence ?? ""), "Informe a competência.");
  if (input.createReceivable) assert(input.customerId, "Para gerar conta a receber, selecione o tomador entre os clientes cadastrados.");
  const cfg = await getFiscalConfig(ctx.store, ctx.companyId, input.branchId);
  const service = nfseService(input, cfg?.nfseStandard ?? "municipal", await pisCofinsEnded(ctx.store, ctx.companyId, input.branchId, cfg, input.competence));
  const doc = await createDocument(ctx, {
    model: "nfse",
    ref: `nfse-${input.idemKey}`,
    branchId: input.branchId,
    originType: "service",
    originId: input.serviceProductId ?? null,
    recipient: input.recipient,
    partyType: input.customerId ? "customer" : null,
    partyId: input.customerId ?? null,
    service,
    status: input.asDraft ? "draft" : "queued",
    total: input.calc.amount,
    competenceDate: input.competence,
    effects: input.createReceivable ? { financial: true, amount: service.net, dueDate: input.createReceivable.dueDate, categoryId: input.createReceivable.categoryId ?? null } : null,
  });
  if (!doc.rpsSeries) await ctx.store.update("fiscal_documents", doc.id, { rpsSeries: String(cfg?.nfseSeries ?? "1") });
  return ctx.store.getOrThrow("fiscal_documents", doc.id);
}

/** Atualiza NFS-e em rascunho/pendente/rejeitada (correção antes de retransmitir com a mesma referência). */
export async function updateNfse(ctx: Ctx, documentId: string, input: NfseInput) {
  requireAction(ctx, "fiscal.issue");
  const doc = await ctx.store.getOrThrow("fiscal_documents", documentId);
  assert(doc.companyId === ctx.companyId && doc.model === "nfse", "NFS-e não encontrada.");
  assertDocScope(ctx, doc);
  assert(["draft", "pending", "rejected"].includes(doc.status), `NFS-e ${DOC_STATUS_LABEL[doc.status]} não pode ser editada.`);
  if (input.createReceivable) assert(input.customerId, "Para gerar conta a receber, selecione o tomador entre os clientes cadastrados.");
  const cfg = await getFiscalConfig(ctx.store, ctx.companyId, doc.branchId);
  const service = nfseService(input, cfg?.nfseStandard ?? "municipal", await pisCofinsEnded(ctx.store, ctx.companyId, doc.branchId, cfg, input.competence), doc.service);
  const updated = await ctx.store.update("fiscal_documents", doc.id, {
    recipient: input.recipient,
    recipientName: input.recipient?.name ?? null,
    recipientDoc: onlyDigits(input.recipient?.doc) || null,
    partyType: input.customerId ? "customer" : null,
    partyId: input.customerId ?? null,
    service,
    total: input.calc.amount,
    competenceDate: input.competence,
    originId: input.serviceProductId ?? null,
    effects: input.createReceivable ? { financial: true, amount: service.net, dueDate: input.createReceivable.dueDate, categoryId: input.createReceivable.categoryId ?? null } : null,
  });
  await addEvent(ctx, doc.id, "edit", doc.status, `Dados corrigidos por ${ctx.user.name}`);
  await audit(ctx, { module: "fiscal", action: "nfse.edit", entityType: "fiscal_document", entityId: doc.id, summary: `NFS-e ${doc.rpsNumber ? "RPS " + doc.rpsNumber : doc.ref} editada`, branchId: doc.branchId });
  if (!input.asDraft) return submitDraft(ctx, doc.id);
  return updated;
}

/** Envia um rascunho/pendência (NF-e/NFS-e) para transmissão. */
export async function submitDraft(ctx: Ctx, documentId: string) {
  requireAction(ctx, "fiscal.issue");
  const doc = await ctx.store.getOrThrow("fiscal_documents", documentId);
  assertDocScope(ctx, doc);
  assert(["draft", "pending", "rejected"].includes(doc.status), "Documento não está em rascunho/pendência.");
  if (doc.effects?.stock && doc.operationType !== "entrada" && doc.model === "nfe") await checkStockForEffects(ctx, doc);
  await ctx.store.update("fiscal_documents", doc.id, { status: "queued", issuedAt: doc.attempts ? doc.issuedAt : nowIso() });
  await addEvent(ctx, doc.id, "submit", "queued", `Enviado para transmissão por ${ctx.user.name}`);
  await audit(ctx, { module: "fiscal", action: "document.submit", entityType: "fiscal_document", entityId: doc.id, summary: `${MODEL_LABEL[doc.model]} enviada para transmissão`, branchId: doc.branchId });
  return transmitDocument(ctx, doc.id);
}

/** Saldo do depósito que a autorização vai baixar (o informado nos efeitos ou o padrão da filial): físico − reservado. */
async function checkStockForEffects(ctx: Ctx, doc: Doc) {
  const { defaultWarehouse } = await import("../stock");
  const allow = await getSetting(ctx.store, ctx.companyId, doc.branchId, "sales.allowNegativeStock", false);
  if (allow) return;
  const items = (doc.items as DocItem[]).filter((i) => i.skuId);
  const need = new Map<string, number>();
  for (const i of items) need.set(i.skuId!, (need.get(i.skuId!) ?? 0) + i.qty);
  const warehouseId = doc.effects?.warehouseId || (await defaultWarehouse(ctx.store, doc.branchId)).id;
  const avail = new Map<string, number>();
  const ids = [...need.keys()];
  for (let k = 0; k < ids.length; k += 100) {
    const bals = await listAll(ctx.store, "stock_balances", { filters: [["eq", "warehouseId", warehouseId], ["eq", "skuId", ids.slice(k, k + 100)]] });
    for (const b of bals) avail.set(b.skuId, (avail.get(b.skuId) ?? 0) + (b.physical ?? 0) - (b.reserved ?? 0));
  }
  const short = [...need.entries()].filter(([sku, q]) => (avail.get(sku) ?? 0) < q);
  if (short.length) {
    const wh = await ctx.store.get("warehouses", warehouseId);
    const names = await Promise.all(short.map(async ([sku, q]) => `${(await ctx.store.get("skus", sku))?.sku ?? sku} (precisa ${q / QTY}, disponível ${(avail.get(sku) ?? 0) / QTY})`));
    throw new BusinessError(`Estoque insuficiente no depósito ${wh?.name ?? ""} para baixar na autorização: ${names.join("; ")}. Ajuste os itens ou desmarque "baixar estoque".`, "insufficient_stock");
  }
}

// ───────────────────────────── Tarefas

registerJob("fiscal.transmit", async (ctx, p) => {
  const d = await ctx.store.get("fiscal_documents", p.documentId);
  if (!d) return { skipped: true };
  ctx.branchId = d.branchId;
  if (d.contingency && d.status === "queued") {
    const cfg = await getFiscalConfig(ctx.store, ctx.companyId, d.branchId);
    if (cfg?.contingency && !offlineQrOn(cfg)) return { held: "contingency" };
  }
  let holder = null as string | null;
  const r = await transmitDocument(ctx, p.documentId, { onBusy: (h) => (holder = h) });
  if (holder) {
    // outro processo detém o envio desta tentativa: reagenda (a reivindicação conclui, falha ou vence e é retomada)
    // em vez de concluir — limitado: o mesmo detentor além da espera máxima encerra o reagendamento com alerta
    const waitId = detId("fiscalsend-wait", d.id, holder);
    let wait = await ctx.store.get("operations", waitId);
    if (!wait) {
      try {
        wait = await ctx.store.create("operations", { companyId: ctx.companyId, type: "fiscal.send_wait", status: "running", entityType: "fiscal_document", entityId: d.id, createdBy: ctx.user.id, result: { since: nowIso() } }, waitId);
      } catch (e) {
        if (!isConflict(e)) throw e;
        wait = await ctx.store.get("operations", waitId);
      }
    }
    const since = wait?.result?.since ?? wait?.createdAt;
    const waited = Date.now() - new Date(since ?? Date.now()).getTime();
    if (!(waited <= SEND_BUSY_MAX_WAIT_MS)) {
      const msg = `Envio automático interrompido: a transmissão está reservada por outro processo há mais de ${Math.round(SEND_BUSY_MAX_WAIT_MS / 60000)} min sem conclusão. Consulte a situação do documento e use "Retransmitir" (mesma referência).`;
      await ctx.store.update("operations", waitId, { status: "done", error: msg }).catch(() => undefined);
      await addEvent(ctx, d.id, "retry", r.status, msg);
      await raiseFiscalIssue(ctx, r, msg);
      return { status: r.status, busy: true, stopped: true };
    }
    return { __retryAt: new Date(Date.now() + 60000).toISOString(), state: { status: r.status, busy: true } };
  }
  return { status: r.status };
});
registerJob("fiscal.query", async (ctx, p) => {
  const d = await ctx.store.get("fiscal_documents", p.documentId);
  if (!d) return { skipped: true };
  if (d.status !== "processing") return { skipped: `status ${d.status}` };
  ctx.branchId = d.branchId;
  const r = await queryDocument(ctx, p.documentId);
  return { status: r.status };
});
registerJob("fiscal.cancel", async (ctx, p) => {
  const d = await ctx.store.get("fiscal_documents", p.documentId);
  if (!d) return { skipped: true };
  if (d.status === "cancelled") return { status: "cancelled" };
  ctx.branchId = d.branchId;
  const cfg = await getFiscalConfig(ctx.store, ctx.companyId, d.branchId);
  const w = cancelWindow(d, cfg);
  if (!w.allowed) {
    // fora do prazo: não adianta retentar — registra e avisa para tratamento manual (NF-e de devolução)
    await addEvent(ctx, d.id, "cancel", "error", `Cancelamento automático não realizado: ${w.reason}`);
    await raiseFiscalIssue(ctx, d, `Cancelamento solicitado pela origem não pôde ser feito: ${w.reason}`);
    return { status: d.status, blocked: w.reason };
  }
  const r = await cancelDocument(ctx, p.documentId, p.justification);
  return { status: r.status };
});

registerJob("fiscal.email", async (ctx, p) => {
  const d = await ctx.store.get("fiscal_documents", p.documentId);
  if (!d || !["authorized", "cancelled"].includes(d.status)) return { skipped: true };
  ctx.branchId = d.branchId;
  const r = await shareByEmail(ctx, d.id, p.to);
  if (!r.delivered && r.channel !== "not_configured") throw new Error(r.message ?? "Falha no envio");
  return { delivered: r.delivered, channel: r.channel, message: r.message };
});

export function fiscalDayKey(iso: string) {
  return toLocalDate(iso);
}
export { today };

/** Campos do IPI no item (formato Focus; o caminho SEFAZ direto lê os mesmos campos) — vazio sem IPI. */
export function ipiPayloadItem(ipi: ItemIpi | null | undefined): Record<string, any> {
  if (!ipi) return {};
  const taxed = IPI_TAXED_CST.has(ipi.cst);
  return {
    ipi_situacao_tributaria: ipi.cst,
    ipi_codigo_enquadramento_legal: ipi.enq,
    ...(taxed ? { ipi_base_calculo: money(ipi.base), ipi_aliquota: ipi.rateBps / 100, ipi_valor: money(ipi.value) } : {}),
  };
}
