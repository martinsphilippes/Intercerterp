import { isValidCnpj, isValidCpf, onlyDigits } from "@/lib/core/text";
import { isValidAccessKey, mod11 } from "@/domain/fiscal/sefaz/access-key";
import { UF_CODE, nfeDateTime } from "@/domain/fiscal/sefaz/uf";
import { esc, nfeText } from "@/domain/fiscal/sefaz/xml-nfe";
import { dec2, dec4 } from "./mdfe-xml";

/**
 * XML do CT-e 4.00 (modelo 57, modal rodoviário) e do evento de cancelamento.
 *
 * Fontes oficiais (cópia em tests/fixtures/cte/xsd-4.00; resumo e regras em docs/fiscal/cte.md):
 *  - Esquemas PL_CTe_400_NT2026.005 (cte_v4.00.xsd, cteTiposBasico_v4.00.xsd, cteModalRodoviario_v4.00.xsd,
 *    evCancCTe_v4.00.xsd, DFeTiposBasicos_v1.00.xsd — grupo IBSCBS da reforma tributária);
 *  - MOC CT-e 4.00 Visão Geral (SOAP 1.2 sem cabeçalho, GZip+Base64 na recepção síncrona, evento de cancelamento
 *    em até 168 h — regra O06, vedado com MDF-e autorizado — regra Q15) e Anexo I (leiaute e regras).
 *
 * Escopo da fase 5: CT-e normal (tpCTe 0) de serviço normal (tpServ 0), emissão normal (tpEmis 1), tomador
 * remetente ou destinatário (toma3 = 0 ou 3), documentos transportados = NF-e (infNFe/chave). Ficam para depois
 * (docs/fiscal/cte.md): expedidor/recebedor, subcontratação/redespacho, CT-e complementar e de substituição,
 * carta de correção, ICMS de partilha (ICMSUFFim — tomador não contribuinte em operação interestadual).
 *
 * Forma canônica (sem espaços entre elementos, sem auto-fechamento): o que é assinado é exatamente o que é enviado.
 */

export const CTE_NS = "http://www.portalfiscal.inf.br/cte";
export const CTE_VERSION = "4.00";
export const CTE_MODEL = "57";
export const EV_CTE_CANCEL = "110111";

export class CteXmlError extends Error {}

export type CteEnvironment = "homologacao" | "producao";
/** CST do ICMS do CT-e (TImp): "SN" = Simples Nacional (ICMSSN, CST 90 com indSN 1). */
export type CteIcmsCst = "00" | "20" | "40" | "41" | "51" | "90" | "SN";
export const CTE_ICMS_CST: CteIcmsCst[] = ["00", "20", "40", "41", "51", "90", "SN"];

export interface CteAddress {
  street?: string;
  number?: string;
  complement?: string;
  district?: string;
  cityCode?: string;
  cityName?: string;
  uf: string;
  zip?: string;
}

export interface CteParty {
  /** CNPJ (14) ou CPF (11) */
  doc: string;
  /** inscrição estadual (dígitos) ou "ISENTO"; vazio = não contribuinte */
  ie?: string | null;
  name: string;
  tradeName?: string | null;
  phone?: string | null;
  email?: string | null;
  address: CteAddress;
}

export interface CteEmitter {
  cnpj: string;
  ie: string;
  name: string;
  tradeName?: string | null;
  /** CRT: 1 Simples Nacional, 2 SN com excesso de sublimite, 3 regime normal, 4 MEI */
  crt: string;
  address: CteAddress & { phone?: string };
}

export interface CtePlace {
  cityCode: string;
  cityName: string;
  uf: string;
}

export interface CteIcms {
  cst: CteIcmsCst;
  /** alíquota em pontos-base (1200 = 12%) — CST 00, 20 e 90 */
  rateBps?: number;
  /** redução da base em pontos-base — CST 20 (obrigatória) e 90 (opcional) */
  redBps?: number;
  /** base e valor em centavos (calculados pelo domínio) */
  base?: number;
  value?: number;
}

/** IBS/CBS (reforma tributária) — mesmos campos do cálculo do item da NF-e (fiscal/reform.ts). Valores em centavos. */
export interface CteIbsCbs {
  cst: string;
  cClassTrib: string;
  base: number;
  ibsUfRateBps: number;
  ibsUf: number;
  ibsMunRateBps: number;
  ibsMun: number;
  cbsRateBps: number;
  cbs: number;
  /** CST sem valores (isenção, imunidade, suspensão): só CST + cClassTrib */
  noValues?: boolean;
}

export interface CteMeasure {
  /** cUnid: 00 M3, 01 KG, 02 TON, 03 UNIDADE, 04 LITROS, 05 MMBTU */
  unit: "00" | "01" | "02" | "03" | "04" | "05";
  /** tpMed: descrição da medida (ex.: "PESO BRUTO", "VOLUMES") */
  type: string;
  /** quantidade em milésimos (QTY = 1000) */
  qty: number;
}

export interface CteRespTec {
  cnpj: string;
  contact: string;
  email: string;
  phone: string;
}

export interface CteInput {
  environment: CteEnvironment;
  emitter: CteEmitter;
  /** RNTRC da empresa (8 dígitos) ou "ISENTO" */
  rntrc: string;
  series: number;
  number: number;
  /** código numérico aleatório (8 dígitos) que compõe a chave */
  cCT: string;
  issuedAt: string | Date;
  cfop: string;
  natOp: string;
  start: CtePlace;
  end: CtePlace;
  sender: CteParty;
  recipient: CteParty;
  /** tomador do serviço: 0 remetente, 3 destinatário */
  taker: "0" | "3";
  /** valor total da prestação (vTPrest) e a receber (vRec), em centavos */
  serviceTotal: number;
  receivable: number;
  components: Array<{ name: string; value: number }>;
  icms: CteIcms;
  ibsCbs?: CteIbsCbs | null;
  cargo: { value: number; product: string; measures: CteMeasure[] };
  nfeKeys: string[];
  billing?: { number: string; installments: Array<{ number: string; dueDate: string; amount: number }> } | null;
  observations?: string | null;
  respTec?: CteRespTec | null;
  verProc?: string;
}

const CFOP_SUFFIX = new Set(["351", "352", "353", "354", "355", "356", "357", "359", "360", "932"]);

function el(tag: string, v: unknown, max: number): string {
  if (v == null || v === "") return "";
  const t = nfeText(v, max);
  return t ? `<${tag}>${esc(t)}</${tag}>` : "";
}
function req(tag: string, v: unknown, max: number, label: string, min = 1): string {
  const t = nfeText(v ?? "", max);
  if (t.length < min) throw new CteXmlError(`${label}: informe ${min > 1 ? `de ${min} a ${max} caracteres` : "o valor"}.`);
  return `<${tag}>${esc(t)}</${tag}>`;
}
const raw = (tag: string, v: string | null | undefined) => (v == null || v === "" ? "" : `<${tag}>${v}</${tag}>`);
/** Percentual em pontos-base → TDec_0302 ("12.00"). */
const pct2 = (bps: number) => (bps / 100).toFixed(2);
/** Percentual em pontos-base → TDec_0302_04RTC ("0.9000"). */
const pct4 = (bps: number) => (bps / 100).toFixed(4);
const isEmail = (s?: string | null) => Boolean(s && /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(s));

/** Chave do CT-e: cUF(2) AAMM(4) CNPJ(14) mod 57 série(3) nCT(9) tpEmis(1) cCT(8) DV(1). */
export function cteAccessKey(p: { uf: string; aamm: string; cnpj: string; series: number; number: number; tpEmis: number; cCT: string }): string {
  const base = UF_CODE[p.uf] + p.aamm + p.cnpj.padStart(14, "0") + CTE_MODEL + String(p.series).padStart(3, "0") + String(p.number).padStart(9, "0") + String(p.tpEmis) + p.cCT.padStart(8, "0");
  if (!/^\d{43}$/.test(base)) throw new CteXmlError("Chave do CT-e inválida: confira UF, CNPJ, série e número.");
  return base + mod11(base);
}

/** QR Code do DACTE (MOC Visão Geral; padrão do qrCodCTe no esquema): endereço do autorizador + chave + ambiente. */
export function cteQrCode(baseUrl: string, accessKey: string, environment: CteEnvironment): string {
  return `${baseUrl}?chCTe=${accessKey}&tpAmb=${environment === "producao" ? "1" : "2"}`;
}

/** Indicador da IE do tomador: 1 contribuinte (IE numérica), 2 isento de inscrição, 9 não contribuinte. */
export function ieIndicator(ie?: string | null): "1" | "2" | "9" {
  const v = String(ie ?? "").trim().toUpperCase();
  if (v === "ISENTO") return "2";
  const d = v.replace(/[.\-/\s]/g, "");
  return /^\d{2,14}$/.test(d) ? "1" : "9";
}

/** CFOP da prestação: 5 (mesma UF) ou 6 (interestadual) + serviço de transporte (351–360) ou 932. */
export function checkCfop(cfop: string, ufStart: string, ufEnd: string): void {
  if (!/^\d{4}$/.test(cfop)) throw new CteXmlError("CFOP deve ter 4 dígitos.");
  const first = ufStart === ufEnd ? "5" : "6";
  if (cfop[0] !== first) throw new CteXmlError(`CFOP ${cfop}: prestação ${first === "5" ? "dentro da UF começa com 5" : "entre UFs começa com 6"}.`);
  if (!CFOP_SUFFIX.has(cfop.slice(1))) throw new CteXmlError(`CFOP ${cfop}: use um CFOP de prestação de serviço de transporte (x351 a x360 ou x932).`);
}

function checkPlace(p: CtePlace, label: string): void {
  if (!UF_CODE[p.uf]) throw new CteXmlError(`${label}: UF inválida.`);
  if (!/^\d{7}$/.test(p.cityCode ?? "")) throw new CteXmlError(`${label}: código IBGE do município deve ter 7 dígitos.`);
  if (p.cityCode.slice(0, 2) !== UF_CODE[p.uf]) throw new CteXmlError(`${label}: o município ${p.cityCode} não é da UF ${p.uf}.`);
  if (nfeText(p.cityName, 60).length < 2) throw new CteXmlError(`${label}: informe o nome do município.`);
}

function addressXml(tag: string, a: CteAddress, label: string): string {
  checkPlace({ cityCode: a.cityCode ?? "", cityName: a.cityName ?? "", uf: a.uf }, `${label} — endereço`);
  const zip = onlyDigits(a.zip ?? "");
  return (
    `<${tag}>${req("xLgr", a.street, 60, `${label} — logradouro`, 2)}${req("nro", a.number || "S/N", 60, `${label} — número`)}${el("xCpl", a.complement, 60)}` +
    `${req("xBairro", a.district, 60, `${label} — bairro`, 2)}<cMun>${a.cityCode}</cMun>${req("xMun", a.cityName, 60, `${label} — município`, 2)}` +
    `${zip.length === 8 ? raw("CEP", zip) : ""}<UF>${a.uf}</UF></${tag}>`
  );
}

function docXml(doc: string, label: string): string {
  const d = onlyDigits(doc);
  if (d.length === 14 && isValidCnpj(d)) return `<CNPJ>${d}</CNPJ>`;
  if (d.length === 11 && isValidCpf(d)) return `<CPF>${d}</CPF>`;
  throw new CteXmlError(`${label}: CNPJ ou CPF inválido.`);
}

function ieXml(ie: string | null | undefined, label: string): string {
  const v = String(ie ?? "").trim().toUpperCase();
  if (!v) return "";
  if (v === "ISENTO") return "<IE>ISENTO</IE>";
  const d = onlyDigits(v);
  if (!/^\d{2,14}$/.test(d)) throw new CteXmlError(`${label}: inscrição estadual inválida (só números, ou ISENTO).`);
  return `<IE>${d}</IE>`;
}

/** MOC CT-e 4.00, Anexo I, regras G002/G005 (rejeições 646/649): em homologação, xNome de remetente e destinatário é esta literal. */
export const CTE_HOMOLOG_NAME = "CTE EMITIDO EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL";

function partyXml(kind: "rem" | "dest", p: CteParty, label: string, env: CteEnvironment): string {
  if (nfeText(p.name, 60).length < 2) throw new CteXmlError(`${label} — nome: informe ao menos 2 caracteres.`);
  const phone = onlyDigits(p.phone ?? "");
  const fone = /^\d{6,14}$/.test(phone) ? raw("fone", phone) : "";
  const email = isEmail(p.email) ? el("email", p.email, 60) : "";
  const head = `${docXml(p.doc, label)}${ieXml(p.ie, label)}${req("xNome", env === "homologacao" ? CTE_HOMOLOG_NAME : p.name, 60, `${label} — nome`, 2)}`;
  if (kind === "rem") return `<rem>${head}${p.tradeName ? el("xFant", p.tradeName, 60) : ""}${fone}${addressXml("enderReme", p.address, label)}${email}</rem>`;
  return `<dest>${head}${fone}${addressXml("enderDest", p.address, label)}${email}</dest>`;
}

function icmsXml(i: CteIcms, total: number): string {
  const base = i.base ?? 0;
  const value = i.value ?? 0;
  const rate = i.rateBps ?? 0;
  const vals = () => {
    if (!Number.isInteger(rate) || rate <= 0 || rate > 10000) throw new CteXmlError("ICMS: informe a alíquota.");
    if (base <= 0 || base > total) throw new CteXmlError("ICMS: base de cálculo inválida.");
    return `<vBC>${dec2(base)}</vBC><pICMS>${pct2(rate)}</pICMS><vICMS>${dec2(value)}</vICMS>`;
  };
  switch (i.cst) {
    case "00":
      return `<ICMS00><CST>00</CST>${vals()}</ICMS00>`;
    case "20":
      if (!i.redBps || i.redBps <= 0 || i.redBps >= 10000) throw new CteXmlError("ICMS CST 20: informe o percentual de redução da base.");
      return `<ICMS20><CST>20</CST><pRedBC>${pct2(i.redBps)}</pRedBC>${vals()}</ICMS20>`;
    case "40":
    case "41":
    case "51":
      return `<ICMS45><CST>${i.cst}</CST></ICMS45>`;
    case "90":
      return `<ICMS90><CST>90</CST>${i.redBps ? `<pRedBC>${pct2(i.redBps)}</pRedBC>` : ""}${vals()}</ICMS90>`;
    case "SN":
      return `<ICMSSN><CST>90</CST><indSN>1</indSN></ICMSSN>`;
    default:
      throw new CteXmlError("CST do ICMS não suportado.");
  }
}

function ibsCbsXml(r: CteIbsCbs): string {
  if (!/^\d{3}$/.test(r.cst)) throw new CteXmlError("IBS/CBS: CST deve ter 3 dígitos.");
  if (!/^\d{6}$/.test(r.cClassTrib) || r.cClassTrib.slice(0, 3) !== r.cst) throw new CteXmlError("IBS/CBS: cClassTrib deve ter 6 dígitos e começar pelo CST.");
  if (r.noValues) return `<IBSCBS><CST>${r.cst}</CST><cClassTrib>${r.cClassTrib}</cClassTrib></IBSCBS>`;
  return (
    `<IBSCBS><CST>${r.cst}</CST><cClassTrib>${r.cClassTrib}</cClassTrib><gIBSCBS><vBC>${dec2(r.base)}</vBC>` +
    `<gIBSUF><pIBSUF>${pct4(r.ibsUfRateBps)}</pIBSUF><vIBSUF>${dec2(r.ibsUf)}</vIBSUF></gIBSUF>` +
    `<gIBSMun><pIBSMun>${pct4(r.ibsMunRateBps)}</pIBSMun><vIBSMun>${dec2(r.ibsMun)}</vIBSMun></gIBSMun>` +
    `<vIBS>${dec2(r.ibsUf + r.ibsMun)}</vIBS><gCBS><pCBS>${pct4(r.cbsRateBps)}</pCBS><vCBS>${dec2(r.cbs)}</vCBS></gCBS></gIBSCBS></IBSCBS>`
  );
}

/** Monta o CT-e sem assinatura. Devolve também a chave e o Id de infCte. */
export function buildCteXml(c: CteInput): { xml: string; id: string; accessKey: string; dhEmi: string } {
  const e = c.emitter;
  const uf = e.address.uf;
  if (!UF_CODE[uf]) throw new CteXmlError(`UF do emitente inválida: ${uf || "(vazia)"}.`);
  const cnpj = onlyDigits(e.cnpj);
  if (cnpj.length !== 14) throw new CteXmlError("CNPJ do emitente inválido.");
  const ie = onlyDigits(e.ie);
  if (!ie) throw new CteXmlError("Inscrição estadual do emitente não informada (Fiscal → Configurações → Emitente).");
  if (!["1", "2", "3", "4"].includes(String(e.crt))) throw new CteXmlError("Regime tributário (CRT) do emitente não informado.");
  const rntrc = String(c.rntrc ?? "").trim().toUpperCase();
  if (!/^(\d{8}|ISENTO)$/.test(rntrc)) throw new CteXmlError("RNTRC da empresa: informe os 8 dígitos (ou ISENTO) em Transporte → CT-e → Configurações.");
  if (!Number.isInteger(c.series) || c.series < 0 || c.series > 999) throw new CteXmlError("Série do CT-e deve estar entre 0 e 999.");
  if (!Number.isInteger(c.number) || c.number < 1 || c.number > 999_999_999) throw new CteXmlError("Número do CT-e inválido.");
  if (!/^\d{8}$/.test(c.cCT)) throw new CteXmlError("Código numérico do CT-e inválido.");
  checkPlace(c.start, "Início da prestação");
  checkPlace(c.end, "Fim da prestação");
  checkCfop(c.cfop, c.start.uf, c.end.uf);
  if (!["0", "3"].includes(c.taker)) throw new CteXmlError("Tomador do serviço: remetente ou destinatário.");
  const taker = c.taker === "0" ? c.sender : c.recipient;
  const indIEToma = ieIndicator(taker.ie);
  if (indIEToma === "9" && c.start.uf !== c.end.uf && c.icms.cst !== "SN" && !["40", "41", "51"].includes(c.icms.cst)) {
    throw new CteXmlError("Tomador não contribuinte em prestação interestadual exige a partilha do ICMS (ICMSUFFim), que esta versão ainda não emite.");
  }
  if (!Number.isInteger(c.serviceTotal) || c.serviceTotal <= 0) throw new CteXmlError("Informe o valor total da prestação.");
  if (!Number.isInteger(c.receivable) || c.receivable < 0 || c.receivable > c.serviceTotal) throw new CteXmlError("Valor a receber deve ficar entre zero e o total da prestação.");
  if (c.components.length > 0) {
    const sum = c.components.reduce((a, b) => a + b.value, 0);
    if (sum !== c.serviceTotal) throw new CteXmlError("A soma dos componentes do frete deve ser igual ao total da prestação.");
  }
  if (!c.nfeKeys.length) throw new CteXmlError("Informe ao menos uma NF-e transportada.");
  if (c.nfeKeys.length > 2000) throw new CteXmlError("No máximo 2.000 NF-e por CT-e nesta tela.");
  if (new Set(c.nfeKeys).size !== c.nfeKeys.length) throw new CteXmlError("A mesma NF-e foi informada mais de uma vez.");
  for (const k of c.nfeKeys) if (!isValidAccessKey(k) || k.slice(20, 22) !== "55") throw new CteXmlError(`Chave de NF-e inválida: ${k}.`);
  if (!c.cargo.measures.length) throw new CteXmlError("Informe ao menos uma medida da carga (peso bruto).");
  if (e.crt === "1" || e.crt === "4" ? c.icms.cst !== "SN" : c.icms.cst === "SN") {
    throw new CteXmlError(e.crt === "1" || e.crt === "4" ? "Emitente do Simples Nacional: use o ICMS do Simples (SN)." : "O ICMS do Simples (SN) só vale para emitente do Simples Nacional.");
  }

  const dhEmi = nfeDateTime(c.issuedAt, uf);
  const accessKey = cteAccessKey({ uf, aamm: dhEmi.slice(2, 4) + dhEmi.slice(5, 7), cnpj, series: c.series, number: c.number, tpEmis: 1, cCT: c.cCT });
  const id = `CTe${accessKey}`;
  const a = e.address;
  if (!/^\d{7}$/.test(a.cityCode ?? "")) throw new CteXmlError("Município (código IBGE) do emitente não informado.");
  const ide =
    `<ide><cUF>${UF_CODE[uf]}</cUF><cCT>${c.cCT}</cCT><CFOP>${c.cfop}</CFOP>${req("natOp", c.natOp, 60, "Natureza da operação")}` +
    `<mod>${CTE_MODEL}</mod><serie>${c.series}</serie><nCT>${c.number}</nCT><dhEmi>${dhEmi}</dhEmi><tpImp>1</tpImp><tpEmis>1</tpEmis>` +
    `<cDV>${accessKey[43]}</cDV><tpAmb>${c.environment === "producao" ? "1" : "2"}</tpAmb><tpCTe>0</tpCTe><procEmi>0</procEmi>` +
    `${req("verProc", c.verProc ?? "Intercert ERP", 20, "Versão do aplicativo")}` +
    `<cMunEnv>${a.cityCode}</cMunEnv>${req("xMunEnv", a.cityName, 60, "Município do emitente", 2)}<UFEnv>${uf}</UFEnv>` +
    `<modal>01</modal><tpServ>0</tpServ>` +
    `<cMunIni>${c.start.cityCode}</cMunIni>${req("xMunIni", c.start.cityName, 60, "Município de início", 2)}<UFIni>${c.start.uf}</UFIni>` +
    `<cMunFim>${c.end.cityCode}</cMunFim>${req("xMunFim", c.end.cityName, 60, "Município de fim", 2)}<UFFim>${c.end.uf}</UFFim>` +
    `<retira>1</retira><indIEToma>${indIEToma}</indIEToma><toma3><toma>${c.taker}</toma></toma3></ide>`;
  const obs = nfeText(c.observations ?? "", 2000);
  const compl = obs ? `<compl><xObs>${esc(obs)}</xObs></compl>` : "";
  const zip = onlyDigits(a.zip ?? "");
  const phone = onlyDigits(a.phone ?? "");
  const emit =
    `<emit><CNPJ>${cnpj}</CNPJ><IE>${ie}</IE>${req("xNome", e.name, 60, "Razão social do emitente", 2)}${e.tradeName ? el("xFant", e.tradeName, 60) : ""}` +
    `<enderEmit>${req("xLgr", a.street, 60, "Logradouro do emitente", 2)}${req("nro", a.number || "S/N", 60, "Número do endereço")}${el("xCpl", a.complement, 60)}` +
    `${req("xBairro", a.district, 60, "Bairro do emitente", 2)}<cMun>${a.cityCode}</cMun>${req("xMun", a.cityName, 60, "Município do emitente", 2)}` +
    `${zip.length === 8 ? raw("CEP", zip) : ""}<UF>${uf}</UF>${/^\d{6,14}$/.test(phone) ? raw("fone", phone) : ""}</enderEmit><CRT>${e.crt}</CRT></emit>`;
  const comps = c.components
    .map((p, i) => {
      if (!Number.isInteger(p.value) || p.value < 0) throw new CteXmlError(`Componente ${i + 1}: valor inválido.`);
      return `<Comp>${req("xNome", p.name, 15, `Componente ${i + 1} — nome (até 15 caracteres)`)}<vComp>${dec2(p.value)}</vComp></Comp>`;
    })
    .join("");
  const vPrest = `<vPrest><vTPrest>${dec2(c.serviceTotal)}</vTPrest><vRec>${dec2(c.receivable)}</vRec>${comps}</vPrest>`;
  const imp = `<imp><ICMS>${icmsXml(c.icms, c.serviceTotal)}</ICMS>${c.ibsCbs ? ibsCbsXml(c.ibsCbs) : ""}</imp>`;
  const infQ = c.cargo.measures
    .map((m, i) => {
      if (!["00", "01", "02", "03", "04", "05"].includes(m.unit)) throw new CteXmlError(`Medida ${i + 1}: unidade inválida.`);
      return `<infQ><cUnid>${m.unit}</cUnid>${req("tpMed", m.type, 20, `Medida ${i + 1} — descrição`)}<qCarga>${dec4(m.qty)}</qCarga></infQ>`;
    })
    .join("");
  const infCarga = `<infCarga><vCarga>${dec2(c.cargo.value)}</vCarga>${req("proPred", c.cargo.product, 60, "Produto predominante")}${infQ}</infCarga>`;
  const infDoc = `<infDoc>${c.nfeKeys.map((k) => `<infNFe><chave>${k}</chave></infNFe>`).join("")}</infDoc>`;
  const infModal = `<infModal versaoModal="${CTE_VERSION}"><rodo><RNTRC>${rntrc}</RNTRC></rodo></infModal>`;
  let cobr = "";
  if (c.billing && c.billing.installments.length) {
    const total = c.billing.installments.reduce((s, i) => s + i.amount, 0);
    if (total !== c.receivable) throw new CteXmlError("A soma das parcelas deve ser igual ao valor a receber.");
    cobr =
      `<cobr><fat>${el("nFat", c.billing.number, 60)}<vOrig>${dec2(c.receivable)}</vOrig><vLiq>${dec2(c.receivable)}</vLiq></fat>` +
      c.billing.installments
        .map((d) => {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(d.dueDate)) throw new CteXmlError("Vencimento da parcela inválido.");
          return `<dup>${el("nDup", d.number, 60)}<dVenc>${d.dueDate}</dVenc><vDup>${dec2(d.amount)}</vDup></dup>`;
        })
        .join("") +
      `</cobr>`;
  }
  const infCTeNorm = `<infCTeNorm>${infCarga}${infDoc}${infModal}${cobr}</infCTeNorm>`;
  const rt = c.respTec;
  const rtPhone = onlyDigits(rt?.phone ?? "");
  const respTec =
    rt && onlyDigits(rt.cnpj).length === 14 && nfeText(rt.contact, 60).length >= 2 && isEmail(rt.email) && /^\d{7,12}$/.test(rtPhone)
      ? `<infRespTec><CNPJ>${onlyDigits(rt.cnpj)}</CNPJ>${el("xContato", rt.contact, 60)}${el("email", rt.email, 60)}<fone>${rtPhone}</fone></infRespTec>`
      : "";
  const xml =
    `<CTe xmlns="${CTE_NS}"><infCte Id="${id}" versao="${CTE_VERSION}">${ide}${compl}${emit}` +
    `${partyXml("rem", c.sender, "Remetente", c.environment)}${partyXml("dest", c.recipient, "Destinatário", c.environment)}${vPrest}${imp}${infCTeNorm}${respTec}</infCte></CTe>`;
  return { xml, id, accessKey, dhEmi };
}

/** Insere <infCTeSupl> (QR Code) entre </infCte> e <Signature> do XML já assinado. */
export function withCteQrCode(signedXml: string, qrCode: string): string {
  const end = signedXml.indexOf("</infCte>");
  if (end < 0) throw new CteXmlError("XML do CT-e sem infCte.");
  const at = end + "</infCte>".length;
  return `${signedXml.slice(0, at)}<infCTeSupl><qrCodCTe>${esc(qrCode)}</qrCodCTe></infCTeSupl>${signedXml.slice(at)}`;
}

// ───────────────────────────── evento de cancelamento, consulta e status

export interface CteCancelInput {
  accessKey: string;
  environment: CteEnvironment;
  at: string | Date;
  sequence: number;
  protocol: string;
  justification: string;
}

/** Id do evento: "ID" + tpEvento + chave + nSeqEvento com 3 dígitos (padrão do esquema eventoCTe). */
export const cteEventId = (type: string, accessKey: string, seq: number) => `ID${type}${accessKey}${String(seq).padStart(3, "0")}`;

/** Órgão e CNPJ vêm da própria chave (cUF e CNPJ do emitente), nunca do cadastro atual. */
export function buildCteCancelXml(ev: CteCancelInput): { xml: string; id: string } {
  if (!isValidAccessKey(ev.accessKey) || ev.accessKey.slice(20, 22) !== CTE_MODEL) throw new CteXmlError("Chave do CT-e inválida para o evento.");
  if (!Number.isInteger(ev.sequence) || ev.sequence < 1 || ev.sequence > 999) throw new CteXmlError("Sequência do evento inválida.");
  if (!/^\d{15}$/.test(ev.protocol ?? "")) throw new CteXmlError("Protocolo de autorização do CT-e ausente.");
  const just = nfeText(ev.justification, 255);
  if (just.length < 15) throw new CteXmlError("Justificativa do cancelamento deve ter de 15 a 255 caracteres.");
  const cUF = ev.accessKey.slice(0, 2);
  const uf = Object.keys(UF_CODE).find((u) => UF_CODE[u] === cUF);
  if (!uf) throw new CteXmlError("UF da chave do CT-e inválida.");
  const id = cteEventId(EV_CTE_CANCEL, ev.accessKey, ev.sequence);
  const xml =
    `<eventoCTe xmlns="${CTE_NS}" versao="${CTE_VERSION}"><infEvento Id="${id}">` +
    `<cOrgao>${cUF}</cOrgao><tpAmb>${ev.environment === "producao" ? "1" : "2"}</tpAmb><CNPJ>${ev.accessKey.slice(6, 20)}</CNPJ>` +
    `<chCTe>${ev.accessKey}</chCTe><dhEvento>${nfeDateTime(ev.at, uf)}</dhEvento><tpEvento>${EV_CTE_CANCEL}</tpEvento><nSeqEvento>${ev.sequence}</nSeqEvento>` +
    `<detEvento versaoEvento="${CTE_VERSION}"><evCancCTe><descEvento>Cancelamento</descEvento><nProt>${ev.protocol}</nProt><xJust>${esc(just)}</xJust></evCancCTe></detEvento>` +
    `</infEvento></eventoCTe>`;
  return { xml, id };
}

export function buildCteConsSitXml(accessKey: string, environment: CteEnvironment): string {
  return `<consSitCTe xmlns="${CTE_NS}" versao="${CTE_VERSION}"><tpAmb>${environment === "producao" ? "1" : "2"}</tpAmb><xServ>CONSULTAR</xServ><chCTe>${accessKey}</chCTe></consSitCTe>`;
}
export function buildCteStatusXml(environment: CteEnvironment, uf: string): string {
  return `<consStatServCTe xmlns="${CTE_NS}" versao="${CTE_VERSION}"><tpAmb>${environment === "producao" ? "1" : "2"}</tpAmb><cUF>${UF_CODE[uf]}</cUF><xServ>STATUS</xServ></consStatServCTe>`;
}
