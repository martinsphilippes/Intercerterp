import { detId, listAll, newId } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import { audit } from "@/lib/core/audit";
import { assert, BusinessError } from "@/lib/core/errors";
import { requireAction, requireBranch, requirePerm, type Ctx } from "@/lib/core/ctx";
import { getSetting, setSetting } from "@/lib/core/settings";
import { nextNumber } from "@/lib/core/numbering";
import { readFile, saveFile } from "@/lib/core/files";
import { onlyDigits } from "@/lib/core/text";
import { addDays, nowIso, toLocalDate } from "@/lib/dates";
import { isValidAccessKey } from "@/domain/fiscal/sefaz/access-key";
import { UF_BY_CODE } from "@/domain/fiscal/sefaz/uf";
import { getFiscalConfig } from "@/domain/fiscal/service";
import { SefazProvider, respTecFromEnv } from "@/domain/fiscal/sefaz/provider";
import { signXml, type SigningCredentials } from "@/domain/fiscal/sefaz/sign";
import { SoapTransportError, type SoapTransport } from "@/domain/fiscal/sefaz/soap";
import { computeItemReform, ibsCbsKind, isReformActive, TEST_RATES_2026, withDatedRate } from "@/domain/fiscal/reform";
import { reformRateFor } from "@/domain/fiscal/reform-rates";
import { cancelTitle, createTitle } from "@/domain/finance";
import {
  buildCteCancelXml,
  buildCteXml,
  checkCfop,
  CTE_ICMS_CST,
  CTE_NS,
  CteXmlError,
  cteQrCode,
  EV_CTE_CANCEL,
  ieIndicator,
  withCteQrCode,
  type CteEmitter,
  type CteEnvironment,
  type CteIbsCbs,
  type CteIcms,
  type CteIcmsCst,
  type CteInput,
  type CteParty,
} from "./cte-xml";
import { SefazCteProvider, SimulatedCteProvider, cteQrBase, procCte, type CteAuthResult, type CteProvider } from "./cte-provider";
import { claimOnce as claimTransport, claimRunning, releaseClaim } from "./claims";

/**
 * CT-e 4.00 (04.04) — conhecimento de transporte rodoviário emitido pela transportadora para a carga de terceiros.
 *
 * Fluxo: rascunho (remetente, destinatário e tomador vêm do cadastro de clientes; NF-e transportadas pelas chaves)
 * → emitir (número reservado uma vez, chave estável, trava de envio único, XML enviado guardado antes do envio)
 * → DACTE → cancelar em até 168 h (MOC regra O06) se não estiver em MDF-e (regra Q15).
 * Com Contas a receber (18.02) habilitado, a autorização gera o título do frete contra o tomador; o cancelamento do
 * CT-e cancela o título (se ainda não tiver recebimento).
 *
 * ICMS: CST do CT-e (00, 20, 40, 41, 51, 90 ou Simples Nacional) com base no valor da prestação. IBS/CBS: com a adesão
 * à reforma tributária vigente (mesmo interruptor da NF-e), grupo IBSCBS com as alíquotas de teste de 2026.
 *
 * Segurança: XML (dados pessoais do remetente/destinatário) nunca vai para auditoria nem log; fica só no arquivo do
 * documento. Certificado e senha: os mesmos do SEFAZ direto (cofre fiscal).
 */

export const CTE_SETTINGS_KEY = "transport.cte";
/** MOC CT-e 4.00, regra O06: cancelamento até 168 horas (7 dias) depois da autorização. */
export const CTE_CANCEL_WINDOW_HOURS = 168;
/** Produção só depois da homologação real (CTE_PRODUCTION_RELEASED); até lá, todo CT-e é de homologação. */
export const CTE_ENVIRONMENT: CteEnvironment = "homologacao";

export interface CteSettings {
  provider: "simulated" | "sefaz";
  series: number;
  /** RNTRC da empresa (8 dígitos) ou ISENTO */
  rntrc: string;
  natOp: string;
  cfopIntra: string;
  cfopInter: string;
  icmsCst: CteIcmsCst;
  /** pontos-base */
  icmsRateBps: number;
  icmsRedBps: number;
  ibsCbsCst: string;
  cClassTrib: string;
  /** prazo padrão do título a receber (dias) */
  dueDays: number;
}

export const DEFAULT_CTE_SETTINGS: CteSettings = {
  provider: "simulated",
  series: 1,
  rntrc: "",
  natOp: "PRESTACAO DE SERVICO DE TRANSPORTE",
  cfopIntra: "5353",
  cfopInter: "6353",
  icmsCst: "00",
  icmsRateBps: 1200,
  icmsRedBps: 0,
  ibsCbsCst: "000",
  cClassTrib: "000001",
  dueDays: 30,
};

export const CTE_STATUS_LABEL: Record<string, string> = {
  draft: "Rascunho",
  rejected: "Rejeitado",
  unknown: "Sem resposta — consultar",
  authorized: "Autorizado",
  cancelled: "Cancelado",
  discarded: "Descartado",
};

export const ICMS_CST_LABEL: Record<string, string> = {
  "00": "00 — tributação normal",
  "20": "20 — base reduzida",
  "40": "40 — isenção",
  "41": "41 — não tributada",
  "51": "51 — diferimento",
  "90": "90 — outros",
  SN: "Simples Nacional",
};

// ───────────────────────────── dependências substituíveis nos testes

interface CteDeps {
  transport?: SoapTransport;
  credentials?: SigningCredentials;
  now?: () => Date;
  /** só testes: gerar o título a receber também em homologação (produção ainda bloqueada) */
  titleInHomologation?: boolean;
}
let deps: CteDeps = {};
/** Só para testes: transporte falso da SEFAZ, credenciais já abertas e relógio. */
export function setCteDepsForTests(d: CteDeps) {
  deps = d;
}
const now = () => (deps.now ? deps.now() : new Date());

const claimOnce = (ctx: Ctx, type: string, entityId: string, ...parts: Array<string | number>) =>
  claimTransport(ctx, { type, entityType: "cte_document", entityId, busy: "Este CT-e já está sendo transmitido (outro clique ou outra tela): aguarde e atualize a página." }, ...parts);

// ───────────────────────────── configuração

export async function cteSettings(ctx: Ctx, branchId: string | null = ctx.branchId): Promise<CteSettings> {
  const s = await getSetting<Partial<CteSettings>>(ctx.store, ctx.companyId, branchId, CTE_SETTINGS_KEY, {});
  const d = DEFAULT_CTE_SETTINGS;
  return {
    provider: s.provider === "sefaz" ? "sefaz" : "simulated",
    series: Number.isInteger(s.series) ? (s.series as number) : d.series,
    rntrc: typeof s.rntrc === "string" ? s.rntrc : d.rntrc,
    natOp: s.natOp || d.natOp,
    cfopIntra: s.cfopIntra || d.cfopIntra,
    cfopInter: s.cfopInter || d.cfopInter,
    icmsCst: CTE_ICMS_CST.includes(s.icmsCst as CteIcmsCst) ? (s.icmsCst as CteIcmsCst) : d.icmsCst,
    icmsRateBps: Number.isInteger(s.icmsRateBps) ? (s.icmsRateBps as number) : d.icmsRateBps,
    icmsRedBps: Number.isInteger(s.icmsRedBps) ? (s.icmsRedBps as number) : d.icmsRedBps,
    ibsCbsCst: s.ibsCbsCst || d.ibsCbsCst,
    cClassTrib: s.cClassTrib || d.cClassTrib,
    dueDays: Number.isInteger(s.dueDays) ? (s.dueDays as number) : d.dueDays,
  };
}

export async function saveCteSettings(ctx: Ctx, input: Partial<CteSettings>) {
  requirePerm(ctx, "fiscal", "edit");
  requireAction(ctx, "cte.configure");
  const branchId = requireBranch(ctx);
  const before = await cteSettings(ctx, branchId);
  const provider = input.provider === "sefaz" ? "sefaz" : input.provider === "simulated" ? "simulated" : null;
  assert(provider, "Escolha o modo de emissão: Simulação ou SEFAZ direto.");
  const series = Number(input.series);
  assert(Number.isInteger(series) && series >= 0 && series <= 999, "Série do CT-e deve estar entre 0 e 999.");
  const rntrc = String(input.rntrc ?? "").trim().toUpperCase();
  assert(/^(\d{8}|ISENTO)$/.test(rntrc), "RNTRC da empresa: 8 dígitos (como no certificado da ANTT) ou ISENTO.");
  const natOp = String(input.natOp ?? before.natOp).trim();
  assert(natOp.length >= 1 && natOp.length <= 60, "Natureza da operação: de 1 a 60 caracteres.");
  const cfopIntra = String(input.cfopIntra ?? before.cfopIntra).trim();
  const cfopInter = String(input.cfopInter ?? before.cfopInter).trim();
  try {
    checkCfop(cfopIntra, "SP", "SP");
    checkCfop(cfopInter, "SP", "RJ");
  } catch (e) {
    throw new BusinessError(e instanceof CteXmlError ? `CFOP padrão: ${e.message}` : String(e));
  }
  const icmsCst = String(input.icmsCst ?? before.icmsCst) as CteIcmsCst;
  assert(CTE_ICMS_CST.includes(icmsCst), "CST do ICMS inválido.");
  const icmsRateBps = Number(input.icmsRateBps ?? before.icmsRateBps);
  const icmsRedBps = Number(input.icmsRedBps ?? 0);
  assert(Number.isInteger(icmsRateBps) && icmsRateBps >= 0 && icmsRateBps <= 10000, "Alíquota do ICMS inválida.");
  assert(Number.isInteger(icmsRedBps) && icmsRedBps >= 0 && icmsRedBps < 10000, "Redução da base do ICMS inválida.");
  const ibsCbsCst = String(input.ibsCbsCst ?? before.ibsCbsCst).trim();
  const cClassTrib = String(input.cClassTrib ?? before.cClassTrib).trim();
  assert(/^\d{3}$/.test(ibsCbsCst) && /^\d{6}$/.test(cClassTrib) && cClassTrib.startsWith(ibsCbsCst), "IBS/CBS: CST com 3 dígitos e cClassTrib com 6 dígitos começando pelo CST.");
  assert(ibsCbsKind(ibsCbsCst) !== "unsupported", `IBS/CBS: o CST ${ibsCbsCst} ainda não é calculado pelo ERP.`);
  const dueDays = Number(input.dueDays ?? before.dueDays);
  assert(Number.isInteger(dueDays) && dueDays >= 0 && dueDays <= 365, "Prazo do título: de 0 a 365 dias.");
  if (provider === "sefaz") {
    const cfg = await getFiscalConfig(ctx.store, ctx.companyId, branchId);
    assert(cfg?.certificate?.fileId, "SEFAZ direto precisa do certificado A1: envie o .pfx em Fiscal → Configurações → Certificado.");
  }
  const after: CteSettings = { provider, series, rntrc, natOp, cfopIntra, cfopInter, icmsCst, icmsRateBps, icmsRedBps, ibsCbsCst, cClassTrib, dueDays };
  await setSetting(ctx.store, ctx.companyId, branchId, CTE_SETTINGS_KEY, after, ctx.user.id);
  await audit(ctx, { module: "fiscal", action: "cte.settings", entityType: "branch", entityId: branchId, summary: `CT-e configurado: ${provider === "sefaz" ? "SEFAZ direto (homologação)" : "Simulação"}, série ${series}`, before, after });
  return after;
}

// ───────────────────────────── rascunho

export interface CteDraftInput {
  senderId: string;
  recipientId: string;
  /** 0 remetente, 3 destinatário */
  taker: "0" | "3";
  /** valor total da prestação em centavos */
  serviceTotal: number;
  components?: Array<{ name: string; value: number }>;
  cfop?: string;
  natOp?: string;
  icms?: { cst?: string; rateBps?: number; redBps?: number };
  /** valor da carga em centavos */
  cargoValue: number;
  product: string;
  /** peso bruto em kg (milésimos: QTY = 1000) */
  weightMilli: number;
  volumes?: number | null;
  nfeKeys: string[];
  dueDate?: string | null;
  observations?: string | null;
}

async function companyBranch(ctx: Ctx, branchId: string) {
  const b = await ctx.store.get("branches", branchId);
  assert(b && b.companyId === ctx.companyId, "Filial inválida.");
  return b;
}

function partySnapshot(c: Doc, label: string): CteParty & { id: string } {
  const addr = Array.isArray(c.addresses) ? (c.addresses.find((x: any) => x?.main || x?.isDefault || x?.primary) ?? c.addresses[0]) : null;
  assert(addr?.cityCode && addr?.uf && addr?.street, `${label} (${c.name}): cadastre o endereço com logradouro, município (código IBGE) e UF.`);
  return {
    id: c.id,
    doc: onlyDigits(c.doc ?? ""),
    // indicador explícito do cadastro (como na NF-e): 2 = isento de inscrição; 9 = não contribuinte
    ie: c.ieIndicator === "9" ? null : c.ie ? String(c.ie) : c.ieIndicator === "2" ? "ISENTO" : null,
    name: c.name,
    tradeName: c.tradeName ?? null,
    phone: c.phone ?? c.mobile ?? null,
    email: c.email ?? null,
    address: { street: addr.street, number: addr.number, complement: addr.complement, district: addr.district, cityCode: addr.cityCode, cityName: addr.cityName ?? addr.city, uf: addr.uf, zip: addr.zip },
  };
}

/** Chaves de NF-e já em um CT-e vivo (rascunho, rejeitado, sem resposta, autorizado). */
async function liveCteKeys(ctx: Ctx, exceptId?: string): Promise<Map<string, Doc>> {
  const docs = await listAll(ctx.store, "cte_documents", { filters: [["eq", "companyId", ctx.companyId]] });
  const out = new Map<string, Doc>();
  for (const d of docs) {
    if (d.id === exceptId || !["draft", "rejected", "unknown", "authorized"].includes(d.status)) continue;
    for (const k of d.nfeKeys ?? []) out.set(k, d);
  }
  return out;
}

/** Chaves de NF-e coladas: uma por linha (ou separadas por vírgula/;); espaços do DANFE ignorados; linha sem 44 dígitos é erro. */
export function parseNfeKeys(text: string): string[] {
  const lines = String(text ?? "").split(/[\n,;]+/).map((l) => l.replace(/\D/g, "")).filter(Boolean);
  const bad = lines.find((l) => l.length !== 44);
  if (bad) throw new BusinessError(`Chave de NF-e com ${bad.length} dígitos (precisa de 44): ${bad.slice(0, 12)}… Coloque uma chave por linha.`);
  return lines;
}

export function computeIcms(total: number, cst: CteIcmsCst, rateBps: number, redBps: number): CteIcms {
  if (cst === "SN" || cst === "40" || cst === "41" || cst === "51") return { cst };
  const red = cst === "20" || cst === "90" ? redBps : 0;
  const base = red ? Math.round((total * (10000 - red)) / 10000) : total;
  const value = Math.round((base * rateBps) / 10000);
  return { cst, rateBps, redBps: red || undefined, base, value };
}

export async function createCteDraft(ctx: Ctx, input: CteDraftInput): Promise<Doc> {
  requirePerm(ctx, "fiscal", "create");
  requireAction(ctx, "cte.issue");
  const branchId = requireBranch(ctx);
  const settings = await cteSettings(ctx, branchId);
  const emitter = await emitterFor(ctx, branchId);
  assert(["0", "3"].includes(input.taker), "Escolha o tomador do serviço: remetente ou destinatário.");
  const sc = await ctx.store.get("customers", input.senderId);
  const rc = await ctx.store.get("customers", input.recipientId);
  assert(sc && sc.companyId === ctx.companyId, "Remetente não encontrado no cadastro de clientes.");
  assert(rc && rc.companyId === ctx.companyId, "Destinatário não encontrado no cadastro de clientes.");
  const sender = partySnapshot(sc, "Remetente");
  const recipient = partySnapshot(rc, "Destinatário");
  const start = { cityCode: sender.address.cityCode!, cityName: sender.address.cityName ?? "", uf: sender.address.uf };
  const end = { cityCode: recipient.address.cityCode!, cityName: recipient.address.cityName ?? "", uf: recipient.address.uf };
  const cfop = String(input.cfop || (start.uf === end.uf ? settings.cfopIntra : settings.cfopInter)).trim();

  const serviceTotal = Math.round(Number(input.serviceTotal));
  assert(Number.isInteger(serviceTotal) && serviceTotal > 0, "Informe o valor do frete.");
  const components = (input.components ?? []).filter((c) => c && String(c.name ?? "").trim() && Number(c.value) > 0).map((c) => ({ name: String(c.name).trim().slice(0, 15), value: Math.round(Number(c.value)) }));
  const comps = components.length ? components : [{ name: "FRETE", value: serviceTotal }];
  assert(comps.reduce((a, b) => a + b.value, 0) === serviceTotal, "A soma dos componentes do frete deve ser igual ao valor do frete.");

  const cst = String(input.icms?.cst ?? (emitter.crt === "1" || emitter.crt === "4" ? "SN" : settings.icmsCst)) as CteIcmsCst;
  assert(CTE_ICMS_CST.includes(cst), "CST do ICMS inválido.");
  const icms = computeIcms(serviceTotal, cst, Number(input.icms?.rateBps ?? settings.icmsRateBps), Number(input.icms?.redBps ?? settings.icmsRedBps));

  const keys = [...new Set((input.nfeKeys ?? []).map((k) => onlyDigits(k)).filter(Boolean))];
  assert(keys.length >= 1, "Informe ao menos uma chave de NF-e da carga.");
  for (const k of keys) assert(isValidAccessKey(k) && k.slice(20, 22) === "55", `Chave de NF-e inválida: ${k}.`);
  const live = await liveCteKeys(ctx);
  for (const k of keys) {
    const other = live.get(k);
    if (other) throw new BusinessError(`A NF-e ${k} já está no CT-e ${other.number ? `nº ${other.number}` : "em rascunho"}.`);
  }
  const cargoValue = Math.round(Number(input.cargoValue));
  assert(Number.isInteger(cargoValue) && cargoValue >= 0, "Informe o valor da carga.");
  const weightMilli = Math.round(Number(input.weightMilli));
  assert(Number.isInteger(weightMilli) && weightMilli > 0, "Informe o peso bruto da carga (kg).");
  const measures = [{ unit: "01" as const, type: "PESO BRUTO", qty: weightMilli }];
  const volumes = input.volumes == null || input.volumes === ("" as any) ? null : Math.round(Number(input.volumes));
  if (volumes) {
    assert(volumes > 0 && volumes <= 9_999_999, "Quantidade de volumes inválida.");
    measures.push({ unit: "03" as any, type: "VOLUMES", qty: volumes * 1000 });
  }
  const isSimulated = settings.provider !== "sefaz";
  const issueDay = toLocalDate(now());
  const dueDate = input.dueDate || addDays(issueDay, settings.dueDays);
  assert(/^\d{4}-\d{2}-\d{2}$/.test(dueDate) && dueDate >= issueDay, "Vencimento do frete inválido (não pode ser anterior a hoje).");
  const draft: Record<string, any> = {
    companyId: ctx.companyId,
    branchId,
    createdBy: ctx.user.id,
    status: "draft",
    provider: settings.provider,
    environment: CTE_ENVIRONMENT,
    isSimulated,
    series: settings.series,
    rntrc: settings.rntrc,
    cfop,
    natOp: String(input.natOp || settings.natOp).trim().slice(0, 60),
    start,
    end,
    sender,
    recipient,
    taker: input.taker,
    takerId: input.taker === "0" ? sender.id : recipient.id,
    takerName: input.taker === "0" ? sender.name : recipient.name,
    serviceTotal,
    receivable: serviceTotal,
    components: comps,
    icms,
    cargoValue,
    product: String(input.product ?? "").trim().slice(0, 60),
    measures,
    nfeKeys: keys,
    dueDate,
    // dia do rascunho pelo mesmo relógio da emissão (o prazo do vencimento é contado dele)
    draftDay: issueDay,
    observations: input.observations ? String(input.observations).slice(0, 1500) : null,
    attempts: 0,
  };
  // IBS/CBS calculado na emissão (a adesão vale na data de emissão); aqui só a prévia para conferir o leiaute
  draft.ibsCbs = await ibsCbsFor(ctx, draft, settings, issueDay);
  try {
    buildCteXml(xmlInput(draft, emitter, { number: 1, cCT: "10000001", issuedAt: now() }, "https://exemplo.invalid/qr"));
  } catch (e) {
    if (e instanceof CteXmlError) throw new BusinessError(e.message);
    throw e;
  }
  const doc = await ctx.store.create("cte_documents", draft, newId());
  await audit(ctx, { module: "fiscal", action: "cte.create", entityType: "cte_document", entityId: doc.id, summary: `CT-e em rascunho: ${start.uf} → ${end.uf}, ${keys.length} NF-e, tomador ${draft.takerName}`, after: { cfop, start: start.uf, end: end.uf, serviceTotal, nfeCount: keys.length, taker: input.taker } });
  return doc;
}

export async function discardCteDraft(ctx: Ctx, id: string, reason?: string) {
  requirePerm(ctx, "fiscal", "edit");
  requireAction(ctx, "cte.issue");
  const doc = await getOwn(ctx, id);
  assert(["draft", "rejected"].includes(doc.status), "Só rascunhos e rejeitados podem ser descartados.");
  assert(!(await claimRunning(ctx, "cte.send", doc.id, (doc.attempts ?? 0) + 1)), "Este CT-e está sendo transmitido agora: aguarde e atualize a página.");
  const after = await ctx.store.update("cte_documents", id, { status: "discarded", discardedAt: nowIso(), statusMessage: reason ? String(reason).slice(0, 300) : doc.statusMessage });
  await audit(ctx, { module: "fiscal", action: "cte.discard", entityType: "cte_document", entityId: id, summary: `CT-e ${doc.number ? `nº ${doc.number}` : "em rascunho"} descartado`, reason: reason ?? null, branchId: doc.branchId });
  return after;
}

// ───────────────────────────── emissão

async function getOwn(ctx: Ctx, id: string): Promise<Doc> {
  const doc = await ctx.store.get("cte_documents", id);
  assert(doc && doc.companyId === ctx.companyId, "CT-e não encontrado.");
  assert(!ctx.branchId || doc.branchId === ctx.branchId, "CT-e de outra filial: selecione a filial do documento no topo da tela.");
  return doc;
}

async function emitterFor(ctx: Ctx, branchId: string): Promise<CteEmitter> {
  const branch = await companyBranch(ctx, branchId);
  const company = await ctx.store.getOrThrow("companies", ctx.companyId);
  const cnpj = onlyDigits(branch.cnpj ?? company.cnpj);
  const sp = new SefazProvider(ctx.store, { companyId: ctx.companyId, branchId } as any);
  const { emitter } = await sp.emitter(cnpj);
  return { cnpj, ie: emitter.ie, name: emitter.name, tradeName: emitter.tradeName, crt: String(emitter.crt), address: { ...emitter.address } } as CteEmitter;
}

async function ibsCbsFor(ctx: Ctx, doc: Record<string, any>, s: CteSettings, date: string): Promise<CteIbsCbs | null> {
  const cfg = await getFiscalConfig(ctx.store, ctx.companyId, doc.branchId);
  if (!(await isReformActive(ctx.store, ctx.companyId, doc.branchId, cfg, date))) return null;
  const kind = ibsCbsKind(s.ibsCbsCst);
  if (kind === "unsupported") throw new BusinessError(`IBS/CBS: o CST ${s.ibsCbsCst} ainda não é calculado pelo ERP (Transporte → CT-e → Configurações).`);
  // base (UB16-10, como na NF-e): valor da prestação − ICMS (PIS/COFINS não são calculados pelo ERP)
  const r = computeItemReform({ total: doc.serviceTotal, icms: doc.icms?.value ?? 0 }, withDatedRate({ cst: s.ibsCbsCst, cClassTrib: s.cClassTrib, ibsRateBps: TEST_RATES_2026.ibsRateBps, cbsRateBps: TEST_RATES_2026.cbsRateBps, isRateBps: 0, redBps: 0 }, await reformRateFor(ctx.store, date)));
  return { cst: r.cst, cClassTrib: s.cClassTrib, base: r.base, ibsUfRateBps: r.ibsUfRateBps, ibsUf: r.ibsUf, ibsMunRateBps: r.ibsMunRateBps, ibsMun: r.ibsMun, cbsRateBps: r.cbsRateBps, cbs: r.cbs, noValues: kind === "no_values" };
}

function xmlInput(doc: Record<string, any>, emitter: CteEmitter, num: { number: number; cCT: string; issuedAt: Date | string }, _qr: string): CteInput {
  return {
    environment: doc.environment,
    emitter,
    rntrc: doc.rntrc,
    series: doc.series,
    number: num.number,
    cCT: num.cCT,
    issuedAt: num.issuedAt,
    cfop: doc.cfop,
    natOp: doc.natOp,
    start: doc.start,
    end: doc.end,
    sender: doc.sender,
    recipient: doc.recipient,
    taker: doc.taker,
    serviceTotal: doc.serviceTotal,
    receivable: doc.receivable,
    components: doc.components ?? [],
    icms: doc.icms,
    ibsCbs: doc.ibsCbs ?? null,
    cargo: { value: doc.cargoValue, product: doc.product, measures: doc.measures },
    nfeKeys: doc.nfeKeys,
    billing: doc.receivableTitle !== false && doc.dueDate ? { number: String(num.number), installments: [{ number: "001", dueDate: doc.dueDate, amount: doc.receivable }] } : null,
    observations: [doc.isSimulated ? "DOCUMENTO EMITIDO EM SIMULACAO - SEM VALOR FISCAL" : "", doc.observations ?? ""].filter(Boolean).join(" - "),
    respTec: respTecFromEnv(),
  };
}

async function providerFor(ctx: Ctx, doc: Doc, uf: string): Promise<{ provider: CteProvider; credentials: SigningCredentials | null }> {
  if (doc.provider !== "sefaz") return { provider: new SimulatedCteProvider(now), credentials: null };
  const cfg = await getFiscalConfig(ctx.store, ctx.companyId, doc.branchId);
  if (!cfg?.certificate?.fileId && !deps.credentials) throw new BusinessError("SEFAZ direto precisa do certificado A1: envie o .pfx em Fiscal → Configurações → Certificado.");
  let cred: SigningCredentials;
  try {
    cred = deps.credentials ?? (await new SefazProvider(ctx.store, cfg!).credentials());
  } catch (e: any) {
    throw new BusinessError(e?.message ?? "Não foi possível abrir o certificado A1.");
  }
  return { provider: new SefazCteProvider(doc.environment, uf, async () => ({ keyPem: cred.keyPem, certPem: cred.certPem }), deps.transport), credentials: cred };
}

async function storeXml(ctx: Ctx, doc: Doc, name: string, xml: string) {
  const f = await saveFile(ctx, { bucket: "documents", name, mime: "application/xml", data: Buffer.from(xml, "utf8"), entityType: "cte_document", entityId: doc.id, kind: "xml", branchId: doc.branchId });
  return f.id;
}

export interface IssueCteOptions {
  /** gerar o título a receber do frete (só com Contas a receber habilitado — decidido pela tela) */
  createReceivable?: boolean;
}

/** Emite (ou reenvia depois de rejeição). Sem resposta conclusiva → "consultar" antes de qualquer reenvio. */
export async function issueCte(ctx: Ctx, id: string, opts: IssueCteOptions = {}): Promise<Doc> {
  requirePerm(ctx, "fiscal", "create");
  requireAction(ctx, "cte.issue");
  let doc = await getOwn(ctx, id);
  if (doc.status === "authorized") {
    // título que falhou na autorização (período fechado etc.): pode ser gerado de novo aqui
    if (opts.createReceivable && !doc.titleId && !doc.isSimulated) {
      if (!doc.receivableTitle) doc = await ctx.store.update("cte_documents", doc.id, { receivableTitle: true });
      return createFreightTitle(ctx, doc);
    }
    return doc;
  }
  assert(doc.status !== "unknown", "A última transmissão ficou sem resposta: use “Consultar na SEFAZ” antes de reenviar.");
  assert(["draft", "rejected"].includes(doc.status), "Este CT-e não pode mais ser emitido.");
  const attempt = (doc.attempts ?? 0) + 1;
  const claimId = await claimOnce(ctx, "cte.send", doc.id, attempt);
  try {
    doc = await getOwn(ctx, id);
    assert(["draft", "rejected"].includes(doc.status) && (doc.attempts ?? 0) + 1 === attempt, "Este CT-e mudou enquanto era transmitido: atualize a página.");
    const emitter = await emitterFor(ctx, doc.branchId);
    const settings = await cteSettings(ctx, doc.branchId);
    // número e código numérico reservados uma única vez. A SEFAZ numera por CNPJ + série (filiais sem CNPJ próprio
    // usam o da empresa e dividem a mesma sequência). "rejected" aqui é recusa real, envio que não saiu do ERP ou 217
    // na consulta; se a chave anterior acabar autorizada mesmo assim, o 539 devolve a chave e ela é recuperada.
    if (!doc.number) {
      const key = `ctenum:${doc.companyId}:${emitter.cnpj}:${doc.isSimulated ? "sim" : doc.environment}:${doc.series}`;
      const number = await nextNumber(ctx.store, key);
      doc = await ctx.store.update("cte_documents", doc.id, { number, cCT: randomCode(number), issuedAt: now().toISOString() });
    } else {
      doc = await ctx.store.update("cte_documents", doc.id, { issuedAt: now().toISOString() });
    }
    // vencimento que ficou para trás (rascunho emitido dias depois): mantém o mesmo prazo contado da emissão
    const issueDay = toLocalDate(doc.issuedAt);
    if (doc.dueDate && doc.dueDate < issueDay) {
      const created = doc.draftDay ?? toLocalDate(doc.createdAt ?? doc.issuedAt);
      const days = Math.max(0, Math.round((Date.parse(doc.dueDate) - Date.parse(created)) / 86400000));
      doc = await ctx.store.update("cte_documents", doc.id, { dueDate: addDays(issueDay, days) });
    }
    // IBS/CBS conforme a adesão vigente na data de emissão
    const ibsCbs = await ibsCbsFor(ctx, doc, settings, toLocalDate(doc.issuedAt));
    doc = await ctx.store.update("cte_documents", doc.id, { ibsCbs, receivableTitle: Boolean(opts.createReceivable) });
    let built;
    try {
      built = buildCteXml(xmlInput(doc, emitter, { number: doc.number, cCT: doc.cCT, issuedAt: doc.issuedAt }, ""));
    } catch (e) {
      if (e instanceof CteXmlError) throw new BusinessError(e.message);
      throw e;
    }
    const { provider, credentials } = await providerFor(ctx, doc, emitter.address.uf);
    const qrCode = cteQrCode(cteQrBase(emitter.address.uf, doc.environment), built.accessKey, doc.environment);
    const signed = credentials ? withCteQrCode(signXml(built.xml, "infCte", built.id, credentials, CTE_NS), qrCode) : withCteQrCode(built.xml, qrCode);
    // o XML assinado fica guardado ANTES do envio: a consulta posterior monta o cteProc com exatamente o que foi enviado
    const sentFileId = await storeXml(ctx, doc, `${doc.isSimulated ? "SIMULACAO-" : ""}${built.accessKey}-cte-enviado-${attempt}.xml`, signed);
    // marcado "sem resposta" antes de transmitir: se o processo cair no meio, a tela pede consulta, nunca reenvio
    const sentFiles = [...(doc.sentFiles ?? []), { accessKey: built.accessKey, fileId: sentFileId, qrCode, attempt }];
    doc = await ctx.store.update("cte_documents", doc.id, { status: "unknown", statusCode: null, statusMessage: "Transmissão em andamento.", accessKey: built.accessKey, qrCode, sentFileId, sentFiles, attempts: attempt, lastAttemptAt: nowIso() });
    let r: CteAuthResult;
    try {
      r = await provider.authorize(signed, built.accessKey);
    } catch (e: any) {
      const msg = String(e?.message ?? e).slice(0, 500);
      const safe = e instanceof SoapTransportError && e.notDelivered;
      await ctx.store.update("cte_documents", doc.id, { status: safe ? "rejected" : "unknown", statusCode: null, statusMessage: safe ? msg : `${msg} Consulte a situação antes de reenviar.` });
      await audit(ctx, { module: "fiscal", action: "cte.issue", entityType: "cte_document", entityId: doc.id, summary: `CT-e nº ${doc.number}: falha de comunicação — ${msg.slice(0, 200)}`, result: "failure", branchId: doc.branchId });
      await releaseClaim(ctx, claimId, "failed");
      throw new BusinessError(`Não foi possível transmitir: ${msg}`);
    }
    const after = await applyAuth(ctx, doc, r, signed);
    await releaseClaim(ctx, claimId, "done");
    return after;
  } catch (e) {
    await releaseClaim(ctx, claimId, "failed");
    throw e;
  }
}

function randomCode(number: number): string {
  const n = String(number).padStart(8, "0").slice(-8);
  for (;;) {
    const c = String(Math.floor(Math.random() * 100_000_000)).padStart(8, "0");
    if (c === n || /^(\d)\1{7}$/.test(c) || c === "12345678" || c === "87654321") continue;
    return c;
  }
}

/** Entre os XML enviados com esta chave, o que a SEFAZ autorizou (DigestValue = protCTe/infProt/digVal). */
async function sentFor(ctx: Ctx, doc: Doc, accessKey: string, digVal?: string | null): Promise<{ xml: string; entry: any } | null> {
  const list = ((doc.sentFiles ?? []) as any[]).filter((f) => f.accessKey === accessKey).reverse();
  let fallback: { xml: string; entry: any } | null = null;
  for (const entry of list) {
    const xml = (await readFile(ctx, entry.fileId)).data.toString("utf8");
    if (!digVal || xml.match(/<DigestValue>([^<]+)<\/DigestValue>/)?.[1] === digVal) return { xml, entry };
    fallback ??= { xml, entry };
  }
  return fallback;
}

async function applyAuth(ctx: Ctx, doc: Doc, r: CteAuthResult, signed: string) {
  const label = `CT-e nº ${doc.number}`;
  if (r.status === "authorized") {
    // a autorização pode ser de uma tentativa anterior (mesma chave, outra data de emissão): o cteProc usa o XML que
    // casa com o protocolo, e a data de emissão do documento passa a ser a dele
    const hit = r.protXml && doc.accessKey ? await sentFor(ctx, doc, doc.accessKey, r.digVal) : null;
    const xml = hit && r.protXml ? procCte(hit.xml, r.protXml) : (r.procXml ?? signed);
    const dhEmi = hit?.xml.match(/<dhEmi>([^<]+)<\/dhEmi>/)?.[1];
    const xmlFileId = await storeXml(ctx, doc, `${doc.isSimulated ? "SIMULACAO-" : ""}${doc.accessKey}-cte.xml`, xml);
    let after: Doc = await ctx.store.update("cte_documents", doc.id, {
      status: "authorized", protocol: r.protocol, authorizedAt: r.receivedAt ? new Date(r.receivedAt).toISOString() : nowIso(), statusCode: r.cStat, statusMessage: r.message, xmlFileId,
      ...(hit ? { sentFileId: hit.entry.fileId, ...(dhEmi ? { issuedAt: new Date(dhEmi).toISOString() } : {}) } : {}),
    });
    await audit(ctx, { module: "fiscal", action: "cte.issue", entityType: "cte_document", entityId: doc.id, summary: `${label} autorizado${doc.isSimulated ? " (simulação)" : ""} — ${doc.start.uf} → ${doc.end.uf}, tomador ${doc.takerName}`, after: { status: "authorized", protocol: r.protocol, accessKey: doc.accessKey }, branchId: doc.branchId });
    if (after.receivableTitle && !after.titleId) after = await createFreightTitle(ctx, after);
    return after;
  }
  if (r.cStat === "539") return apply539(ctx, doc, r);
  const status = r.status === "unknown" ? "unknown" : "rejected";
  const after = await ctx.store.update("cte_documents", doc.id, { status, statusCode: r.cStat, statusMessage: r.message.slice(0, 500) });
  await audit(ctx, { module: "fiscal", action: "cte.issue", entityType: "cte_document", entityId: doc.id, summary: `${label} ${status === "unknown" ? "sem resposta da SEFAZ" : `rejeitado (${r.cStat ?? "?"})`}: ${r.message}`.slice(0, 480), result: "failure", branchId: doc.branchId });
  return after;
}

/**
 * 539 = este número já está autorizado na SEFAZ com outra chave. Se a chave é de uma tentativa anterior deste CT-e
 * (ex.: envio sem resposta num mês e reenvio no outro), ela vira a chave do documento e a próxima consulta recupera
 * o protocolo. Se não é nossa, o número está queimado: o próximo envio reserva um número novo.
 */
async function apply539(ctx: Ctx, doc: Doc, r: CteAuthResult): Promise<Doc> {
  const mine = r.otherKey ? ((doc.sentFiles ?? []) as any[]).filter((f) => f.accessKey === r.otherKey).pop() : null;
  if (mine) {
    const after = await ctx.store.update("cte_documents", doc.id, { status: "unknown", statusCode: "539", accessKey: mine.accessKey, qrCode: mine.qrCode, sentFileId: mine.fileId, statusMessage: "Este número já foi autorizado numa tentativa anterior deste CT-e: use “Consultar na SEFAZ” para recuperar o protocolo." });
    await audit(ctx, { module: "fiscal", action: "cte.issue", entityType: "cte_document", entityId: doc.id, summary: `CT-e nº ${doc.number}: 539 — chave de tentativa anterior recuperada; consultar`, result: "failure", branchId: doc.branchId });
    return after;
  }
  if (!r.otherKey) {
    // sem a chave na mensagem não dá para saber se é deste CT-e: nunca reenviar às cegas nem descartar
    const after = await ctx.store.update("cte_documents", doc.id, { status: "unknown", statusCode: "539", statusMessage: `${r.message.slice(0, 400)} — a SEFAZ não informou a chave: consulte e, se preciso, fale com o suporte.` });
    await audit(ctx, { module: "fiscal", action: "cte.issue", entityType: "cte_document", entityId: doc.id, summary: `CT-e nº ${doc.number}: 539 sem chave na resposta`, result: "failure", branchId: doc.branchId });
    return after;
  }
  const after = await ctx.store.update("cte_documents", doc.id, {
    status: "rejected", statusCode: "539", number: null, cCT: null, accessKey: null, qrCode: null,
    burnedNumbers: [...(doc.burnedNumbers ?? []), doc.number],
    statusMessage: `O número ${doc.number} já foi usado na SEFAZ por outro CT-e desta empresa (chave ${r.otherKey}). Emita de novo: o ERP reserva um número novo. Confira o documento de origem e, se preciso, inutilize o número.`,
  });
  await audit(ctx, { module: "fiscal", action: "cte.issue", entityType: "cte_document", entityId: doc.id, summary: `CT-e nº ${doc.number}: 539 — número já usado por outra chave; será reservado outro`, result: "failure", branchId: doc.branchId });
  return after;
}

/** Título a receber do frete contra o tomador (idempotente pelo CT-e). Falha aqui não desfaz a autorização. */
async function createFreightTitle(ctx: Ctx, doc: Doc): Promise<Doc> {
  if (doc.isSimulated) return ctx.store.update("cte_documents", doc.id, { titleNote: "Simulação: o título a receber não é gerado." });
  // homologação é teste na SEFAZ, sem valor fiscal: não lança receita real no Contas a receber
  if (doc.environment !== "producao" && !deps.titleInHomologation) return ctx.store.update("cte_documents", doc.id, { titleNote: "Homologação (teste na SEFAZ, sem valor fiscal): o título a receber só é gerado em produção." });
  try {
    const title = await createTitle(ctx, {
      kind: "receivable",
      partyType: "customer",
      partyId: doc.takerId,
      partyName: doc.takerName,
      description: `Frete — CT-e nº ${doc.number} (${doc.start.uf} → ${doc.end.uf})`,
      documentNumber: String(doc.number),
      originType: "cte",
      originId: doc.id,
      issueDate: toLocalDate(doc.authorizedAt ?? nowIso()),
      installments: [{ dueDate: doc.dueDate, amount: doc.receivable }],
      idemKey: `cte:${doc.id}`,
      branchId: doc.branchId,
    });
    return ctx.store.update("cte_documents", doc.id, { titleId: title.id, titleNote: null });
  } catch (e: any) {
    const msg = String(e?.message ?? e).slice(0, 300);
    await audit(ctx, { module: "fiscal", action: "cte.receivable", entityType: "cte_document", entityId: doc.id, summary: `CT-e nº ${doc.number}: título a receber não gerado — ${msg}`, result: "failure", branchId: doc.branchId });
    return ctx.store.update("cte_documents", doc.id, { titleNote: `Título a receber não gerado: ${msg}` });
  }
}

/** Consulta a situação pela chave (depois de uma transmissão sem resposta). */
export async function consultCte(ctx: Ctx, id: string): Promise<Doc> {
  requirePerm(ctx, "fiscal", "view");
  requireAction(ctx, "cte.issue");
  const doc = await getOwn(ctx, id);
  assert(doc.accessKey && ["unknown", "rejected"].includes(doc.status), "Nada a consultar neste CT-e.");
  // consultar no meio da transmissão daria 217 (a SEFAZ ainda não processou) e liberaria um reenvio indevido
  assert(!(await claimRunning(ctx, "cte.send", doc.id, doc.attempts ?? 0)), "Este CT-e está sendo transmitido agora: aguarde alguns segundos e atualize a página.");
  const emitterUf = UF_FROM_KEY(doc.accessKey);
  const { provider } = await providerFor(ctx, doc, emitterUf);
  const signed = doc.sentFileId ? (await readFile(ctx, doc.sentFileId)).data.toString("utf8") : "";
  let r: CteAuthResult;
  try {
    r = await provider.consult(doc.accessKey, signed);
  } catch (e: any) {
    throw new BusinessError(`Não foi possível consultar a SEFAZ agora: ${String(e?.message ?? e).slice(0, 300)} Tente de novo em instantes.`);
  }
  if (r.status === "authorized") return applyAuth(ctx, doc, r, signed);
  if (r.cStat === "217") return ctx.store.update("cte_documents", doc.id, { status: "rejected", statusCode: r.cStat, statusMessage: `${r.message} — pode transmitir de novo.` });
  return ctx.store.update("cte_documents", doc.id, { statusMessage: r.message.slice(0, 500) });
}

const UF_FROM_KEY = (key: string) => UF_BY_CODE[String(key).slice(0, 2)];

// ───────────────────────────── cancelamento

/** MDF-e não descartado nem cancelado (encerrado inclusive) que leva este CT-e: a SEFAZ veda o cancelamento (regra Q15 — só o cancelamento do MDF-e libera). */
async function mdfeWithCte(ctx: Ctx, accessKey: string): Promise<Doc | null> {
  const docs = (await listAll(ctx.store, "mdfe_documents", { filters: [["eq", "companyId", ctx.companyId]] })).filter((d) => !["discarded", "cancelled"].includes(d.status));
  return docs.find((d) => (d.unloading ?? []).some((u: any) => (u.cteKeys ?? []).includes(accessKey))) ?? null;
}

export async function cancelCte(ctx: Ctx, id: string, justification: string): Promise<Doc> {
  requirePerm(ctx, "fiscal", "edit");
  requireAction(ctx, "cte.cancel");
  const doc = await getOwn(ctx, id);
  assert(doc.status === "authorized", "Só um CT-e autorizado pode ser cancelado.");
  const ageH = (now().getTime() - new Date(doc.authorizedAt).getTime()) / 3600000;
  assert(ageH <= CTE_CANCEL_WINDOW_HOURS, `Prazo de cancelamento encerrado (${CTE_CANCEL_WINDOW_HOURS} h = 7 dias depois da autorização).`);
  const mdfe = await mdfeWithCte(ctx, doc.accessKey);
  if (mdfe) throw new BusinessError(`O CT-e está no MDF-e ${mdfe.number ? `nº ${mdfe.number}` : "em rascunho"}: cancele ou descarte o manifesto antes (regra da SEFAZ).`);
  const just = String(justification ?? "").trim();
  assert(just.length >= 15 && just.length <= 255, "Justificativa do cancelamento deve ter de 15 a 255 caracteres.");
  const pending = doc.pendingEvent ?? null;
  const seq = pending ? pending.seq : Number(doc.events?.[EV_CTE_CANCEL] ?? 0) + 1;
  const tries = Number(pending?.tries ?? 0);
  const claimId = await claimTransport(ctx, { type: "cte.event", entityType: "cte_document", entityId: doc.id, busy: "O cancelamento deste CT-e já está sendo enviado: aguarde e atualize a página." }, EV_CTE_CANCEL, seq, tries);
  try {
    let built;
    try {
      built = buildCteCancelXml({ accessKey: doc.accessKey, environment: doc.environment, at: now(), sequence: seq, protocol: doc.protocol, justification: just });
    } catch (e) {
      if (e instanceof CteXmlError) throw new BusinessError(e.message);
      throw e;
    }
    const { provider, credentials } = await providerFor(ctx, doc, UF_FROM_KEY(doc.accessKey));
    const signed = credentials ? signXml(built.xml, "infEvento", built.id, credentials, CTE_NS) : built.xml;
    let r;
    try {
      r = await provider.event(signed);
    } catch (e: any) {
      throw new BusinessError(`Não foi possível transmitir o cancelamento: ${e?.message ?? e}`);
    }
    // 631 = duplicidade do evento: só vale como registrado quando repete o pedido pendente (resposta anterior perdida)
    if (r.status === "rejected" && r.cStat === "631" && pending) r = { ...r, status: "registered", protocol: r.message.match(/nProt:(\d{15})/)?.[1] ?? null };
    let xmlFileId: string | null = null;
    if (r.status === "registered") xmlFileId = await storeXml(ctx, doc, `${doc.isSimulated ? "SIMULACAO-" : ""}${doc.accessKey}-cancelamento-${seq}.xml`, r.procXml ?? signed);
    await ctx.store.create(
      "cte_events",
      { companyId: ctx.companyId, branchId: doc.branchId, createdBy: ctx.user.id, documentId: doc.id, type: EV_CTE_CANCEL, seq, status: r.status, statusCode: r.cStat, message: r.message.slice(0, 500), protocol: r.protocol, occurredAt: nowIso(), xmlFileId },
      detId("cteevent", `${doc.id}|${EV_CTE_CANCEL}|${seq}|${Date.now()}`),
    );
    await audit(ctx, { module: "fiscal", action: "cte.cancel", entityType: "cte_document", entityId: doc.id, summary: `Cancelamento do CT-e nº ${doc.number} — ${r.status === "registered" ? "registrado" : r.status === "unknown" ? "sem resposta" : `rejeitado (${r.cStat ?? "?"}): ${r.message}`}`.slice(0, 480), result: r.status === "registered" ? "success" : "failure", reason: just, branchId: doc.branchId });
    if (r.status === "registered") {
      let after: Doc = await ctx.store.update("cte_documents", doc.id, { status: "cancelled", cancelledAt: nowIso(), cancelReason: just, events: { ...(doc.events ?? {}), [EV_CTE_CANCEL]: seq }, pendingEvent: null });
      if (after.titleId) after = await cancelFreightTitle(ctx, after, just);
      return after;
    }
    await ctx.store.update("cte_documents", doc.id, { pendingEvent: r.status === "unknown" ? { type: EV_CTE_CANCEL, seq, tries: tries + 1 } : null });
    throw new BusinessError(r.status === "unknown" ? r.message : `Cancelamento rejeitado (${r.cStat ?? "?"}): ${r.message}`);
  } finally {
    await releaseClaim(ctx, claimId, "done");
  }
}

async function cancelFreightTitle(ctx: Ctx, doc: Doc, reason: string): Promise<Doc> {
  try {
    await cancelTitle(ctx, doc.titleId, `CT-e nº ${doc.number} cancelado: ${reason}`.slice(0, 300));
    return ctx.store.update("cte_documents", doc.id, { titleNote: "Título a receber cancelado junto com o CT-e." });
  } catch (e: any) {
    const msg = String(e?.message ?? e).slice(0, 300);
    await audit(ctx, { module: "fiscal", action: "cte.receivable", entityType: "cte_document", entityId: doc.id, summary: `CT-e nº ${doc.number} cancelado, mas o título a receber continua aberto — ${msg}`, result: "failure", branchId: doc.branchId });
    return ctx.store.update("cte_documents", doc.id, { titleNote: `CT-e cancelado, mas o título a receber não foi cancelado: ${msg}` });
  }
}

// ───────────────────────────── consultas

export async function listCte(ctx: Ctx, opts: { status?: string } = {}) {
  requirePerm(ctx, "fiscal", "view");
  const branchId = requireBranch(ctx);
  const rows = await listAll(ctx.store, "cte_documents", { filters: [["eq", "companyId", ctx.companyId]] });
  return rows.filter((d) => d.branchId === branchId && (!opts.status || d.status === opts.status)).sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
}

export async function getCte(ctx: Ctx, id: string) {
  requirePerm(ctx, "fiscal", "view");
  const doc = await getOwn(ctx, id);
  const events = (await listAll(ctx.store, "cte_events", { filters: [["eq", "documentId", id]] })).filter((e) => e.companyId === ctx.companyId).sort((a, b) => String(a.occurredAt).localeCompare(String(b.occurredAt)));
  return { doc, events };
}

export const canCancelCteNow = (d: Doc, ref = now()) => d.status === "authorized" && (ref.getTime() - new Date(d.authorizedAt).getTime()) / 3600000 <= CTE_CANCEL_WINDOW_HOURS;

/** Indicador de IE do tomador (para a tela): 1 contribuinte, 2 isento, 9 não contribuinte. */
export const takerIeIndicator = (doc: Doc) => ieIndicator((doc.taker === "0" ? doc.sender : doc.recipient)?.ie);
