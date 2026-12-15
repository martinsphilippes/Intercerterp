import { detId, listAll, newId } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import { audit } from "@/lib/core/audit";
import { assert, BusinessError } from "@/lib/core/errors";
import { requireAction, requireBranch, requirePerm, type Ctx } from "@/lib/core/ctx";
import { getSetting, setSetting } from "@/lib/core/settings";
import { nextNumber } from "@/lib/core/numbering";
import { readFile, saveFile } from "@/lib/core/files";
import { isValidAccessKey } from "@/domain/fiscal/sefaz/access-key";
import { onlyDigits } from "@/lib/core/text";
import { nowIso, toLocalDate } from "@/lib/dates";
import { UF_BY_CODE, UF_CODE } from "@/domain/fiscal/sefaz/uf";
import { getFiscalConfig } from "@/domain/fiscal/service";
import { SefazProvider, respTecFromEnv } from "@/domain/fiscal/sefaz/provider";
import { signXml, type SigningCredentials } from "@/domain/fiscal/sefaz/sign";
import { SoapTransportError, type SoapTransport } from "@/domain/fiscal/sefaz/soap";
import {
  buildMdfeEventXml,
  buildMdfeXml,
  checkPlace,
  EV_ADD_DRIVER,
  EV_CANCEL,
  EV_CLOSE,
  MDFE_NS,
  MdfeXmlError,
  mdfeQrCode,
  randomCMDF,
  withQrCode,
  type MdfeEmitter,
  type MdfeEnvironment,
  type MdfeInput,
} from "./mdfe-xml";
import { SefazMdfeProvider, SimulatedMdfeProvider, type MdfeProvider } from "./mdfe-provider";
import { maskCpf } from "./fleet";
import { cteSettings } from "./cte";
import { CIOT_PLACEHOLDER_PLATE, normalizeCiotPlate, rntrcForMdfe } from "./ciot-rules";
import { claimOnce as claimTransport, claimRunning, releaseClaim } from "./claims";

const claimOnce = (ctx: Ctx, type: string, entityId: string, ...parts: Array<string | number>) =>
  claimTransport(ctx, { type, entityType: "mdfe_document", entityId, busy: "Este MDF-e já está sendo transmitido (outro clique ou outra tela): aguarde e atualize a página." }, ...parts);

/**
 * MDF-e (04.05, com encerramento 04.23) — transporte de CARGA PRÓPRIA no modal rodoviário (tpEmit 2).
 *
 * Fluxo: rascunho montado a partir das NF-e autorizadas da filial (destino, valor e peso vêm das notas) → emitir
 * (número reservado uma vez, chave estável) → encerrar na chegada (ou cancelar em até 24 h, sem circulação) →
 * incluir motorista durante a viagem. Provedores: Simulação (padrão) e SEFAZ direto (SVRS, só homologação).
 *
 * Segurança: CPF do motorista e XML (dados pessoais) nunca vão para auditoria nem log; o XML fica só no arquivo do
 * documento. Certificado e senha: os mesmos do SEFAZ direto (cofre fiscal).
 */

export const MDFE_SETTINGS_KEY = "transport.mdfe";
export const CANCEL_WINDOW_HOURS = 24;
/** MOC regra F87 (cStat 462): MDF-e não encerrado há mais de 5 dias trava a placa; alertamos antes. */
export const OPEN_ALERT_DAYS = 5;

export interface MdfeSettings {
  provider: "simulated" | "sefaz";
  series: number;
}
export const DEFAULT_MDFE_SETTINGS: MdfeSettings = { provider: "simulated", series: 1 };

export const MDFE_STATUS_LABEL: Record<string, string> = {
  draft: "Rascunho",
  rejected: "Rejeitado",
  unknown: "Sem resposta — consultar",
  authorized: "Autorizado (em viagem)",
  closed: "Encerrado",
  cancelled: "Cancelado",
  discarded: "Descartado",
};

// ───────────────────────────── dependências substituíveis nos testes

interface MdfeDeps {
  transport?: SoapTransport;
  credentials?: SigningCredentials;
  now?: () => Date;
}
let deps: MdfeDeps = {};
/** Só para testes: transporte falso da SEFAZ, credenciais já abertas e relógio. */
export function setMdfeDepsForTests(d: MdfeDeps) {
  deps = d;
}
const now = () => (deps.now ? deps.now() : new Date());

// ───────────────────────────── configuração

export async function mdfeSettings(ctx: Ctx, branchId: string | null = ctx.branchId): Promise<MdfeSettings> {
  const s = await getSetting<Partial<MdfeSettings>>(ctx.store, ctx.companyId, branchId, MDFE_SETTINGS_KEY, {});
  return { provider: s.provider === "sefaz" ? "sefaz" : "simulated", series: Number.isInteger(s.series) ? (s.series as number) : 1 };
}

export async function saveMdfeSettings(ctx: Ctx, input: { provider: string; series: number }) {
  requirePerm(ctx, "fiscal", "edit");
  requireAction(ctx, "mdfe.configure");
  const branchId = requireBranch(ctx);
  const provider = input.provider === "sefaz" ? "sefaz" : input.provider === "simulated" ? "simulated" : null;
  assert(provider, "Escolha o modo de emissão: Simulação ou SEFAZ direto.");
  const series = Number(input.series);
  assert(Number.isInteger(series) && series >= 0 && series <= 999, "Série do MDF-e deve estar entre 0 e 999.");
  if (provider === "sefaz") {
    const cfg = await getFiscalConfig(ctx.store, ctx.companyId, branchId);
    assert(cfg?.certificate?.fileId, "SEFAZ direto precisa do certificado A1: envie o .pfx em Fiscal → Configurações → Certificado.");
  }
  const before = await mdfeSettings(ctx, branchId);
  const after: MdfeSettings = { provider, series };
  await setSetting(ctx.store, ctx.companyId, branchId, MDFE_SETTINGS_KEY, after, ctx.user.id);
  await audit(ctx, { module: "fiscal", action: "mdfe.settings", entityType: "branch", entityId: branchId, summary: `MDF-e configurado: ${provider === "sefaz" ? "SEFAZ direto (homologação)" : "Simulação"}, série ${series}`, before, after });
  return after;
}

/** Produção só depois da homologação real (MDFE_PRODUCTION_RELEASED); até lá, todo MDF-e é de homologação. */
export const MDFE_ENVIRONMENT: MdfeEnvironment = "homologacao";

// ───────────────────────────── NF-e candidatas

export interface CandidateNfe {
  id: string;
  number: number | null;
  accessKey: string;
  issuedAt: string | null;
  recipientName: string | null;
  cityCode: string | null;
  cityName: string | null;
  uf: string | null;
  total: number;
  grossWeightKg: number | null;
  simulated: boolean;
}

/** NF-e da filial já vinculadas a um MDF-e vivo (rascunho, sem resposta, autorizado). */
async function linkedKeys(ctx: Ctx, exceptId?: string): Promise<Map<string, Doc>> {
  const docs = await listAll(ctx.store, "mdfe_documents", { filters: [["eq", "companyId", ctx.companyId]] });
  const out = new Map<string, Doc>();
  for (const d of docs) {
    if (d.id === exceptId || !["draft", "rejected", "unknown", "authorized"].includes(d.status)) continue;
    for (const u of d.unloading ?? []) for (const k of [...(u.nfeKeys ?? []), ...(u.cteKeys ?? [])]) out.set(k, d);
  }
  return out;
}

export async function listCandidateNfes(ctx: Ctx, opts: { days?: number } = {}): Promise<CandidateNfe[]> {
  requirePerm(ctx, "fiscal", "view");
  const branchId = requireBranch(ctx);
  const since = new Date(now().getTime() - (opts.days ?? 30) * 86400000).toISOString();
  const docs = await listAll(ctx.store, "fiscal_documents", { filters: [["eq", "companyId", ctx.companyId], ["eq", "model", "nfe"]] });
  const linked = await linkedKeys(ctx);
  return docs
    .filter((d) => d.branchId === branchId && d.status === "authorized" && d.accessKey && isValidAccessKey(d.accessKey) && !linked.has(d.accessKey) && String(d.issuedAt ?? d.authorizedAt ?? "") >= since)
    .map((d) => ({
      id: d.id,
      number: d.number ?? null,
      accessKey: d.accessKey,
      issuedAt: d.issuedAt ?? d.authorizedAt ?? null,
      recipientName: d.recipientName ?? d.recipient?.name ?? null,
      cityCode: d.recipient?.address?.cityCode ?? null,
      cityName: d.recipient?.address?.cityName ?? null,
      uf: d.recipient?.address?.uf ?? null,
      total: Number(d.totals?.total ?? d.total ?? 0),
      grossWeightKg: d.transport?.grossWeightKg != null ? Number(d.transport.grossWeightKg) : null,
      simulated: Boolean(d.isSimulated) || d.environment === "simulacao",
    }))
    .sort((a, b) => String(b.issuedAt).localeCompare(String(a.issuedAt)));
}

// ───────────────────────────── rascunho

export interface MdfeDraftInput {
  vehicleId: string;
  trailerIds?: string[];
  driverIds: string[];
  /** NF-e do ERP (fiscal_documents) */
  fiscalDocumentIds: string[];
  /** município de carregamento (padrão: o da filial) */
  loading?: { cityCode: string; cityName: string } | null;
  route?: string[];
  /** peso bruto total em kg quando as notas não trazem o peso */
  weightKg?: number | null;
  tripStartAt?: string | null;
  insurance?: { insurerName: string; insurerCnpj: string; policy?: string; endorsement?: string } | null;
  seals?: string[];
  additionalInfo?: string;
  /** CIOT declarado (veículo de terceiro; obrigatório para a transportadora — regra 684) */
  ciotId?: string | null;
  /** CT-e autorizados da filial: MDF-e de transportadora (tpEmit 1) no lugar das NF-e */
  cteIds?: string[];
  /** produto predominante (regra F54), só no transporte contratado */
  product?: { name?: string | null; ncm?: string | null; cargoType?: string | null; loadZip?: string | null } | null;
}

async function companyBranch(ctx: Ctx, branchId: string) {
  const branch = await ctx.store.get("branches", branchId);
  assert(branch && branch.companyId === ctx.companyId, "Filial não encontrada.");
  return branch;
}

async function loadFleet(ctx: Ctx, input: MdfeDraftInput) {
  const v = await ctx.store.get("transport_vehicles", input.vehicleId);
  assert(v && v.companyId === ctx.companyId && v.active && v.kind === "traction", "Escolha um veículo de tração ativo.");
  const trailerIds = [...new Set(input.trailerIds ?? [])];
  assert(trailerIds.length <= 3, "No máximo 3 reboques.");
  const trailers = [];
  for (const id of trailerIds) {
    const t = await ctx.store.get("transport_vehicles", id);
    assert(t && t.companyId === ctx.companyId && t.active && t.kind === "trailer", "Reboque inválido ou desativado.");
    trailers.push(t);
  }
  const driverIds = [...new Set(input.driverIds ?? [])];
  assert(driverIds.length >= 1 && driverIds.length <= 10, "Escolha de 1 a 10 motoristas.");
  const drivers = [];
  for (const id of driverIds) {
    const d = await ctx.store.get("transport_drivers", id);
    assert(d && d.companyId === ctx.companyId && d.active, "Motorista inválido ou desativado.");
    drivers.push(d);
  }
  return { vehicle: v, trailers, drivers };
}

const vehicleSnap = (v: Doc) => ({ id: v.id, plate: v.plate, internalCode: v.internalCode ?? null, renavam: v.renavam ?? null, tareKg: v.tareKg, capacityKg: v.capacityKg ?? null, capacityM3: v.capacityM3 ?? null, bodyType: v.bodyType ?? null, cargoBody: v.cargoBody, uf: v.uf ?? null });

/** Veículo com MDF-e autorizado e não encerrado (regra F85 da SEFAZ): avisa antes de mandar. */
async function openForPlate(ctx: Ctx, plate: string, exceptId?: string) {
  const docs = await listAll(ctx.store, "mdfe_documents", { filters: [["eq", "companyId", ctx.companyId], ["eq", "status", ["authorized", "unknown"]]] });
  return docs.find((d) => d.id !== exceptId && d.vehicle?.plate === plate) ?? null;
}

export async function createMdfeDraft(ctx: Ctx, input: MdfeDraftInput): Promise<Doc> {
  requirePerm(ctx, "fiscal", "create");
  requireAction(ctx, "mdfe.issue");
  const branchId = requireBranch(ctx);
  const branch = await companyBranch(ctx, branchId);
  const company = await ctx.store.getOrThrow("companies", ctx.companyId);
  const settings = await mdfeSettings(ctx, branchId);
  const { vehicle, trailers, drivers } = await loadFleet(ctx, input);

  const cteIds = [...new Set(input.cteIds ?? [])];
  if (cteIds.length) return createTransporterDraft(ctx, input, { branchId, branch, company, settings, vehicle, trailers, drivers, cteIds });
  const ids = [...new Set(input.fiscalDocumentIds ?? [])];
  assert(ids.length >= 1, "Escolha ao menos uma NF-e autorizada para o manifesto.");
  assert(ids.length <= 2000, "No máximo 2.000 NF-e por manifesto nesta tela.");
  const linked = await linkedKeys(ctx);
  const nfes: Doc[] = [];
  for (const id of ids) {
    const d = await ctx.store.get("fiscal_documents", id);
    assert(d && d.companyId === ctx.companyId && d.branchId === branchId && d.model === "nfe", "NF-e não encontrada nesta filial.");
    assert(d.status === "authorized" && isValidAccessKey(d.accessKey ?? ""), `NF-e ${d.number ?? ""} não está autorizada.`);
    const other = linked.get(d.accessKey);
    if (other) throw new BusinessError(`A NF-e ${d.number ?? d.accessKey} já está no MDF-e ${other.number ? `nº ${other.number}` : "em rascunho"}.`);
    const simulated = Boolean(d.isSimulated) || d.environment === "simulacao";
    if (settings.provider === "sefaz") assert(!simulated && d.environment === MDFE_ENVIRONMENT, `NF-e ${d.number ?? ""}: o MDF-e pela SEFAZ (homologação) só aceita NF-e autorizadas em homologação.`);
    nfes.push(d);
  }
  // descarregamento: município do destinatário de cada nota (uma única UF de fim por manifesto)
  const groups = new Map<string, { cityCode: string; cityName: string; uf: string; nfeKeys: string[]; fiscalDocumentIds: string[] }>();
  for (const d of nfes) {
    const a = d.recipient?.address ?? {};
    assert(/^\d{7}$/.test(a.cityCode ?? "") && UF_CODE[a.uf ?? ""], `NF-e ${d.number ?? ""}: destinatário sem município (IBGE) e UF — sem isso não há onde descarregar.`);
    const g = groups.get(a.cityCode) ?? { cityCode: a.cityCode, cityName: a.cityName ?? "", uf: a.uf, nfeKeys: [] as string[], fiscalDocumentIds: [] as string[] };
    g.nfeKeys.push(d.accessKey);
    g.fiscalDocumentIds.push(d.id);
    groups.set(a.cityCode, g);
  }
  const ufs = [...new Set([...groups.values()].map((g) => g.uf))];
  if (ufs.length > 1) throw new BusinessError(`As notas escolhidas vão para UFs diferentes (${ufs.join(", ")}): faça um MDF-e por UF de destino.`);
  const ufEnd = ufs[0];
  const ufStart = String(branch.uf ?? branch.address?.uf ?? company.address?.uf ?? "");
  assert(UF_CODE[ufStart], "UF da filial não cadastrada (Fiscal → Configurações → Emitente).");
  const loading = input.loading?.cityCode
    ? { cityCode: input.loading.cityCode, cityName: input.loading.cityName }
    : { cityCode: String(branch.cityCode ?? branch.address?.cityCode ?? ""), cityName: String(branch.cityName ?? branch.address?.cityName ?? "") };
  try {
    checkPlace(loading, ufStart, "Município de carregamento");
  } catch (e) {
    throw new BusinessError(e instanceof Error ? e.message : String(e));
  }
  const route = [...new Set((input.route ?? []).map((r) => String(r).toUpperCase()).filter(Boolean))];
  const cargoValue = nfes.reduce((s, d) => s + Number(d.totals?.total ?? d.total ?? 0), 0);
  const weightsKnown = nfes.every((d) => d.transport?.grossWeightKg != null && Number(d.transport.grossWeightKg) > 0);
  const weightKg = input.weightKg != null && Number(input.weightKg) > 0 ? Number(input.weightKg) : weightsKnown ? nfes.reduce((s, d) => s + Number(d.transport.grossWeightKg), 0) : 0;
  assert(weightKg > 0, "As notas não trazem o peso bruto: informe o peso total da carga (kg).");
  const ins = input.insurance?.insurerName ? { responsible: "1" as const, insurerName: input.insurance.insurerName, insurerCnpj: onlyDigits(input.insurance.insurerCnpj), policy: input.insurance.policy || null, endorsements: input.insurance.endorsement ? [input.insurance.endorsement] : [] } : null;

  const emitter = await emitterFor(ctx, branchId);
  const contracted = input.ciotId
    ? await contractedTransport(ctx, input, { tpEmit: "2", settings, emitter, vehicle, singleUnloadZip: nfes.length === 1 ? onlyDigits(nfes[0].recipient?.address?.zip ?? "") : null, takers: [] })
    : null;
  const draft: Record<string, any> = {
    companyId: ctx.companyId,
    branchId,
    createdBy: ctx.user.id,
    status: "draft",
    provider: settings.provider,
    environment: MDFE_ENVIRONMENT,
    isSimulated: settings.provider === "simulated",
    series: settings.series,
    ufStart,
    ufEnd,
    loading: [loading],
    route,
    vehicle: { ...vehicleSnap(vehicle), owner: contracted?.owner ?? null },
    ...(contracted ? contracted.fields : {}),
    trailers: trailers.map(vehicleSnap),
    drivers: drivers.map((d) => ({ id: d.id, name: d.name, cpf: d.cpf })),
    unloading: [...groups.values()].map((g) => ({ cityCode: g.cityCode, cityName: g.cityName, nfeKeys: g.nfeKeys, fiscalDocumentIds: g.fiscalDocumentIds })),
    nfeCount: nfes.length,
    cargoValue,
    weightUnit: "01",
    weight: Math.round(weightKg * 1000),
    insurance: ins ? [ins] : [],
    seals: (input.seals ?? []).map((s) => String(s).trim()).filter(Boolean).slice(0, 20),
    additionalInfo: String(input.additionalInfo ?? "").trim().slice(0, 2000) || null,
    tripStartAt: input.tripStartAt || null,
    plate: vehicle.plate,
    events: {},
  };
  // conferência antecipada do leiaute (mesmo montador da emissão, com número provisório)
  checkLayout(draft, emitter);
  const doc = await ctx.store.create("mdfe_documents", draft, newId());
  await audit(ctx, { module: "fiscal", action: "mdfe.create", entityType: "mdfe_document", entityId: doc.id, summary: `MDF-e em rascunho: ${nfes.length} NF-e, ${ufStart} → ${ufEnd}, veículo ${vehicle.plate}${contracted ? `, CIOT ${contracted.fields.ciot.codes[0]}` : ""}`, after: { ufStart, ufEnd, plate: vehicle.plate, nfeCount: nfes.length, cargoValue, drivers: drivers.map((d) => maskCpf(d.cpf)), ...(contracted ? { ciot: contracted.fields.ciot.codes[0], tpTransp: contracted.fields.tpTransp } : {}) }, related: [...nfes.map((d) => `fiscal_document:${d.id}`), ...(contracted ? [`ciot_operation:${contracted.ciotDoc.id}`] : [])] });
  return doc;
}

function checkLayout(draft: Record<string, any>, emitter: MdfeEmitter) {
  try {
    buildMdfeXml(xmlInput(draft as any, emitter, { number: 1, cMDF: "10000001", issuedAt: now() }));
  } catch (e) {
    if (e instanceof MdfeXmlError) throw new BusinessError(e.message);
    throw e;
  }
}

// ───────────────────────────── transporte contratado (CIOT) e transportadora (CT-e)

const CIOT_NOTICE_MAX = 1500;

/**
 * Dados do transporte contratado a partir de um CIOT declarado: proprietário do veículo (contratado),
 * tipo do transportador, grupo da ANTT (CIOT, contratante, pagamento) e produto predominante.
 * Regras do MOC 3.00b (F18–F20, F54–F66, F101) e rejeição 684 da NT 2026.001.
 */
async function contractedTransport(
  ctx: Ctx,
  input: MdfeDraftInput,
  o: { tpEmit: "1" | "2"; settings: MdfeSettings; emitter: MdfeEmitter; vehicle: Doc; singleUnloadZip: string | null; takers: Array<{ name: string; doc: string }>; rntrc?: string | null; defaultProduct?: string | null },
) {
  const c = await ctx.store.get("ciot_operations", String(input.ciotId ?? ""));
  assert(c && c.companyId === ctx.companyId && c.branchId === ctx.branchId, "CIOT não encontrado nesta filial.");
  assert(c.status === "declared", "Escolha um CIOT declarado na ANTT (não encerrado nem cancelado).");
  assert(/^\d{12}$/.test(c.ciot ?? ""), "O CIOT escolhido não tem o código de 12 dígitos.");
  if (o.settings.provider === "sefaz") assert(!c.isSimulated, "CIOT gerado em simulação não vale no MDF-e pela SEFAZ.");
  const plate = normalizeCiotPlate(o.vehicle.plate);
  const tractors = ((c.vehicles ?? []) as Array<{ plate: string; kind: string }>).filter((v) => v.kind === "automotor" && v.plate !== CIOT_PLACEHOLDER_PLATE);
  if (tractors.length) assert(tractors.some((v) => normalizeCiotPlate(v.plate) === plate), `O veículo ${o.vehicle.plate} não está no CIOT ${c.ciot}: escolha o veículo declarado na ANTT.`);
  const emitterDoc = onlyDigits(o.emitter.cnpj);
  const contractedDoc = onlyDigits(c.contracted?.doc ?? "");
  const thirdParty = contractedDoc !== emitterDoc;
  if (o.tpEmit === "2") assert(thirdParty, "O contratado do CIOT é a própria empresa: o CIOT no MDF-e de carga própria é para veículo de terceiro.");
  let owner: Record<string, any> | null = null;
  let tpTransp: "1" | "2" | "3" | null = null;
  if (thirdParty) {
    const kind = c.carrier?.kind as string | undefined;
    const name = String(c.contracted?.name || c.carrier?.name || "").trim();
    assert(name, "O CIOT não tem o nome do contratado: consulte o transportador na tela do CIOT.");
    let rntrc: string;
    try {
      rntrc = rntrcForMdfe(c.contracted.rntrc);
    } catch (e) {
      throw new BusinessError(e instanceof Error ? e.message : String(e));
    }
    const cpf = contractedDoc.length === 11;
    tpTransp = cpf ? "2" : kind === "CTC" ? "3" : "1";
    owner = { doc: contractedDoc, rntrc, name: name.slice(0, 60), ie: null, uf: null, type: c.type === 3 ? "0" : cpf || kind === "TAC" ? "1" : "2" };
  }
  const contractors = thirdParty ? [{ name: o.emitter.name, doc: emitterDoc }] : uniqueBy(o.takers, (t) => t.doc);
  const payment = thirdParty ? paymentFromCiot(c, emitterDoc, o.emitter.name) : null;
  const typeCode = c.cargo?.typeCode != null ? String(c.cargo.typeCode).padStart(2, "0") : String(input.product?.cargoType ?? "").padStart(2, "0");
  const productName = String(input.product?.name || o.defaultProduct || "").replace(/\s+/g, " ").trim().slice(0, 120);
  assert(productName, "Informe o produto predominante da carga (regra F54).");
  const ncm = onlyDigits(input.product?.ncm ?? "") || null;
  // CEP de carregamento: o informado, ou o da filial quando a carga sai do município da filial
  const ownCity = !input.loading?.cityCode || input.loading.cityCode === o.emitter.address?.cityCode;
  const loadZip = onlyDigits(input.product?.loadZip ?? "") || (ownCity ? onlyDigits(o.emitter.address?.zip ?? "") : "");
  const lotacao = o.singleUnloadZip ? { loadZip, unloadZip: o.singleUnloadZip } : null;
  const notice = String(c.notice ?? "").replace(/\s+/g, " ").trim().slice(0, CIOT_NOTICE_MAX);
  return {
    ciotDoc: c,
    owner,
    notice,
    fields: {
      tpEmit: o.tpEmit,
      tpTransp,
      antt: { rntrc: o.rntrc ?? null, ciot: [{ code: c.ciot, responsibleDoc: onlyDigits(c.contractorDoc ?? emitterDoc) }], contractors, payments: payment ? [payment] : [] },
      prodPred: { cargoType: typeCode, product: productName, ncm, lotacao },
      ciot: { operationIds: [c.id], codes: [c.ciot], notice: notice || null },
    },
  };
}

function uniqueBy<T>(list: T[], key: (t: T) => string): T[] {
  const seen = new Set<string>();
  return list.filter((t) => (seen.has(key(t)) ? false : (seen.add(key(t)), true)));
}

/**
 * Pagamento do frete ao contratado (infPag) a partir do CIOT: valor do frete, parcelas (a diferença vira adiantamento)
 * e conta de crédito (Pix ou banco e agência). Pagamento “outros” (tipo 5) não tem conta: o grupo é omitido.
 */
function paymentFromCiot(c: Doc, payerDoc: string, payerName: string) {
  const pays = (c.payments ?? []) as Array<{ type: number; bank?: string; agency?: string; pixKey?: string; installments?: Array<{ dueDate: string; value: number }> }>;
  const first = pays.find((p) => Number(p.type) === 6 || (Number(p.type) >= 2 && Number(p.type) <= 4));
  if (!first) return null;
  const bank = Number(first.type) === 6 ? { pix: String(first.pixKey ?? "").trim() } : { bank: onlyDigits(first.bank ?? ""), agency: String(first.agency ?? "").trim() };
  const freight = Number(c.freight);
  const inst = pays
    .flatMap((p) => p.installments ?? [])
    .slice()
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .map((x, i) => ({ number: i + 1, dueDate: x.dueDate, value: Number(x.value) }));
  const sum = inst.reduce((s, x) => s + x.value, 0);
  if (inst.length && sum > freight) throw new BusinessError("As parcelas do CIOT passam do valor do frete: corrija o CIOT antes de usar no MDF-e.");
  return {
    name: payerName,
    doc: payerDoc,
    components: [{ type: "99" as const, value: freight, description: "Frete" }],
    contractValue: freight,
    installments: inst,
    advance: inst.length && freight - sum > 0 ? freight - sum : null,
    bank,
  };
}

/** MDF-e da transportadora (tpEmit 1): documentos = CT-e autorizados da filial; CIOT obrigatório (regra 684). */
async function createTransporterDraft(
  ctx: Ctx,
  input: MdfeDraftInput,
  o: { branchId: string; branch: Doc; company: Doc; settings: MdfeSettings; vehicle: Doc; trailers: Doc[]; drivers: Doc[]; cteIds: string[] },
): Promise<Doc> {
  const { branchId, branch, company, settings, vehicle, trailers, drivers, cteIds } = o;
  assert(!(input.fiscalDocumentIds ?? []).length, "Escolha NF-e (carga própria) ou CT-e (transportadora), não os dois.");
  assert(cteIds.length <= 2000, "No máximo 2.000 CT-e por manifesto nesta tela.");
  assert(input.ciotId, "Informe o CIOT da operação: a transportadora só emite o MDF-e com CIOT (rejeição 684, NT 2026.001).");
  const cte = await cteSettings(ctx, branchId);
  assert(/^\d{8}$/.test(cte.rntrc), "Cadastre o RNTRC da empresa (8 dígitos) nas configurações do CT-e (regra F108).");
  const linked = await linkedKeys(ctx);
  const ctes: Doc[] = [];
  for (const id of cteIds) {
    const d = await ctx.store.get("cte_documents", id);
    assert(d && d.companyId === ctx.companyId && d.branchId === branchId, "CT-e não encontrado nesta filial.");
    assert(d.status === "authorized" && isValidAccessKey(d.accessKey ?? ""), `CT-e ${d.number ?? ""} não está autorizado.`);
    const other = linked.get(d.accessKey);
    if (other) throw new BusinessError(`O CT-e ${d.number ?? d.accessKey} já está no MDF-e ${other.number ? `nº ${other.number}` : "em rascunho"}.`);
    if (settings.provider === "sefaz") assert(!d.isSimulated && d.environment === MDFE_ENVIRONMENT, `CT-e ${d.number ?? ""}: o MDF-e pela SEFAZ (homologação) só aceita CT-e autorizados em homologação.`);
    ctes.push(d);
  }
  const groups = new Map<string, { cityCode: string; cityName: string; uf: string; nfeKeys: string[]; cteKeys: string[]; cteDocumentIds: string[] }>();
  for (const d of ctes) {
    const a = d.end ?? {};
    assert(/^\d{7}$/.test(a.cityCode ?? "") && UF_CODE[a.uf ?? ""], `CT-e ${d.number ?? ""}: sem município de término da prestação.`);
    const g = groups.get(a.cityCode) ?? { cityCode: a.cityCode, cityName: a.cityName ?? "", uf: a.uf, nfeKeys: [] as string[], cteKeys: [] as string[], cteDocumentIds: [] as string[] };
    g.cteKeys.push(d.accessKey);
    g.cteDocumentIds.push(d.id);
    groups.set(a.cityCode, g);
  }
  const ufs = [...new Set([...groups.values()].map((g) => g.uf))];
  if (ufs.length > 1) throw new BusinessError(`Os CT-e escolhidos terminam em UFs diferentes (${ufs.join(", ")}): faça um MDF-e por UF de destino.`);
  const ufEnd = ufs[0];
  const ufStart = String(branch.uf ?? branch.address?.uf ?? company.address?.uf ?? "");
  assert(UF_CODE[ufStart], "UF da filial não cadastrada (Fiscal → Configurações → Emitente).");
  const loading = input.loading?.cityCode
    ? { cityCode: input.loading.cityCode, cityName: input.loading.cityName }
    : { cityCode: String(branch.cityCode ?? branch.address?.cityCode ?? ""), cityName: String(branch.cityName ?? branch.address?.cityName ?? "") };
  try {
    checkPlace(loading, ufStart, "Município de carregamento");
  } catch (e) {
    throw new BusinessError(e instanceof Error ? e.message : String(e));
  }
  const route = [...new Set((input.route ?? []).map((r) => String(r).toUpperCase()).filter(Boolean))];
  const cargoValue = ctes.reduce((s, d) => s + Number(d.cargoValue ?? 0), 0);
  const weightMilli = ctes.reduce((s, d) => s + Number(((d.measures ?? []) as any[]).find((m) => m.unit === "01")?.qty ?? 0), 0);
  const weightKg = input.weightKg != null && Number(input.weightKg) > 0 ? Number(input.weightKg) : weightMilli / 1000;
  assert(weightKg > 0, "Os CT-e não trazem o peso bruto: informe o peso total da carga (kg).");
  const ins = input.insurance?.insurerName ? { responsible: "1" as const, insurerName: input.insurance.insurerName, insurerCnpj: onlyDigits(input.insurance.insurerCnpj), policy: input.insurance.policy || null, endorsements: input.insurance.endorsement ? [input.insurance.endorsement] : [] } : null;
  const takers = ctes.map((d) => {
    const t = d.taker === "0" ? d.sender : d.recipient;
    return { name: String(t?.name ?? "").slice(0, 60), doc: onlyDigits(t?.doc ?? "") };
  });
  const emitter = await emitterFor(ctx, branchId);
  const contracted = await contractedTransport(ctx, input, {
    tpEmit: "1",
    settings,
    emitter,
    vehicle,
    singleUnloadZip: ctes.length === 1 ? onlyDigits(ctes[0].recipient?.address?.zip ?? "") : null,
    takers,
    rntrc: cte.rntrc,
    defaultProduct: ctes[0]?.product ?? null,
  });
  const draft: Record<string, any> = {
    companyId: ctx.companyId,
    branchId,
    createdBy: ctx.user.id,
    status: "draft",
    provider: settings.provider,
    environment: MDFE_ENVIRONMENT,
    isSimulated: settings.provider === "simulated",
    series: settings.series,
    ufStart,
    ufEnd,
    loading: [loading],
    route,
    vehicle: { ...vehicleSnap(vehicle), owner: contracted.owner },
    ...contracted.fields,
    trailers: trailers.map(vehicleSnap),
    drivers: drivers.map((d) => ({ id: d.id, name: d.name, cpf: d.cpf })),
    unloading: [...groups.values()],
    nfeCount: 0,
    cteCount: ctes.length,
    cargoValue,
    weightUnit: "01",
    weight: Math.round(weightKg * 1000),
    insurance: ins ? [ins] : [],
    seals: (input.seals ?? []).map((s) => String(s).trim()).filter(Boolean).slice(0, 20),
    additionalInfo: String(input.additionalInfo ?? "").trim().slice(0, 2000) || null,
    tripStartAt: input.tripStartAt || null,
    plate: vehicle.plate,
    events: {},
  };
  checkLayout(draft, emitter);
  const doc = await ctx.store.create("mdfe_documents", draft, newId());
  await audit(ctx, {
    module: "fiscal",
    action: "mdfe.create",
    entityType: "mdfe_document",
    entityId: doc.id,
    summary: `MDF-e de transportadora em rascunho: ${ctes.length} CT-e, ${ufStart} → ${ufEnd}, veículo ${vehicle.plate}, CIOT ${contracted.fields.ciot.codes[0]}`,
    after: { ufStart, ufEnd, plate: vehicle.plate, cteCount: ctes.length, cargoValue, drivers: drivers.map((d) => maskCpf(d.cpf)), ciot: contracted.fields.ciot.codes[0], tpEmit: "1", tpTransp: contracted.fields.tpTransp },
    related: [...ctes.map((d) => `cte_document:${d.id}`), `ciot_operation:${contracted.ciotDoc.id}`],
  });
  return doc;
}

export async function discardMdfeDraft(ctx: Ctx, id: string, reason?: string) {
  requirePerm(ctx, "fiscal", "edit");
  requireAction(ctx, "mdfe.issue");
  const doc = await getOwn(ctx, id);
  assert(["draft", "rejected"].includes(doc.status), "Só rascunhos e rejeitados podem ser descartados.");
  assert(!(await claimRunning(ctx, "mdfe.send", doc.id, (doc.attempts ?? 0) + 1)), "Este MDF-e está sendo transmitido agora: aguarde e atualize a página.");
  const after = await ctx.store.update("mdfe_documents", id, { status: "discarded", discardedAt: nowIso(), statusMessage: reason ? String(reason).slice(0, 300) : doc.statusMessage });
  await audit(ctx, { module: "fiscal", action: "mdfe.discard", entityType: "mdfe_document", entityId: id, summary: `MDF-e ${doc.number ? `nº ${doc.number}` : "em rascunho"} descartado`, reason: reason ?? null, branchId: doc.branchId });
  return after;
}

// ───────────────────────────── emissão

async function getOwn(ctx: Ctx, id: string): Promise<Doc> {
  const doc = await ctx.store.get("mdfe_documents", id);
  assert(doc && doc.companyId === ctx.companyId, "MDF-e não encontrado.");
  assert(!ctx.branchId || doc.branchId === ctx.branchId, "MDF-e de outra filial: selecione a filial do documento no topo da tela.");
  return doc;
}

async function emitterFor(ctx: Ctx, branchId: string): Promise<MdfeEmitter> {
  const branch = await companyBranch(ctx, branchId);
  const company = await ctx.store.getOrThrow("companies", ctx.companyId);
  const cnpj = onlyDigits(branch.cnpj ?? company.cnpj);
  const sp = new SefazProvider(ctx.store, { companyId: ctx.companyId, branchId } as any);
  const { emitter } = await sp.emitter(cnpj);
  return { cnpj, ie: emitter.ie, name: emitter.name, tradeName: emitter.tradeName, address: { ...emitter.address, email: company.email ?? undefined } } as MdfeEmitter;
}

function xmlInput(doc: Doc, emitter: MdfeEmitter, num: { number: number; cMDF: string; issuedAt: Date | string }): MdfeInput {
  return {
    environment: doc.environment,
    emitter,
    series: doc.series,
    number: num.number,
    cMDF: num.cMDF,
    issuedAt: num.issuedAt,
    ufStart: doc.ufStart,
    ufEnd: doc.ufEnd,
    loading: doc.loading,
    route: doc.route ?? [],
    tripStartAt: doc.tripStartAt ?? null,
    vehicle: doc.vehicle,
    trailers: doc.trailers ?? [],
    drivers: doc.drivers,
    unloading: doc.unloading.map((u: any) => ({ cityCode: u.cityCode, cityName: u.cityName, nfeKeys: u.nfeKeys ?? [], cteKeys: u.cteKeys ?? [] })),
    tpEmit: doc.tpEmit ?? "2",
    tpTransp: doc.tpTransp ?? null,
    antt: doc.antt ?? null,
    prodPred: doc.prodPred ?? null,
    insurance: doc.insurance ?? [],
    cargoValue: doc.cargoValue,
    weightUnit: doc.weightUnit,
    weight: doc.weight,
    seals: doc.seals ?? [],
    additionalInfo: [doc.isSimulated ? "DOCUMENTO EMITIDO EM SIMULACAO - SEM VALOR FISCAL" : "", doc.additionalInfo ?? "", doc.ciot?.notice ? `CIOT ${doc.ciot.codes?.[0] ?? ""}: ${doc.ciot.notice}` : ""].filter(Boolean).join(" - "),
    respTec: respTecFromEnv(),
  };
}

async function providerFor(ctx: Ctx, doc: Doc): Promise<{ provider: MdfeProvider; credentials: SigningCredentials | null }> {
  if (doc.provider !== "sefaz") return { provider: new SimulatedMdfeProvider(now), credentials: null };
  const cfg = await getFiscalConfig(ctx.store, ctx.companyId, doc.branchId);
  if (!cfg?.certificate?.fileId && !deps.credentials) throw new BusinessError("SEFAZ direto precisa do certificado A1: envie o .pfx em Fiscal → Configurações → Certificado.");
  let cred: SigningCredentials;
  try {
    cred = deps.credentials ?? (await new SefazProvider(ctx.store, cfg!).credentials());
  } catch (e: any) {
    throw new BusinessError(e?.message ?? "Não foi possível abrir o certificado A1.");
  }
  return { provider: new SefazMdfeProvider(doc.environment, async () => ({ keyPem: cred.keyPem, certPem: cred.certPem }), deps.transport), credentials: cred };
}

async function storeXml(ctx: Ctx, doc: Doc, name: string, xml: string) {
  const f = await saveFile(ctx, { bucket: "documents", name, mime: "application/xml", data: Buffer.from(xml, "utf8"), entityType: "mdfe_document", entityId: doc.id, kind: "xml", branchId: doc.branchId });
  return f.id;
}

/** Emite (ou reenvia depois de rejeição). Sem resposta conclusiva → "consultar" antes de qualquer reenvio. */
export async function issueMdfe(ctx: Ctx, id: string): Promise<Doc> {
  requirePerm(ctx, "fiscal", "create");
  requireAction(ctx, "mdfe.issue");
  let doc = await getOwn(ctx, id);
  if (doc.status === "authorized") return doc;
  assert(doc.status !== "unknown", "A última transmissão ficou sem resposta: use “Consultar na SEFAZ” antes de reenviar.");
  assert(["draft", "rejected"].includes(doc.status), "Este MDF-e não pode mais ser emitido.");
  const open = await openForPlate(ctx, doc.vehicle.plate, doc.id);
  if (open) throw new BusinessError(`O veículo ${doc.vehicle.plate} já está no MDF-e nº ${open.number ?? "(sem número)"}, ainda não encerrado ou sem resposta da SEFAZ: resolva-o antes (regra da SEFAZ).`);
  const attempt = (doc.attempts ?? 0) + 1;
  const claimId = await claimOnce(ctx, "mdfe.send", doc.id, attempt);
  try {
    doc = await getOwn(ctx, id);
    assert(["draft", "rejected"].includes(doc.status) && (doc.attempts ?? 0) + 1 === attempt, "Este MDF-e mudou enquanto era transmitido: atualize a página.");
    const emitter = await emitterFor(ctx, doc.branchId);
    // número e código numérico reservados uma única vez. "rejected" aqui é sempre recusa real (ou envio que não saiu
    // do ERP): a chave anterior não foi autorizada, então a nova data de emissão é segura.
    if (!doc.number) {
      const key = `mdfenum:${doc.companyId}:${doc.branchId}:${doc.isSimulated ? "sim" : doc.environment}:${doc.series}`;
      const number = await nextNumber(ctx.store, key);
      doc = await ctx.store.update("mdfe_documents", doc.id, { number, cMDF: randomCMDF(number), issuedAt: now().toISOString() });
    } else if (doc.status === "rejected") {
      doc = await ctx.store.update("mdfe_documents", doc.id, { issuedAt: now().toISOString() });
    }
    let built;
    try {
      built = buildMdfeXml(xmlInput(doc, emitter, { number: doc.number, cMDF: doc.cMDF, issuedAt: doc.issuedAt }));
    } catch (e) {
      if (e instanceof MdfeXmlError) throw new BusinessError(e.message);
      throw e;
    }
    const { provider, credentials } = await providerFor(ctx, doc);
    const qrCode = mdfeQrCode(built.accessKey, doc.environment);
    const signed = credentials ? withQrCode(signXml(built.xml, "infMDFe", built.id, credentials, MDFE_NS), qrCode) : withQrCode(built.xml, qrCode);
    // o XML assinado fica guardado ANTES do envio: a consulta posterior monta o mdfeProc com exatamente o que foi enviado
    const sentFileId = await storeXml(ctx, doc, `${doc.isSimulated ? "SIMULACAO-" : ""}${built.accessKey}-mdfe-enviado-${attempt}.xml`, signed);
    // marcado "sem resposta" antes de transmitir: se o processo cair no meio, a tela pede consulta, nunca reenvio
    doc = await ctx.store.update("mdfe_documents", doc.id, { status: "unknown", statusCode: null, statusMessage: "Transmissão em andamento.", accessKey: built.accessKey, qrCode, sentFileId, attempts: attempt, lastAttemptAt: nowIso() });
    let r;
    try {
      r = await provider.authorize(signed, built.accessKey);
    } catch (e: any) {
      const msg = String(e?.message ?? e).slice(0, 500);
      // só é seguro reenviar quando é certo que o pedido não chegou à SEFAZ (conexão nem estabelecida, certificado recusado)
      const safe = e instanceof SoapTransportError && e.notDelivered;
      await ctx.store.update("mdfe_documents", doc.id, { status: safe ? "rejected" : "unknown", statusCode: null, statusMessage: safe ? msg : `${msg} Consulte a situação antes de reenviar.` });
      await audit(ctx, { module: "fiscal", action: "mdfe.issue", entityType: "mdfe_document", entityId: doc.id, summary: `MDF-e nº ${doc.number}: falha de comunicação — ${msg.slice(0, 200)}`, result: "failure", branchId: doc.branchId });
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

async function applyAuth(ctx: Ctx, doc: Doc, r: Awaited<ReturnType<MdfeProvider["authorize"]>>, signed: string) {
  const label = `MDF-e nº ${doc.number}`;
  if (r.status === "authorized") {
    const xml = r.procXml ?? signed;
    const xmlFileId = await storeXml(ctx, doc, `${doc.isSimulated ? "SIMULACAO-" : ""}${doc.accessKey ?? "mdfe"}-mdfe.xml`, xml);
    const after = await ctx.store.update("mdfe_documents", doc.id, { status: "authorized", protocol: r.protocol, authorizedAt: r.receivedAt ? new Date(r.receivedAt).toISOString() : nowIso(), statusCode: r.cStat, statusMessage: r.message, xmlFileId });
    await audit(ctx, { module: "fiscal", action: "mdfe.issue", entityType: "mdfe_document", entityId: doc.id, summary: `${label} autorizado${doc.isSimulated ? " (simulação)" : ""} — ${doc.ufStart} → ${doc.ufEnd}, veículo ${doc.vehicle.plate}`, after: { status: "authorized", protocol: r.protocol, accessKey: doc.accessKey }, branchId: doc.branchId });
    return after;
  }
  const status = r.status === "unknown" ? "unknown" : "rejected";
  const after = await ctx.store.update("mdfe_documents", doc.id, { status, statusCode: r.cStat, statusMessage: r.message.slice(0, 500) });
  await audit(ctx, { module: "fiscal", action: "mdfe.issue", entityType: "mdfe_document", entityId: doc.id, summary: `${label} ${status === "unknown" ? "sem resposta da SEFAZ" : `rejeitado (${r.cStat ?? "?"})`}: ${r.message}`.slice(0, 480), result: "failure", branchId: doc.branchId });
  return after;
}

/** Consulta a situação pela chave (depois de uma transmissão sem resposta). */
export async function consultMdfe(ctx: Ctx, id: string): Promise<Doc> {
  requirePerm(ctx, "fiscal", "view");
  requireAction(ctx, "mdfe.issue");
  const doc = await getOwn(ctx, id);
  assert(doc.accessKey && ["unknown", "rejected"].includes(doc.status), "Nada a consultar neste MDF-e.");
  // consultar no meio da transmissão daria 217 (a SEFAZ ainda não processou) e liberaria um reenvio indevido
  assert(!(await claimRunning(ctx, "mdfe.send", doc.id, doc.attempts ?? 0)), "Este MDF-e está sendo transmitido agora: aguarde alguns segundos e atualize a página.");
  const { provider } = await providerFor(ctx, doc);
  // o mdfeProc precisa do XML exatamente como foi enviado (a assinatura do protocolo confere com ele)
  const signed = doc.sentFileId ? (await readFile(ctx, doc.sentFileId)).data.toString("utf8") : "";
  let r;
  try {
    r = provider instanceof SefazMdfeProvider ? await provider.consult(doc.accessKey, signed) : await provider.consult(doc.accessKey);
  } catch (e: any) {
    throw new BusinessError(`Não foi possível consultar a SEFAZ agora: ${String(e?.message ?? e).slice(0, 300)} Tente de novo em instantes.`);
  }
  if (r.status === "authorized") return applyAuth(ctx, doc, r, signed);
  // 217 = não consta na base: a transmissão não chegou; pode reenviar
  if (r.cStat === "217") {
    const after = await ctx.store.update("mdfe_documents", doc.id, { status: "rejected", statusCode: r.cStat, statusMessage: `${r.message} — pode transmitir de novo.` });
    return after;
  }
  return ctx.store.update("mdfe_documents", doc.id, { statusMessage: r.message.slice(0, 500) });
}

// ───────────────────────────── eventos

async function sendEvent(ctx: Ctx, doc: Doc, type: string, extra: Record<string, any>, auditAction: string, summary: string) {
  assert(doc.status === "authorized" && doc.protocol, "O MDF-e precisa estar autorizado.");
  const prevSeq = Number(doc.events?.[type] ?? 0);
  // o que identifica o pedido (o Id do evento não inclui o conteúdo): repetição só com o MESMO conteúdo
  const payloadKey = type === EV_ADD_DRIVER ? `cpf:${onlyDigits(extra.driver?.cpf ?? "")}` : type === EV_CLOSE ? `close:${extra.closeDate}|${extra.closeUf}|${extra.closeCityCode}` : "cancel";
  const pending = doc.pendingEvent ?? null;
  if (pending && (pending.type !== type || (pending.payloadKey && pending.payloadKey !== payloadKey))) {
    throw new BusinessError(`Há um evento anterior sem resposta da SEFAZ (${EVENT_NAME[pending.type] ?? pending.type}${pending.label ? `: ${pending.label}` : ""}): repita exatamente esse pedido antes de fazer outro.`);
  }
  const seq = pending ? pending.seq : prevSeq + 1;
  const tries = Number(pending?.tries ?? 0);
  const claimId = await claimOnce(ctx, "mdfe.event", doc.id, type, seq, tries);
  try {
    return await sendEventClaimed(ctx, doc, type, extra, auditAction, summary, { seq, tries, payloadKey, pending: Boolean(pending) });
  } finally {
    await releaseClaim(ctx, claimId, "done");
  }
}

const EVENT_NAME: Record<string, string> = { [EV_CANCEL]: "cancelamento", [EV_CLOSE]: "encerramento", [EV_ADD_DRIVER]: "inclusão de motorista" };

async function sendEventClaimed(ctx: Ctx, doc: Doc, type: string, extra: Record<string, any>, auditAction: string, summary: string, o: { seq: number; tries: number; payloadKey: string; pending: boolean }) {
  const seq = o.seq;
  // órgão e CNPJ vêm da chave do manifesto (não do cadastro de hoje, que pode ter mudado)
  const keyUf = UF_BY_CODE[String(doc.accessKey).slice(0, 2)];
  const keyCnpj = String(doc.accessKey).slice(6, 20);
  let built;
  try {
    built = buildMdfeEventXml({ accessKey: doc.accessKey, environment: doc.environment, cnpj: keyCnpj, uf: keyUf, at: now(), sequence: seq, type: type as any, protocol: doc.protocol, ...extra });
  } catch (e) {
    if (e instanceof MdfeXmlError) throw new BusinessError(e.message);
    throw e;
  }
  const { provider, credentials } = await providerFor(ctx, doc);
  const signed = credentials ? signXml(built.xml, "infEvento", built.id, credentials, MDFE_NS) : built.xml;
  let r;
  try {
    r = await provider.event(signed);
  } catch (e: any) {
    throw new BusinessError(`Não foi possível transmitir o evento: ${e?.message ?? e}`);
  }
  // 631 = duplicidade: o evento já estava registrado (resposta anterior perdida). Só vale quando ESTE pedido estava
  // pendente (mesmo conteúdo); sem pendência, é outro evento com o mesmo número → recusa e pede conferência.
  if (r.status === "rejected" && r.cStat === "631" && o.pending) r = { ...r, status: "registered", protocol: r.message.match(/nProt:(\d{15})/)?.[1] ?? null };
  const evId = detId("mdfeevent", `${doc.id}|${type}|${seq}|${Date.now()}`);
  let xmlFileId: string | null = null;
  if (r.status === "registered") xmlFileId = await storeXml(ctx, doc, `${doc.isSimulated ? "SIMULACAO-" : ""}${doc.accessKey}-evento-${type}-${seq}.xml`, r.procXml ?? signed);
  await ctx.store.create(
    "mdfe_events",
    { companyId: ctx.companyId, branchId: doc.branchId, createdBy: ctx.user.id, documentId: doc.id, type, seq, status: r.status, statusCode: r.cStat, message: r.message.slice(0, 500), protocol: r.protocol, occurredAt: nowIso(), xmlFileId, detail: extra.driver ? { driverName: extra.driver.name, driverCpf: maskCpf(extra.driver.cpf) } : extra.closeCityCode ? { closeDate: extra.closeDate, closeUf: extra.closeUf, closeCityCode: extra.closeCityCode } : null },
    evId,
  );
  await audit(ctx, { module: "fiscal", action: auditAction, entityType: "mdfe_document", entityId: doc.id, summary: `${summary} — ${r.status === "registered" ? "registrado" : r.status === "unknown" ? "sem resposta" : `rejeitado (${r.cStat ?? "?"}): ${r.message}`}`.slice(0, 480), result: r.status === "registered" ? "success" : "failure", branchId: doc.branchId, reason: extra.justification ?? null });
  if (r.status === "rejected" && o.pending) await ctx.store.update("mdfe_documents", doc.id, { pendingEvent: null });
  if (r.status === "unknown") await ctx.store.update("mdfe_documents", doc.id, { pendingEvent: { type, seq, payloadKey: o.payloadKey, tries: o.tries + 1, label: extra.driver?.name ?? extra.closeDate ?? null } });
  return { r, seq };
}

export async function cancelMdfe(ctx: Ctx, id: string, justification: string): Promise<Doc> {
  requirePerm(ctx, "fiscal", "edit");
  requireAction(ctx, "mdfe.cancel");
  const doc = await getOwn(ctx, id);
  assert(doc.status === "authorized", "Só um MDF-e autorizado e não encerrado pode ser cancelado.");
  const ageH = (now().getTime() - new Date(doc.authorizedAt).getTime()) / 3600000;
  assert(ageH <= CANCEL_WINDOW_HOURS, `Prazo de cancelamento encerrado (${CANCEL_WINDOW_HOURS} h depois da autorização): encerre o MDF-e.`);
  const { r, seq } = await sendEvent(ctx, doc, EV_CANCEL, { justification }, "mdfe.cancel", `Cancelamento do MDF-e nº ${doc.number}`);
  if (r.status === "registered") return ctx.store.update("mdfe_documents", id, { status: "cancelled", cancelledAt: nowIso(), cancelReason: String(justification).slice(0, 255), events: { ...(doc.events ?? {}), [EV_CANCEL]: seq }, pendingEvent: null });
  throw new BusinessError(r.status === "unknown" ? r.message : `Cancelamento rejeitado (${r.cStat ?? "?"}): ${r.message}`);
}

export async function closeMdfe(ctx: Ctx, id: string, input: { date?: string; uf?: string; cityCode?: string } = {}): Promise<Doc> {
  requirePerm(ctx, "fiscal", "edit");
  requireAction(ctx, "mdfe.issue");
  const doc = await getOwn(ctx, id);
  assert(doc.status === "authorized", "Só um MDF-e autorizado pode ser encerrado.");
  const last = doc.unloading[doc.unloading.length - 1];
  const todayLocal = toLocalDate(now());
  const closeDate = input.date || todayLocal;
  const closeUf = input.uf || doc.ufEnd;
  const closeCityCode = input.cityCode || last.cityCode;
  assert(closeDate >= toLocalDate(doc.authorizedAt ?? doc.issuedAt), "A data do encerramento não pode ser anterior à emissão.");
  assert(closeDate <= todayLocal, "A data do encerramento não pode ser futura.");
  const { r, seq } = await sendEvent(ctx, doc, EV_CLOSE, { closeDate, closeUf, closeCityCode }, "mdfe.close", `Encerramento do MDF-e nº ${doc.number}`);
  if (r.status === "registered") return ctx.store.update("mdfe_documents", id, { status: "closed", closedAt: nowIso(), close: { date: closeDate, uf: closeUf, cityCode: closeCityCode }, events: { ...(doc.events ?? {}), [EV_CLOSE]: seq }, pendingEvent: null });
  throw new BusinessError(r.status === "unknown" ? r.message : `Encerramento rejeitado (${r.cStat ?? "?"}): ${r.message}`);
}

export async function addMdfeDriver(ctx: Ctx, id: string, driverId: string): Promise<Doc> {
  requirePerm(ctx, "fiscal", "edit");
  requireAction(ctx, "mdfe.issue");
  const doc = await getOwn(ctx, id);
  assert(doc.status === "authorized", "Só é possível incluir motorista em MDF-e autorizado e não encerrado.");
  const d = await ctx.store.get("transport_drivers", driverId);
  assert(d && d.companyId === ctx.companyId && d.active, "Motorista inválido ou desativado.");
  assert(!doc.drivers.some((x: any) => x.cpf === d.cpf), "Este motorista já está no manifesto.");
  assert(doc.drivers.length < 10, "O manifesto já tem 10 motoristas (máximo do leiaute).");
  const { r, seq } = await sendEvent(ctx, doc, EV_ADD_DRIVER, { driver: { name: d.name, cpf: d.cpf } }, "mdfe.driver", `Inclusão de motorista (${d.name}) no MDF-e nº ${doc.number}`);
  if (r.status === "registered") return ctx.store.update("mdfe_documents", id, { drivers: [...doc.drivers, { id: d.id, name: d.name, cpf: d.cpf }], events: { ...(doc.events ?? {}), [EV_ADD_DRIVER]: seq }, pendingEvent: null });
  throw new BusinessError(r.status === "unknown" ? r.message : `Inclusão de motorista rejeitada (${r.cStat ?? "?"}): ${r.message}`);
}

// ───────────────────────────── consultas e indicadores

export async function listMdfe(ctx: Ctx, opts: { status?: string } = {}) {
  requirePerm(ctx, "fiscal", "view");
  const branchId = requireBranch(ctx);
  const rows = await listAll(ctx.store, "mdfe_documents", { filters: [["eq", "companyId", ctx.companyId]] });
  return rows.filter((d) => d.branchId === branchId && (!opts.status || d.status === opts.status)).sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
}

export async function getMdfe(ctx: Ctx, id: string) {
  requirePerm(ctx, "fiscal", "view");
  const doc = await getOwn(ctx, id);
  const events = (await listAll(ctx.store, "mdfe_events", { filters: [["eq", "documentId", id]] })).filter((e) => e.companyId === ctx.companyId).sort((a, b) => String(a.occurredAt).localeCompare(String(b.occurredAt)));
  return { doc, events };
}

/** Manifestos autorizados ainda não encerrados, com idade em dias (alerta a partir de OPEN_ALERT_DAYS). */
export function openManifests(docs: Doc[], ref = now()) {
  return docs
    .filter((d) => d.status === "authorized")
    .map((d) => ({ doc: d, days: Math.floor((ref.getTime() - new Date(d.authorizedAt ?? d.issuedAt).getTime()) / 86400000) }))
    .sort((a, b) => b.days - a.days);
}

export const canCancelNow = (d: Doc, ref = now()) => d.status === "authorized" && (ref.getTime() - new Date(d.authorizedAt).getTime()) / 3600000 <= CANCEL_WINDOW_HOURS;
