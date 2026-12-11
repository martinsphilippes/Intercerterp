import https from "node:https";
import data from "./data/endpoints.json";
import { trustedCas } from "../sefaz/soap";

/**
 * Cliente REST da Sefin Nacional / ADN: JSON sobre HTTPS com TLS mútuo (certificado A1 ICP-Brasil do prestador).
 * O servidor é conferido pela mesma cadeia do caminho SEFAZ direto (raízes públicas + ICP-Brasil empacotada) —
 * nunca `rejectUnauthorized: false`. Endereços em `data/endpoints.json` (fonte e data no próprio arquivo).
 */

export type NfseEnvironment = "producao" | "homologacao";
export type NfseApi = "sefin" | "parametrizacao";

export const ENDPOINTS_SOURCE = data.source;

export function baseUrl(api: NfseApi, env: NfseEnvironment): string {
  return (data as any)[api][env];
}

export interface RestIdentity {
  keyPem: string;
  certPem: string;
}

export interface RestResponse {
  status: number;
  json: any;
}

export interface RestTransport {
  request(method: "GET" | "POST", url: string, body: unknown, identity: RestIdentity, timeoutMs: number): Promise<RestResponse>;
}

/** Falha de transporte. `notDelivered`: a conexão nem chegou a ser estabelecida — é certo que o pedido não chegou. */
export class RestTransportError extends Error {
  constructor(
    message: string,
    readonly timeout = false,
    readonly notDelivered = false,
  ) {
    super(message);
  }
}

/**
 * Endereço efetivo: fora de produção, `NFSE_NACIONAL_BASE_URL` troca a origem (mantém o caminho) por um servidor
 * falso nos testes — como `SEFAZ_BASE_URL`. Nunca configurável pela tela.
 */
export function effectiveUrl(url: string): string {
  const base = process.env.NODE_ENV !== "production" ? process.env.NFSE_NACIONAL_BASE_URL : undefined;
  if (!base) return url;
  const u = new URL(url);
  return base.replace(/\/$/, "") + u.pathname + u.search;
}

export const httpsRestTransport: RestTransport = {
  async request(method, url, body, identity, timeoutMs) {
    const ca = await trustedCas();
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return new Promise<RestResponse>((resolve, reject) => {
      const req = https.request(
        url,
        {
          method,
          key: identity.keyPem,
          cert: identity.certPem,
          ca,
          minVersion: "TLSv1.2",
          headers: { Accept: "application/json", ...(payload ? { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(payload) } : {}) },
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let json: any = null;
            try {
              json = text ? JSON.parse(text) : null;
            } catch {
              json = null;
            }
            resolve({ status: res.statusCode ?? 0, json });
          });
          res.on("error", (e) => reject(new RestTransportError(`Falha ao ler a resposta do Sistema Nacional NFS-e: ${e.message}`)));
        },
      );
      let connected = false;
      req.on("socket", (sock: any) => {
        if (!sock.connecting && sock.encrypted) connected = true;
        else sock.once("secureConnect", () => (connected = true));
      });
      req.on("timeout", () => req.destroy(new RestTransportError(`Tempo esgotado (${Math.round(timeoutMs / 1000)} s) aguardando o Sistema Nacional NFS-e.`, true, !connected)));
      req.on("error", (e) => reject(e instanceof RestTransportError ? e : new RestTransportError(`Falha de conexão com o Sistema Nacional NFS-e: ${e.message}`, false, !connected)));
      req.end(payload);
    });
  },
};

/** Mensagens de erro da API (NFSePostResponseErro.erros[] ou ResponseErro.erro) em texto curto, sem XML. */
export function apiMessages(json: any): Array<{ code: string; text: string }> {
  const list = [...(Array.isArray(json?.erros) ? json.erros : []), ...(json?.erro ? [json.erro] : [])];
  return list
    .map((e: any) => ({
      code: String(e?.codigo ?? e?.Codigo ?? "").slice(0, 20),
      text: [e?.descricao ?? e?.Descricao, e?.complemento ?? e?.Complemento].filter(Boolean).join(" — ").slice(0, 400),
    }))
    .filter((e: { code: string; text: string }) => e.code || e.text);
}
