import https from "node:https";
import tls from "node:tls";
import { XMLParser } from "fast-xml-parser";
import type { Endpoint } from "./endpoints";

/**
 * SOAP 1.2 dos web services da NF-e 4.00 com TLS mútuo (certificado A1 do emitente).
 * O servidor é verificado pela cadeia ICP-Brasil empacotada (data/icp-brasil.ts) somada às raízes públicas do Node —
 * nunca `rejectUnauthorized: false`.
 */

export const WSDL_NS = "http://www.portalfiscal.inf.br/nfe/wsdl/";

export interface TlsIdentity {
  keyPem: string;
  certPem: string;
}

export interface SoapResponse {
  status: number;
  text: string;
}

export interface SoapTransport {
  post(url: string, body: string, contentType: string, identity: TlsIdentity, timeoutMs: number): Promise<SoapResponse>;
}

export class SoapTransportError extends Error {
  constructor(
    message: string,
    readonly timeout = false,
    /** a conexão TLS nem chegou a ser estabelecida: é certo que a SEFAZ não recebeu o pedido */
    readonly notDelivered = false,
  ) {
    super(message);
  }
}

export function soapEnvelope(ep: Endpoint, body: string): { xml: string; contentType: string } {
  const xml =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">` +
    `<soap12:Body><nfeDadosMsg xmlns="${WSDL_NS}${ep.operation}">${body}</nfeDadosMsg></soap12:Body></soap12:Envelope>`;
  return { xml, contentType: `application/soap+xml; charset=utf-8; action="${WSDL_NS}${ep.operation}/${ep.method}"` };
}

/** Conteúdo de <nfeResultMsg> (texto original, para extrair o protocolo sem reserializar). */
export function soapResult(text: string): string {
  const m = text.match(/<(?:[\w-]+:)?nfeResultMsg[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?nfeResultMsg>/);
  if (!m) {
    const fault = text.match(/<(?:[\w-]+:)?(?:Text|faultstring)[^>]*>([\s\S]*?)<\//)?.[1];
    throw new SoapTransportError(fault ? `SEFAZ devolveu erro SOAP: ${fault.slice(0, 300)}` : "Resposta da SEFAZ sem nfeResultMsg.");
  }
  return m[1];
}

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@", removeNSPrefix: true, parseTagValue: false, trimValues: true });

export function parseXml(xml: string): any {
  return parser.parse(xml);
}

/** Recorta um elemento do XML original (primeira ocorrência), preservando bytes e assinatura. */
export function cutElement(xml: string, tag: string): string | null {
  const m = xml.match(new RegExp(`<(?:[\\w-]+:)?${tag}[\\s>][\\s\\S]*?<\\/(?:[\\w-]+:)?${tag}>`));
  return m ? m[0] : null;
}

let caBundle: string[] | null = null;
export async function trustedCas(): Promise<string[]> {
  if (!caBundle) {
    const { ICP_BRASIL_PEM } = await import("./data/icp-brasil");
    const icp = ICP_BRASIL_PEM.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
    caBundle = [...tls.rootCertificates, ...icp];
  }
  const extra = process.env.NODE_ENV !== "production" ? process.env.SEFAZ_EXTRA_CA_PEM : undefined;
  return extra ? [...caBundle, extra] : caBundle;
}

/** Transporte real: https com certificado do cliente, TLS 1.2+, tempo limite. */
export const httpsTransport: SoapTransport = {
  async post(url, body, contentType, identity, timeoutMs) {
    const ca = await trustedCas();
    return new Promise<SoapResponse>((resolve, reject) => {
      const req = https.request(
        url,
        {
          method: "POST",
          key: identity.keyPem,
          cert: identity.certPem,
          ca,
          minVersion: "TLSv1.2",
          headers: { "Content-Type": contentType, "Content-Length": Buffer.byteLength(body) },
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
          res.on("error", (e) => reject(new SoapTransportError(`Falha ao ler a resposta da SEFAZ: ${e.message}`)));
        },
      );
      // conexão estabelecida = o pedido pode ter chegado; antes disso, é certo que não chegou (contingência segura)
      let connected = false;
      req.on("socket", (sock: any) => {
        if (!sock.connecting && sock.encrypted) connected = true;
        else sock.once("secureConnect", () => (connected = true));
      });
      req.on("timeout", () => req.destroy(new SoapTransportError(`Tempo esgotado (${Math.round(timeoutMs / 1000)} s) aguardando a SEFAZ.`, true, !connected)));
      req.on("error", (e) => reject(e instanceof SoapTransportError ? e : new SoapTransportError(`Falha de conexão com a SEFAZ: ${e.message}`, false, !connected)));
      req.end(body);
    });
  },
};

/**
 * Endereço efetivo: em testes (fora de produção) `SEFAZ_BASE_URL` troca origem do serviço por um servidor falso,
 * como `FOCUSNFE_BASE_URL` faz para a Focus. Nunca configurável pela tela.
 */
export function effectiveUrl(url: string): string {
  const base = process.env.NODE_ENV !== "production" ? process.env.SEFAZ_BASE_URL : undefined;
  if (!base) return url;
  const u = new URL(url);
  return base.replace(/\/$/, "") + u.pathname;
}

export async function callService(transport: SoapTransport, ep: Endpoint, body: string, identity: TlsIdentity, timeoutMs = 30000): Promise<{ inner: string; parsed: any }> {
  const env = soapEnvelope(ep, body);
  const res = await transport.post(effectiveUrl(ep.url), env.xml, env.contentType, identity, timeoutMs);
  if (res.status === 403) throw new SoapTransportError("A SEFAZ recusou o certificado do emitente (HTTP 403): confira se o A1 é ICP-Brasil, está válido e pertence ao CNPJ da filial.");
  if (res.status >= 500 && !/nfeResultMsg/.test(res.text)) throw new SoapTransportError(`SEFAZ indisponível (HTTP ${res.status}).`);
  const inner = soapResult(res.text);
  return { inner, parsed: parseXml(inner) };
}
