import { isValidAccessKey } from "./access-key";
import { UF_CODE } from "./uf";
import { esc, NFE_NS, NfeXmlError, nfeText } from "./xml-nfe";

/**
 * XML dos eventos da NF-e (leiaute 1.00 do evento, NT 2011.004 e posteriores) e da inutilização de numeração (4.00).
 * Forma canônica (sem espaços entre elementos, sem auto-fechamento): o que é assinado é exatamente o que é enviado.
 */

export const EVENT_CANCEL = "110111";
export const EVENT_CCE = "110110";

/** Texto fixo exigido pelo leiaute da CC-e (sem acentos, idêntico ao do Manual de Orientação do Contribuinte). */
export const CCE_CONDITIONS =
  "A Carta de Correcao e disciplinada pelo paragrafo 1o-A do art. 7o do Convenio S/N, de 15 de dezembro de 1970 e pode ser utilizada para regularizacao de erro ocorrido na emissao de documento fiscal, desde que o erro nao esteja relacionado com: I - as variaveis que determinam o valor do imposto tais como: base de calculo, aliquota, diferenca de preco, quantidade, valor da operacao ou da prestacao; II - a correcao de dados cadastrais que implique mudanca do remetente ou do destinatario; III - a data de emissao ou de saida.";

export interface EventInput {
  accessKey: string;
  uf: string;
  environment: "homologacao" | "producao";
  cnpj: string;
  /** AAAA-MM-DDThh:mm:ss±hh:mm no fuso da UF */
  dhEvento: string;
  type: typeof EVENT_CANCEL | typeof EVENT_CCE;
  sequence: number;
  /** cancelamento */
  protocol?: string;
  justification?: string;
  /** carta de correção */
  correction?: string;
}

export function eventId(type: string, accessKey: string, sequence: number) {
  return `ID${type}${accessKey}${String(sequence).padStart(2, "0")}`;
}

/** Monta `<evento>` sem assinatura; a assinatura entra depois de `</infEvento>`. */
export function buildEventXml(e: EventInput): { xml: string; id: string } {
  if (!isValidAccessKey(e.accessKey)) throw new NfeXmlError("Chave de acesso inválida para o evento.");
  if (!UF_CODE[e.uf]) throw new NfeXmlError(`UF do emitente inválida: ${e.uf || "(vazia)"}.`);
  if (!Number.isInteger(e.sequence) || e.sequence < 1 || e.sequence > 20) throw new NfeXmlError("Sequência do evento deve estar entre 1 e 20.");
  let det: string;
  if (e.type === EVENT_CANCEL) {
    const just = nfeText(e.justification, 255);
    if (just.length < 15) throw new NfeXmlError("Justificativa do cancelamento deve ter de 15 a 255 caracteres.");
    if (!/^\d{15}$/.test(e.protocol ?? "")) throw new NfeXmlError("Protocolo de autorização ausente: consulte a NF-e antes de cancelar.");
    det = `<detEvento versao="1.00"><descEvento>Cancelamento</descEvento><nProt>${e.protocol}</nProt><xJust>${esc(just)}</xJust></detEvento>`;
  } else {
    const text = nfeText(e.correction, 1000);
    if (text.length < 15) throw new NfeXmlError("Texto da carta de correção deve ter de 15 a 1.000 caracteres.");
    det = `<detEvento versao="1.00"><descEvento>Carta de Correcao</descEvento><xCorrecao>${esc(text)}</xCorrecao><xCondUso>${CCE_CONDITIONS}</xCondUso></detEvento>`;
  }
  const id = eventId(e.type, e.accessKey, e.sequence);
  const xml =
    `<evento xmlns="${NFE_NS}" versao="1.00"><infEvento Id="${id}">` +
    `<cOrgao>${UF_CODE[e.uf]}</cOrgao><tpAmb>${e.environment === "producao" ? "1" : "2"}</tpAmb><CNPJ>${e.cnpj}</CNPJ>` +
    `<chNFe>${e.accessKey}</chNFe><dhEvento>${e.dhEvento}</dhEvento><tpEvento>${e.type}</tpEvento><nSeqEvento>${e.sequence}</nSeqEvento>` +
    `<verEvento>1.00</verEvento>${det}</infEvento></evento>`;
  return { xml, id };
}

/** Lote de um evento assinado para NFeRecepcaoEvento4. */
export function envEvento(signedEvento: string, idLote: string) {
  return `<envEvento xmlns="${NFE_NS}" versao="1.00"><idLote>${idLote}</idLote>${signedEvento}</envEvento>`;
}

/** procEventoNFe: evento assinado + retorno da SEFAZ (guardado como prova do evento). */
export function procEvento(signedEvento: string, retEventoXml: string) {
  const ret = retEventoXml.replace(/^<(?:[\w-]+:)?retEvento/, "<retEvento").replace(/<\/(?:[\w-]+:)?retEvento>$/, "</retEvento>");
  return `<?xml version="1.0" encoding="UTF-8"?><procEventoNFe xmlns="${NFE_NS}" versao="1.00">${signedEvento}${ret}</procEventoNFe>`;
}

export interface DisableInput {
  uf: string;
  environment: "homologacao" | "producao";
  cnpj: string;
  /** ano da inutilização com 2 dígitos */
  year: string;
  model: "55" | "65";
  series: number;
  from: number;
  to: number;
  justification: string;
}

export function disableId(d: Pick<DisableInput, "uf" | "year" | "cnpj" | "model" | "series" | "from" | "to">) {
  return `ID${UF_CODE[d.uf]}${d.year}${d.cnpj}${d.model}${String(d.series).padStart(3, "0")}${String(d.from).padStart(9, "0")}${String(d.to).padStart(9, "0")}`;
}

/** `<inutNFe>` sem assinatura; a assinatura entra depois de `</infInut>`. */
export function buildDisableXml(d: DisableInput): { xml: string; id: string } {
  if (!UF_CODE[d.uf]) throw new NfeXmlError(`UF do emitente inválida: ${d.uf || "(vazia)"}.`);
  if (!/^\d{14}$/.test(d.cnpj)) throw new NfeXmlError("CNPJ do emitente inválido para a inutilização.");
  if (!/^\d{2}$/.test(d.year)) throw new NfeXmlError("Ano da inutilização inválido.");
  if (!Number.isInteger(d.series) || d.series < 0 || d.series > 999) throw new NfeXmlError("Série inválida (0 a 999).");
  if (!Number.isInteger(d.from) || !Number.isInteger(d.to) || d.from < 1 || d.to < d.from || d.to > 999999999) throw new NfeXmlError("Faixa de numeração inválida.");
  const just = nfeText(d.justification, 255);
  if (just.length < 15) throw new NfeXmlError("Justificativa da inutilização deve ter de 15 a 255 caracteres.");
  const id = disableId(d);
  const xml =
    `<inutNFe xmlns="${NFE_NS}" versao="4.00"><infInut Id="${id}">` +
    `<tpAmb>${d.environment === "producao" ? "1" : "2"}</tpAmb><xServ>INUTILIZAR</xServ><cUF>${UF_CODE[d.uf]}</cUF><ano>${d.year}</ano>` +
    `<CNPJ>${d.cnpj}</CNPJ><mod>${d.model}</mod><serie>${d.series}</serie><nNFIni>${d.from}</nNFIni><nNFFin>${d.to}</nNFFin>` +
    `<xJust>${esc(just)}</xJust></infInut></inutNFe>`;
  return { xml, id };
}

export function procInut(signedInut: string, retInutXml: string) {
  const ret = retInutXml.replace(/^<(?:[\w-]+:)?retInutNFe/, "<retInutNFe").replace(/<\/(?:[\w-]+:)?retInutNFe>$/, "</retInutNFe>");
  return `<?xml version="1.0" encoding="UTF-8"?><ProcInutNFe xmlns="${NFE_NS}" versao="4.00">${signedInut}${ret}</ProcInutNFe>`;
}
