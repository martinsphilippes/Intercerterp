import { describe, it, expect, beforeAll, afterAll } from "vitest";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import "@/domain/jobs-registry";
import { listAll, detId } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import { readFile } from "@/lib/core/files";
import { cancelDocument, correctionLetter, disableNumbers, getFiscalConfig, queryDocument, retransmit, saveFiscalConfig, testFiscalConnection } from "@/domain/fiscal/service";
import { saveNfe, type NfeInput } from "@/domain/fiscal/nfe";
import { uploadCertificate } from "@/domain/fiscal/config";
import { fiscalSecretStatus, resolveFiscalSecret, saveFiscalSecret } from "@/domain/fiscal/sefaz/secrets";
import { isValidAccessKey } from "@/domain/fiscal/sefaz/access-key";
import { emitterPfx, makeCa, serverCert, verifySignature, type TestPki } from "./sefaz-support";

/**
 * Contrato do provedor "sefaz" contra um servidor SOAP falso com TLS mútuo (certificado do emitente exigido e
 * conferido pela AC de teste), passando pelo serviço fiscal inteiro — o mesmo caminho da tela.
 */

let store: Store;
let refs: DemoRefs;
let pki: TestPki;
let emitterCert: string;
let server: https.Server;
const PASSWORD = "senha-do-a1-teste";

type Mode = { dropAfterAuthorize?: boolean; consultNotFound?: number; rejectNext?: string; dropAfterEvent?: boolean; dropAfterInut?: boolean };
const sefaz = {
  mode: {} as Mode,
  authorized: new Map<string, { nProt: string; nfe: string }>(),
  /** eventos registrados por chave (cancelamento, CC-e), com o procEventoNFe devolvido na consulta */
  events: new Map<string, Array<{ type: string; seq: number; nProt: string; proc: string }>>(),
  inut: new Map<string, string>(),
  calls: [] as Array<{ path: string; body: string; clientCn: string | null }>,
};

const ok = (path: string) => sefaz.calls.filter((c) => c.path.endsWith(path)).length;

function envelope(op: string, inner: string) {
  return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/${op}">${inner}</nfeResultMsg></soap:Body></soap:Envelope>`;
}
function prot(chNFe: string, cStat: string, xMotivo: string, nProt?: string) {
  return `<protNFe versao="4.00"><infProt><tpAmb>2</tpAmb><verAplic>FAKE</verAplic><chNFe>${chNFe}</chNFe><dhRecbto>2026-12-11T10:00:01-03:00</dhRecbto>${nProt ? `<nProt>${nProt}</nProt>` : ""}<digVal>x</digVal><cStat>${cStat}</cStat><xMotivo>${xMotivo}</xMotivo></infProt></protNFe>`;
}

beforeAll(async () => {
  store = freshStore();
  refs = await seedBase(store);
  pki = makeCa();
  const srv = serverCert(pki);
  server = https.createServer({ key: srv.keyPem, cert: srv.certPem, ca: [pki.caPem], requestCert: true, rejectUnauthorized: true }, (req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const peer = (req.socket as any).getPeerCertificate?.();
      sefaz.calls.push({ path: req.url ?? "", body, clientCn: peer?.subject?.CN ?? null });
      const send = (op: string, inner: string) => {
        res.writeHead(200, { "Content-Type": "application/soap+xml; charset=utf-8" });
        res.end(envelope(op, inner));
      };
      const url = req.url ?? "";
      if (url.endsWith("nfestatusservico4.asmx")) return send("NFeStatusServico4", `<retConsStatServ xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>2</tpAmb><cStat>107</cStat><xMotivo>Servico em Operacao</xMotivo><cUF>35</cUF></retConsStatServ>`);
      if (url.endsWith("nfeautorizacao4.asmx")) {
        const nfe = body.match(/<NFe xmlns="http:\/\/www.portalfiscal.inf.br\/nfe">[\s\S]*<\/NFe>/)?.[0] ?? "";
        const ch = nfe.match(/Id="NFe(\d{44})"/)?.[1] ?? "";
        const ret = (inner: string) => send("NFeAutorizacao4", `<retEnviNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>2</tpAmb><cStat>104</cStat><xMotivo>Lote processado</xMotivo>${inner}</retEnviNFe>`);
        // a SEFAZ falsa confere a assinatura com uma biblioteca independente e a chave pelo DV
        if (!verifySignature(nfe, emitterCert) || !isValidAccessKey(ch)) return ret(prot(ch, "297", "Rejeicao: Assinatura difere do calculado"));
        if (sefaz.mode.rejectNext) {
          const c = sefaz.mode.rejectNext;
          sefaz.mode.rejectNext = undefined;
          return ret(prot(ch, c, "Rejeicao: Informado NCM inexistente"));
        }
        if (sefaz.authorized.has(ch)) return ret(prot(ch, "204", "Rejeicao: Duplicidade de NF-e"));
        const nProt = `1352600000${String(sefaz.authorized.size + 1).padStart(5, "0")}`;
        sefaz.authorized.set(ch, { nProt, nfe });
        if (sefaz.mode.dropAfterAuthorize) {
          sefaz.mode.dropAfterAuthorize = false;
          return req.socket.destroy();
        }
        return ret(prot(ch, "100", "Autorizado o uso da NF-e", nProt));
      }
      if (url.endsWith("nferecepcaoevento4.asmx")) {
        const evento = body.match(/<evento xmlns="http:\/\/www.portalfiscal.inf.br\/nfe" versao="1.00">[\s\S]*<\/evento>/)?.[0] ?? "";
        const ch = evento.match(/<chNFe>(\d{44})<\/chNFe>/)?.[1] ?? "";
        const type = evento.match(/<tpEvento>(\d+)<\/tpEvento>/)?.[1] ?? "";
        const seq = Number(evento.match(/<nSeqEvento>(\d+)<\/nSeqEvento>/)?.[1] ?? 0);
        const list = sefaz.events.get(ch) ?? [];
        const retEv = (cStat: string, xMotivo: string, nProt?: string) =>
          `<retEvento versao="1.00"><infEvento><tpAmb>2</tpAmb><verAplic>FAKE</verAplic><cOrgao>35</cOrgao><cStat>${cStat}</cStat><xMotivo>${xMotivo}</xMotivo><chNFe>${ch}</chNFe><tpEvento>${type}</tpEvento><nSeqEvento>${seq}</nSeqEvento><dhRegEvento>2026-12-11T10:05:00-03:00</dhRegEvento>${nProt ? `<nProt>${nProt}</nProt>` : ""}</infEvento></retEvento>`;
        const reply = (inner: string) => send("NFeRecepcaoEvento4", `<retEnvEvento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00"><idLote>1</idLote><tpAmb>2</tpAmb><verAplic>FAKE</verAplic><cOrgao>35</cOrgao><cStat>128</cStat><xMotivo>Lote de evento processado</xMotivo>${inner}</retEnvEvento>`);
        if (!verifySignature(evento, emitterCert)) return reply(retEv("297", "Rejeicao: Assinatura difere do calculado"));
        const a = sefaz.authorized.get(ch);
        if (!a) return reply(retEv("217", "Rejeicao: NF-e nao consta na base de dados da SEFAZ"));
        if (list.some((e) => e.type === type && e.seq === seq)) return reply(retEv("573", "Rejeicao: Duplicidade de evento"));
        if (type === "110111" && !evento.includes(`<nProt>${a.nProt}</nProt>`)) return reply(retEv("222", "Rejeicao: Protocolo de Autorizacao de Uso difere do cadastrado"));
        if (list.some((e) => e.type === "110111")) return reply(retEv("218", "Rejeicao: NF-e ja esta cancelada na base de dados da SEFAZ"));
        const nProt = `1352600009${String(sefaz.events.size * 10 + list.length + 1).padStart(5, "0")}`;
        const ret = retEv("135", "Evento registrado e vinculado a NF-e", nProt);
        list.push({ type, seq, nProt, proc: `<procEventoNFe versao="1.00">${evento}${ret}</procEventoNFe>` });
        sefaz.events.set(ch, list);
        if (sefaz.mode.dropAfterEvent) {
          sefaz.mode.dropAfterEvent = false;
          return req.socket.destroy();
        }
        return reply(ret);
      }
      if (url.endsWith("nfeinutilizacao4.asmx")) {
        const inut = body.match(/<inutNFe xmlns="http:\/\/www.portalfiscal.inf.br\/nfe" versao="4.00">[\s\S]*<\/inutNFe>/)?.[0] ?? "";
        const id = inut.match(/Id="(ID\d{41})"/)?.[1] ?? "";
        const reply = (cStat: string, xMotivo: string, nProt?: string) =>
          send("NFeInutilizacao4", `<retInutNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><infInut><tpAmb>2</tpAmb><verAplic>FAKE</verAplic><cStat>${cStat}</cStat><xMotivo>${xMotivo}</xMotivo><cUF>35</cUF>${nProt ? `<dhRecbto>2026-12-11T10:10:00-03:00</dhRecbto><nProt>${nProt}</nProt>` : ""}</infInut></retInutNFe>`);
        if (!id || !verifySignature(inut, emitterCert)) return reply("297", "Rejeicao: Assinatura difere do calculado");
        if (sefaz.inut.has(id)) return reply("563", "Rejeicao: Ja existe pedido de Inutilizacao com a mesma faixa de inutilizacao");
        const nProt = `1352600008${String(sefaz.inut.size + 1).padStart(5, "0")}`;
        sefaz.inut.set(id, nProt);
        if (sefaz.mode.dropAfterInut) {
          sefaz.mode.dropAfterInut = false;
          return req.socket.destroy();
        }
        return reply("102", "Inutilizacao de numero homologado", nProt);
      }
      if (url.endsWith("nfeconsultaprotocolo4.asmx")) {
        const ch = body.match(/<chNFe>(\d{44})<\/chNFe>/)?.[1] ?? "";
        const a = sefaz.authorized.get(ch);
        const evs = sefaz.events.get(ch) ?? [];
        const procs = evs.map((e) => e.proc).join("");
        const cancelled = evs.some((e) => e.type === "110111");
        const head = `<retConsSitNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>2</tpAmb><verAplic>FAKE</verAplic>`;
        if (!a || (sefaz.mode.consultNotFound ?? 0) > 0) {
          if (a) sefaz.mode.consultNotFound = (sefaz.mode.consultNotFound ?? 0) - 1;
          return send("NFeConsultaProtocolo4", `${head}<cStat>217</cStat><xMotivo>Rejeicao: NF-e nao consta na base de dados da SEFAZ</xMotivo><cUF>35</cUF><chNFe>${ch}</chNFe></retConsSitNFe>`);
        }
        const [cs, xm] = cancelled ? ["101", "Cancelamento de NF-e homologado"] : ["100", "Autorizado o uso da NF-e"];
        return send("NFeConsultaProtocolo4", `${head}<cStat>${cs}</cStat><xMotivo>${xm}</xMotivo><cUF>35</cUF><chNFe>${ch}</chNFe>${prot(ch, "100", "Autorizado o uso da NF-e", a.nProt)}${procs}</retConsSitNFe>`);
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  process.env.SEFAZ_BASE_URL = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.SEFAZ_EXTRA_CA_PEM = pki.caPem;
});

afterAll(() => {
  server.close();
  delete process.env.SEFAZ_BASE_URL;
  delete process.env.SEFAZ_EXTRA_CA_PEM;
});

const nfeInput = (branchId: string): NfeInput => {
  const c = refs.customers.mercado;
  const sku = refs.skus["caneca-u"];
  return {
    branchId,
    origin: { type: "manual" },
    nature: "Venda de mercadoria",
    purpose: "normal",
    operationType: "saida",
    presence: "1",
    recipient: { partyType: "customer", partyId: c.id, name: c.name, doc: c.doc, ie: c.ie, ieIndicator: "1", email: c.email, address: c.addresses[0] },
    items: [{ skuId: sku.id, qty: 2000, unitPrice: 5000, discount: 0 }],
    freight: 0,
    insurance: 0,
    other: 0,
    transport: { mode: "9" },
    payments: [{ kind: "pix", amount: 10000 }],
    referencedKeys: [],
    effects: { stock: false, financial: false },
  } as NfeInput;
};

async function setupSefaz(branchKey: "matriz" | "shopping", cnpj: string) {
  const ctx = await refs.ctxFor("admin", branchKey);
  const branchId = refs.branches[branchKey].id;
  const { pfx, certPem } = emitterPfx(pki, cnpj, PASSWORD);
  emitterCert = certPem;
  await uploadCertificate(ctx, branchId, { fileName: "a1.pfx", data: pfx, password: PASSWORD, passwordRef: "CERT_A1_SENHA" });
  await saveFiscalSecret(ctx, branchId, "cert_password", PASSWORD);
  await saveFiscalConfig(ctx, branchId, { provider: "sefaz", environment: "homologacao", nfeEnabled: true, nfeSeries: 1, contingency: false });
  return { ctx, branchId };
}

describe("Provedor SEFAZ direto — contrato com servidor SOAP falso (TLS mútuo)", () => {
  it("teste de conexão (NFeStatusServico4) com o certificado do emitente", async () => {
    const { ctx, branchId } = await setupSefaz("matriz", "11222333000181");
    const conn = await testFiscalConnection(ctx, branchId);
    expect(conn.ok).toBe(true);
    expect(conn.status).toBe("operational");
    expect(conn.message).toMatch(/107/);
    expect(sefaz.calls.at(-1)!.clientCn).toBe("EMPRESA TESTE LTDA:11222333000181");
  });

  it("autoriza a NF-e: XML assinado, chave válida, protocolo e nfeProc guardado; nenhum segredo ou XML nos eventos", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    const branchId = refs.branches.matriz.id;
    const doc = await saveNfe(ctx, nfeInput(branchId), { idemKey: "sefaz-1", transmit: true });
    expect(doc.provider).toBe("sefaz");
    expect(doc.status).toBe("authorized");
    expect(isValidAccessKey(doc.accessKey)).toBe(true);
    expect(doc.accessKey.slice(6, 20)).toBe("11222333000181");
    expect(doc.protocol).toMatch(/^13526/);
    const xml = (await readFile(ctx, doc.xmlFileId)).data.toString();
    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?><nfeProc xmlns="http:\/\/www.portalfiscal.inf.br\/nfe" versao="4.00"><NFe/);
    expect(xml).toContain(`<chNFe>${doc.accessKey}</chNFe>`);
    expect(verifySignature(xml.replace(/<protNFe[\s\S]*<\/protNFe>/, ""), emitterCert)).toBe(true);
    const events = await listAll(store, "fiscal_events", { filters: [["eq", "documentId", doc.id]] });
    const dump = JSON.stringify(events);
    expect(dump).not.toContain(PASSWORD);
    expect(dump).not.toContain("<NFe");
    expect(dump).not.toContain("PRIVATE KEY");
  });

  it("tempo esgotado depois de a SEFAZ autorizar: consulta pela chave, reenvia o MESMO XML e recebe duplicidade — uma nota só", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    const branchId = refs.branches.matriz.id;
    // a SEFAZ autoriza e a conexão cai; as duas primeiras consultas ainda não encontram a nota (atraso de replicação)
    sefaz.mode = { dropAfterAuthorize: true, consultNotFound: 2 };
    let doc = await saveNfe(ctx, nfeInput(branchId), { idemKey: "sefaz-2", transmit: true });
    expect(doc.status).toBe("error");
    const st = (await store.get("fiscal_sefaz_state", detId("sefazstate", doc.ref)))!;
    expect(st.status).toBe("sent");
    const key = st.accessKey;
    const before = ok("nfeautorizacao4.asmx");
    doc = await retransmit(ctx, doc.id);
    // consulta do serviço (217), consulta do provedor (217), reenvio do MESMO XML (204 duplicidade), consulta → autorizada
    expect(doc.status).toBe("authorized");
    expect(doc.accessKey).toBe(key);
    expect(ok("nfeautorizacao4.asmx") - before).toBe(1);
    expect([...sefaz.authorized.keys()].filter((k) => k === key)).toHaveLength(1);
  });

  it("rejeição da SEFAZ vira 'rejeitado' com o código; corrigido, gera XML novo e autoriza", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    const branchId = refs.branches.matriz.id;
    sefaz.mode = { rejectNext: "778" };
    let doc = await saveNfe(ctx, nfeInput(branchId), { idemKey: "sefaz-3", transmit: true });
    expect(doc.status).toBe("rejected");
    expect(doc.statusCode).toBe("778");
    expect(doc.statusMessage).toMatch(/NCM/);
    const firstKey = (await store.get("fiscal_sefaz_state", detId("sefazstate", doc.ref)))!.accessKey;
    doc = await retransmit(ctx, doc.id);
    expect(doc.status).toBe("authorized");
    expect(doc.accessKey).not.toBe(firstKey);
  });

  it("nota emitida por um provedor segue com ele depois da troca de caminho (consulta e cancelamento)", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    const branchId = refs.branches.matriz.id;
    // nota da SEFAZ; filial volta para Simulação
    const viaSefaz = (await listAll(store, "fiscal_documents", { filters: [["eq", "provider", "sefaz"], ["eq", "status", "authorized"]] }))[0];
    await saveFiscalConfig(ctx, branchId, { provider: "simulated" });
    const consultsBefore = ok("nfeconsultaprotocolo4.asmx");
    await queryDocument(ctx, viaSefaz.id);
    expect(ok("nfeconsultaprotocolo4.asmx")).toBe(consultsBefore + 0); // já autorizada: responde do estado gravado, sem tocar a SEFAZ
    const stillSefaz = await store.get("fiscal_documents", viaSefaz.id);
    expect(stillSefaz!.status).toBe("authorized");
    // cancelamento vai ao provedor da nota (SEFAZ) — nunca à Simulação da filial
    const eventsBefore = ok("nferecepcaoevento4.asmx");
    const viaSefazCancelled = await cancelDocument(ctx, viaSefaz.id, "Cancelamento de teste do caminho SEFAZ direto");
    expect(viaSefazCancelled.status).toBe("cancelled");
    expect(ok("nferecepcaoevento4.asmx")).toBe(eventsBefore + 1);
    // nota da Simulação; filial passa para SEFAZ direto: o cancelamento continua na Simulação
    let sim = await saveNfe(ctx, nfeInput(branchId), { idemKey: "sim-antes-da-troca", transmit: true });
    sim = await queryDocument(ctx, sim.id);
    expect(sim.provider).toBe("simulated");
    expect(sim.status).toBe("authorized");
    await saveFiscalConfig(ctx, branchId, { provider: "sefaz" });
    const cancelled = await cancelDocument(ctx, sim.id, "Cancelamento depois da troca para o SEFAZ direto");
    expect(cancelled.status).toBe("cancelled");
    expect((await getFiscalConfig(store, ctx.companyId, branchId))!.provider).toBe("sefaz");
  });

  it("cancelamento (110111): evento assinado, protocolo da autorização preservado; tempo esgotado → consulta, um evento só", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    const branchId = refs.branches.matriz.id;
    await saveFiscalConfig(ctx, branchId, { provider: "sefaz", environment: "homologacao" });
    const doc = await saveNfe(ctx, nfeInput(branchId), { idemKey: "sefaz-cancel-1", transmit: true });
    expect(doc.status).toBe("authorized");
    expect(doc.environment).toBe("homologacao");
    // a SEFAZ registra o cancelamento e a conexão cai antes da resposta
    sefaz.mode = { dropAfterEvent: true };
    await expect(cancelDocument(ctx, doc.id, "Pedido cancelado pelo cliente antes da entrega")).rejects.toThrow(/Cancelamento não homologado/);
    expect((await store.get("fiscal_documents", doc.id))!.status).toBe("authorized");
    const before = ok("nferecepcaoevento4.asmx");
    const cancelled = await cancelDocument(ctx, doc.id, "Pedido cancelado pelo cliente antes da entrega");
    expect(cancelled.status).toBe("cancelled");
    // a segunda tentativa consultou a SEFAZ e não enviou outro evento
    expect(ok("nferecepcaoevento4.asmx")).toBe(before);
    expect(sefaz.events.get(doc.accessKey)!.filter((e) => e.type === "110111")).toHaveLength(1);
    expect(cancelled.protocol).toBe(doc.protocol);
    const st = (await store.get("fiscal_sefaz_state", detId("sefazstate", doc.ref)))!;
    expect(st.status).toBe("cancelled");
    expect(st.data.cancel.protocol).toMatch(/^13526/);
    expect(st.data.cancel.procXml).toContain("<procEventoNFe");
    expect(verifySignature(st.data.cancel.procXml.replace(/<retEvento[\s\S]*<\/retEvento>/, ""), emitterCert)).toBe(true);
    // cancelar de novo é idempotente e não toca a SEFAZ
    const again = await cancelDocument(ctx, doc.id, "Pedido cancelado pelo cliente antes da entrega");
    expect(again.status).toBe("cancelled");
    expect(ok("nferecepcaoevento4.asmx")).toBe(before);
  });

  it("carta de correção (110110): sequência 1, 2…; tempo esgotado → consulta reconhece a registrada, sem evento duplicado", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    const branchId = refs.branches.matriz.id;
    const doc = await saveNfe(ctx, nfeInput(branchId), { idemKey: "sefaz-cce-1", transmit: true });
    expect(doc.status).toBe("authorized");
    let d = await correctionLetter(ctx, doc.id, "Corrige o endereço de entrega: Rua das Flores, 100");
    expect(d.correctionCount).toBe(1);
    d = await correctionLetter(ctx, doc.id, "Corrige o complemento: bloco B, sala 12");
    expect(d.correctionCount).toBe(2);
    sefaz.mode = { dropAfterEvent: true };
    const text3 = "Corrige o volume transportado para 3 caixas";
    await expect(correctionLetter(ctx, doc.id, text3)).rejects.toThrow(/CC-e não registrada/);
    expect((await store.get("fiscal_documents", doc.id))!.correctionCount).toBe(2);
    const before = ok("nferecepcaoevento4.asmx");
    d = await correctionLetter(ctx, doc.id, text3);
    expect(d.correctionCount).toBe(3);
    expect(ok("nferecepcaoevento4.asmx")).toBe(before);
    d = await correctionLetter(ctx, doc.id, "Corrige a observação: entrega no período da tarde");
    expect(d.correctionCount).toBe(4);
    const cces = sefaz.events.get(doc.accessKey)!.filter((e) => e.type === "110110");
    expect(cces.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(cces[0].proc).toContain("<xCondUso>A Carta de Correcao e disciplinada");
    const st = (await store.get("fiscal_sefaz_state", detId("sefazstate", doc.ref)))!;
    expect(st.data.cce.map((c: any) => c.seq)).toEqual([1, 2, 3, 4]);
    expect(st.data.ccePending).toBeNull();
    const events = await listAll(store, "fiscal_events", { filters: [["eq", "documentId", doc.id]] });
    expect(JSON.stringify(events)).not.toContain("PRIVATE KEY");
  });

  it("inutilização: pedido assinado; tempo esgotado → reenvia o MESMO pedido e a SEFAZ responde 563 — faixa inutilizada uma vez", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    const branchId = refs.branches.matriz.id;
    const d1 = await disableNumbers(ctx, { branchId, model: "nfe", series: "1", from: 900, to: 905, justification: "Numeração pulada por falha no sistema" });
    expect(d1.status).toBe("unused");
    expect(d1.protocol).toMatch(/^13526/);
    const st = (await listAll(store, "fiscal_sefaz_state", { filters: [["eq", "status", "unused"]] })).find((x) => x.ref.includes("-900-905"))!;
    expect(st.data.procXml).toContain("<ProcInutNFe");
    expect(verifySignature(st.data.procXml.replace(/<retInutNFe[\s\S]*<\/retInutNFe>/, ""), emitterCert)).toBe(true);
    sefaz.mode = { dropAfterInut: true };
    await expect(disableNumbers(ctx, { branchId, model: "nfe", series: "1", from: 910, to: 910, justification: "Numeração pulada por falha no sistema" })).rejects.toThrow(/Inutilização não homologada/);
    const d2 = await disableNumbers(ctx, { branchId, model: "nfe", series: "1", from: 910, to: 910, justification: "Numeração pulada por falha no sistema" });
    expect(d2.status).toBe("unused");
    expect(d2.statusMessage).toMatch(/563/);
    expect([...sefaz.inut.keys()].filter((k) => k.endsWith("000000910000000910"))).toHaveLength(1);
    // NFC-e ainda não pelo SEFAZ direto (fase 3): nada vai à SEFAZ
    const calls = ok("nfeinutilizacao4.asmx");
    await expect(disableNumbers(ctx, { branchId, model: "nfce", series: "1", from: 50, to: 50, justification: "Numeração pulada por falha no sistema" })).rejects.toThrow(/fase 3/);
    expect(ok("nfeinutilizacao4.asmx")).toBe(calls);
  });

  it("cópia dupla do XML: depois que o documento guardou o nfeProc em arquivos, o estado deixa de guardar a cópia", async () => {
    const { compactSefazStates } = await import("@/domain/fiscal/sefaz/provider");
    const ctx = await refs.ctxFor("admin", "matriz");
    const doc = await saveNfe(ctx, nfeInput(refs.branches.matriz.id), { idemKey: "sefaz-compact", transmit: true });
    expect(doc.xmlFileId).toBeTruthy();
    const id = detId("sefazstate", doc.ref);
    expect((await store.get("fiscal_sefaz_state", id))!.data.procXml).toContain("<nfeProc");
    expect(await compactSefazStates(store, ctx.companyId)).toBeGreaterThan(0);
    const st = (await store.get("fiscal_sefaz_state", id))!;
    expect(st.data.procXml).toBeNull();
    expect(st.data.xmlFileId).toBe(doc.xmlFileId);
    // o XML continua disponível pelo arquivo do documento e uma consulta segue respondendo do estado
    expect((await readFile(ctx, doc.xmlFileId)).data.toString()).toContain(`<chNFe>${doc.accessKey}</chNFe>`);
    expect((await queryDocument(ctx, doc.id)).status).toBe("authorized");
    expect(await compactSefazStates(store, ctx.companyId)).toBe(0);
  });

  it("DANFE do ERP em homologação leva a tarja SEM VALOR FISCAL; Focus e Simulação inalterados", async () => {
    const { printStamp } = await import("@/app/(app)/fiscal/_components/print-docs");
    expect(printStamp({ status: "authorized", provider: "sefaz", environment: "homologacao" } as any)).toMatch(/HOMOLOGAÇÃO — SEM VALOR FISCAL/);
    expect(printStamp({ status: "authorized", provider: "sefaz", environment: "producao" } as any)).toBeNull();
    expect(printStamp({ status: "authorized", provider: "focusnfe", environment: "homologacao" } as any)).toBeNull();
    expect(printStamp({ status: "cancelled", provider: "sefaz", environment: "homologacao" } as any)).toBe("DOCUMENTO CANCELADO");
    expect(printStamp({ status: "authorized", isSimulated: true } as any)).toMatch(/SIMULAÇÃO/);
  });

  it("produção bloqueada até a homologação real; sem certificado → pendente de configuração", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    const branchId = refs.branches.matriz.id;
    await saveFiscalConfig(ctx, branchId, { provider: "sefaz", environment: "producao" });
    const before = ok("nfeautorizacao4.asmx");
    const d = await saveNfe(ctx, nfeInput(branchId), { idemKey: "sefaz-prod", transmit: true });
    expect(d.status).toBe("error");
    expect(d.statusMessage).toMatch(/homologação real/);
    expect(ok("nfeautorizacao4.asmx")).toBe(before);
    await saveFiscalConfig(ctx, branchId, { environment: "homologacao" });
    // filial sem certificado próprio nem herdado
    const sh = await refs.ctxFor("admin", "shopping");
    const shopId = refs.branches.shopping.id;
    await saveFiscalConfig(sh, shopId, { provider: "sefaz", environment: "homologacao", nfeEnabled: true, certificate: null });
    const p = await saveNfe(sh, nfeInput(shopId), { idemKey: "sefaz-sem-cert", transmit: true });
    expect(p.status).toBe("pending");
    expect(p.statusMessage).toMatch(/Certificado A1 não carregado/);
  });

  it("cofre fiscal: só texto cifrado no banco, auditoria sem o valor, empresa alheia não lê", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    const branchId = refs.branches.matriz.id;
    const rows = await listAll(store, "fiscal_secrets");
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain(PASSWORD);
    expect(rows.every((r) => String(r.sealed).startsWith("v1."))).toBe(true);
    expect(await resolveFiscalSecret(store, ctx.companyId, branchId, "cert_password")).toBe(PASSWORD);
    expect(await resolveFiscalSecret(store, "empresa-alheia", branchId, "cert_password")).toBeNull();
    const st = await fiscalSecretStatus(store, ctx.companyId, branchId, "cert_password");
    expect(st).toMatchObject({ defined: true, scope: "branch", readable: true });
    const audits = await listAll(store, "audit_logs", { filters: [["eq", "action", "secret.save"]] });
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(audits)).not.toContain(PASSWORD);
  });
});
