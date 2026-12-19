import zlib from "node:zlib";
import data from "./data/webservices.json";
import { isValidAccessKey } from "./access-key";
import type { Endpoint, SefazEnvironment } from "./endpoints";
import { cutElement, effectiveUrl, parseXml, SoapTransportError, type SoapTransport, type TlsIdentity } from "./soap";
import { esc, NFE_NS, NfeXmlError, nfeText } from "./xml-nfe";

/**
 * Ambiente Nacional da NF-e: distribuição de documentos fiscais (NFeDistribuicaoDFe, NT 2014.002) e eventos de
 * manifestação do destinatário (NFeRecepcaoEvento4 do Ambiente Nacional, cOrgao 91).
 *
 * Só protocolo: monta os pedidos, chama o serviço com o certificado A1 do interessado (TLS mútuo) e lê a resposta.
 * Quem guarda NSU, prazo de espera e documentos é `fiscal/dfe-sefaz.ts`.
 *
 * Segurança: nada daqui vai para log; o XML completo (procNFe) tem dados pessoais e só é devolvido a quem chamou.
 */

/** Endereços do Ambiente Nacional (Portal Nacional da NF-e › Serviços; os mesmos do NFePHP sped-nfe). */
export const DIST_DFE_URL: Record<SefazEnvironment, string> = {
  producao: "https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx",
  homologacao: "https://hom1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx",
};
const DIST_NS = "http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe";

/** Código do órgão do Ambiente Nacional nos eventos do destinatário. */
export const ORGAO_AN = "91";

/** cStat do serviço de distribuição. */
export const CSTAT_DIST_NONE = "137"; // nenhum documento localizado
export const CSTAT_DIST_FOUND = "138"; // documento(s) localizado(s)
export const CSTAT_DIST_MISUSE = "656"; // consumo indevido: parar por 1 hora

export const nsu15 = (v: unknown) => String(v ?? "").replace(/\D/g, "").padStart(15, "0").slice(-15);
/** Maior dos dois NSU (texto de 15 dígitos): o NSU guardado nunca anda para trás. */
export const maxNsu = (a: unknown, b: unknown) => (nsu15(a) >= nsu15(b) ? nsu15(a) : nsu15(b));

export type DistQuery = { ultNSU: string } | { chNFe: string };

/** `<distDFeInt>` 1.01: por NSU (a partir do último recebido) ou por chave de acesso. */
export function buildDistDfeXml(input: { environment: SefazEnvironment; ufCode: string; cnpj: string; query: DistQuery }): string {
  if (!/^\d{2}$/.test(input.ufCode)) throw new NfeXmlError("UF da filial não preenchida para a consulta de notas recebidas.");
  if (!/^\d{14}$/.test(input.cnpj)) throw new NfeXmlError("CNPJ da filial inválido para a consulta de notas recebidas.");
  let q: string;
  if ("chNFe" in input.query) {
    if (!isValidAccessKey(input.query.chNFe)) throw new NfeXmlError("Chave de acesso inválida para a consulta.");
    q = `<consChNFe><chNFe>${input.query.chNFe}</chNFe></consChNFe>`;
  } else q = `<distNSU><ultNSU>${nsu15(input.query.ultNSU)}</ultNSU></distNSU>`;
  return `<distDFeInt xmlns="${NFE_NS}" versao="1.01"><tpAmb>${input.environment === "producao" ? "1" : "2"}</tpAmb><cUFAutor>${input.ufCode}</cUFAutor><CNPJ>${input.cnpj}</CNPJ>${q}</distDFeInt>`;
}

export interface DistDoc {
  nsu: string;
  /** resNFe, procNFe, resEvento, procEventoNFe… (nome do schema sem versão) */
  kind: string;
  xml: string;
}

export interface DistResult {
  cStat: string;
  xMotivo: string;
  ultNSU: string;
  maxNSU: string;
  docs: DistDoc[];
}

/** Lê `<retDistDFeInt>`: cada `<docZip>` vem em Base64 + gzip. Documento ilegível é pulado (o NSU avança mesmo assim). */
export function parseDistResult(ret: string): DistResult {
  const p = parseXml(ret)?.retDistDFeInt ?? {};
  const docs: DistDoc[] = [];
  for (const m of ret.matchAll(/<(?:[\w-]+:)?docZip\s+([^>]*)>([^<]*)<\/(?:[\w-]+:)?docZip>/g)) {
    const nsu = m[1].match(/NSU="(\d+)"/)?.[1] ?? "";
    const schema = m[1].match(/schema="([^"]+)"/)?.[1] ?? "";
    let xml = "";
    try {
      xml = zlib.gunzipSync(Buffer.from(m[2].trim(), "base64")).toString("utf8");
    } catch {
      xml = "";
    }
    docs.push({ nsu: nsu15(nsu), kind: schema.replace(/_v[\d.]+\.xsd$/i, ""), xml });
  }
  return { cStat: String(p.cStat ?? ""), xMotivo: String(p.xMotivo ?? "").slice(0, 300), ultNSU: nsu15(p.ultNSU), maxNSU: nsu15(p.maxNSU), docs };
}

/** Chama o NFeDistribuicaoDFe do Ambiente Nacional. O envelope deste serviço é diferente dos demais da NF-e. */
export async function callDistDfe(transport: SoapTransport, environment: SefazEnvironment, body: string, identity: TlsIdentity, timeoutMs = 30000): Promise<DistResult> {
  const xml =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">` +
    `<soap12:Body><nfeDistDFeInteresse xmlns="${DIST_NS}"><nfeDadosMsg>${body}</nfeDadosMsg></nfeDistDFeInteresse></soap12:Body></soap12:Envelope>`;
  const res = await transport.post(effectiveUrl(DIST_DFE_URL[environment]), xml, `application/soap+xml; charset=utf-8; action="${DIST_NS}/nfeDistDFeInteresse"`, identity, timeoutMs);
  if (res.status === 403) throw new SoapTransportError("A SEFAZ recusou o certificado (HTTP 403): confira se o A1 é ICP-Brasil, está válido e pertence ao CNPJ da filial.");
  const ret = cutElement(res.text, "retDistDFeInt");
  if (!ret) {
    if (res.status >= 500) throw new SoapTransportError(`Serviço de notas recebidas da SEFAZ indisponível (HTTP ${res.status}).`);
    const fault = res.text.match(/<(?:[\w-]+:)?(?:Text|faultstring)[^>]*>([\s\S]*?)<\//)?.[1];
    throw new SoapTransportError(fault ? `A SEFAZ devolveu erro: ${fault.slice(0, 200)}` : "Resposta da SEFAZ sem retDistDFeInt.");
  }
  return parseDistResult(ret);
}

// ───────────────────────────── manifestação do destinatário

export type ManifestEventKind = "ciencia" | "confirmacao" | "desconhecimento" | "nao_realizada";

export const MANIFEST_EVENT: Record<ManifestEventKind, { type: string; desc: string }> = {
  confirmacao: { type: "210200", desc: "Confirmacao da Operacao" },
  ciencia: { type: "210210", desc: "Ciencia da Operacao" },
  desconhecimento: { type: "210220", desc: "Desconhecimento da Operacao" },
  nao_realizada: { type: "210240", desc: "Operacao nao Realizada" },
};
export const MANIFEST_KIND_BY_EVENT: Record<string, ManifestEventKind> = Object.fromEntries(Object.entries(MANIFEST_EVENT).map(([k, v]) => [v.type, k as ManifestEventKind]));

/** `<evento>` de manifestação (sem assinatura; ela entra depois de `</infEvento>`). Sequência sempre 1. */
export function buildManifestEventXml(e: { accessKey: string; environment: SefazEnvironment; cnpj: string; dhEvento: string; kind: ManifestEventKind; justification?: string | null }): { xml: string; id: string } {
  if (!isValidAccessKey(e.accessKey)) throw new NfeXmlError("Chave de acesso inválida para a manifestação.");
  if (!/^\d{14}$/.test(e.cnpj)) throw new NfeXmlError("CNPJ da filial inválido para a manifestação.");
  const ev = MANIFEST_EVENT[e.kind];
  if (!ev) throw new NfeXmlError("Tipo de manifestação inválido.");
  let det = `<descEvento>${ev.desc}</descEvento>`;
  if (e.kind === "nao_realizada") {
    const just = nfeText(e.justification, 255);
    if (just.length < 15) throw new NfeXmlError("Justificativa da operação não realizada deve ter de 15 a 255 caracteres.");
    det += `<xJust>${esc(just)}</xJust>`;
  }
  const id = `ID${ev.type}${e.accessKey}01`;
  const xml =
    `<evento xmlns="${NFE_NS}" versao="1.00"><infEvento Id="${id}">` +
    `<cOrgao>${ORGAO_AN}</cOrgao><tpAmb>${e.environment === "producao" ? "1" : "2"}</tpAmb><CNPJ>${e.cnpj}</CNPJ>` +
    `<chNFe>${e.accessKey}</chNFe><dhEvento>${e.dhEvento}</dhEvento><tpEvento>${ev.type}</tpEvento><nSeqEvento>1</nSeqEvento>` +
    `<verEvento>1.00</verEvento><detEvento versao="1.00">${det}</detEvento></infEvento></evento>`;
  return { xml, id };
}

/** Endereço do NFeRecepcaoEvento4 do Ambiente Nacional (tabela de web services, autorizador "AN"). */
export function nationalEventEndpoint(environment: SefazEnvironment): Endpoint {
  const e = (data.services as any)["55"]?.AN?.[environment]?.RecepcaoEvento;
  if (!e) throw new Error(`Serviço de eventos do Ambiente Nacional não encontrado (${environment}).`);
  return { ...e, authorizer: "AN" };
}
