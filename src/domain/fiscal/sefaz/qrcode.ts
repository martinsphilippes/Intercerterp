import crypto from "node:crypto";
import data from "./data/webservices.json";
import type { SefazEnvironment } from "./endpoints";
import { esc, NfeXmlError } from "./xml-nfe";

/**
 * QR Code da NFC-e e grupo `infNFeSupl`.
 *
 * Versão em uso: `nfceQr` (v3 nos dois ambientes; v2 só em produção e só com a opção da filial). A tabela de web
 * services (`data/webservices.json` → `nfce.qr`) dá os endereços por UF e ambiente:
 *  - 200 (QR v2, Manual do DANFE NFC-e/QR Code 5.x): exige CSC e ID do CSC; hash SHA-1 do texto + CSC.
 *      on-line:  chave|2|tpAmb|cIdToken|hash
 *      off-line: chave|2|tpAmb|dia|vNF|digVal(hex)|cIdToken|hash
 *  - 300 (QR v3, NT 2025.001): sem CSC.
 *      on-line:  chave|3|tpAmb
 *      off-line: chave|3|tpAmb|dia|vNF|tp_idDest|cDest|assinatura (RSA-SHA1 do texto com o certificado, Base64)
 *
 * O grupo vai DEPOIS de </infNFe> e ANTES de <Signature> — fora da parte assinada (digest só do infNFe).
 */

type QrTable = Record<string, Partial<Record<SefazEnvironment, { url: string; version: string }>>>;
type UrlTable = Record<string, Partial<Record<SefazEnvironment, string>>>;

export function nfceUrls(uf: string, env: SefazEnvironment): { qrUrl: string; version: "200" | "300"; urlChave: string } {
  const qr = (data.nfce.qr as QrTable)[uf]?.[env];
  const urlChave = (data.nfce.urlChave as UrlTable)[uf]?.[env];
  if (!qr || !urlChave) throw new NfeXmlError(`UF ${uf} sem endereço de consulta da NFC-e (QR Code) na tabela de web services.`);
  const version = qr.version === "300" ? "300" : "200";
  return { qrUrl: qr.url, version, urlChave };
}

/**
 * Versão do QR Code que o sistema USA (decisão do titular, 19/12/2026 — etapa 9, item 2.4):
 *  - versão 3 (NT 2025.001, sem CSC) é o padrão nos DOIS ambientes;
 *  - versão 2 (com CSC) fica como opção da filial (`fiscal_configs.nfceQrV2`), só em PRODUÇÃO, para o estado que
 *    recusar a versão 3. Em homologação a opção não tem efeito: o CSC guardado é um só, o de produção.
 * Os endereços continuam vindo de `nfceUrls` (a coluna `version` da tabela passa a ser só informativa).
 */
export function nfceQr(uf: string, env: SefazEnvironment, opts: { v2?: boolean | null } = {}): { qrUrl: string; version: "200" | "300"; urlChave: string } {
  const t = nfceUrls(uf, env);
  return { qrUrl: t.qrUrl, urlChave: t.urlChave, version: env === "producao" && opts.v2 === true ? "200" : "300" };
}

/** URL de consulta pela chave (DANFCE) da UF, ou null quando a UF não está na tabela. */
export function nfceConsultUrl(uf: string, env: string | null | undefined): string | null {
  const e: SefazEnvironment = env === "producao" ? "producao" : "homologacao";
  return (data.nfce.urlChave as UrlTable)[uf]?.[e] ?? null;
}

export interface QrInput {
  accessKey: string;
  environment: SefazEnvironment;
  version: "200" | "300";
  url: string;
  tpEmis: number;
  /** dhEmi do XML (AAAA-MM-DDThh:mm:ss±hh:mm) — o dia vem dele, no fuso da UF */
  dhEmi: string;
  vNF: string;
  /** DigestValue (Base64) da assinatura — QR v2 off-line */
  digestValue?: string;
  /** QR v2 */
  csc?: string | null;
  cscId?: string | null;
  /** QR v3 off-line: tipo e documento do destinatário (1 CNPJ, 2 CPF, 3 estrangeiro; vazio sem destinatário) */
  destType?: "" | "1" | "2" | "3";
  destDoc?: string;
  /** QR v3 off-line: chave privada do emitente (PEM) */
  keyPem?: string;
}

export function buildQrCode(q: QrInput): string {
  const base = q.url.includes("?p=") ? q.url : `${q.url}?p=`;
  const tpAmb = q.environment === "producao" ? "1" : "2";
  const offline = q.tpEmis === 9;
  const day = q.dhEmi.slice(8, 10);
  const vNF = Number(q.vNF).toFixed(2);
  if (q.version === "300") {
    if (!offline) return `${base}${q.accessKey}|3|${tpAmb}`;
    if (!q.keyPem) throw new NfeXmlError("QR Code v3 em contingência exige a chave do certificado.");
    const destType = q.destType ?? "";
    const destDoc = destType === "3" ? "" : (q.destDoc ?? "");
    const text = `${q.accessKey}|3|${tpAmb}|${day}|${vNF}|${destType}|${destDoc}`;
    const sig = crypto.sign("sha1", Buffer.from(text, "utf8"), q.keyPem).toString("base64");
    return `${base}${text}|${sig}`;
  }
  const csc = (q.csc ?? "").trim();
  const cscId = String(Number(String(q.cscId ?? "").trim()));
  if (!csc || !/^\d{1,6}$/.test(String(q.cscId ?? "").trim()) || cscId === "0")
    throw new NfeXmlError("CSC e ID do CSC da NFC-e não configurados: grave o CSC no cofre e o ID em Fiscal → Configurações → Conexão.");
  const text = offline
    ? `${q.accessKey}|2|${tpAmb}|${day}|${vNF}|${Buffer.from(q.digestValue ?? "", "utf8").toString("hex")}|${cscId}`
    : `${q.accessKey}|2|${tpAmb}|${cscId}`;
  const hash = crypto.createHash("sha1").update(text + csc, "utf8").digest("hex").toUpperCase();
  return `${base}${text}|${hash}`;
}

/** Insere <infNFeSupl> entre </infNFe> e <Signature> do XML já assinado. */
export function insertSupl(signedXml: string, qrCode: string, urlChave: string): string {
  const at = signedXml.indexOf("</infNFe>");
  if (at < 0 || !signedXml.includes("<Signature")) throw new NfeXmlError("XML da NFC-e sem assinatura para inserir o QR Code.");
  const end = at + "</infNFe>".length;
  return `${signedXml.slice(0, end)}<infNFeSupl><qrCode>${esc(qrCode)}</qrCode><urlChave>${esc(urlChave)}</urlChave></infNFeSupl>${signedXml.slice(end)}`;
}

export function digestValueOf(signedXml: string): string {
  return signedXml.match(/<DigestValue>([^<]+)<\/DigestValue>/)?.[1] ?? "";
}
