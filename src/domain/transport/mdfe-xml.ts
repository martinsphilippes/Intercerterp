import crypto from "node:crypto";
import { isValidCnpj, isValidCpf, onlyDigits } from "@/lib/core/text";
import { isValidAccessKey, mod11 } from "@/domain/fiscal/sefaz/access-key";
import { UF_CODE, nfeDateTime } from "@/domain/fiscal/sefaz/uf";
import { esc, nfeText } from "@/domain/fiscal/sefaz/xml-nfe";

/**
 * XML do MDF-e 3.00b (modal rodoviário) e dos eventos de cancelamento, encerramento e inclusão de condutor.
 *
 * Fontes oficiais (cópia em tests/fixtures/mdfe/xsd-3.00b; resumo e regras em docs/fiscal/mdfe.md):
 *  - Esquemas PL_MDFe_300b_NT012025 (MDFe_v3.00.xsd, mdfeModalRodoviario_v3.00.xsd, ev*MDFe_v3.00.xsd);
 *  - MOC 3.00b Anexo I (leiaute e regras de validação) e Visão Geral (QR Code, item 9.2);
 *  - NT 2026.001 (regra 684: CIOT só para tpEmit 1/3 ou 2 com tpTransp — não se aplica à carga própria daqui).
 *
 * Escopo da fase 4: emitente "transporte de carga própria" (tpEmit 2, sem tpTransp), emissão normal (tpEmis 1),
 * documentos vinculados = NF-e (chNFe). Por isso não entram CIOT, prodPred, infLotacao nem pagamento do frete
 * (MOC, regras F52–F57: exigidos só do prestador de serviço de transporte).
 *
 * Forma canônica (sem espaços entre elementos, sem auto-fechamento): o que é assinado é exatamente o que é enviado.
 */

export const MDFE_NS = "http://www.portalfiscal.inf.br/mdfe";
export const MDFE_VERSION = "3.00";
export const MDFE_MODEL = "58";
/** QR Code (MOC Visão Geral 9.2.1): mesmo endereço para produção e homologação; o ambiente vai em tpAmb. */
export const MDFE_QR_URL = "https://dfe-portal.svrs.rs.gov.br/mdfe/QRCode";

export const EV_CANCEL = "110111";
export const EV_CLOSE = "110112";
export const EV_ADD_DRIVER = "110114";

export class MdfeXmlError extends Error {}

export type MdfeEnvironment = "homologacao" | "producao";

export interface MdfeVehicle {
  internalCode?: string | null;
  plate: string;
  renavam?: string | null;
  /** tara em kg */
  tareKg: number;
  capacityKg?: number | null;
  capacityM3?: number | null;
  /** tpRod: 01 truck, 02 toco, 03 cavalo mecânico, 04 VAN, 05 utilitário, 06 outros (só tração) */
  bodyType?: string | null;
  /** tpCar: 00 não aplicável, 01 aberta, 02 fechada/baú, 03 granelera, 04 porta contêiner, 05 sider */
  cargoBody: string;
  uf?: string | null;
  /** só para veículo de terceiro (tpTransp) */
  owner?: MdfeOwner | null;
}

/** Proprietário ou possuidor do veículo quando não é do emitente (contratado do CIOT). tpProp: 0 TAC agregado, 1 TAC independente, 2 outros. */
export interface MdfeOwner {
  doc: string;
  /** RNTRC com 8 dígitos */
  rntrc: string;
  name: string;
  ie?: string | null;
  uf?: string | null;
  type: "0" | "1" | "2";
}

export interface MdfePayment {
  /** responsável pelo pagamento do frete */
  name?: string | null;
  doc: string;
  /** componentes: 01 vale-pedágio, 02 impostos/taxas, 03 despesas, 99 outros (centavos) */
  components: Array<{ type: "01" | "02" | "03" | "99"; value: number; description?: string | null }>;
  /** valor total do contrato (centavos) */
  contractValue: number;
  highPerformance?: boolean;
  /** vazio = à vista (indPag 0) */
  installments: Array<{ number: number; dueDate: string; value: number }>;
  advance?: number | null;
  bank: { pix: string } | { bank: string; agency: string } | { ipefCnpj: string };
}

/** Grupo da ANTT (infANTT): RNTRC do emitente, CIOT, contratantes e pagamento do frete. */
export interface MdfeAntt {
  rntrc?: string | null;
  ciot: Array<{ code: string; responsibleDoc: string }>;
  contractors: Array<{ name?: string | null; doc: string }>;
  payments: MdfePayment[];
}

/** Produto predominante (tpCarga conforme Resolução ANTT 5.849/2019) e, na carga lotação, CEP de carga e descarga. */
export interface MdfeProdPred {
  cargoType: string;
  product: string;
  ncm?: string | null;
  lotacao?: { loadZip: string; unloadZip: string } | null;
}

export interface MdfeDriver {
  name: string;
  cpf: string;
}

export interface MdfePlace {
  cityCode: string;
  cityName: string;
}

export interface MdfeInsurance {
  /** 1 emitente do MDF-e, 2 contratante do serviço */
  responsible: "1" | "2";
  responsibleDoc?: string | null;
  insurerName?: string | null;
  insurerCnpj?: string | null;
  policy?: string | null;
  endorsements?: string[];
}

export interface MdfeEmitter {
  cnpj: string;
  ie: string;
  name: string;
  tradeName?: string | null;
  address: { street?: string; number?: string; complement?: string; district?: string; cityCode?: string; cityName?: string; uf: string; zip?: string; phone?: string; email?: string };
}

export interface MdfeRespTec {
  cnpj: string;
  contact: string;
  email: string;
  phone: string;
}

export interface MdfeInput {
  environment: MdfeEnvironment;
  emitter: MdfeEmitter;
  series: number;
  number: number;
  /** código numérico aleatório (8 dígitos) que compõe a chave */
  cMDF: string;
  issuedAt: string | Date;
  ufStart: string;
  ufEnd: string;
  loading: MdfePlace[];
  /** UFs de percurso entre a inicial e a final (sem elas) */
  route: string[];
  tripStartAt?: string | Date | null;
  vehicle: MdfeVehicle;
  trailers?: MdfeVehicle[];
  drivers: MdfeDriver[];
  unloading: Array<MdfePlace & { nfeKeys: string[]; cteKeys?: string[] }>;
  /** 2 carga própria (padrão); 1 prestador de serviço de transporte (documentos = CT-e) */
  tpEmit?: "1" | "2";
  /** tipo do transportador, só com proprietário do veículo informado (regras F18–F20): 1 ETC, 2 TAC, 3 CTC */
  tpTransp?: "1" | "2" | "3" | null;
  antt?: MdfeAntt | null;
  prodPred?: MdfeProdPred | null;
  insurance?: MdfeInsurance[];
  /** valor total da carga em centavos */
  cargoValue: number;
  /** 01 KG, 02 TON */
  weightUnit: "01" | "02";
  /** peso bruto total em milésimos da unidade (QTY = 1000) */
  weight: number;
  seals?: string[];
  additionalInfo?: string | null;
  respTec?: MdfeRespTec | null;
  verProc?: string;
}

const PLATE = /^([A-Z]{2,3}[0-9]{4}|[A-Z]{3,4}[0-9]{3}|[A-Z0-9]{7})$/;
const TP_ROD = ["01", "02", "03", "04", "05", "06"];
const TP_CAR = ["00", "01", "02", "03", "04", "05"];

export const normalizePlate = (p: string) => String(p ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
export const isValidPlate = (p: string) => PLATE.test(normalizePlate(p));

function el(tag: string, v: unknown, max: number): string {
  if (v == null || v === "") return "";
  const t = nfeText(v, max);
  return t ? `<${tag}>${esc(t)}</${tag}>` : "";
}
function req(tag: string, v: unknown, max: number, label: string): string {
  const out = el(tag, v, max);
  if (!out) throw new MdfeXmlError(`${label}: informe o valor.`);
  return out;
}
const raw = (tag: string, v: string | null | undefined) => (v == null || v === "" ? "" : `<${tag}>${v}</${tag}>`);

/** Valor em centavos → TDec_1302 ("0" ou "123.45"). */
export function dec2(cents: number): string {
  if (!Number.isInteger(cents) || cents < 0) throw new MdfeXmlError("Valor da carga inválido.");
  return cents === 0 ? "0.00" : (cents / 100).toFixed(2);
}
/** Quantidade em milésimos → TDec_1104 (4 casas). */
export function dec4(milli: number): string {
  if (!Number.isInteger(milli) || milli < 0) throw new MdfeXmlError("Peso da carga inválido.");
  return milli === 0 ? "0.0000" : (milli / 1000).toFixed(4);
}

function intKg(v: number | null | undefined, label: string, max = 999999): string {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > max) throw new MdfeXmlError(`${label}: número inteiro de 0 a ${max}.`);
  return String(n);
}

export function checkPlace(p: MdfePlace, uf: string, label: string): void {
  if (!/^\d{7}$/.test(p.cityCode ?? "")) throw new MdfeXmlError(`${label}: código IBGE do município deve ter 7 dígitos.`);
  if (p.cityCode.slice(0, 2) !== UF_CODE[uf]) throw new MdfeXmlError(`${label}: o município ${p.cityCode} não é da UF ${uf}.`);
  if (!nfeText(p.cityName, 60) || nfeText(p.cityName, 60).length < 2) throw new MdfeXmlError(`${label}: informe o nome do município.`);
}

/** Chave do MDF-e: cUF(2) AAMM(4) CNPJ(14) mod 58 série(3) nMDF(9) tpEmis(1) cMDF(8) DV(1). */
export function mdfeAccessKey(p: { uf: string; aamm: string; cnpj: string; series: number; number: number; tpEmis: number; cMDF: string }): string {
  const base = UF_CODE[p.uf] + p.aamm + p.cnpj.padStart(14, "0") + MDFE_MODEL + String(p.series).padStart(3, "0") + String(p.number).padStart(9, "0") + String(p.tpEmis) + p.cMDF.padStart(8, "0");
  if (!/^\d{43}$/.test(base)) throw new MdfeXmlError("Chave do MDF-e inválida: confira UF, CNPJ, série e número.");
  return base + mod11(base);
}

/** Código numérico aleatório (8 dígitos), diferente do número e sem sequências triviais. */
export function randomCMDF(number: number): string {
  const n = String(number).padStart(8, "0").slice(-8);
  for (;;) {
    const c = String(crypto.randomInt(0, 100_000_000)).padStart(8, "0");
    if (c === n || /^(\d)\1{7}$/.test(c) || c === "12345678" || c === "87654321") continue;
    return c;
  }
}

export function mdfeQrCode(accessKey: string, environment: MdfeEnvironment): string {
  return `${MDFE_QR_URL}?chMDFe=${accessKey}&tpAmb=${environment === "producao" ? "1" : "2"}`;
}

function vehicleXml(v: MdfeVehicle, kind: "tracao" | "reboque", drivers: string): string {
  const label = kind === "tracao" ? "Veículo de tração" : `Reboque ${normalizePlate(v.plate)}`;
  const plate = normalizePlate(v.plate);
  if (!PLATE.test(plate)) throw new MdfeXmlError(`${label}: placa inválida.`);
  if (!TP_CAR.includes(v.cargoBody)) throw new MdfeXmlError(`${label}: tipo de carroceria inválido.`);
  const renavam = onlyDigits(v.renavam ?? "");
  if (renavam && !/^\d{9,11}$/.test(renavam)) throw new MdfeXmlError(`${label}: RENAVAM deve ter de 9 a 11 dígitos.`);
  if (v.uf && !UF_CODE[v.uf]) throw new MdfeXmlError(`${label}: UF de licenciamento inválida.`);
  const head =
    el("cInt", v.internalCode, 10) +
    raw("placa", plate) +
    raw("RENAVAM", renavam || null) +
    raw("tara", intKg(v.tareKg, `${label} — tara (kg)`)) +
    (kind === "reboque" ? raw("capKG", intKg(v.capacityKg, `${label} — capacidade (kg)`)) : v.capacityKg != null ? raw("capKG", intKg(v.capacityKg, `${label} — capacidade (kg)`)) : "") +
    (v.capacityM3 != null ? raw("capM3", intKg(v.capacityM3, `${label} — capacidade (m³)`, 999)) : "") +
    (v.owner ? ownerXml(v.owner, label) : "");
  if (kind === "tracao") {
    if (!TP_ROD.includes(v.bodyType ?? "")) throw new MdfeXmlError(`${label}: tipo de rodado inválido.`);
    return `<veicTracao>${head}${drivers}<tpRod>${v.bodyType}</tpRod><tpCar>${v.cargoBody}</tpCar>${raw("UF", v.uf ?? null)}</veicTracao>`;
  }
  return `<veicReboque>${head}<tpCar>${v.cargoBody}</tpCar>${raw("UF", v.uf ?? null)}</veicReboque>`;
}

function docXml(doc: string, label: string, cpfTag = "CPF", cnpjTag = "CNPJ"): string {
  const d = onlyDigits(doc);
  if (d.length === 11 && isValidCpf(d)) return `<${cpfTag}>${d}</${cpfTag}>`;
  if (d.length === 14 && isValidCnpj(d)) return `<${cnpjTag}>${d}</${cnpjTag}>`;
  throw new MdfeXmlError(`${label}: CPF/CNPJ inválido.`);
}

function ownerXml(o: MdfeOwner, label: string): string {
  if (!/^\d{8}$/.test(o.rntrc ?? "")) throw new MdfeXmlError(`${label} — proprietário: RNTRC com 8 dígitos.`);
  if (!["0", "1", "2"].includes(o.type)) throw new MdfeXmlError(`${label} — proprietário: tipo inválido.`);
  const ie = onlyDigits(o.ie ?? "");
  const ieUf = ie && o.uf && UF_CODE[o.uf] ? `<IE>${ie}</IE><UF>${o.uf}</UF>` : "";
  return `<prop>${docXml(o.doc, `${label} — proprietário`)}<RNTRC>${o.rntrc}</RNTRC>${req("xNome", o.name, 60, `${label} — nome do proprietário`)}${ieUf}<tpProp>${o.type}</tpProp></prop>`;
}

const isoDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

function paymentXml(p: MdfePayment, i: number, issueDate: string): string {
  const label = `Pagamento do frete ${i + 1}`;
  if (!p.components.length) throw new MdfeXmlError(`${label}: informe ao menos um componente.`);
  const comps = p.components
    .map((c) => {
      if (!["01", "02", "03", "99"].includes(c.type)) throw new MdfeXmlError(`${label}: tipo de componente inválido.`);
      return `<Comp><tpComp>${c.type}</tpComp><vComp>${dec2(c.value)}</vComp>${el("xComp", c.description, 60)}</Comp>`;
    })
    .join("");
  const sumComp = p.components.reduce((s, c) => s + c.value, 0);
  // F58: soma dos componentes = valor do contrato (tolerância de R$ 0,01)
  if (Math.abs(sumComp - p.contractValue) > 1) throw new MdfeXmlError(`${label}: a soma dos componentes deve ser igual ao valor do contrato (regra F58).`);
  const term = p.installments.length > 0;
  if (!term && p.advance) throw new MdfeXmlError(`${label}: adiantamento só no pagamento a prazo (regra F63).`);
  let prazo = "";
  if (term) {
    let prev = "";
    p.installments.forEach((x, j) => {
      if (x.number !== j + 1) throw new MdfeXmlError(`${label}: parcelas numeradas em sequência a partir de 001 (regra F59).`);
      if (!isoDate(x.dueDate) || x.dueDate < issueDate) throw new MdfeXmlError(`${label}: vencimento da parcela ${x.number} antes da emissão (regra F60).`);
      if (prev && x.dueDate < prev) throw new MdfeXmlError(`${label}: vencimento da parcela ${x.number} antes da anterior (regra F61).`);
      prev = x.dueDate;
    });
    const total = p.installments.reduce((s, x) => s + x.value, 0) + Number(p.advance ?? 0);
    if (Math.abs(total - p.contractValue) > 1) throw new MdfeXmlError(`${label}: parcelas + adiantamento devem somar o valor do contrato (regra F62).`);
    prazo = p.installments.map((x) => `<infPrazo><nParcela>${String(x.number).padStart(3, "0")}</nParcela><dVenc>${x.dueDate}</dVenc><vParcela>${dec2(x.value)}</vParcela></infPrazo>`).join("");
  }
  const b = p.bank as any;
  let banc: string;
  if (b?.pix) {
    const pix = String(b.pix).trim();
    if (pix.length > 60 || nfeText(pix, 60) !== pix) throw new MdfeXmlError(`${label}: a chave Pix tem mais de 60 caracteres ou caracteres especiais e não cabe no MDF-e — use outra chave ou conta bancária no CIOT.`);
    banc = el("PIX", pix, 60);
  }
  else if (b?.ipefCnpj) {
    const c = onlyDigits(b.ipefCnpj);
    if (!isValidCnpj(c)) throw new MdfeXmlError(`${label}: CNPJ da instituição de pagamento inválido (regra F57).`);
    banc = `<CNPJIPEF>${c}</CNPJIPEF>`;
  } else if (b?.bank) {
    const bank = onlyDigits(b.bank);
    if (!/^\d{3,5}$/.test(bank) || !String(b.agency ?? "").trim()) throw new MdfeXmlError(`${label}: informe banco e agência.`);
    banc = `<codBanco>${bank}</codBanco>${req("codAgencia", b.agency, 10, `${label} — agência`)}`;
  } else throw new MdfeXmlError(`${label}: informe Pix, conta (banco e agência) ou a instituição de pagamento.`);
  if (!banc) throw new MdfeXmlError(`${label}: chave Pix inválida.`);
  return (
    `<infPag>${el("xNome", p.name, 60)}${docXml(p.doc, `${label} — responsável (regra F56)`)}${comps}<vContrato>${dec2(p.contractValue)}</vContrato>` +
    `${p.highPerformance ? "<indAltoDesemp>1</indAltoDesemp>" : ""}<indPag>${term ? "1" : "0"}</indPag>${term && p.advance ? `<vAdiant>${dec2(p.advance)}</vAdiant>` : ""}${prazo}<infBanc>${banc}</infBanc></infPag>`
  );
}

function anttXml(a: MdfeAntt, issueDate: string): string {
  const rntrc = a.rntrc ? (/^\d{8}$/.test(a.rntrc) ? `<RNTRC>${a.rntrc}</RNTRC>` : (() => { throw new MdfeXmlError("RNTRC do emitente: 8 dígitos."); })()) : "";
  const ciot = a.ciot
    .map((c) => {
      if (!/^\d{12}$/.test(c.code)) throw new MdfeXmlError("CIOT deve ter 12 dígitos.");
      return `<infCIOT><CIOT>${c.code}</CIOT>${docXml(c.responsibleDoc, "Responsável pela geração do CIOT (regra F101)")}</infCIOT>`;
    })
    .join("");
  const docs = a.contractors.map((c) => onlyDigits(c.doc));
  if (new Set(docs).size !== docs.length) throw new MdfeXmlError("Contratante informado em duplicidade (regra F66).");
  const contr = a.contractors.map((c) => `<infContratante>${el("xNome", c.name, 60)}${docXml(c.doc, "Contratante do transporte (regra F102)")}</infContratante>`).join("");
  const pag = a.payments.map((p, i) => paymentXml(p, i, issueDate)).join("");
  return `<infANTT>${rntrc}${ciot}${contr}${pag}</infANTT>`;
}

export function driverXml(d: MdfeDriver): string {
  const cpf = onlyDigits(d.cpf);
  if (!isValidCpf(cpf)) throw new MdfeXmlError("CPF do motorista inválido.");
  const name = nfeText(d.name, 60);
  if (name.length < 2) throw new MdfeXmlError("Nome do motorista: informe de 2 a 60 caracteres.");
  return `<condutor><xNome>${esc(name)}</xNome><CPF>${cpf}</CPF></condutor>`;
}

/** Monta o MDF-e sem assinatura. Devolve também a chave e o Id de infMDFe. */
export function buildMdfeXml(m: MdfeInput): { xml: string; id: string; accessKey: string; dhEmi: string } {
  const e = m.emitter;
  const uf = e.address.uf;
  if (!UF_CODE[uf]) throw new MdfeXmlError(`UF do emitente inválida: ${uf || "(vazia)"}.`);
  const cnpj = onlyDigits(e.cnpj);
  if (cnpj.length !== 14) throw new MdfeXmlError("CNPJ do emitente inválido.");
  const ie = onlyDigits(e.ie);
  if (!ie) throw new MdfeXmlError("Inscrição estadual do emitente não informada (Fiscal → Configurações → Emitente).");
  if (!/^\d{7}$/.test(e.address.cityCode ?? "")) throw new MdfeXmlError("Município (código IBGE) do emitente não informado.");
  if (!Number.isInteger(m.series) || m.series < 0 || m.series > 999) throw new MdfeXmlError("Série do MDF-e deve estar entre 0 e 999.");
  if (!Number.isInteger(m.number) || m.number < 1 || m.number > 999_999_999) throw new MdfeXmlError("Número do MDF-e inválido.");
  if (!/^\d{8}$/.test(m.cMDF)) throw new MdfeXmlError("Código numérico do MDF-e inválido.");
  for (const [u, l] of [[m.ufStart, "UF de início"], [m.ufEnd, "UF de fim"]] as const) if (!UF_CODE[u]) throw new MdfeXmlError(`${l} inválida.`);
  if (!m.loading.length || m.loading.length > 50) throw new MdfeXmlError("Informe de 1 a 50 municípios de carregamento.");
  m.loading.forEach((p, i) => checkPlace(p, m.ufStart, `Município de carregamento ${i + 1}`));
  if (m.route.length > 25) throw new MdfeXmlError("No máximo 25 UFs de percurso.");
  for (const r of m.route) {
    if (!UF_CODE[r]) throw new MdfeXmlError(`UF de percurso inválida: ${r}.`);
    if (r === m.ufStart || r === m.ufEnd) throw new MdfeXmlError(`UF de percurso ${r}: não repita a UF de início nem a de fim.`);
  }
  if (!m.drivers.length || m.drivers.length > 10) throw new MdfeXmlError("Informe de 1 a 10 motoristas.");
  if ((m.trailers ?? []).length > 3) throw new MdfeXmlError("No máximo 3 reboques.");
  if (!m.unloading.length || m.unloading.length > 1000) throw new MdfeXmlError("Informe ao menos um município de descarregamento.");
  const tpEmit = m.tpEmit ?? "2";
  if (tpEmit !== "1" && tpEmit !== "2") throw new MdfeXmlError("Tipo de emitente inválido.");
  const allKeys = m.unloading.flatMap((u) => u.nfeKeys);
  const cteKeys = m.unloading.flatMap((u) => u.cteKeys ?? []);
  if (tpEmit === "2") {
    if (cteKeys.length) throw new MdfeXmlError("Carga própria não relaciona CT-e (regra F15).");
    if (!allKeys.length) throw new MdfeXmlError("Vincule ao menos uma NF-e ao manifesto.");
  } else {
    if (allKeys.length) throw new MdfeXmlError("O prestador de serviço de transporte relaciona CT-e, não NF-e (regra F14).");
    if (!cteKeys.length) throw new MdfeXmlError("Vincule ao menos um CT-e ao manifesto.");
  }
  if (new Set(allKeys).size !== allKeys.length) throw new MdfeXmlError("A mesma NF-e foi informada mais de uma vez.");
  if (new Set(cteKeys).size !== cteKeys.length) throw new MdfeXmlError("O mesmo CT-e foi informado mais de uma vez.");
  for (const k of allKeys) if (!isValidAccessKey(k) || k.slice(20, 22) !== "55") throw new MdfeXmlError(`Chave de NF-e inválida: ${k}.`);
  for (const k of cteKeys) if (!isValidAccessKey(k) || k.slice(20, 22) !== "57") throw new MdfeXmlError(`Chave de CT-e inválida: ${k}.`);
  // regras F18–F20: tipo do transportador só (e sempre) com proprietário do veículo de tração
  const owner = m.vehicle.owner ?? null;
  if (owner && !m.tpTransp) throw new MdfeXmlError("Veículo de terceiro: informe o tipo do transportador (regras F18/F19).");
  if (!owner && m.tpTransp) throw new MdfeXmlError("Tipo do transportador só com o proprietário do veículo informado (regra F20).");
  if (owner && m.tpTransp) {
    const od = onlyDigits(owner.doc);
    if (od.length === 11 && m.tpTransp !== "2") throw new MdfeXmlError("Proprietário com CPF: o transportador deve ser TAC (regra F18).");
    if (od.length === 14 && m.tpTransp === "2") throw new MdfeXmlError("Proprietário com CNPJ: o transportador deve ser ETC ou CTC (regra F19).");
    if (od === onlyDigits(e.cnpj)) throw new MdfeXmlError("O proprietário do veículo deve ser diferente do emitente (regra F64).");
  }
  // prestador (tpEmit 1) ou carga própria com tpTransp: CIOT (regra 684, NT 2026.001), produto predominante e pagamento
  const service = tpEmit === "1" || Boolean(m.tpTransp);
  if (service) {
    if (!m.antt?.ciot.length) throw new MdfeXmlError("CIOT deverá ser informado (rejeição 684, NT 2026.001 do MDF-e).");
    if (!m.prodPred) throw new MdfeXmlError("Informe o produto predominante (regra F54).");
    const cdocs = m.antt.contractors.map((c) => onlyDigits(c.doc));
    if (new Set(cdocs).size !== cdocs.length) throw new MdfeXmlError("Contratante informado em duplicidade (regra F66).");
    if (owner) {
      const c = m.antt.contractors;
      if (c.length !== 1 || onlyDigits(c[0].doc) !== onlyDigits(e.cnpj)) throw new MdfeXmlError("Com proprietário do veículo, o contratante deve ser só o emitente do MDF-e (regra F65).");
    }
    if (tpEmit === "1") {
      if (!m.antt.rntrc) throw new MdfeXmlError("Informe o RNTRC da empresa (regra F108).");
      const s0 = (m.insurance ?? [])[0];
      if (!s0 || !s0.insurerName || !s0.policy || !(s0.endorsements ?? []).length) throw new MdfeXmlError("Prestador de serviço de transporte: informe o seguro da carga completo — seguradora, CNPJ, apólice e averbação (regras F91/F92).");
    }
  } else if (m.antt || m.prodPred) throw new MdfeXmlError("CIOT, contratante, pagamento e produto predominante são do transporte contratado: informe o veículo de terceiro.");
  if (m.prodPred) {
    const pp = m.prodPred;
    if (!/^(0[1-9]|1[0-2])$/.test(pp.cargoType)) throw new MdfeXmlError("Tipo de carga do produto predominante inválido.");
    if (pp.ncm && !/^(\d{2}|\d{8})$/.test(pp.ncm)) throw new MdfeXmlError("NCM do produto predominante: 2 ou 8 dígitos.");
    // F55: com um único documento, informar a carga lotação (CEP de carga e de descarga)
    if (allKeys.length + cteKeys.length === 1 && !pp.lotacao) throw new MdfeXmlError("Com um único documento, informe o CEP de carregamento e de descarregamento (regra F55).");
    if (pp.lotacao && (!/^\d{8}$/.test(pp.lotacao.loadZip) || !/^\d{8}$/.test(pp.lotacao.unloadZip))) throw new MdfeXmlError("CEP de carregamento e de descarregamento: 8 dígitos.");
  }
  if (!["01", "02"].includes(m.weightUnit)) throw new MdfeXmlError("Unidade de peso inválida.");
  if (m.weight <= 0) throw new MdfeXmlError("Informe o peso bruto da carga.");

  const dhEmi = nfeDateTime(m.issuedAt, uf);
  const accessKey = mdfeAccessKey({ uf, aamm: dhEmi.slice(2, 4) + dhEmi.slice(5, 7), cnpj, series: m.series, number: m.number, tpEmis: 1, cMDF: m.cMDF });
  const id = `MDFe${accessKey}`;
  const ide =
    `<ide><cUF>${UF_CODE[uf]}</cUF><tpAmb>${m.environment === "producao" ? "1" : "2"}</tpAmb><tpEmit>${tpEmit}</tpEmit>${m.tpTransp ? `<tpTransp>${m.tpTransp}</tpTransp>` : ""}` +
    `<mod>${MDFE_MODEL}</mod><serie>${m.series}</serie><nMDF>${m.number}</nMDF><cMDF>${m.cMDF}</cMDF><cDV>${accessKey[43]}</cDV>` +
    `<modal>1</modal><dhEmi>${dhEmi}</dhEmi><tpEmis>1</tpEmis><procEmi>0</procEmi>${el("verProc", m.verProc ?? "Intercert ERP", 20)}` +
    `<UFIni>${m.ufStart}</UFIni><UFFim>${m.ufEnd}</UFFim>` +
    m.loading.map((p) => `<infMunCarrega><cMunCarrega>${p.cityCode}</cMunCarrega>${el("xMunCarrega", p.cityName, 60)}</infMunCarrega>`).join("") +
    m.route.map((r) => `<infPercurso><UFPer>${r}</UFPer></infPercurso>`).join("") +
    (m.tripStartAt ? `<dhIniViagem>${nfeDateTime(m.tripStartAt, uf)}</dhIniViagem>` : "") +
    `</ide>`;
  const a = e.address;
  const zip = onlyDigits(a.zip ?? "");
  const phone = onlyDigits(a.phone ?? "");
  const emit =
    `<emit><CNPJ>${cnpj}</CNPJ><IE>${ie}</IE>${req("xNome", e.name, 60, "Razão social do emitente")}${el("xFant", e.tradeName, 60)}` +
    `<enderEmit>${req("xLgr", a.street, 60, "Logradouro do emitente")}${req("nro", a.number || "S/N", 60, "Número do endereço")}${el("xCpl", a.complement, 60)}` +
    `${req("xBairro", a.district, 60, "Bairro do emitente")}<cMun>${a.cityCode}</cMun>${req("xMun", a.cityName, 60, "Município do emitente")}` +
    `${zip.length === 8 ? raw("CEP", zip) : ""}<UF>${uf}</UF>${/^\d{7,12}$/.test(phone) ? raw("fone", phone) : ""}${a.email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a.email) ? el("email", a.email, 60) : ""}</enderEmit></emit>`;
  const drivers = m.drivers.map(driverXml).join("");
  if (new Set(m.drivers.map((d) => onlyDigits(d.cpf))).size !== m.drivers.length) throw new MdfeXmlError("O mesmo motorista foi informado mais de uma vez.");
  const rodo =
    `<rodo>${m.antt ? anttXml(m.antt, dhEmi.slice(0, 10)) : ""}${vehicleXml(m.vehicle, "tracao", drivers)}` +
    (m.trailers ?? []).map((t) => vehicleXml(t, "reboque", "")).join("") +
    `</rodo>`;
  const infModal = `<infModal versaoModal="${MDFE_VERSION}">${rodo}</infModal>`;
  const infDoc =
    `<infDoc>` +
    m.unloading
      .map((u, i) => {
        checkPlace(u, m.ufEnd, `Município de descarregamento ${i + 1}`);
        if (!u.nfeKeys.length && !(u.cteKeys ?? []).length) throw new MdfeXmlError(`Município de descarregamento ${u.cityName}: vincule ao menos um documento.`);
        return `<infMunDescarga><cMunDescarga>${u.cityCode}</cMunDescarga>${el("xMunDescarga", u.cityName, 60)}${(u.cteKeys ?? []).map((k) => `<infCTe><chCTe>${k}</chCTe></infCTe>`).join("")}${u.nfeKeys.map((k) => `<infNFe><chNFe>${k}</chNFe></infNFe>`).join("")}</infMunDescarga>`;
      })
      .join("") +
    `</infDoc>`;
  const seg = (m.insurance ?? [])
    .map((s) => {
      if (!["1", "2"].includes(s.responsible)) throw new MdfeXmlError("Responsável pelo seguro inválido.");
      const rdoc = onlyDigits(s.responsibleDoc ?? "");
      const who = s.responsible === "2" ? (rdoc.length === 14 ? `<CNPJ>${rdoc}</CNPJ>` : rdoc.length === 11 ? `<CPF>${rdoc}</CPF>` : "") : "";
      if (s.responsible === "2" && !who) throw new MdfeXmlError("Seguro do contratante: informe o CNPJ ou CPF do contratante.");
      const icnpj = onlyDigits(s.insurerCnpj ?? "");
      const insurer = s.insurerName ? `<infSeg>${req("xSeg", s.insurerName, 30, "Seguradora")}<CNPJ>${icnpj.length === 14 ? icnpj : (() => { throw new MdfeXmlError("CNPJ da seguradora inválido."); })()}</CNPJ></infSeg>` : "";
      return `<seg><infResp><respSeg>${s.responsible}</respSeg>${who}</infResp>${insurer}${el("nApol", s.policy, 20)}${(s.endorsements ?? []).map((n) => el("nAver", n, 40)).join("")}</seg>`;
    })
    .join("");
  const pp = m.prodPred;
  const prodPred = pp
    ? `<prodPred><tpCarga>${pp.cargoType}</tpCarga>${req("xProd", pp.product, 120, "Produto predominante")}${pp.ncm ? `<NCM>${pp.ncm}</NCM>` : ""}` +
      (pp.lotacao ? `<infLotacao><infLocalCarrega><CEP>${pp.lotacao.loadZip}</CEP></infLocalCarrega><infLocalDescarrega><CEP>${pp.lotacao.unloadZip}</CEP></infLocalDescarrega></infLotacao>` : "") +
      `</prodPred>`
    : "";
  const tot = `<tot>${cteKeys.length ? `<qCTe>${cteKeys.length}</qCTe>` : ""}${allKeys.length ? `<qNFe>${allKeys.length}</qNFe>` : ""}<vCarga>${dec2(m.cargoValue)}</vCarga><cUnid>${m.weightUnit}</cUnid><qCarga>${dec4(m.weight)}</qCarga></tot>`;
  const lacres = (m.seals ?? []).map((s) => el("nLacre", s, 60)).filter(Boolean).map((s) => `<lacres>${s}</lacres>`).join("");
  const infCpl = nfeText(m.additionalInfo, 5000);
  const infAdic = infCpl ? `<infAdic><infCpl>${esc(infCpl)}</infCpl></infAdic>` : "";
  const rt = m.respTec;
  const rtPhone = onlyDigits(rt?.phone ?? "");
  const respTec =
    rt && onlyDigits(rt.cnpj).length === 14 && nfeText(rt.contact, 60).length >= 2 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(rt.email ?? "") && /^\d{7,12}$/.test(rtPhone)
      ? `<infRespTec><CNPJ>${onlyDigits(rt.cnpj)}</CNPJ>${el("xContato", rt.contact, 60)}${el("email", rt.email, 60)}<fone>${rtPhone}</fone></infRespTec>`
      : "";
  const xml = `<MDFe xmlns="${MDFE_NS}"><infMDFe Id="${id}" versao="${MDFE_VERSION}">${ide}${emit}${infModal}${infDoc}${seg}${prodPred}${tot}${lacres}${infAdic}${respTec}</infMDFe></MDFe>`;
  return { xml, id, accessKey, dhEmi };
}

/** Insere <infMDFeSupl> (QR Code) entre </infMDFe> e <Signature> do XML já assinado. */
export function withQrCode(signedXml: string, qrCode: string): string {
  const end = signedXml.indexOf("</infMDFe>");
  if (end < 0) throw new MdfeXmlError("XML do MDF-e sem infMDFe.");
  const at = end + "</infMDFe>".length;
  return `${signedXml.slice(0, at)}<infMDFeSupl><qrCodMDFe>${esc(qrCode)}</qrCodMDFe></infMDFeSupl>${signedXml.slice(at)}`;
}

// ───────────────────────────── eventos

export interface MdfeEventInput {
  accessKey: string;
  environment: MdfeEnvironment;
  cnpj: string;
  /** UF do emitente (órgão de recepção do evento) */
  uf: string;
  at: string | Date;
  sequence: number;
  type: typeof EV_CANCEL | typeof EV_CLOSE | typeof EV_ADD_DRIVER;
  protocol?: string;
  justification?: string;
  /** encerramento */
  closeDate?: string;
  closeUf?: string;
  closeCityCode?: string;
  /** inclusão de condutor */
  driver?: MdfeDriver;
}

export const mdfeEventId = (type: string, accessKey: string, seq: number) => `ID${type}${accessKey}${String(seq).padStart(2, "0")}`;

export function buildMdfeEventXml(ev: MdfeEventInput): { xml: string; id: string } {
  if (!isValidAccessKey(ev.accessKey) || ev.accessKey.slice(20, 22) !== MDFE_MODEL) throw new MdfeXmlError("Chave do MDF-e inválida para o evento.");
  if (!UF_CODE[ev.uf]) throw new MdfeXmlError("UF do emitente inválida.");
  if (!Number.isInteger(ev.sequence) || ev.sequence < 1 || ev.sequence > 99) throw new MdfeXmlError("Sequência do evento deve estar entre 1 e 99.");
  const needProt = () => {
    if (!/^\d{15}$/.test(ev.protocol ?? "")) throw new MdfeXmlError("Protocolo de autorização do MDF-e ausente.");
    return `<nProt>${ev.protocol}</nProt>`;
  };
  let det: string;
  if (ev.type === EV_CANCEL) {
    const just = nfeText(ev.justification, 255);
    if (just.length < 15) throw new MdfeXmlError("Justificativa do cancelamento deve ter de 15 a 255 caracteres.");
    det = `<evCancMDFe><descEvento>Cancelamento</descEvento>${needProt()}<xJust>${esc(just)}</xJust></evCancMDFe>`;
  } else if (ev.type === EV_CLOSE) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ev.closeDate ?? "")) throw new MdfeXmlError("Data do encerramento inválida.");
    const cuf = ev.closeUf ?? "";
    if (!UF_CODE[cuf]) throw new MdfeXmlError("UF do encerramento inválida.");
    checkPlace({ cityCode: ev.closeCityCode ?? "", cityName: "-- " }, cuf, "Município do encerramento");
    det = `<evEncMDFe><descEvento>Encerramento</descEvento>${needProt()}<dtEnc>${ev.closeDate}</dtEnc><cUF>${UF_CODE[cuf]}</cUF><cMun>${ev.closeCityCode}</cMun></evEncMDFe>`;
  } else if (ev.type === EV_ADD_DRIVER) {
    if (!ev.driver) throw new MdfeXmlError("Informe o motorista a incluir.");
    det = `<evIncCondutorMDFe><descEvento>Inclusao Condutor</descEvento>${driverXml(ev.driver)}</evIncCondutorMDFe>`;
  } else throw new MdfeXmlError("Tipo de evento não suportado.");
  const id = mdfeEventId(ev.type, ev.accessKey, ev.sequence);
  const xml =
    `<eventoMDFe xmlns="${MDFE_NS}" versao="${MDFE_VERSION}"><infEvento Id="${id}">` +
    `<cOrgao>${UF_CODE[ev.uf]}</cOrgao><tpAmb>${ev.environment === "producao" ? "1" : "2"}</tpAmb><CNPJ>${onlyDigits(ev.cnpj)}</CNPJ>` +
    `<chMDFe>${ev.accessKey}</chMDFe><dhEvento>${nfeDateTime(ev.at, ev.uf)}</dhEvento><tpEvento>${ev.type}</tpEvento><nSeqEvento>${ev.sequence}</nSeqEvento>` +
    `<detEvento versaoEvento="${MDFE_VERSION}">${det}</detEvento></infEvento></eventoMDFe>`;
  return { xml, id };
}

/** Consulta de situação e status do serviço (sem assinatura). */
export function buildConsSitXml(accessKey: string, environment: MdfeEnvironment): string {
  return `<consSitMDFe xmlns="${MDFE_NS}" versao="${MDFE_VERSION}"><tpAmb>${environment === "producao" ? "1" : "2"}</tpAmb><xServ>CONSULTAR</xServ><chMDFe>${accessKey}</chMDFe></consSitMDFe>`;
}
export function buildStatusXml(environment: MdfeEnvironment): string {
  return `<consStatServMDFe xmlns="${MDFE_NS}" versao="${MDFE_VERSION}"><tpAmb>${environment === "producao" ? "1" : "2"}</tpAmb><xServ>STATUS</xServ></consStatServMDFe>`;
}
