import crypto from "node:crypto";
import { isValidCpf, onlyDigits } from "@/lib/core/text";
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
  unloading: Array<MdfePlace & { nfeKeys: string[] }>;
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
    (v.capacityM3 != null ? raw("capM3", intKg(v.capacityM3, `${label} — capacidade (m³)`, 999)) : "");
  if (kind === "tracao") {
    if (!TP_ROD.includes(v.bodyType ?? "")) throw new MdfeXmlError(`${label}: tipo de rodado inválido.`);
    return `<veicTracao>${head}${drivers}<tpRod>${v.bodyType}</tpRod><tpCar>${v.cargoBody}</tpCar>${raw("UF", v.uf ?? null)}</veicTracao>`;
  }
  return `<veicReboque>${head}<tpCar>${v.cargoBody}</tpCar>${raw("UF", v.uf ?? null)}</veicReboque>`;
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
  const allKeys = m.unloading.flatMap((u) => u.nfeKeys);
  if (!allKeys.length) throw new MdfeXmlError("Vincule ao menos uma NF-e ao manifesto.");
  if (new Set(allKeys).size !== allKeys.length) throw new MdfeXmlError("A mesma NF-e foi informada mais de uma vez.");
  for (const k of allKeys) if (!isValidAccessKey(k) || k.slice(20, 22) !== "55") throw new MdfeXmlError(`Chave de NF-e inválida: ${k}.`);
  if (!["01", "02"].includes(m.weightUnit)) throw new MdfeXmlError("Unidade de peso inválida.");
  if (m.weight <= 0) throw new MdfeXmlError("Informe o peso bruto da carga.");

  const dhEmi = nfeDateTime(m.issuedAt, uf);
  const accessKey = mdfeAccessKey({ uf, aamm: dhEmi.slice(2, 4) + dhEmi.slice(5, 7), cnpj, series: m.series, number: m.number, tpEmis: 1, cMDF: m.cMDF });
  const id = `MDFe${accessKey}`;
  const ide =
    `<ide><cUF>${UF_CODE[uf]}</cUF><tpAmb>${m.environment === "producao" ? "1" : "2"}</tpAmb><tpEmit>2</tpEmit>` +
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
    `<rodo>${vehicleXml(m.vehicle, "tracao", drivers)}` +
    (m.trailers ?? []).map((t) => vehicleXml(t, "reboque", "")).join("") +
    `</rodo>`;
  const infModal = `<infModal versaoModal="${MDFE_VERSION}">${rodo}</infModal>`;
  const infDoc =
    `<infDoc>` +
    m.unloading
      .map((u, i) => {
        checkPlace(u, m.ufEnd, `Município de descarregamento ${i + 1}`);
        if (!u.nfeKeys.length) throw new MdfeXmlError(`Município de descarregamento ${u.cityName}: vincule ao menos uma NF-e.`);
        return `<infMunDescarga><cMunDescarga>${u.cityCode}</cMunDescarga>${el("xMunDescarga", u.cityName, 60)}${u.nfeKeys.map((k) => `<infNFe><chNFe>${k}</chNFe></infNFe>`).join("")}</infMunDescarga>`;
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
  const tot = `<tot><qNFe>${allKeys.length}</qNFe><vCarga>${dec2(m.cargoValue)}</vCarga><cUnid>${m.weightUnit}</cUnid><qCarga>${dec4(m.weight)}</qCarga></tot>`;
  const lacres = (m.seals ?? []).map((s) => el("nLacre", s, 60)).filter(Boolean).map((s) => `<lacres>${s}</lacres>`).join("");
  const infCpl = nfeText(m.additionalInfo, 5000);
  const infAdic = infCpl ? `<infAdic><infCpl>${esc(infCpl)}</infCpl></infAdic>` : "";
  const rt = m.respTec;
  const rtPhone = onlyDigits(rt?.phone ?? "");
  const respTec =
    rt && onlyDigits(rt.cnpj).length === 14 && nfeText(rt.contact, 60).length >= 2 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(rt.email ?? "") && /^\d{7,12}$/.test(rtPhone)
      ? `<infRespTec><CNPJ>${onlyDigits(rt.cnpj)}</CNPJ>${el("xContato", rt.contact, 60)}${el("email", rt.email, 60)}<fone>${rtPhone}</fone></infRespTec>`
      : "";
  const xml = `<MDFe xmlns="${MDFE_NS}"><infMDFe Id="${id}" versao="${MDFE_VERSION}">${ide}${emit}${infModal}${infDoc}${seg}${tot}${lacres}${infAdic}${respTec}</infMDFe></MDFe>`;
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
