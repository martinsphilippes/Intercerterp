import { gunzipSync, gzipSync } from "node:zlib";
import { onlyDigits } from "@/lib/core/text";

/**
 * DPS (Declaração de Prestação de Serviço) da NFS-e Padrão Nacional — leiaute v1.01 (DPS_v1.01.xsd, pacote 20260209)
 * e pedido de registro de evento de cancelamento (pedRegEvento_v1.01.xsd, evento e101101).
 *
 * O XML sai em forma canônica (sem prólogo, sem espaços entre elementos, atributos na ordem do esquema) para que a
 * assinatura XMLDSig do `infDPS`/`infPedReg` seja a mesma de um C14N completo — a mesma técnica da NF-e (sefaz/sign.ts).
 *
 * Regras de preenchimento seguem o Anexo I (regras de negócio DPS/NFS-e) — os códigos citados são os de rejeição:
 *  - prestador emitente (tpEmit 1): xNome e endereço do prestador NÃO são informados (E0121);
 *  - IM do prestador só quando houver cadastro complementar no CNC do município (E0116/E0120) — vem da filial;
 *  - regApTribSN só para ME/EPP do Simples (opSimpNac 3, E0162/E0166); regEspTrib 0;
 *  - pAliq conforme situação do convênio do município e retenção (E0617–E0640) e nunca para MEI (E0600);
 *  - totTrib: valores aproximados (vTotTrib) para não optante e ME/EPP; indTotTrib 0 só para MEI (E0710–E0713).
 */

export const NFSE_NS = "http://www.sped.fazenda.gov.br/nfse";
export const DPS_VERSION = "1.01";
export const APP_VERSION = "Intercert-ERP-1";

export class DpsError extends Error {}

export interface DpsParty {
  doc: string; // CNPJ (14) ou CPF (11)
  name?: string | null;
  im?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: { cityCode?: string | null; zip?: string | null; street?: string | null; number?: string | null; complement?: string | null; district?: string | null } | null;
}

export interface DpsInput {
  environment: "producao" | "homologacao";
  issuedAt: string; // AAAA-MM-DDThh:mm:ss±hh:mm
  competence: string; // AAAA-MM-DD
  series: string;
  number: number;
  /** município emissor (cLocEmi) — IBGE 7 dígitos */
  cityCode: string;
  provider: { doc: string; im?: string | null; opSimpNac: 1 | 2 | 3; regApTribSN?: 1 | 2 | 3 | null; regEspTrib?: number };
  taker?: DpsParty | null;
  service: {
    placeCityCode: string;
    nationalCode: string;
    municipalCode?: string | null;
    description: string;
    nbs?: string | null;
  };
  /** reforma tributária (§88): só a classificação — alíquota e valor são do sistema nacional; ausente = DPS como antes */
  ibsCbs?: { cst: string; cClassTrib: string; indOp: string; finalConsumer: boolean } | null;
  values: {
    /** valores em centavos */
    amount: number;
    unconditionalDiscount?: number;
    deductions?: number;
    tribISSQN: 1 | 2 | 3 | 4;
    issWithheld: boolean;
    /** alíquota em pontos-base; null = não informar pAliq */
    issRateBps: number | null;
    federal?: { inss?: number; ir?: number; csll?: number };
    /** total aproximado de tributos (centavos) ou null para indTotTrib 0 (MEI) */
    approxTaxes: { federal: number; state: number; municipal: number } | null;
  };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Texto livre: sem caracteres de controle, espaços colapsados, cortado no limite do esquema. */
export function nfseText(s: string | null | undefined, max: number): string {
  const t = String(s ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return t.slice(0, max);
}

const money = (cents: number) => {
  const v = Math.round(cents);
  if (v < 0) throw new DpsError("Valor negativo na DPS.");
  return v === 0 ? "0.00" : (v / 100).toFixed(2);
};

const el = (tag: string, value: string | null | undefined) => (value == null || value === "" ? "" : `<${tag}>${esc(value)}</${tag}>`);

/** Identificador da DPS: "DPS" + cMun(7) + tipo de inscrição (1 CPF, 2 CNPJ) + inscrição(14) + série(5) + nDPS(15). */
export function dpsId(cityCode: string, providerDoc: string, series: string, number: number): string {
  const doc = onlyDigits(providerDoc);
  const kind = doc.length === 11 ? "1" : "2";
  const id = `DPS${onlyDigits(cityCode).padStart(7, "0")}${kind}${doc.padStart(14, "0")}${onlyDigits(series).padStart(5, "0")}${String(number).padStart(15, "0")}`;
  if (!/^DPS\d{42}$/.test(id)) throw new DpsError("Identificador da DPS inválido: confira o município, o CNPJ, a série e o número.");
  return id;
}

function party(tag: "toma", p: DpsParty): string {
  const doc = onlyDigits(p.doc);
  const name = nfseText(p.name, 300);
  if (!name) throw new DpsError("Informe o nome ou razão social do tomador.");
  const a = p.address;
  const city = onlyDigits(a?.cityCode ?? "");
  const zip = onlyDigits(a?.zip ?? "");
  const street = nfseText(a?.street, 255);
  const nro = nfseText(a?.number, 60) || "S/N";
  const district = nfseText(a?.district, 60);
  // endereço só completo (cMun, CEP, logradouro e bairro): parcial seria rejeitado pelo esquema
  const end = city.length === 7 && zip.length === 8 && street && district ? `<end><endNac><cMun>${city}</cMun><CEP>${zip}</CEP></endNac>${el("xLgr", street)}${el("nro", nro)}${el("xCpl", nfseText(a?.complement, 156))}${el("xBairro", district)}</end>` : "";
  const phone = onlyDigits(p.phone ?? "");
  const email = nfseText(p.email, 80);
  return `<${tag}>${doc.length === 14 ? `<CNPJ>${doc}</CNPJ>` : `<CPF>${doc}</CPF>`}${el("IM", nfseText(p.im, 15))}${el("xNome", name)}${end}${phone.length >= 6 && phone.length <= 20 ? `<fone>${phone}</fone>` : ""}${email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? el("email", email) : ""}</${tag}>`;
}

/** Grupo IBSCBS (leiaute 1.01): destinatário = o próprio tomador (indDest 0), nota regular (finNFSe 0). */
function ibsCbsGroup(i: DpsInput): string {
  const r = i.ibsCbs;
  if (!r) return "";
  if (!/^\d{9}$/.test(onlyDigits(i.service.nbs ?? ""))) throw new DpsError("Com IBS/CBS, a NBS (9 dígitos) é obrigatória na nota de serviço.");
  if (!/^\d{3}$/.test(r.cst) || !/^\d{6}$/.test(r.cClassTrib) || !/^\d{6}$/.test(r.indOp)) throw new DpsError("IBS/CBS: informe CST (3 dígitos), cClassTrib (6) e indicador da operação (6).");
  return `<IBSCBS><finNFSe>0</finNFSe><indFinal>${r.finalConsumer ? 1 : 0}</indFinal><cIndOp>${r.indOp}</cIndOp><indDest>0</indDest><valores><trib><gIBSCBS><CST>${r.cst}</CST><cClassTrib>${r.cClassTrib}</cClassTrib></gIBSCBS></trib></valores></IBSCBS>`;
}

/** Monta a DPS (sem assinatura). Devolve o XML e o Id do infDPS. */
export function buildDpsXml(i: DpsInput): { xml: string; id: string } {
  const prov = onlyDigits(i.provider.doc);
  if (![11, 14].includes(prov.length)) throw new DpsError("CNPJ do prestador inválido.");
  const cMun = onlyDigits(i.cityCode);
  if (cMun.length !== 7) throw new DpsError("Código IBGE do município emissor (filial) não preenchido.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.competence)) throw new DpsError("Competência inválida.");
  if (i.competence > i.issuedAt.slice(0, 10)) throw new DpsError("A competência não pode ser posterior à data de emissão.");
  if (!(Number.isInteger(i.number) && i.number > 0)) throw new DpsError("Número da DPS inválido.");
  const series = onlyDigits(i.series) || "1";
  if (series.length > 5) throw new DpsError("Série da DPS com mais de 5 dígitos.");
  const nat = onlyDigits(i.service.nationalCode);
  if (!/^\d{6}$/.test(nat)) throw new DpsError("Código de tributação nacional (cTribNac) deve ter 6 dígitos: item, subitem e desdobro da lista nacional.");
  const place = onlyDigits(i.service.placeCityCode);
  if (place.length !== 7) throw new DpsError("Código IBGE do município da prestação não preenchido.");
  const desc = nfseText(i.service.description, 2000);
  if (!desc) throw new DpsError("Informe a discriminação do serviço.");
  const id = dpsId(cMun, prov, series, i.number);
  const v = i.values;
  const p = i.provider;

  const regTrib = `<regTrib><opSimpNac>${p.opSimpNac}</opSimpNac>${p.opSimpNac === 3 ? `<regApTribSN>${p.regApTribSN ?? 1}</regApTribSN>` : ""}<regEspTrib>${p.regEspTrib ?? 0}</regEspTrib></regTrib>`;
  const prest = `<prest>${prov.length === 14 ? `<CNPJ>${prov}</CNPJ>` : `<CPF>${prov}</CPF>`}${el("IM", nfseText(p.im, 15))}${regTrib}</prest>`;
  const taker = i.taker && onlyDigits(i.taker.doc).length >= 11 ? party("toma", i.taker) : "";
  const cTribMun = /^\d{3}$/.test(i.service.municipalCode ?? "") && i.service.municipalCode !== "000" ? `<cTribMun>${i.service.municipalCode}</cTribMun>` : "";
  const nbs = /^\d{9}$/.test(onlyDigits(i.service.nbs ?? "")) ? `<cNBS>${onlyDigits(i.service.nbs ?? "")}</cNBS>` : "";
  const serv = `<serv><locPrest><cLocPrestacao>${place}</cLocPrestacao></locPrest><cServ><cTribNac>${nat}</cTribNac>${cTribMun}<xDescServ>${esc(desc)}</xDescServ>${nbs}</cServ></serv>`;

  const disc = v.unconditionalDiscount ?? 0;
  const ded = v.deductions ?? 0;
  if (disc > v.amount) throw new DpsError("Desconto incondicionado maior que o valor do serviço.");
  if (v.issRateBps != null && (v.issRateBps < 0 || v.issRateBps > 500)) throw new DpsError("Alíquota do ISS acima de 5% não é aceita na NFS-e nacional.");
  const pAliq = v.issRateBps != null ? `<pAliq>${(v.issRateBps / 100).toFixed(2)}</pAliq>` : "";
  const tribMun = `<tribMun><tribISSQN>${v.tribISSQN}</tribISSQN><tpRetISSQN>${v.issWithheld ? 2 : 1}</tpRetISSQN>${pAliq}</tribMun>`;
  const f = v.federal ?? {};
  const fed = (f.inss ? `<vRetCP>${money(f.inss)}</vRetCP>` : "") + (f.ir ? `<vRetIRRF>${money(f.ir)}</vRetIRRF>` : "") + (f.csll ? `<vRetCSLL>${money(f.csll)}</vRetCSLL>` : "");
  const tot = v.approxTaxes
    ? `<totTrib><vTotTrib><vTotTribFed>${money(v.approxTaxes.federal)}</vTotTribFed><vTotTribEst>${money(v.approxTaxes.state)}</vTotTribEst><vTotTribMun>${money(v.approxTaxes.municipal)}</vTotTribMun></vTotTrib></totTrib>`
    : `<totTrib><indTotTrib>0</indTotTrib></totTrib>`;
  const valores =
    `<valores><vServPrest><vServ>${money(v.amount)}</vServ></vServPrest>` +
    (disc > 0 ? `<vDescCondIncond><vDescIncond>${money(disc)}</vDescIncond></vDescCondIncond>` : "") +
    (ded > 0 ? `<vDedRed><vDR>${money(ded)}</vDR></vDedRed>` : "") +
    `<trib>${tribMun}${fed ? `<tribFed>${fed}</tribFed>` : ""}${tot}</trib></valores>`;

  const inf =
    `<infDPS Id="${id}"><tpAmb>${i.environment === "producao" ? 1 : 2}</tpAmb><dhEmi>${i.issuedAt}</dhEmi><verAplic>${APP_VERSION}</verAplic>` +
    `<serie>${series}</serie><nDPS>${i.number}</nDPS><dCompet>${i.competence}</dCompet><tpEmit>1</tpEmit><cLocEmi>${cMun}</cLocEmi>` +
    `${prest}${taker}${serv}${valores}${ibsCbsGroup(i)}</infDPS>`;
  return { xml: `<DPS xmlns="${NFSE_NS}" versao="${DPS_VERSION}">${inf}</DPS>`, id };
}

export const EVENT_CANCEL_NFSE = "101101";

/** Código de justificativa do cancelamento (TSCodJustCanc): 1 erro na emissão, 2 serviço não prestado, 9 outros. */
export function cancelReasonCode(text: string): "1" | "2" | "9" {
  const t = text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (/servico nao (foi )?prestado|nao prestado/.test(t)) return "2";
  if (/\berro\b|emitid[ao] (errad|incorret)|equivoc/.test(t)) return "1";
  return "9";
}

/** Pedido de registro do evento de cancelamento (sem assinatura). Id = "PRE" + chave(50) + tipo(6). */
export function buildCancelXml(input: { environment: "producao" | "homologacao"; accessKey: string; authorDoc: string; at: string; justification: string }): { xml: string; id: string } {
  if (!/^\d{50}$/.test(input.accessKey)) throw new DpsError("Chave de acesso da NFS-e inválida.");
  const reason = nfseText(input.justification, 255);
  if (reason.length < 15) throw new DpsError("A justificativa do cancelamento deve ter ao menos 15 caracteres.");
  const doc = onlyDigits(input.authorDoc);
  const id = `PRE${input.accessKey}${EVENT_CANCEL_NFSE}`;
  const inf =
    `<infPedReg Id="${id}"><tpAmb>${input.environment === "producao" ? 1 : 2}</tpAmb><verAplic>${APP_VERSION}</verAplic><dhEvento>${input.at}</dhEvento>` +
    `${doc.length === 14 ? `<CNPJAutor>${doc}</CNPJAutor>` : `<CPFAutor>${doc}</CPFAutor>`}<chNFSe>${input.accessKey}</chNFSe>` +
    `<e101101><xDesc>Cancelamento de NFS-e</xDesc><cMotivo>${cancelReasonCode(reason)}</cMotivo><xMotivo>${esc(reason)}</xMotivo></e101101></infPedReg>`;
  return { xml: `<pedRegEvento xmlns="${NFSE_NS}" versao="${DPS_VERSION}">${inf}</pedRegEvento>`, id };
}

/** Compactação exigida pela API: GZip → Base64 (campos *XmlGZipB64). */
export function gzipB64(xml: string): string {
  return gzipSync(Buffer.from(xml, "utf8")).toString("base64");
}

export function gunzipB64(b64: string): string {
  return gunzipSync(Buffer.from(b64, "base64")).toString("utf8");
}

/** Dados da NFS-e gerada (infNFSe) que o ERP guarda: número, situação e data de processamento. */
export function nfseSummary(xml: string): { number: number | null; cStat: string | null; dhProc: string | null; accessKey: string | null } {
  const pick = (tag: string) => xml.match(new RegExp(`<(?:[\\w-]+:)?${tag}>([^<]*)</(?:[\\w-]+:)?${tag}>`))?.[1] ?? null;
  const n = pick("nNFSe");
  return { number: n ? Number(n) : null, cStat: pick("cStat"), dhProc: pick("dhProc"), accessKey: xml.match(/Id="NFS(\d{50})"/)?.[1] ?? null };
}
