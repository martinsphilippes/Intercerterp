import { listAll, newId } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import { audit } from "@/lib/core/audit";
import { assert, BusinessError } from "@/lib/core/errors";
import { requireAction, requireBranch, requirePerm, type Ctx } from "@/lib/core/ctx";
import { getSetting, setSetting } from "@/lib/core/settings";
import { formatDoc, onlyDigits } from "@/lib/core/text";
import { nowIso, toLocalDate } from "@/lib/dates";
import { getFiscalConfig } from "@/domain/fiscal/service";
import { SefazProvider } from "@/domain/fiscal/sefaz/provider";
import type { SigningCredentials } from "@/domain/fiscal/sefaz/sign";
import { SoapTransportError, type SoapTransport } from "@/domain/fiscal/sefaz/soap";
import {
  cancelJson,
  cancelWindowOpen,
  CIOT_TYPE_LABEL,
  CiotRuleError,
  closeJson,
  declarationJson,
  isCiotCode,
  isDoc,
  normalizeCiotPlate,
  normalizeRntrc,
  rectifyJson,
  simulatedOperationId,
  validateDeclaration,
  type CiotCargo,
  type CiotCloseInput,
  type CiotDeclarationInput,
  type CiotPayment,
  type CiotRectifyInput,
  type CiotRoute,
  type CiotType,
  type CiotVehicle,
} from "./ciot-rules";
import { AnttCiotProvider, SimulatedCiotProvider, type CiotEnvironment, type CiotEventResult, type CiotProvider } from "./ciot-provider";
import { maskCpf } from "./fleet";
import { claimOnce as claimTransport, claimRunning, releaseClaim } from "./claims";

/**
 * CIOT (ADD_ON “Geração de CIOT”, requer 04.05) — declaração da operação de transporte na ANTT (serviço PEF, DCS v1.2).
 *
 * Fluxo: rascunho → declarar (código da operação fixo; sem resposta → consultar, nunca redeclarar com outro código) →
 * retificar (fracionada e TAC-agregado) → encerrar; ou cancelar até 24 h depois do início da viagem. O CIOT declarado
 * entra no MDF-e (grupo infCIOT, regra 684 da NT 2026.001 do MDF-e).
 *
 * Código da operação: na Simulação o ERP gera (começa com 9999). No ANTT direto ele vem do programa oficial da ANTT
 * (regra B4/B16 — algoritmo não público): o usuário informa o código gerado por esse programa.
 *
 * Segurança: dados bancários, chave Pix e CPF do contratado nunca vão para auditoria nem log; CPF aparece mascarado.
 */

export const CIOT_SETTINGS_KEY = "transport.ciot";
/** Produção só depois da homologação real e da aprovação da ANTT; até lá, tudo em homologação. */
export const CIOT_ENVIRONMENT: CiotEnvironment = "homologacao";

export interface CiotSettings {
  provider: "simulated" | "antt";
}
export const DEFAULT_CIOT_SETTINGS: CiotSettings = { provider: "simulated" };

export const CIOT_STATUS_LABEL: Record<string, string> = {
  draft: "Rascunho",
  rejected: "Recusado pela ANTT",
  unknown: "Sem resposta — consultar",
  declared: "Declarado",
  closed: "Encerrado",
  cancelled: "Cancelado",
  discarded: "Descartado",
};

const LIVE = ["draft", "rejected", "unknown", "declared"];

// ───────────────────────────── dependências substituíveis nos testes

interface CiotDeps {
  transport?: SoapTransport;
  credentials?: SigningCredentials;
  now?: () => Date;
}
let deps: CiotDeps = {};
/** Só para testes: transporte falso da ANTT, credenciais já abertas e relógio. */
export function setCiotDepsForTests(d: CiotDeps) {
  deps = d;
}
const now = () => (deps.now ? deps.now() : new Date());

const claimOnce = (ctx: Ctx, type: string, entityId: string, ...parts: Array<string | number>) =>
  claimTransport(ctx, { type, entityType: "ciot_operation", entityId, busy: "Esta operação já está sendo enviada à ANTT (outro clique ou outra tela): aguarde e atualize a página." }, ...parts);

const docLabel = (d: string | null | undefined) => {
  const x = onlyDigits(d);
  return x.length === 11 ? maskCpf(x) : formatDoc(x);
};

const rule = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (e) {
    if (e instanceof CiotRuleError) throw new BusinessError(e.message);
    throw e;
  }
};

// ───────────────────────────── configuração

export async function ciotSettings(ctx: Ctx, branchId: string | null = ctx.branchId): Promise<CiotSettings> {
  const s = await getSetting<Partial<CiotSettings>>(ctx.store, ctx.companyId, branchId, CIOT_SETTINGS_KEY, {});
  return { provider: s.provider === "antt" ? "antt" : "simulated" };
}

export async function saveCiotSettings(ctx: Ctx, input: { provider: string }) {
  requirePerm(ctx, "fiscal", "edit");
  requireAction(ctx, "ciot.configure");
  const branchId = requireBranch(ctx);
  if (input.provider === "ipef") throw new BusinessError("Nenhuma IPEF foi contratada ainda: escolha Simulação ou ANTT direto.");
  const provider = input.provider === "antt" ? "antt" : input.provider === "simulated" ? "simulated" : null;
  assert(provider, "Escolha o modo: Simulação ou ANTT direto.");
  if (provider === "antt") {
    const cfg = await getFiscalConfig(ctx.store, ctx.companyId, branchId);
    assert(cfg?.certificate?.fileId, "ANTT direto precisa do certificado A1: envie o .pfx em Fiscal → Configurações → Certificado.");
  }
  const before = await ciotSettings(ctx, branchId);
  const after: CiotSettings = { provider };
  await setSetting(ctx.store, ctx.companyId, branchId, CIOT_SETTINGS_KEY, after, ctx.user.id);
  await audit(ctx, { module: "fiscal", action: "ciot.settings", entityType: "branch", entityId: branchId, summary: `CIOT configurado: ${provider === "antt" ? "ANTT direto (homologação)" : "Simulação"}`, before, after });
  return after;
}

async function branchCnpj(ctx: Ctx, branchId: string): Promise<string> {
  const branch = await ctx.store.get("branches", branchId);
  assert(branch && branch.companyId === ctx.companyId, "Filial não encontrada.");
  const company = await ctx.store.getOrThrow("companies", ctx.companyId);
  const cnpj = onlyDigits(branch.cnpj ?? company.cnpj);
  assert(cnpj.length === 14, "CNPJ da filial não cadastrado.");
  return cnpj;
}

async function providerFor(ctx: Ctx, doc: Doc): Promise<CiotProvider> {
  if (doc.provider !== "antt") return new SimulatedCiotProvider(now);
  const cfg = await getFiscalConfig(ctx.store, ctx.companyId, doc.branchId);
  if (!cfg?.certificate?.fileId && !deps.credentials) throw new BusinessError("ANTT direto precisa do certificado A1: envie o .pfx em Fiscal → Configurações → Certificado.");
  let cred: SigningCredentials;
  try {
    cred = deps.credentials ?? (await new SefazProvider(ctx.store, cfg!).credentials());
  } catch (e: any) {
    throw new BusinessError(e?.message ?? "Não foi possível abrir o certificado A1.");
  }
  return new AnttCiotProvider(doc.environment ?? CIOT_ENVIRONMENT, async () => ({ keyPem: cred.keyPem, certPem: cred.certPem }), deps.transport);
}

// ───────────────────────────── rascunho

export interface CiotDraftInput {
  type: CiotType;
  /** só no ANTT direto: código de 12 dígitos gerado pelo programa oficial da ANTT */
  operationId?: string | null;
  contractedDoc: string;
  contractedRntrc: string;
  contractedName?: string | null;
  /** padrão: a própria empresa (CNPJ da filial) */
  contractorDoc?: string | null;
  contractorRntrc?: string | null;
  recipientDoc?: string | null;
  freight: number;
  tripStart?: string | null;
  tripEnd: string;
  vehicles: CiotVehicle[];
  routes?: CiotRoute[];
  cargo?: CiotCargo | null;
  payments: CiotPayment[];
  indicators?: { highPerformance: boolean; emptyReturn: boolean; composition: boolean } | null;
  contingency?: boolean;
  contingencyReason?: string | null;
  /** contingência: quando a operação começou sem a ANTT (ISO) */
  declaredAt?: string | null;
  notes?: string | null;
}

function clean(input: CiotDraftInput, contractorDefault: string) {
  const type = Number(input.type) as CiotType;
  assert([1, 2, 3].includes(type), "Escolha o tipo de operação.");
  const contractedDoc = onlyDigits(input.contractedDoc);
  assert(isDoc(contractedDoc), "CPF/CNPJ do contratado inválido.");
  const contractedRntrc = rule(() => normalizeRntrc(input.contractedRntrc, "RNTRC do contratado"));
  const contractorDoc = onlyDigits(input.contractorDoc) || contractorDefault;
  assert(isDoc(contractorDoc), "CPF/CNPJ do contratante inválido.");
  const contractorRntrc = input.contractorRntrc ? rule(() => normalizeRntrc(input.contractorRntrc, "RNTRC do contratante")) : null;
  const freight = Number(input.freight);
  assert(Number.isInteger(freight) && freight > 0, "Informe o valor do frete.");
  const contingency = Boolean(input.contingency);
  const vehicles = (input.vehicles ?? []).map((v) => ({ plate: normalizeCiotPlate(v.plate), rntrc: v.rntrc ? onlyDigits(v.rntrc) : null, axles: Number(v.axles), kind: v.kind, tractor: Boolean(v.tractor) }));
  const payments = (input.payments ?? []).map((p) => ({
    type: Number(p.type),
    bank: onlyDigits(p.bank) || null,
    agency: String(p.agency ?? "").trim() || null,
    account: String(p.account ?? "").trim() || null,
    pixKey: String(p.pixKey ?? "").trim() || null,
    pixId: String(p.pixId ?? "").trim() || null,
    creditedDoc: onlyDigits(p.creditedDoc),
    paymentCode: String(p.paymentCode ?? "").trim() || null,
    installments: (p.installments ?? []).map((x) => ({ number: Number(x.number), dueDate: String(x.dueDate), value: Number(x.value) })),
  }));
  return {
    type,
    contracted: { doc: contractedDoc, rntrc: contractedRntrc, name: String(input.contractedName ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || null },
    contractorDoc,
    contractorRntrc,
    recipientDoc: type === 3 ? null : onlyDigits(input.recipientDoc) || null,
    freight,
    tripStart: type === 3 ? null : input.tripStart || null,
    tripEnd: input.tripEnd,
    vehicles,
    routes: type === 3 ? [] : (input.routes ?? []).map((r) => ({ origin: { ...r.origin, zip: onlyDigits(r.origin?.zip) || null }, destination: { ...r.destination, zip: onlyDigits(r.destination?.zip) || null }, distanceKm: r.distanceKm == null ? null : Number(r.distanceKm) })),
    cargo: type === 3 ? null : input.cargo ? { natureCode: String(input.cargo.natureCode ?? "").trim() || null, weightGrams: input.cargo.weightGrams == null ? null : Number(input.cargo.weightGrams), typeCode: input.cargo.typeCode == null ? null : Number(input.cargo.typeCode), fracContractors: type === 2 ? (input.cargo.fracContractors ?? []).map(onlyDigits).filter(Boolean) : [] } : null,
    payments,
    indicators: type === 1 ? (input.indicators ? { highPerformance: Boolean(input.indicators.highPerformance), emptyReturn: Boolean(input.indicators.emptyReturn), composition: Boolean(input.indicators.composition) } : { highPerformance: false, emptyReturn: false, composition: vehicles.length > 1 }) : null,
    contingency,
    contingencyReason: contingency ? String(input.contingencyReason ?? "").trim().slice(0, 255) || null : null,
    contingencyAt: contingency && input.declaredAt ? new Date(input.declaredAt).toISOString() : null,
    notes: String(input.notes ?? "").trim().slice(0, 500) || null,
  };
}

function declarationInput(doc: Doc, declaredAt: Date, declarantDoc: string): CiotDeclarationInput {
  return {
    operationId: doc.operationId,
    type: doc.type,
    contractedDoc: doc.contracted.doc,
    contractedRntrc: doc.contracted.rntrc,
    contractorDoc: doc.contractorDoc,
    contractorRntrc: doc.contractorRntrc,
    recipientDoc: doc.recipientDoc,
    freight: doc.freight,
    declaredAt,
    contingency: Boolean(doc.contingency),
    contingencyReason: doc.contingencyReason,
    tripStart: doc.tripStart,
    tripEnd: doc.tripEnd,
    vehicles: doc.vehicles ?? [],
    routes: doc.routes ?? [],
    cargo: doc.cargo,
    payments: doc.payments ?? [],
    indicators: doc.indicators,
    carrier: doc.carrier && doc.carrier.kind ? doc.carrier : null,
    declarantDoc,
  };
}

async function sameOperationId(ctx: Ctx, operationId: string, exceptId?: string) {
  const rows = await listAll(ctx.store, "ciot_operations", { filters: [["eq", "companyId", ctx.companyId], ["eq", "operationId", operationId]] });
  return rows.find((r) => r.id !== exceptId && r.status !== "discarded");
}

/** Cria o rascunho. Confere as regras da ANTT já aqui, para o erro aparecer antes do envio. */
export async function createCiotDraft(ctx: Ctx, input: CiotDraftInput): Promise<Doc> {
  requirePerm(ctx, "fiscal", "create");
  requireAction(ctx, "ciot.issue");
  const branchId = requireBranch(ctx);
  const settings = await ciotSettings(ctx, branchId);
  const cnpj = await branchCnpj(ctx, branchId);
  const data = clean(input, cnpj);
  let operationId: string;
  if (settings.provider === "antt") {
    operationId = onlyDigits(input.operationId);
    assert(isCiotCode(operationId), "Informe o código da operação (12 dígitos) gerado pelo programa oficial da ANTT.");
    assert(!operationId.startsWith("9999"), "Códigos iniciados por 9999 são reservados à Simulação.");
  } else operationId = simulatedOperationId();
  assert(!(await sameOperationId(ctx, operationId)), "Já existe uma operação com esse código: cada declaração usa um código novo.");
  rule(() => validateDeclaration({ ...declarationInput({ ...data, operationId, carrier: null } as any, data.contingencyAt ? new Date(data.contingencyAt) : now(), cnpj) }, now()));
  const id = newId();
  const doc = await ctx.store.create(
    "ciot_operations",
    {
      companyId: ctx.companyId,
      branchId,
      createdBy: ctx.user.id,
      status: "draft",
      provider: settings.provider,
      environment: CIOT_ENVIRONMENT,
      isSimulated: settings.provider === "simulated",
      operationId,
      ...data,
      attempts: 0,
    },
    id,
  );
  await audit(ctx, { module: "fiscal", action: "ciot.create", entityType: "ciot_operation", entityId: id, summary: `CIOT (rascunho) ${CIOT_TYPE_LABEL[data.type]} — contratado ${docLabel(data.contracted.doc)}, frete R$ ${(data.freight / 100).toFixed(2)}${settings.provider === "simulated" ? " (simulação)" : ""}`, after: { type: data.type, operationId, provider: settings.provider }, branchId });
  return doc;
}

export async function getCiot(ctx: Ctx, id: string): Promise<Doc> {
  requirePerm(ctx, "fiscal", "view");
  const doc = await ctx.store.get("ciot_operations", id);
  assert(doc && doc.companyId === ctx.companyId, "Operação de transporte (CIOT) não encontrada.");
  assert(!ctx.branchId || doc.branchId === ctx.branchId, "CIOT de outra filial: selecione a filial do documento no topo da tela.");
  return doc;
}

export async function listCiot(ctx: Ctx, opts: { status?: string } = {}): Promise<Doc[]> {
  requirePerm(ctx, "fiscal", "view");
  const rows = await listAll(ctx.store, "ciot_operations", { filters: [["eq", "companyId", ctx.companyId]] });
  return rows.filter((r) => (!ctx.branchId || r.branchId === ctx.branchId) && (!opts.status || r.status === opts.status)).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/** Envio em andamento: a tentativa atual (já gravada) ou a próxima (reservada antes da consulta do transportador). */
async function sendRunning(ctx: Ctx, doc: Doc): Promise<boolean> {
  const n = doc.attempts ?? 0;
  return (await claimRunning(ctx, "ciot.send", doc.id, n)) || (await claimRunning(ctx, "ciot.send", doc.id, n + 1));
}

export async function discardCiotDraft(ctx: Ctx, id: string, reason?: string): Promise<Doc> {
  requirePerm(ctx, "fiscal", "edit");
  requireAction(ctx, "ciot.issue");
  const doc = await getCiot(ctx, id);
  assert(["draft", "rejected"].includes(doc.status), "Só rascunho ou operação recusada pode ser descartada (sem resposta: consulte antes).");
  assert(!(await sendRunning(ctx, doc)), "Esta operação está sendo enviada agora: aguarde e atualize a página.");
  const after = await ctx.store.update("ciot_operations", id, { status: "discarded", discardedAt: nowIso() });
  await audit(ctx, { module: "fiscal", action: "ciot.revoke", entityType: "ciot_operation", entityId: id, summary: `CIOT (código ${doc.operationId}) descartado sem declarar`, reason: reason ?? null, branchId: doc.branchId });
  return after;
}

// ───────────────────────────── consulta do transportador

/** ConsultarSituacaoTransportador: tipo (TAC/ETC/CTC), equiparação e RNTRC ativo. Guarda o resultado na operação. */
export async function checkCiotCarrier(ctx: Ctx, id: string): Promise<Doc> {
  requirePerm(ctx, "fiscal", "view");
  requireAction(ctx, "ciot.issue");
  const doc = await getCiot(ctx, id);
  assert(["draft", "rejected"].includes(doc.status), "A consulta do transportador é feita antes da declaração.");
  return refreshCarrier(ctx, doc);
}

async function refreshCarrier(ctx: Ctx, doc: Doc): Promise<Doc> {
  const provider = await providerFor(ctx, doc);
  const interested = await branchCnpj(ctx, doc.branchId);
  let r;
  try {
    r = await provider.carrier({ interestedDoc: interested, carrierDoc: doc.contracted.doc, rntrc: doc.contracted.rntrc });
  } catch (e: any) {
    throw new BusinessError(`Não foi possível consultar o transportador na ANTT: ${String(e?.message ?? e).slice(0, 300)}`);
  }
  const carrier = { ok: r.ok, code: r.code, message: r.message.slice(0, 300), kind: r.kind, equiparado: r.equiparado, active: r.active, name: r.name, checkedAt: nowIso() };
  const after = await ctx.store.update("ciot_operations", doc.id, { carrier, contracted: { ...doc.contracted, name: doc.contracted.name || r.name || null } });
  await audit(ctx, { module: "fiscal", action: "ciot.carrier_check", entityType: "ciot_operation", entityId: doc.id, summary: `Transportador ${docLabel(doc.contracted.doc)}: ${r.ok ? `${r.kind ?? "?"}${r.equiparado ? " equiparado a TAC" : ""}, RNTRC ${r.active ? "ativo" : "NÃO ativo"}` : `consulta recusada (${r.code ?? "?"}): ${r.message}`}`.slice(0, 480), result: r.ok ? "success" : "failure", branchId: doc.branchId });
  return after;
}

// ───────────────────────────── declaração

/** Declara (ou redeclara depois de recusa, com o MESMO código). Sem resposta → consultar antes de qualquer reenvio. */
export async function declareCiot(ctx: Ctx, id: string): Promise<Doc> {
  requirePerm(ctx, "fiscal", "create");
  requireAction(ctx, "ciot.issue");
  let doc = await getCiot(ctx, id);
  if (doc.status === "declared") return doc;
  assert(doc.status !== "unknown", "O último envio ficou sem resposta: use “Consultar na ANTT” antes de reenviar.");
  assert(["draft", "rejected"].includes(doc.status), "Esta operação não pode mais ser declarada.");
  const attempt = (doc.attempts ?? 0) + 1;
  const claimId = await claimOnce(ctx, "ciot.send", doc.id, attempt);
  try {
    doc = await getCiot(ctx, id);
    assert(["draft", "rejected"].includes(doc.status) && (doc.attempts ?? 0) + 1 === attempt, "Esta operação mudou enquanto era enviada: atualize a página.");
    const cnpj = await branchCnpj(ctx, doc.branchId);
    // fora da contingência, confere o transportador antes (tipo, equiparação, RNTRC ativo: regras B14, B27, B100, B115)
    if (!doc.contingency) doc = await refreshCarrier(ctx, doc);
    if (doc.carrier && doc.carrier.ok === false) {
      const after = await ctx.store.update("ciot_operations", doc.id, { status: "rejected", statusCode: doc.carrier.code, statusMessage: `Consulta do transportador recusada: ${doc.carrier.message}` });
      await releaseClaim(ctx, claimId, "done");
      return after;
    }
    const declaredAt = doc.contingency && doc.contingencyAt ? new Date(doc.contingencyAt) : now();
    const input = declarationInput(doc, declaredAt, cnpj);
    rule(() => validateDeclaration(input, now()));
    const body = rule(() => declarationJson(input));
    const provider = await providerFor(ctx, doc);
    // marcado "sem resposta" antes de enviar: se o processo cair no meio, a tela pede consulta, nunca reenvio
    doc = await ctx.store.update("ciot_operations", doc.id, { status: "unknown", statusCode: null, statusMessage: "Envio em andamento.", declaredAt: declaredAt.toISOString(), attempts: attempt, lastAttemptAt: nowIso() });
    let r;
    try {
      r = await provider.declare(body);
    } catch (e: any) {
      const msg = String(e?.message ?? e).slice(0, 500);
      const safe = e instanceof SoapTransportError && e.notDelivered;
      await ctx.store.update("ciot_operations", doc.id, { status: safe ? "rejected" : "unknown", statusCode: null, statusMessage: safe ? msg : `${msg} Consulte a situação antes de reenviar.` });
      await audit(ctx, { module: "fiscal", action: "ciot.issue", entityType: "ciot_operation", entityId: doc.id, summary: `CIOT ${doc.operationId}: falha de comunicação — ${msg.slice(0, 200)}`, result: "failure", branchId: doc.branchId });
      await releaseClaim(ctx, claimId, "failed");
      throw new BusinessError(`Não foi possível enviar à ANTT: ${msg}`);
    }
    const after = await applyDeclare(ctx, doc, r);
    await releaseClaim(ctx, claimId, "done");
    return after;
  } catch (e) {
    await releaseClaim(ctx, claimId, "failed");
    throw e;
  }
}

async function applyDeclare(ctx: Ctx, doc: Doc, r: Awaited<ReturnType<CiotProvider["declare"]>>): Promise<Doc> {
  if (r.status === "declared") {
    assert(r.ciot === doc.operationId, "A ANTT devolveu um CIOT diferente do código enviado: confira na ANTT antes de usar.");
    const after = await ctx.store.update("ciot_operations", doc.id, { status: "declared", ciot: r.ciot, verifier: r.verifier, protocol: r.protocol, notice: r.notice ? r.notice.slice(0, 300) : null, statusCode: r.code, statusMessage: r.message.slice(0, 500), confirmedAt: nowIso() });
    await audit(ctx, { module: "fiscal", action: "ciot.issue", entityType: "ciot_operation", entityId: doc.id, summary: `CIOT ${r.ciot}/${r.verifier} declarado${doc.isSimulated ? " (simulação)" : ""} — ${CIOT_TYPE_LABEL[doc.type as CiotType]}, contratado ${docLabel(doc.contracted.doc)}`, after: { status: "declared", ciot: r.ciot, protocol: r.protocol }, branchId: doc.branchId });
    return after;
  }
  const status = r.status === "unknown" ? "unknown" : "rejected";
  const after = await ctx.store.update("ciot_operations", doc.id, { status, statusCode: r.code, statusMessage: r.message.slice(0, 500) });
  await audit(ctx, { module: "fiscal", action: "ciot.issue", entityType: "ciot_operation", entityId: doc.id, summary: `CIOT ${doc.operationId} ${status === "unknown" ? "sem resposta da ANTT" : `recusado (${r.code ?? "?"})`}: ${r.message}`.slice(0, 480), result: "failure", branchId: doc.branchId });
  return after;
}

/** ConsultarCIOTGerado: resolve um envio sem resposta. */
export async function consultCiot(ctx: Ctx, id: string): Promise<Doc> {
  requirePerm(ctx, "fiscal", "view");
  requireAction(ctx, "ciot.issue");
  const doc = await getCiot(ctx, id);
  assert(["unknown", "rejected"].includes(doc.status) && doc.attempts > 0, "Nada a consultar nesta operação.");
  assert(!(await sendRunning(ctx, doc)), "Esta operação está sendo enviada agora: aguarde alguns segundos e atualize a página.");
  const provider = await providerFor(ctx, doc);
  const year = Number(toLocalDate(doc.declaredAt ? new Date(doc.declaredAt) : now(), "America/Sao_Paulo").slice(0, 4));
  let r;
  try {
    r = await provider.consult(doc.operationId, year);
  } catch (e: any) {
    throw new BusinessError(`Não foi possível consultar a ANTT agora: ${String(e?.message ?? e).slice(0, 300)} Tente de novo em instantes.`);
  }
  if (r.status === "declared") return applyDeclare(ctx, doc, r);
  if (r.status === "rejected") {
    const after = await ctx.store.update("ciot_operations", doc.id, { status: "rejected", statusCode: r.code, statusMessage: `${r.message} — a operação não consta na ANTT: pode enviar de novo.`.slice(0, 500) });
    await audit(ctx, { module: "fiscal", action: "ciot.issue", entityType: "ciot_operation", entityId: doc.id, summary: `CIOT ${doc.operationId}: consulta na ANTT — não consta (${r.code ?? "?"}), pode reenviar`.slice(0, 480), result: "failure", branchId: doc.branchId });
    return after;
  }
  const after = await ctx.store.update("ciot_operations", doc.id, { statusMessage: r.message.slice(0, 500) });
  await audit(ctx, { module: "fiscal", action: "ciot.issue", entityType: "ciot_operation", entityId: doc.id, summary: `CIOT ${doc.operationId}: consulta na ANTT sem conclusão (${r.code ?? "?"}): ${r.message}`.slice(0, 480), result: "failure", branchId: doc.branchId });
  return after;
}

// ───────────────────────────── cancelamento, retificação e encerramento

const ciot16 = (doc: Doc) => `${doc.ciot}${doc.verifier}`;
/** Início da operação: data informada ou, no TAC-agregado, a data da declaração em Brasília (como nas regras da ANTT). */
export const tripStartOf = (doc: Doc) => doc.tripStart ?? toLocalDate(new Date(doc.declaredAt ?? doc.createdAt), "America/Sao_Paulo");

type EventKind = "cancel" | "rectify" | "close";
/** Códigos da ANTT que mostram que o pedido pendente já tinha sido registrado (resposta anterior perdida). */
const ALREADY: Record<EventKind, string | null> = { cancel: "222", close: "251", rectify: null };

/** Pedido anterior de OUTRO tipo sem resposta: precisa ser resolvido antes (conferido antes das regras locais). */
function assertNoOtherPending(doc: Doc, kind: EventKind) {
  const p = doc.pendingEvent;
  if (p && p.kind !== kind) throw new BusinessError(`Há um pedido anterior sem resposta da ANTT (${p.kind === "cancel" ? "cancelamento" : p.kind === "close" ? "encerramento" : "retificação"}): repita exatamente esse pedido antes de fazer outro.`);
}

/**
 * Envia um evento (cancelamento, retificação, encerramento) com UMA trava por operação para os três tipos; relê a
 * operação depois de travar e grava o resultado (`finish`) antes de soltar a trava — um segundo clique nunca envia
 * nem grava em cima de dados velhos.
 */
async function sendEvent(ctx: Ctx, doc0: Doc, kind: EventKind, body: Record<string, unknown>, fingerprint: string, finish: (r: CiotEventResult, doc: Doc) => Promise<Doc>): Promise<Doc> {
  assert(doc0.status === "declared" && doc0.ciot && doc0.verifier, "A operação precisa estar declarada.");
  const pending0 = doc0.pendingEvent ?? null;
  if (pending0 && (pending0.kind !== kind || pending0.fingerprint !== fingerprint))
    throw new BusinessError(`Há um pedido anterior sem resposta da ANTT (${pending0.kind === "cancel" ? "cancelamento" : pending0.kind === "close" ? "encerramento" : "retificação"}): repita exatamente esse pedido antes de fazer outro.`);
  const tries = Number(pending0?.tries ?? 0);
  const claimId = await claimOnce(ctx, "ciot.event", doc0.id, tries, (doc0.rectifications ?? []).length);
  let outcome: "done" | "failed" = "failed";
  try {
    const doc = await getCiot(ctx, doc0.id);
    assert(
      doc.status === "declared" && JSON.stringify(doc.pendingEvent ?? null) === JSON.stringify(pending0) && (doc.rectifications ?? []).length === (doc0.rectifications ?? []).length,
      "Esta operação mudou enquanto o pedido era preparado: atualize a página.",
    );
    const provider = await providerFor(ctx, doc);
    let r: CiotEventResult;
    try {
      r = kind === "cancel" ? await provider.cancel(body) : kind === "close" ? await provider.close(body) : await provider.rectify(body);
    } catch (e: any) {
      throw new BusinessError(`Não foi possível enviar à ANTT: ${String(e?.message ?? e).slice(0, 300)}`);
    }
    if (r.status === "rejected" && pending0 && ALREADY[kind] && r.code === ALREADY[kind]) r = { ...r, status: "done" };
    if (r.status === "unknown") await ctx.store.update("ciot_operations", doc.id, { pendingEvent: { kind, fingerprint, tries: tries + 1, at: nowIso() } });
    else if (pending0) await ctx.store.update("ciot_operations", doc.id, { pendingEvent: null });
    outcome = "done";
    return await finish(r, { ...doc, pendingEvent: r.status === "unknown" ? { kind, fingerprint, tries: tries + 1 } : null });
  } finally {
    await releaseClaim(ctx, claimId, outcome);
  }
}

export async function cancelCiot(ctx: Ctx, id: string, reason: string): Promise<Doc> {
  requirePerm(ctx, "fiscal", "edit");
  requireAction(ctx, "ciot.cancel");
  const doc = await getCiot(ctx, id);
  assertNoOtherPending(doc, "cancel");
  assert(doc.status === "declared", "Só uma operação declarada e não encerrada pode ser cancelada.");
  assert(cancelWindowOpen(tripStartOf(doc), now()), "Prazo de cancelamento encerrado (24 h depois do início da viagem, regra B35 da ANTT): encerre a operação.");
  const mdfe = await liveMdfeWith(ctx, doc.id);
  if (mdfe) throw new BusinessError(`Este CIOT está no MDF-e nº ${mdfe.number ?? "(sem número)"}, que não foi cancelado nem descartado: resolva o MDF-e antes.`);
  const body = rule(() => cancelJson(ciot16(doc), reason));
  return sendEvent(ctx, doc, "cancel", body, "cancel", async (r) => {
  await audit(ctx, { module: "fiscal", action: "ciot.cancel", entityType: "ciot_operation", entityId: doc.id, summary: `Cancelamento do CIOT ${doc.ciot} — ${r.status === "done" ? "registrado" : r.status === "unknown" ? "sem resposta" : `recusado (${r.code ?? "?"}): ${r.message}`}`.slice(0, 480), result: r.status === "done" ? "success" : "failure", reason: String(reason).slice(0, 500), branchId: doc.branchId });
  if (r.status === "done") return ctx.store.update("ciot_operations", id, { status: "cancelled", cancelledAt: r.at ? new Date(r.at).toISOString() : nowIso(), cancelReason: String(body.MotivoCancelamento).slice(0, 500), cancelProtocol: r.protocol, pendingEvent: null });
  throw new BusinessError(r.status === "unknown" ? r.message : `Cancelamento recusado pela ANTT (${r.code ?? "?"}): ${r.message}`);
  });
}

export async function rectifyCiot(ctx: Ctx, id: string, input: CiotRectifyInput): Promise<Doc> {
  requirePerm(ctx, "fiscal", "edit");
  requireAction(ctx, "ciot.issue");
  const doc0 = await getCiot(ctx, id);
  assertNoOtherPending(doc0, "rectify");
  assert(doc0.status === "declared", "Só uma operação declarada e não encerrada pode ser retificada.");
  const body = rule(() => rectifyJson(ciot16(doc0), doc0.type, input, { tripStart: tripStartOf(doc0), tripEnd: doc0.tripEnd, closed: false, now: now() }));
  return sendEvent(ctx, doc0, "rectify", body, JSON.stringify(body), async (r, doc) => {
  const changed = Object.keys(body).filter((k) => k !== "CodigoIdentificacaoOperacao");
  await audit(ctx, { module: "fiscal", action: "ciot.update", entityType: "ciot_operation", entityId: doc.id, summary: `Retificação do CIOT ${doc.ciot} (${changed.join(", ")}) — ${r.status === "done" ? "registrada" : r.status === "unknown" ? "sem resposta" : `recusada (${r.code ?? "?"}): ${r.message}`}`.slice(0, 480), result: r.status === "done" ? "success" : "failure", before: { freight: doc.freight, tripEnd: doc.tripEnd }, after: { freight: input.freight ?? doc.freight, tripEnd: input.tripEnd ?? doc.tripEnd }, branchId: doc.branchId });
  if (r.status !== "done") throw new BusinessError(r.status === "unknown" ? r.message : `Retificação recusada pela ANTT (${r.code ?? "?"}): ${r.message}`);
  const patch: Record<string, unknown> = { rectifications: [...(doc.rectifications ?? []), { at: r.at ?? nowIso(), protocol: r.protocol, fields: changed, by: ctx.user.id }], pendingEvent: null };
  if (input.freight != null) patch.freight = input.freight;
  if (doc.type === 3) {
    patch.tripEnd = input.tripEnd;
    patch.routes = input.routes;
  }
  if (doc.type === 2 && input.cargo) patch.cargo = { ...(doc.cargo ?? {}), ...Object.fromEntries(Object.entries(input.cargo).filter(([, v]) => v != null)) };
  return ctx.store.update("ciot_operations", id, patch);
  });
}

export async function closeCiot(ctx: Ctx, id: string, input: CiotCloseInput): Promise<Doc> {
  requirePerm(ctx, "fiscal", "edit");
  requireAction(ctx, "ciot.issue");
  const doc = await getCiot(ctx, id);
  assertNoOtherPending(doc, "close");
  assert(doc.status === "declared", "Só uma operação declarada pode ser encerrada.");
  const body = rule(() => closeJson(ciot16(doc), doc.type, input, { tripStart: tripStartOf(doc), now: now() }));
  return sendEvent(ctx, doc, "close", body, JSON.stringify(body), async (r) => {
  await audit(ctx, { module: "fiscal", action: "ciot.close", entityType: "ciot_operation", entityId: doc.id, summary: `Encerramento do CIOT ${doc.ciot} — ${r.status === "done" ? "registrado" : r.status === "unknown" ? "sem resposta" : `recusado (${r.code ?? "?"}): ${r.message}`}`.slice(0, 480), result: r.status === "done" ? "success" : "failure", branchId: doc.branchId });
  if (r.status !== "done") throw new BusinessError(r.status === "unknown" ? r.message : `Encerramento recusado pela ANTT (${r.code ?? "?"}): ${r.message}`);
  return ctx.store.update("ciot_operations", id, { status: "closed", closedAt: r.at ? new Date(r.at).toISOString() : nowIso(), close: { weightGrams: input.weightGrams ?? null, routes: input.routes ?? null, protocol: r.protocol }, pendingEvent: null });
  });
}

// ───────────────────────────── ligação com o MDF-e

/** MDF-e ainda vivo (rascunho, sem resposta, autorizado ou encerrado) que usa este CIOT. */
async function liveMdfeWith(ctx: Ctx, ciotId: string): Promise<Doc | null> {
  const docs = await listAll(ctx.store, "mdfe_documents", { filters: [["eq", "companyId", ctx.companyId]] });
  return docs.find((d) => ["draft", "rejected", "unknown", "authorized", "closed"].includes(d.status) && (d.ciot?.operationIds ?? []).includes(ciotId)) ?? null;
}

/** CIOT declarados da filial, para escolher no MDF-e. */
export async function ciotForMdfe(ctx: Ctx): Promise<Doc[]> {
  return (await listCiot(ctx)).filter((d) => d.status === "declared");
}

export { LIVE as CIOT_LIVE_STATUSES };
