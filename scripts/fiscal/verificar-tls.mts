/**
 * Confere, SEM certificado do cliente, se a cadeia TLS de cada servidor fiscal cadastrado é aceita pelo mesmo pacote
 * de autoridades que o ERP usa (`trustedCas()`: raízes do Node + ICP-Brasil). Serve para a fase 5 (antes da
 * homologação real) e para quando o pacote ICP-Brasil ou um servidor trocar de cadeia.
 *
 * Uso: npx tsx scripts/fiscal/verificar-tls.mts [filtro]
 *   filtro opcional: parte do endereço (ex.: "sp.gov.br", "nfse").
 *
 * Nada é enviado além do aperto de mão TLS. Respeita HTTPS_PROXY (túnel CONNECT) quando definido.
 * Saída: "aceita" (cadeia conferida), "aceita (exige certificado do cliente)" (o servidor recusou só depois de a
 * cadeia ter sido conferida), "RECUSADA" (cadeia não confere — atualizar o pacote) ou "sem resposta".
 * Atenção: algumas SEFAZ (ex.: SP produção e BA) derrubam conexões vindas de fora do Brasil; rodado de fora, "sem
 * resposta" nelas não é defeito. O ERP na Vercel roda em São Paulo (vercel.json → regions gru1).
 */
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import { trustedCas } from "../../src/domain/fiscal/sefaz/soap.ts";

const root = new URL("../../", import.meta.url);
const read = (p: string) => JSON.parse(fs.readFileSync(new URL(p, root), "utf8"));
const filter = process.argv[2] ?? "";

function hostsOf(value: unknown, out: Set<string>) {
  const text = JSON.stringify(value);
  for (const m of text.match(/https:\/\/[^/"\s]+/g) ?? []) out.add(new URL(m).hostname);
}
const hosts = new Set<string>();
const ws = read("src/domain/fiscal/sefaz/data/webservices.json");
hostsOf(ws.authorizers, hosts);
hostsOf(ws.services, hosts);
hostsOf(read("src/domain/fiscal/nfse-nacional/data/endpoints.json"), hosts);

const CHAIN_ERRORS = new Set([
  "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN", "DEPTH_ZERO_SELF_SIGNED_CERT", "CERT_HAS_EXPIRED", "CERT_UNTRUSTED",
  "ERR_TLS_CERT_ALTNAME_INVALID", "CERT_SIGNATURE_FAILURE", "CERT_NOT_YET_VALID",
]);

function tunnel(host: string): Promise<net.Socket> {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  if (!proxy) return Promise.resolve(net.connect(443, host));
  const p = new URL(proxy);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: p.hostname, port: Number(p.port || 80), method: "CONNECT", path: `${host}:443` });
    req.once("connect", (res, socket) => (res.statusCode === 200 ? resolve(socket) : reject(new Error(`proxy HTTP ${res.statusCode}`))));
    req.once("error", reject);
    req.setTimeout(15000, () => req.destroy(new Error("tempo esgotado no proxy")));
    req.end();
  });
}

async function check(host: string, ca: string[]): Promise<string> {
  let socket: net.Socket;
  try {
    socket = await tunnel(host);
  } catch (e) {
    return `sem resposta (${(e as Error).message})`;
  }
  return new Promise((resolve) => {
    const s = tls.connect({ socket, servername: host, ca, minVersion: "TLSv1.2", rejectUnauthorized: true });
    const done = (msg: string) => {
      s.destroy();
      resolve(msg);
    };
    s.setTimeout(15000, () => done("sem resposta (tempo esgotado)"));
    s.once("secureConnect", () => {
      const c = s.getPeerCertificate();
      done(`aceita — emitido por ${c.issuer?.CN ?? "?"}, válido até ${c.valid_to}`);
    });
    s.once("error", (e: NodeJS.ErrnoException) => {
      const code = String(e.code ?? "");
      if (CHAIN_ERRORS.has(code)) return done(`RECUSADA (${code})`);
      // OpenSSL só envia/recusa o certificado do cliente depois de conferir a cadeia do servidor
      if (/ALERT_HANDSHAKE_FAILURE|ALERT_CERTIFICATE_REQUIRED|ALERT_BAD_CERTIFICATE/.test(code)) return done("aceita (exige certificado do cliente)");
      done(`sem resposta (${code || e.message})`);
    });
  });
}

const ca = await trustedCas();
const list = [...hosts].filter((h) => h.includes(filter)).sort();
let refused = 0;
for (const h of list) {
  const r = await check(h, ca);
  if (r.startsWith("RECUSADA")) refused++;
  console.log(`${h.padEnd(45)} ${r}`);
}
console.log(`\n${list.length} servidores; ${refused} com cadeia recusada. Fonte dos endereços: ${ws._source} (${ws._date}).`);
process.exit(refused ? 1 : 0);
