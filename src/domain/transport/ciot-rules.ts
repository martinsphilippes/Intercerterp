import crypto from "node:crypto";
import { isValidCnpj, isValidCpf, onlyDigits } from "@/lib/core/text";
import { addDays, startOfLocalDay, toLocalDate } from "@/lib/dates";

/**
 * CIOT — regras locais e mensagens JSON do serviço PEF da ANTT.
 *
 * Fonte oficial: ANTT, "Documento de Contrato de Serviço – Pagamento Eletrônico de Frete – Serviços PEF, Versão Piso
 * Mínimo de Frete", versão 1.2 de 18/05/2026 (resumo e endereço em docs/fiscal/ciot.md). As regras checadas aqui são as
 * do grupo B que dá para conferir sem a base da ANTT (formatos, datas, combinações por tipo de operação, pagamento,
 * veículos, origem/destino). As que dependem da base da ANTT (RNTRC ativo, frota, piso mínimo B80, duplicidade B17,
 * CIOT pendente B25/B31–B33) ficam com a própria ANTT.
 *
 * Nomes dos campos: onde a tabela do documento e o exemplo JSON divergem (Veiculos[].RNTRC × RNTRCVeiculo;
 * encerramento DadosCarga.PesoTotalCarga × PesoCarga; retorno IdOperacaoTransporte × CodigoIdentificacaoOperacao),
 * seguimos o EXEMPLO JSON (gerado a partir do próprio serviço) e lemos os dois nomes no retorno. A confirmar na
 * homologação real (docs/pendencias-externas.md).
 */

export class CiotRuleError extends Error {}

/** 1 lotação, 2 fracionada, 3 TAC-agregado */
export type CiotType = 1 | 2 | 3;
export const CIOT_TYPE_LABEL: Record<CiotType, string> = { 1: "Carga lotação", 2: "Carga fracionada", 3: "TAC-agregado" };

export const CIOT_CARGO_TYPE_LABEL: Record<number, string> = {
  1: "Granel sólido",
  2: "Granel líquido",
  3: "Frigorificada ou aquecida",
  4: "Conteinerizada",
  5: "Carga geral",
  6: "Neogranel",
  7: "Perigosa (granel sólido)",
  8: "Perigosa (granel líquido)",
  9: "Perigosa (frigorificada ou aquecida)",
  10: "Perigosa (conteinerizada)",
  11: "Perigosa (carga geral)",
  12: "Carga granel pressurizada",
};

/** Tipos de pagamento do frete (DCS 16.1). O tipo 1 (cartão de IP) só pode ser usado por uma IP (regra B118). */
export const CIOT_PAYMENT_LABEL: Record<number, string> = {
  1: "Cartão pré-pago de instituição de pagamento",
  2: "Conta corrente",
  3: "Conta poupança",
  4: "Conta pagamento",
  5: "Outros",
  6: "Pix",
};

export interface CiotPlace {
  cityCode?: string | null;
  zip?: string | null;
  lat?: string | null;
  lng?: string | null;
}
export interface CiotRoute {
  origin: CiotPlace;
  destination: CiotPlace;
  distanceKm?: number | null;
  /** só no encerramento de TAC-agregado */
  trips?: number | null;
}
export interface CiotVehicle {
  plate: string;
  rntrc?: string | null;
  axles: number;
  kind: "automotor" | "implemento";
  /** cavalo mecânico: exige ao menos um implemento na lotação e na fracionada (B117) */
  tractor?: boolean;
}
export interface CiotInstallment {
  number: number;
  dueDate: string;
  /** centavos */
  value: number;
}
export interface CiotPayment {
  type: number;
  bank?: string | null;
  agency?: string | null;
  account?: string | null;
  pixKey?: string | null;
  pixId?: string | null;
  creditedDoc: string;
  paymentCode?: string | null;
  /** vazio = à vista (IndPagamento 0) */
  installments?: CiotInstallment[];
}
export interface CiotCargo {
  natureCode?: string | null;
  /** peso em gramas (milésimos de kg, como o campo de quantidade) */
  weightGrams?: number | null;
  typeCode?: number | null;
  /** CPF/CNPJ dos contratantes da carga fracionada */
  fracContractors?: string[];
}
export interface CiotCarrierInfo {
  kind: "TAC" | "ETC" | "CTC";
  equiparado: boolean;
  active: boolean;
  name?: string | null;
}
export interface CiotDeclarationInput {
  operationId: string;
  type: CiotType;
  contractedDoc: string;
  contractedRntrc: string;
  contractorDoc: string;
  contractorRntrc?: string | null;
  recipientDoc?: string | null;
  /** centavos */
  freight: number;
  declaredAt: Date;
  contingency: boolean;
  contingencyReason?: string | null;
  /** AAAA-MM-DD — não vai no TAC-agregado (B56) */
  tripStart?: string | null;
  tripEnd: string;
  vehicles: CiotVehicle[];
  routes: CiotRoute[];
  cargo?: CiotCargo | null;
  payments: CiotPayment[];
  indicators?: { highPerformance: boolean; emptyReturn: boolean; composition: boolean } | null;
  /** situação do contratado (ConsultarSituacaoTransportador), quando já consultada */
  carrier?: CiotCarrierInfo | null;
  /** CNPJ da empresa que declara (o do certificado): para a regra B115 */
  declarantDoc?: string | null;
}

// ───────────────────────────── formatos

const fail = (rule: string, msg: string): never => {
  throw new CiotRuleError(`${msg} (regra ${rule} da ANTT)`);
};

export const isDoc = (v: string | null | undefined) => {
  const d = onlyDigits(v);
  return d.length === 11 ? isValidCpf(d) : d.length === 14 ? isValidCnpj(d) : false;
};

/** RNTRC: 8 dígitos → completa com zero à esquerda; 9 → mantém; outro tamanho é inválido (B60). */
export function normalizeRntrc(v: string | null | undefined, label = "RNTRC"): string {
  const d = onlyDigits(v);
  if (d.length === 8) return `0${d}`;
  if (d.length === 9) return d;
  return fail("B60", `${label} deve ter 8 ou 9 dígitos`);
}
/** RNTRC no MDF-e: 8 dígitos (TRNTRC). */
export function rntrcForMdfe(v: string): string {
  const d = normalizeRntrc(v);
  if (d[0] !== "0") throw new CiotRuleError("RNTRC com 9 dígitos significativos não cabe no MDF-e (8 dígitos): confira o número.");
  return d.slice(1);
}

export const CIOT_PLACEHOLDER_PLATE = "XXXXXXX";
const PLATE_RE = /^([A-Z]{3}[0-9]{4}|[A-Z]{3}[0-9][A-Z][0-9]{2})$/;
export const normalizeCiotPlate = (p: string) => String(p ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Código da operação (CIOT, 12 dígitos) e CIOT com código verificador (16). */
export const isCiotCode = (v: string | null | undefined) => /^\d{12}$/.test(String(v ?? ""));
export const isCiotWithDv = (v: string | null | undefined) => /^\d{16}$/.test(String(v ?? ""));

/**
 * Código de operação da SIMULAÇÃO. Nunca é aceito pela ANTT: começa com 9999 e só existe no ERP.
 * No ANTT direto o código vem do programa oficial da ANTT (regras B4/B16), que não é público.
 */
export function simulatedOperationId(): string {
  return `9999${String(crypto.randomInt(0, 100_000_000)).padStart(8, "0")}`;
}

/** Data e hora de Brasília no formato do serviço (yyyy-MM-ddTHH:mm:ss). */
export function brasiliaDateTime(d: Date): string {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const o: Record<string, string> = {};
  for (const p of f.formatToParts(d)) o[p.type] = p.value;
  return `${o.year}-${o.month}-${o.day}T${o.hour}:${o.minute}:${o.second}`;
}
const brDate = (d: Date) => toLocalDate(d, "America/Sao_Paulo");

const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/** Centavos → "1234.56". */
export function money(cents: number, label: string, max = 9_999_999_999): string {
  if (!Number.isInteger(cents) || cents <= 0 || cents > max) fail("B4", `${label}: valor inválido`);
  return (cents / 100).toFixed(2);
}
/** Gramas → kg com 2 casas ("1234.50"). B18: maior que 0 e menor que 9.999.999,99. */
export function weightKg(grams: number | null | undefined): string {
  const g = Number(grams);
  if (!Number.isFinite(g) || g <= 0 || g >= 9_999_999_990) fail("B18", "Peso da carga deve ser maior que zero e menor que 9.999.999,99 kg");
  return (g / 1000).toFixed(2);
}

// ───────────────────────────── origem e destino

type PlaceKind = "coords" | "zip" | "city";

function placeKind(p: CiotPlace, label: string): PlaceKind {
  const lat = String(p.lat ?? "").trim();
  const lng = String(p.lng ?? "").trim();
  if (Boolean(lat) !== Boolean(lng)) fail("B110", `${label}: latitude e longitude devem ser informadas juntas`);
  if (lat) {
    const la = Number(lat);
    const lo = Number(lng);
    if (!/^-?\d{1,3}(\.\d{1,6})?$/.test(lat) || !/^-?\d{1,3}(\.\d{1,6})?$/.test(lng) || Math.abs(la) > 90 || Math.abs(lo) > 180) fail("B4", `${label}: coordenadas inválidas (use ponto e até 6 casas)`);
    return "coords";
  }
  const zip = onlyDigits(p.zip);
  if (zip) {
    if (zip.length !== 8) fail("B4", `${label}: CEP deve ter 8 dígitos`);
    return "zip";
  }
  const city = String(p.cityCode ?? "");
  if (city) {
    if (!/^\d{7}$/.test(city)) fail("B4", `${label}: código IBGE do município deve ter 7 dígitos`);
    return "city";
  }
  return fail("B109", `${label}: informe o município, o CEP ou as coordenadas`);
}

function placeJson(p: CiotPlace, side: "Origem" | "Destino") {
  const o: Record<string, string> = {};
  if (p.cityCode) o[`CodigoMunicipio${side}`] = String(p.cityCode);
  if (onlyDigits(p.zip)) o[`Cep${side}`] = onlyDigits(p.zip);
  if (p.lat) o[`Latitude${side}`] = String(p.lat).trim();
  if (p.lng) o[`Longitude${side}`] = String(p.lng).trim();
  return o;
}

export function checkRoutes(routes: CiotRoute[], opts: { distance: boolean; trips?: boolean }) {
  if (!routes.length) fail("B109", "Informe ao menos um par de origem e destino");
  if (routes.length > 99) fail("B4", "No máximo 99 pares de origem e destino");
  routes.forEach((r, i) => {
    const n = routes.length > 1 ? ` ${i + 1}` : "";
    const ko = placeKind(r.origin ?? {}, `Origem${n}`);
    const kd = placeKind(r.destination ?? {}, `Destino${n}`);
    if (ko !== kd) fail("B111", `Origem e destino${n} precisam usar o mesmo tipo de localização (município, CEP ou coordenadas)`);
    if (ko === "city" && r.origin.cityCode === r.destination.cityCode) fail("B124", `Origem e destino${n} no mesmo município: informe o CEP ou as coordenadas`);
    if (ko === "zip" && onlyDigits(r.origin.zip) === onlyDigits(r.destination.zip)) fail("B125", `Origem e destino${n} com o mesmo CEP: informe as coordenadas`);
    if (ko === "coords" && Number(r.origin.lat) === Number(r.destination.lat) && Number(r.origin.lng) === Number(r.destination.lng)) fail("B126", `Origem e destino${n} com as mesmas coordenadas`);
    if (opts.distance) {
      const d = Number(r.distanceKm);
      if (!Number.isInteger(d) || d <= 0 || d > 99_999_999) fail("B4", `Distância percorrida${n}: número inteiro de km maior que zero`);
    }
    if (opts.trips) {
      const t = Number(r.trips);
      if (!Number.isInteger(t) || t <= 0 || t > 999) fail("B58", `Quantidade de viagens${n}: de 1 a 999`);
    }
  });
}

function routesJson(routes: CiotRoute[], opts: { distance: boolean; trips?: boolean }) {
  return routes.map((r) => ({
    Origem: placeJson(r.origin, "Origem"),
    Destino: placeJson(r.destination, "Destino"),
    ...(opts.distance ? { DistanciaPercorrida: Number(r.distanceKm) } : {}),
    ...(opts.trips ? { QtdViagens: Number(r.trips) } : {}),
  }));
}

// ───────────────────────────── veículos

export function checkVehicles(vehicles: CiotVehicle[], type: CiotType, contingency: boolean) {
  if (!vehicles.length) fail("B83", "Informe o veículo automotor");
  if (vehicles.length > 5) fail("B49", "No máximo 5 veículos por operação");
  const seen = new Set<string>();
  let automotors = 0;
  let tractor = false;
  for (const v of vehicles) {
    const plate = normalizeCiotPlate(v.plate);
    const label = `Veículo ${plate || "(sem placa)"}`;
    if (v.kind !== "automotor" && v.kind !== "implemento") fail("B4", `${label}: informe se é automotor ou implemento`);
    if (plate === CIOT_PLACEHOLDER_PLATE) {
      if (v.kind !== "implemento") fail("B4", "A placa XXXXXXX só vale para implemento sem emplacamento");
    } else {
      if (!PLATE_RE.test(plate)) fail("B4", `${label}: placa inválida (use AAA9999 ou AAA9A99)`);
      if (seen.has(plate)) fail("B5", `Placa ${plate} repetida`);
      seen.add(plate);
    }
    if (v.rntrc) normalizeRntrc(v.rntrc, `${label}: RNTRC`);
    const axles = Number(v.axles);
    if (v.kind === "automotor") {
      automotors++;
      tractor = tractor || Boolean(v.tractor);
      if (!contingency && !(Number.isInteger(axles) && axles >= 2 && axles <= 4)) fail("B101", `${label}: veículo automotor tem de 2 a 4 eixos`);
    } else if (!contingency && !(Number.isInteger(axles) && axles >= 1 && axles <= 4)) fail("B101", `${label}: implemento tem de 1 a 4 eixos`);
    if (!Number.isInteger(axles) || axles < 1 || axles > 99) fail("B4", `${label}: número de eixos inválido`);
  }
  if (!automotors) fail("B83", "Informe ao menos um veículo automotor");
  if (automotors > 1 && !contingency) fail("B84", "Somente um veículo pode ser automotor");
  if (tractor && type !== 3 && !contingency && !vehicles.some((v) => v.kind === "implemento")) fail("B117", "Cavalo mecânico exige ao menos um implemento (reboque ou semirreboque)");
}

// ───────────────────────────── pagamento

export function checkPayments(payments: CiotPayment[], carrier: CiotCarrierInfo | null | undefined) {
  if (!payments.length) fail("B1", "Informe a forma de pagamento do frete");
  if (payments.length > 20) fail("B4", "No máximo 20 pagamentos");
  for (const [i, p] of payments.entries()) {
    const label = payments.length > 1 ? `Pagamento ${i + 1}` : "Pagamento";
    const t = Number(p.type);
    if (!CIOT_PAYMENT_LABEL[t]) fail("B4", `${label}: tipo de pagamento inválido`);
    if (t === 1) fail("B118", `${label}: cartão pré-pago só pode ser declarado por uma instituição de pagamento (IPEF)`);
    if (t === 5 && carrier && (carrier.kind === "TAC" || carrier.equiparado)) fail("B100", `${label}: “Outros” não é permitido para TAC ou equiparado`);
    const bank = onlyDigits(p.bank);
    const agency = String(p.agency ?? "").trim();
    const account = String(p.account ?? "").trim();
    const pix = String(p.pixKey ?? "").trim();
    const pixId = String(p.pixId ?? "").trim();
    const isBank = t >= 1 && t <= 4;
    if (isBank) {
      if (!/^\d{3}$/.test(bank)) fail("B92", `${label}: informe o código do banco (3 dígitos)`);
      if (t !== 1 && (!agency || agency.length > 10)) fail("B92", `${label}: informe a agência (até 10 caracteres)`);
      if (!account || account.length > 20) fail("B92", `${label}: informe a conta (até 20 caracteres)`);
    } else if (bank || agency || account) fail("B99", `${label}: dados bancários não se aplicam a este tipo de pagamento`);
    if (t === 6) {
      if (!pix || pix.length > 77) fail("B92", `${label}: informe a chave Pix`);
      if (pixId.length > 32) fail("B4", `${label}: identificador Pix com até 32 caracteres`);
    } else if (pix || pixId) fail("B99", `${label}: chave Pix só no pagamento por Pix`);
    if (!isDoc(p.creditedDoc)) fail("B4", `${label}: CPF/CNPJ de quem recebe o pagamento inválido`);
    if (String(p.paymentCode ?? "").length > 50) fail("B4", `${label}: código do pagamento com até 50 caracteres`);
    const inst = p.installments ?? [];
    let prev = "";
    for (const [j, x] of inst.entries()) {
      if (!Number.isInteger(x.number) || x.number < 1 || x.number > 999) fail("B105", `${label}: número da parcela ${j + 1} inválido`);
      if (!isDate(x.dueDate)) fail("B105", `${label}: vencimento da parcela ${x.number} inválido`);
      if (prev && x.dueDate < prev) fail("B4", `${label}: parcelas fora da ordem de vencimento`);
      prev = x.dueDate;
      money(x.value, `${label}: valor da parcela ${x.number}`, 999_999_999_999);
    }
    if (new Set(inst.map((x) => x.number)).size !== inst.length) fail("B4", `${label}: número de parcela repetido`);
  }
}

function paymentsJson(payments: CiotPayment[]) {
  return payments.flatMap((p) => {
    const t = Number(p.type);
    const base: Record<string, unknown> = { TipoPagamento: t, CpfCnpjCreditado: onlyDigits(p.creditedDoc) };
    if (t >= 1 && t <= 4) {
      base.CodigoInstituicaoFinanceira = onlyDigits(p.bank);
      if (p.agency) base.NumeroAgencia = String(p.agency).trim();
      base.NumeroConta = String(p.account).trim();
    }
    if (t === 6) {
      base.ChavePix = String(p.pixKey).trim();
      if (p.pixId) base.IdentificadorPix = String(p.pixId).trim();
    }
    if (p.paymentCode) base.CodigoPagamento = String(p.paymentCode).trim();
    const inst = p.installments ?? [];
    if (!inst.length) return [{ ...base, IndPagamento: "0" }];
    // uma entrada por parcela (NumeroParcela, DataVencimento e ValorParcela são do nível 3 de InfPagamento)
    return inst.map((x) => ({ ...base, IndPagamento: "1", NumeroParcela: String(x.number).padStart(3, "0"), DataVencimento: x.dueDate, ValorParcela: (x.value / 100).toFixed(2) }));
  });
}

// ───────────────────────────── declaração

/** Confere a declaração antes do envio. Lança CiotRuleError com a regra da ANTT na mensagem. */
export function validateDeclaration(d: CiotDeclarationInput, now: Date): void {
  if (![1, 2, 3].includes(d.type)) fail("B4", "Tipo de operação inválido");
  if (!isCiotCode(d.operationId)) fail("B16", "Código da operação deve ter 12 dígitos (gerado pelo programa oficial da ANTT)");
  if (!isDoc(d.contractedDoc)) fail("B4", "CPF/CNPJ do contratado inválido");
  normalizeRntrc(d.contractedRntrc, "RNTRC do contratado");
  if (!isDoc(d.contractorDoc)) fail("B4", "CPF/CNPJ do contratante inválido");
  if (d.contractorRntrc) normalizeRntrc(d.contractorRntrc, "RNTRC do contratante");
  if (onlyDigits(d.contractedDoc) === onlyDigits(d.contractorDoc)) fail("B4", "Contratante e contratado não podem ser a mesma pessoa");
  if (d.type === 3) {
    if (d.recipientDoc) fail("B62", "Destinatário não se informa no TAC-agregado");
  } else if (!isDoc(d.recipientDoc)) fail("B66", "Informe o CPF/CNPJ do destinatário");
  money(d.freight, "Valor do frete");

  if (d.carrier) {
    if (d.type === 3 && d.carrier.kind !== "TAC") fail("B27", "No TAC-agregado o contratado precisa ser TAC");
    if (!d.carrier.active && !d.contingency) fail("B14", "O RNTRC do contratado não está ativo na ANTT");
    const own = d.declarantDoc && onlyDigits(d.declarantDoc) === onlyDigits(d.contractedDoc);
    if (own && (d.carrier.kind === "CTC" || (d.carrier.kind === "ETC" && d.carrier.equiparado))) fail("B115", "CTC ou ETC equiparada a TAC não pode declarar CIOT em nome próprio");
  }

  // datas (horário de Brasília)
  const nowMs = now.getTime();
  const decl = d.declaredAt.getTime();
  if (d.contingency) {
    const just = String(d.contingencyReason ?? "").trim();
    if (!just || just.length > 255) fail("B103", "Contingência: informe a justificativa (até 255 caracteres)");
    if (decl > nowMs + 5 * 60000 || decl < nowMs - 30 * 86400000) fail("B19", "Na contingência, a data da declaração deve estar entre hoje e 30 dias atrás");
  } else {
    if (d.contingencyReason) fail("B104", "Justificativa de contingência só com a contingência marcada");
    if (decl < nowMs - 15 * 60000 || decl > nowMs + 5 * 60000) fail("B11", "Data e hora da declaração fora da tolerância (15 min antes a 5 min depois do horário de Brasília)");
  }
  if (decl < nowMs - 168 * 3600000) fail("B96", "A data da declaração não pode ser anterior a 168 horas");
  const today = brDate(now);
  const declDay = brDate(d.declaredAt);
  if (!isDate(d.tripEnd)) fail("B1", "Informe a data prevista de fim da viagem");
  let start: string;
  if (d.type === 3) {
    if (d.tripStart) fail("B56", "No TAC-agregado a data de início da viagem não se informa (vale a data da declaração)");
    start = declDay;
    if (daysBetween(start, d.tripEnd) > 30) fail("B30", "No TAC-agregado, o período da operação não pode passar de 30 dias");
    if (daysBetween(start, d.tripEnd) < 10) fail("B123", "No TAC-agregado, o fim da viagem deve ser pelo menos 10 dias após o início");
  } else {
    if (!isDate(d.tripStart)) fail("B1", "Informe a data de início da viagem");
    start = d.tripStart as string;
    if (!d.contingency && start < today) fail("B6", "A data de início da viagem não pode ser anterior a hoje");
    if (!d.contingency && daysBetween(today, start) > 30) fail("B22", "A data de início da viagem não pode passar de 30 dias a partir de hoje");
    if (start < declDay) fail("B12", "A data de início da viagem não pode ser anterior à data da declaração");
    if (daysBetween(start, d.tripEnd) > 90) fail("B21", "O intervalo entre início e fim da viagem não pode passar de 90 dias");
  }
  if (d.tripEnd < start) fail("B13", "O fim da viagem deve ser igual ou posterior ao início");

  checkVehicles(d.vehicles, d.type, d.contingency);

  if (d.type === 3) {
    if (d.routes.length) fail("B62", "Origem e destino não se informam na declaração do TAC-agregado (vão no encerramento)");
    if (d.cargo) fail("B62", "Dados da carga não se informam no TAC-agregado");
  } else {
    checkRoutes(d.routes, { distance: true });
    const c = d.cargo;
    if (!c) fail("B62", "Informe os dados da carga");
    if (!/^\d{4}$/.test(String(c!.natureCode ?? ""))) fail("B69", "Informe o código da natureza da carga (4 dígitos, tabela da ANTT)");
    weightKg(c!.weightGrams);
    if (!CIOT_CARGO_TYPE_LABEL[Number(c!.typeCode)]) fail("B4", "Tipo de carga inválido");
    const frac = (c!.fracContractors ?? []).map(onlyDigits).filter(Boolean);
    if (d.type === 2) {
      if (!frac.length) fail("B67", "Na carga fracionada, informe os contratantes da carga");
      for (const f of frac) if (!isDoc(f)) fail("B4", `Contratante da carga fracionada inválido: ${f}`);
      if (frac.includes(onlyDigits(d.contractorDoc))) fail("B119", "Os contratantes da carga fracionada devem ser diferentes do contratante da operação");
    } else if (frac.length) fail("B64", "Contratantes da carga fracionada não se informam na carga lotação");
  }
  if (d.type === 1 && !d.indicators) fail("B1", "Informe os indicadores operacionais (alto desempenho, retorno vazio e composição veicular)");
  checkPayments(d.payments, d.carrier);
}

/** Mensagem JSON de DeclaracaoOperacaoTransporte (forma do exemplo do DCS v1.2). */
export function declarationJson(d: CiotDeclarationInput): Record<string, unknown> {
  validateDeclaration(d, d.declaredAt);
  const body: Record<string, unknown> = {
    IdOperacaoTransporte: d.operationId,
    TipoOperacao: d.type,
    CpfCnpjContratado: onlyDigits(d.contractedDoc),
    RNTRCContratado: normalizeRntrc(d.contractedRntrc),
    CpfCnpjContratante: onlyDigits(d.contractorDoc),
  };
  if (d.contractorRntrc) body.RNTRCContratante = normalizeRntrc(d.contractorRntrc);
  if (d.type !== 3) body.CpfCnpjDestinatario = onlyDigits(d.recipientDoc);
  body.ValorFrete = (d.freight / 100).toFixed(2);
  body.DataDeclaracao = brasiliaDateTime(d.declaredAt);
  body.IndContingencia = d.contingency ? "true" : "false";
  if (d.contingency) body.JustificativaContingencia = String(d.contingencyReason).trim();
  if (d.type !== 3) body.DataInicioViagem = d.tripStart;
  body.DataFimViagem = d.tripEnd;
  body.Veiculos = d.vehicles.map((v) => {
    const o: Record<string, string> = { Placa: normalizeCiotPlate(v.plate) };
    if (v.rntrc) o.RNTRC = normalizeRntrc(v.rntrc);
    o.NumeroEixos = String(v.axles);
    return o;
  });
  if (d.type !== 3) {
    body.OrigemDestino = routesJson(d.routes, { distance: true });
    const c = d.cargo!;
    body.DadosCarga = {
      CodigoNaturezaCarga: String(c.natureCode),
      PesoCarga: weightKg(c.weightGrams),
      CodigoTipoCarga: String(c.typeCode),
      ...(d.type === 2 ? { ContratantesCargFrac: (c.fracContractors ?? []).map(onlyDigits) } : {}),
    };
  }
  body.InfPagamento = paymentsJson(d.payments);
  if (d.type === 1 && d.indicators)
    body.InfIndicadoresOperacionais = {
      IndAltoDesempenho: d.indicators.highPerformance ? "true" : "false",
      IndRetornoVazio: d.indicators.emptyReturn ? "true" : "false",
      ComposicaoVeicular: d.indicators.composition ? "true" : "false",
    };
  return body;
}

// ───────────────────────────── cancelamento, retificação e encerramento

export function cancelJson(ciot16: string, reason: string) {
  if (!isCiotWithDv(ciot16)) fail("B34", "CIOT com código verificador (16 dígitos) inválido");
  const r = String(reason ?? "").replace(/\s+/g, " ").trim();
  if (r.length < 15 || r.length > 500) throw new CiotRuleError("Motivo do cancelamento: de 15 a 500 caracteres.");
  return { CodigoIdentificacaoOperacao: ciot16, MotivoCancelamento: r };
}

/** B35: o cancelamento vale até 24 h depois do início da viagem. Bloqueamos só quando é certo que passou. */
export function cancelWindowOpen(tripStart: string, now: Date): boolean {
  return now.getTime() <= Date.parse(startOfLocalDay(addDays(tripStart, 2), "America/Sao_Paulo"));
}

export interface CiotRectifyInput {
  freight?: number | null;
  tripEnd?: string | null;
  routes?: CiotRoute[];
  cargo?: CiotCargo | null;
}

export function rectifyJson(ciot16: string, type: CiotType, r: CiotRectifyInput, ctx: { tripStart: string; tripEnd: string; closed: boolean; now: Date }) {
  if (!isCiotWithDv(ciot16)) fail("B34", "CIOT com código verificador (16 dígitos) inválido");
  if (type === 1) fail("B121", "A carga lotação não pode ser retificada");
  if (ctx.closed) fail("B38", "Operação já encerrada");
  if (type === 3 && daysBetween(ctx.tripEnd, brDate(ctx.now)) > 30) fail("B39", "Prazo de retificação do TAC-agregado (30 dias após o fim da viagem) encerrado");
  const body: Record<string, unknown> = { CodigoIdentificacaoOperacao: ciot16 };
  if (r.freight != null) body.ValorFrete = money(r.freight, "Valor do frete");
  if (type === 3) {
    if (!isDate(r.tripEnd)) fail("B58", "Informe a nova data de fim da viagem");
    if (r.tripEnd! < ctx.tripStart) fail("B13", "O fim da viagem deve ser igual ou posterior ao início");
    if (daysBetween(ctx.tripStart, r.tripEnd!) > 30) fail("B30", "No TAC-agregado, o período da operação não pode passar de 30 dias");
    if (daysBetween(ctx.tripStart, r.tripEnd!) < 10) fail("B123", "No TAC-agregado, o fim da viagem deve ser pelo menos 10 dias após o início");
    body.DataFimViagem = r.tripEnd;
    checkRoutes(r.routes ?? [], { distance: false });
    body.OrigemDestino = routesJson(r.routes!, { distance: false });
    if (r.cargo) fail("B87", "Dados da carga não se retificam no TAC-agregado");
  } else {
    if (r.tripEnd) fail("B57", "Na carga fracionada o fim da viagem não se retifica");
    if (r.routes?.length) fail("B57", "Na carga fracionada origem e destino não se retificam");
    if (r.cargo) {
      const c = r.cargo;
      const o: Record<string, string> = {};
      if (c.natureCode) {
        if (!/^\d{4}$/.test(String(c.natureCode))) fail("B9", "Código da natureza da carga: 4 dígitos");
        o.CodigoNaturezaCarga = String(c.natureCode);
      }
      if (c.weightGrams != null) o.PesoCarga = weightKg(c.weightGrams);
      if (c.typeCode != null) {
        if (!CIOT_CARGO_TYPE_LABEL[Number(c.typeCode)]) fail("B4", "Tipo de carga inválido");
        o.CodigoTipoCarga = String(c.typeCode);
      }
      if (Object.keys(o).length) body.DadosCarga = o;
    }
  }
  if (Object.keys(body).length === 1) throw new CiotRuleError("Nada para retificar: altere ao menos um campo.");
  return body;
}

export interface CiotCloseInput {
  /** lotação: peso total da carga em gramas (B65) */
  weightGrams?: number | null;
  /** TAC-agregado: viagens realizadas (B58) */
  routes?: CiotRoute[];
}

export function closeJson(ciot16: string, type: CiotType, c: CiotCloseInput, ctx: { tripStart: string; now: Date }) {
  if (!isCiotWithDv(ciot16)) fail("B34", "CIOT com código verificador (16 dígitos) inválido");
  const today = brDate(ctx.now);
  if (today < ctx.tripStart) fail("B46", "Não é possível encerrar antes da data de início da viagem");
  const body: Record<string, unknown> = { CodigoIdentificacaoOperacao: ciot16 };
  if (type === 3) {
    if (daysBetween(ctx.tripStart, today) < 10) fail("B116", "O TAC-agregado só pode ser encerrado 10 dias após o início");
    checkRoutes(c.routes ?? [], { distance: true, trips: true });
    body.OrigemDestino = routesJson(c.routes!, { distance: true, trips: true });
    if (c.weightGrams != null) fail("B62", "Peso não se informa no encerramento do TAC-agregado");
  } else if (type === 1) {
    if (c.routes?.length) fail("B44", "Viagens não se informam no encerramento da carga lotação");
    body.DadosCarga = { PesoTotalCarga: weightKg(c.weightGrams) };
  } else {
    if (c.routes?.length || c.weightGrams != null) fail("B57", "Na carga fracionada o encerramento não leva viagens nem peso");
  }
  return body;
}

// ───────────────────────────── retorno

/** Códigos de sucesso do serviço PEF: 110 (dados inseridos) e 111 (consulta). */
export const CIOT_OK = ["110", "111"];

/** `Codigo`/`Mensagem` podem vir como texto ou lista (ConsultarCIOTGerado). */
export function firstText(v: unknown): string | null {
  if (v == null) return null;
  if (Array.isArray(v)) return v.length ? firstText(v[0]) : null;
  const s = String(v).trim();
  return s || null;
}
export function allText(v: unknown): string {
  if (Array.isArray(v)) return v.map((x) => String(x ?? "").trim()).filter(Boolean).join(" · ");
  return String(v ?? "").trim();
}
