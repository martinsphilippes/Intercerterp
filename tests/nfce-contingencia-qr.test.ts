import { describe, it, expect, beforeAll, afterAll } from "vitest";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import "@/domain/jobs-registry";
import { detId } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import { issueHeldOffline, queryDocument, retransmit, saveFiscalConfig } from "@/domain/fiscal/service";
import { heldWithoutNote, offlineIssued } from "@/domain/fiscal/nfce-rules";
import { uploadCertificate } from "@/domain/fiscal/config";
import { saveFiscalSecret } from "@/domain/fiscal/sefaz/secrets";
import { openSession } from "@/domain/cash";
import { finalizeSale } from "@/domain/sales";
import { runDueJobs } from "@/lib/core/jobs";
import { emitterPfx, makeCa, serverCert } from "./sefaz-support";

/** Contingência com QR Code pedida na tela (SEFAZ direto), contra um servidor falso que só autoriza ou recusa por atraso. */

let store: Store;
let refs: DemoRefs;
let server: https.Server;
let rejectDelay = false;
const sent: string[] = [];
const env: Record<string, string | undefined> = {};
const PASSWORD = "senha-do-a1-teste";

beforeAll(async () => {
  store = freshStore();
  refs = await seedBase(store);
  const pki = makeCa();
  const srv = serverCert(pki);
  server = https.createServer({ key: srv.keyPem, cert: srv.certPem }, (req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const ch = body.match(/Id="NFe(\d{44})"/)?.[1];
      const reply = (op: string, inner: string) => {
        res.writeHead(200, { "Content-Type": "application/soap+xml; charset=utf-8" });
        res.end(`<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/${op}">${inner}</nfeResultMsg></soap:Body></soap:Envelope>`);
      };
      if (!ch) return reply("NFeConsultaProtocolo4", `<retConsSitNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>2</tpAmb><cStat>217</cStat><xMotivo>NF-e nao consta na base de dados da SEFAZ</xMotivo></retConsSitNFe>`);
      sent.push(body);
      const late = rejectDelay;
      rejectDelay = false;
      const prot = late ? "<cStat>704</cStat><xMotivo>Rejeicao: NFC-e com Data-Hora de emissao atrasada</xMotivo>" : `<nProt>1352600000${String(sent.length).padStart(5, "0")}</nProt><digVal>x</digVal><cStat>100</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo>`;
      reply("NFeAutorizacao4", `<retEnviNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>2</tpAmb><cStat>104</cStat><xMotivo>Lote processado</xMotivo><protNFe versao="4.00"><infProt><tpAmb>2</tpAmb><verAplic>F</verAplic><chNFe>${ch}</chNFe><dhRecbto>2026-12-11T10:00:01-03:00</dhRecbto>${prot}</infProt></protNFe></retEnviNFe>`);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  for (const k of ["SEFAZ_BASE_URL", "SEFAZ_EXTRA_CA_PEM"]) env[k] = process.env[k];
  process.env.SEFAZ_BASE_URL = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.SEFAZ_EXTRA_CA_PEM = pki.caPem;
  const ctx = await refs.ctxFor("admin", "matriz");
  const id = refs.branches.matriz.id;
  const branch = (await store.get("branches", id))!;
  const company = (await store.get("companies", refs.company.id))!;
  await uploadCertificate(ctx, id, { fileName: "a1.pfx", data: emitterPfx(pki, String(branch.cnpj ?? company.cnpj).replace(/\D/g, ""), PASSWORD).pfx, password: PASSWORD, passwordRef: "CERT_A1_SENHA" });
  await saveFiscalSecret(ctx, id, "cert_password", PASSWORD);
  await saveFiscalConfig(ctx, id, { provider: "sefaz", environment: "homologacao", nfceEnabled: true, contingency: false });
  await openSession(ctx, { terminalId: refs.terminals.cx1.id, openingFund: 10000 });
});
afterAll(() => {
  server.close();
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

async function sell(key: string) {
  const ctx = await refs.ctxFor("admin", "matriz");
  const s = await finalizeSale(ctx, { idemKey: key, terminalId: refs.terminals.cx1.id, items: [{ skuId: refs.skus["bone-u"].id, qty: 1000 }], payments: [{ methodId: refs.methods.dinheiro.id, amount: 4490, received: 4490 }] });
  await runDueJobs(store, { limit: 50 });
  return (await store.get("fiscal_documents", (await store.get("sales", s.id))!.fiscalDocumentId))!;
}
const config = async (d: Record<string, any>) => saveFiscalConfig(await refs.ctxFor("admin", "matriz"), refs.branches.matriz.id, d);
const xmlOf = async (ref: string) => (await store.get("fiscal_sefaz_state", detId("sefazstate", ref)))!.data.signedXml as string;

describe("contingência com QR Code no SEFAZ direto", () => {
  it("ativa com QR Code: a venda sai com nota válida, sem tentar a SEFAZ antes; depois a mesma chave é autorizada", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    await config({ contingency: true, contingencyQr: true, contingencyReason: "SEFAZ muito lenta" });
    const n = sent.length;
    const doc = await sell("qr-1");
    expect(sent.length).toBe(n);
    expect(heldWithoutNote(doc)).toBe(false);
    expect(offlineIssued(doc)).toBe(true);
    expect(doc.accessKey[34]).toBe("9");
    expect(await xmlOf(doc.ref)).toMatch(/<xJust>Problema tecnico na emissao da NFC-e: SEFAZ muito lenta/);
    const { printStamp } = await import("@/app/(app)/fiscal/_components/print-docs");
    expect(printStamp({ ...doc, environment: "producao" })).toBeNull();
    const after = await queryDocument(ctx, doc.id);
    expect(after.status).toBe("authorized");
    expect(after.accessKey).toBe(doc.accessKey);
    await config({ contingency: false });
  });

  it("nota que estava só na fila: emitida com QR Code e com a hora de agora; não emite duas vezes", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    await config({ contingency: true, contingencyQr: false, contingencyReason: "SEFAZ indisponível" });
    let doc = await sell("qr-2");
    expect(heldWithoutNote(doc)).toBe(true);
    await store.update("fiscal_documents", doc.id, { issuedAt: new Date(Date.now() - 3 * 3600000).toISOString() });
    doc = await issueHeldOffline(ctx, doc.id);
    expect(offlineIssued(doc)).toBe(true);
    expect(Date.now() - new Date(doc.issuedAt).getTime()).toBeLessThan(60000);
    const dh = (await xmlOf(doc.ref)).match(/<dhEmi>([^<]+)/)![1];
    expect(Math.abs(Date.now() - new Date(dh).getTime())).toBeLessThan(60000);
    await expect(issueHeldOffline(ctx, doc.id)).rejects.toThrow(/ainda não enviada/);
    expect((await queryDocument(ctx, doc.id)).status).toBe("authorized");
  });

  it("trocar a fila manual pelo QR Code emite as notas que estavam guardadas", async () => {
    const doc = await sell("qr-3");
    expect(heldWithoutNote(doc)).toBe(true);
    await config({ contingency: true, contingencyQr: true });
    await runDueJobs(store, { limit: 50 });
    expect((await store.get("fiscal_documents", doc.id))!.accessKey[34]).toBe("9");
    await config({ contingency: false });
  });

  it("nota recusada por atraso (704): o reenvio leva a hora nova e é autorizado", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    rejectDelay = true;
    let doc = await sell("qr-4");
    expect(doc.status).toBe("rejected");
    expect(doc.statusCode).toBe("704");
    await store.update("fiscal_documents", doc.id, { issuedAt: new Date(Date.now() - 3600000).toISOString() });
    doc = await retransmit(ctx, doc.id);
    expect(doc.status).toBe("authorized");
    expect(Date.now() - new Date(doc.issuedAt).getTime()).toBeLessThan(60000);
  });
});
