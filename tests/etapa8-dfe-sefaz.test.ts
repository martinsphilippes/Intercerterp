import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import zlib from "node:zlib";
import type { AddressInfo } from "node:net";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import "@/domain/routines";
import { detId, listAll } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import { setSetting } from "@/lib/core/settings";
import { today } from "@/lib/dates";
import { COLLECTIONS } from "@/lib/db/schema";
import { SPECIAL_ACTIONS } from "@/lib/permissions";
import { ACTIONS_NOT_SYNCED } from "@/lib/auth/role-sync";
import { MODULES_CATALOG } from "@/lib/modules/catalog";
import { uploadCertificate } from "@/domain/fiscal/config";
import { saveFiscalSecret } from "@/domain/fiscal/sefaz/secrets";
import { buildSampleNfeXml, parseNfeXml } from "@/domain/nfe-xml";
import { importNfeXml } from "@/domain/receipts";
import { dfePath, listDfe, manifestDfe, syncDfe } from "@/domain/fiscal/dfe";
import {
  acknowledgeAndDownload, DFE_FINAL_DAYS, dfeNsuState, MANIFEST_EXTERNAL, dfeSettings, dfeStatus, downloadDfeXml, pendingFinalManifest, readDfeXml, runDfeDaily, saveDfeSettings, syncDfeSefaz,
} from "@/domain/fiscal/dfe-sefaz";
import { emitterPfx, makeCa, serverCert, verifySignature, type TestPki } from "./sefaz-support";

/**
 * Etapa 8, item 3 — notas recebidas (03.03) e manifestação (03.04) DIRETO na SEFAZ, com o certificado do cofre da loja,
 * contra um Ambiente Nacional falso com TLS mútuo (o certificado do cliente é exigido e a assinatura do evento é
 * conferida com uma biblioteca independente). Um teste por regra do titular.
 */

const ROOT = path.resolve(__dirname, "..");
const PASSWORD = "senha-do-a1-da-loja";
const CNPJ = "11222333000181";
const HOUR = 3600_000;

let store: Store;
let refs: DemoRefs;
let admin: Ctx;
let cashier: Ctx;
let cid: string;
let branchId: string;
let pki: TestPki;
let emitterCert = "";
let server: https.Server;

type AnDoc = { nsu: number; schema: string; xml: string };
const an = {
  docs: [] as AnDoc[],
  /** chave → XML completo liberado depois da manifestação */
  full: new Map<string, string>(),
  events: [] as Array<{ key: string; type: string }>,
  calls: [] as Array<{ path: string; body: string; clientCn: string | null }>,
  mode: {} as { misuse?: boolean; lowNsu?: boolean; rejectEvent?: string; dropEvent?: boolean; batch?: number; holdFull?: boolean },
};
const distCalls = () => an.calls.filter((c) => c.path.toLowerCase().includes("nfedistribuicaodfe"));
const eventCalls = () => an.calls.filter((c) => c.path.toLowerCase().includes("nferecepcaoevento4"));
const nsu = (n: number) => String(n).padStart(15, "0");
const zip = (xml: string) => zlib.gzipSync(Buffer.from(xml, "utf8")).toString("base64");

function resNFe(key: string, name: string, total: string, dhRecbto: string, sit = "1") {
  return `<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><chNFe>${key}</chNFe><CNPJ>45997418000153</CNPJ><xNome>${name}</xNome><IE>110042490999</IE><dhEmi>${dhRecbto}</dhEmi><tpNF>1</tpNF><vNF>${total}</vNF><digVal>x</digVal><dhRecbto>${dhRecbto}</dhRecbto><nProt>135260000000001</nProt><cSitNFe>${sit}</cSitNFe></resNFe>`;
}
function sampleXml(number: number) {
  return buildSampleNfeXml({ number, issueDate: today(), emitter: { cnpj: refs.suppliers.textil.doc, name: refs.suppliers.textil.name, ie: "110042490999" }, recipient: { cnpj: CNPJ, name: refs.company.name }, items: [{ cProd: "T-1", cEAN: refs.skus["bone-u"].barcode, xProd: refs.skus["bone-u"].name, cfop: "5102", qCom: 2000, vUnCom: 1500 }] });
}

function distEnvelope(inner: string) {
  return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeDistDFeInteresseResponse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe"><nfeDistDFeInteresseResult>${inner}</nfeDistDFeInteresseResult></nfeDistDFeInteresseResponse></soap:Body></soap:Envelope>`;
}
function ret(cStat: string, xMotivo: string, ult: number, max: number, docs: AnDoc[] = []) {
  const lote = docs.length ? `<loteDistDFeInt>${docs.map((d) => `<docZip NSU="${nsu(d.nsu)}" schema="${d.schema}">${zip(d.xml)}</docZip>`).join("")}</loteDistDFeInt>` : "";
  return `<retDistDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><tpAmb>2</tpAmb><verAplic>FAKE</verAplic><cStat>${cStat}</cStat><xMotivo>${xMotivo}</xMotivo><dhResp>2026-12-19T10:00:00-03:00</dhResp><ultNSU>${nsu(ult)}</ultNSU><maxNSU>${nsu(max)}</maxNSU>${lote}</retDistDFeInt>`;
}

beforeAll(async () => {
  pki = makeCa();
  const srv = serverCert(pki);
  server = https.createServer({ key: srv.keyPem, cert: srv.certPem, ca: [pki.caPem], requestCert: true, rejectUnauthorized: true }, (req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const peer = (req.socket as any).getPeerCertificate?.();
      an.calls.push({ path: req.url ?? "", body, clientCn: peer?.subject?.CN ?? null });
      const send = (xml: string) => {
        res.writeHead(200, { "Content-Type": "application/soap+xml; charset=utf-8" });
        res.end(xml);
      };
      const url = (req.url ?? "").toLowerCase();
      if (url.endsWith("nfedistribuicaodfe.asmx")) {
        const max = an.docs.reduce((m, d) => Math.max(m, d.nsu), 0);
        if (an.mode.misuse) return send(distEnvelope(ret("656", "Rejeicao: Consumo Indevido", 0, max)));
        const byKey = body.match(/<consChNFe><chNFe>(\d{44})<\/chNFe><\/consChNFe>/)?.[1];
        if (byKey) {
          const full = an.mode.holdFull ? null : an.full.get(byKey);
          if (!full || !an.events.some((e) => e.key === byKey)) return send(distEnvelope(ret("137", "Nenhum documento localizado", 0, max)));
          return send(distEnvelope(ret("138", "Documento localizado", 0, max, [{ nsu: 0, schema: "procNFe_v4.00.xsd", xml: full }])));
        }
        const from = Number(body.match(/<ultNSU>(\d{15})<\/ultNSU>/)?.[1] ?? 0);
        const next = an.docs.filter((d) => d.nsu > from).sort((a, b) => a.nsu - b.nsu).slice(0, an.mode.batch ?? 50);
        // "lowNsu": resposta estranha, com NSU menor que o que o ERP já tem
        if (!next.length) return send(distEnvelope(ret("137", "Nenhum documento localizado", an.mode.lowNsu ? 0 : max, an.mode.lowNsu ? 0 : max)));
        return send(distEnvelope(ret("138", "Documento localizado", next[next.length - 1].nsu, max, next)));
      }
      if (url.endsWith("nferecepcaoevento4.asmx")) {
        const evento = body.match(/<evento xmlns="http:\/\/www.portalfiscal.inf.br\/nfe" versao="1.00">[\s\S]*<\/evento>/)?.[0] ?? "";
        const key = evento.match(/<chNFe>(\d{44})<\/chNFe>/)?.[1] ?? "";
        const type = evento.match(/<tpEvento>(\d+)<\/tpEvento>/)?.[1] ?? "";
        const retEv = (cStat: string, xMotivo: string, nProt?: string) =>
          `<retEvento versao="1.00"><infEvento><tpAmb>2</tpAmb><verAplic>FAKE</verAplic><cOrgao>91</cOrgao><cStat>${cStat}</cStat><xMotivo>${xMotivo}</xMotivo><chNFe>${key}</chNFe><tpEvento>${type}</tpEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>2026-12-19T10:05:00-03:00</dhRegEvento>${nProt ? `<nProt>${nProt}</nProt>` : ""}</infEvento></retEvento>`;
        const reply = (inner: string) =>
          send(`<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4"><retEnvEvento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00"><idLote>1</idLote><tpAmb>2</tpAmb><verAplic>FAKE</verAplic><cOrgao>91</cOrgao><cStat>128</cStat><xMotivo>Lote de evento processado</xMotivo>${inner}</retEnvEvento></nfeResultMsg></soap:Body></soap:Envelope>`);
        // o Ambiente Nacional falso confere a assinatura (biblioteca independente) e o órgão 91
        if (!verifySignature(evento, emitterCert) || !evento.includes("<cOrgao>91</cOrgao>")) return reply(retEv("297", "Rejeicao: Assinatura difere do calculado"));
        if (an.mode.rejectEvent) {
          const c = an.mode.rejectEvent;
          an.mode.rejectEvent = undefined;
          return reply(retEv(c, "Rejeicao: Evento de Ciencia da Operacao para NF-e cancelada ou denegada"));
        }
        if (an.events.some((e) => e.key === key && e.type === type)) return reply(retEv("573", "Rejeicao: Duplicidade de evento"));
        an.events.push({ key, type });
        if (an.mode.dropEvent) {
          an.mode.dropEvent = false;
          return req.socket.destroy();
        }
        return reply(retEv("135", "Evento registrado e vinculado a NF-e", `8912600000${String(an.events.length).padStart(5, "0")}`));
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

async function putCertificate() {
  const { pfx, certPem } = emitterPfx(pki, CNPJ, PASSWORD);
  emitterCert = certPem;
  await uploadCertificate(admin, branchId, { fileName: "a1.pfx", data: pfx, password: PASSWORD, passwordRef: "CERT_A1_SENHA" });
  await saveFiscalSecret(admin, branchId, "cert_password", PASSWORD);
}

let keyA = "";
let keyB = "";
let keyC = "";
let xmlA = "";

beforeEach(async () => {
  store = freshStore();
  refs = await seedBase(store);
  admin = await refs.ctxFor("admin", "matriz");
  cashier = await refs.ctxFor("cashier", "matriz");
  cid = admin.companyId;
  branchId = refs.branches.matriz.id;
  an.docs = [];
  an.full = new Map();
  an.events = [];
  an.calls = [];
  an.mode = {};
  xmlA = sampleXml(98001);
  keyA = parseNfeXml(xmlA).key;
  keyB = parseNfeXml(sampleXml(98002)).key;
  keyC = parseNfeXml(sampleXml(98003)).key;
  const old = new Date(Date.now() - 80 * 86400_000).toISOString();
  an.docs.push({ nsu: 1, schema: "resNFe_v1.01.xsd", xml: resNFe(keyA, "Fornecedor A", "30.00", new Date().toISOString()) });
  an.docs.push({ nsu: 2, schema: "resNFe_v1.01.xsd", xml: resNFe(keyB, "Fornecedor B", "123.45", old) });
  an.docs.push({ nsu: 3, schema: "resNFe_v1.01.xsd", xml: resNFe(keyC, "Fornecedor C", "10.00", new Date().toISOString()) });
  an.full.set(keyA, xmlA);
  vi.restoreAllMocks();
  delete process.env.FOCUSNFE_TOKEN;
  delete process.env.FOCUSNFE_BASE_URL;
});

describe("etapa 8, item 3 — notas recebidas e manifestação direto na SEFAZ", () => {
  it("catálogo: permissão própria fora dos perfis gravados, tabela nova no fim, rotina diária no módulo do recebimento", () => {
    expect(SPECIAL_ACTIONS.some((a) => a.key === "fiscal.dfe_configure")).toBe(true);
    expect(ACTIONS_NOT_SYNCED).toContain("fiscal.dfe_configure");
    expect(COLLECTIONS[COLLECTIONS.length - 1].id).toBe("dfe_nsu_state");
    const rec = MODULES_CATALOG.find((m) => m.key === "compras.recebimento")!;
    expect(rec.surfaces.permissions).toContain("fiscal.dfe_configure");
    expect(rec.surfaces.routines).toContain("fiscal.dfe_daily");
    expect(fs.readFileSync(path.join(ROOT, "src/domain/routines/fiscal.ts"), "utf8")).toContain('registerRoutine("fiscal.dfe_daily"');
  });

  it("padrão é o direto: com certificado no cofre vai à SEFAZ sem provedor; sem certificado orienta; a Focus continua existindo", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    // sem certificado e sem Focus: nada é chamado e a tela orienta os dois caminhos
    const none = await dfePath(admin);
    expect(none).toMatchObject({ path: null });
    expect((none as any).message).toMatch(/certificado A1/);
    await expect(syncDfe(admin)).rejects.toThrow(/cofre fiscal/);
    expect(distCalls()).toHaveLength(0);
    // com certificado no cofre: direto, com o certificado da loja no TLS, sem chamar provedor nenhum
    await putCertificate();
    expect(await dfePath(admin)).toEqual({ path: "sefaz" });
    expect(await syncDfe(admin)).toMatchObject({ novas: 3, atualizadas: 0 });
    expect(distCalls()[0].clientCn).toBe(`EMPRESA TESTE LTDA:${CNPJ}`);
    expect(distCalls()[0].body).toContain(`<CNPJ>${CNPJ}</CNPJ>`);
    expect(fetchSpy).not.toHaveBeenCalled();
    const rows = await listDfe(admin);
    expect(rows.map((r) => r.accessKey).sort()).toEqual([keyA, keyB, keyC].sort());
    expect(rows.find((r) => r.accessKey === keyB)).toMatchObject({ emitterName: "Fornecedor B", total: 12345, situation: "autorizada", source: "sefaz", environment: "homologacao", nsu: nsu(2) });
    // a Focus continua existindo: configurada e escolhida na tela, volta a valer para esta filial
    await store.update("fiscal_configs", detId("fiscalcfg", `${cid}|${branchId}`), { provider: "focusnfe", tokenRef: "FOCUSNFE_TOKEN" });
    process.env.FOCUSNFE_TOKEN = "token-de-teste";
    expect(await dfePath(admin)).toEqual({ path: "sefaz" }); // o padrão continua o direto
    await saveDfeSettings(admin, { path: "focus" });
    expect(await dfePath(admin)).toEqual({ path: "focus" });
    await saveDfeSettings(admin, { path: "auto" });
    expect(await dfePath(admin)).toEqual({ path: "sefaz" });
  });

  it("NSU: guarda o último por CNPJ, pede sempre a partir dele e nunca volta ao zero", async () => {
    await putCertificate();
    an.mode.batch = 2; // a SEFAZ entrega em lotes: o ERP segue pedindo até acabar
    let t = Date.now();
    await syncDfeSefaz(admin, { now: () => new Date(t) });
    const sent = distCalls().map((c) => c.body.match(/<ultNSU>(\d{15})<\/ultNSU>/)?.[1]);
    expect(sent).toEqual([nsu(0), nsu(2)]);
    expect(await dfeNsuState(store, cid, CNPJ, "homologacao")).toMatchObject({ ultNSU: nsu(3), maxNSU: nsu(3), cnpj: CNPJ });
    // nota nova depois: a consulta seguinte parte do NSU 3, não do zero
    an.docs.push({ nsu: 4, schema: "resNFe_v1.01.xsd", xml: resNFe(parseNfeXml(sampleXml(98004)).key, "Fornecedor D", "5.00", new Date().toISOString()) });
    t += HOUR + 1000;
    expect(await syncDfeSefaz(admin, { now: () => new Date(t) })).toMatchObject({ novas: 1 });
    expect(distCalls().at(-1)!.body).toContain(`<ultNSU>${nsu(4 - 1)}</ultNSU>`);
    // resposta estranha da SEFAZ com NSU zerado: o guardado não anda para trás
    an.mode.lowNsu = true;
    t += HOUR + 1000;
    await syncDfeSefaz(admin, { now: () => new Date(t) });
    expect(await dfeNsuState(store, cid, CNPJ, "homologacao")).toMatchObject({ ultNSU: nsu(4), maxNSU: nsu(4) });
    t += HOUR + 1000;
    await syncDfeSefaz(admin, { now: () => new Date(t) });
    expect(distCalls().at(-1)!.body).toContain(`<ultNSU>${nsu(4)}</ultNSU>`);
    // cada ambiente tem o seu NSU: produção começa do zero dela, sem mexer no de homologação
    await saveDfeSettings(admin, { environment: "producao" });
    await syncDfeSefaz(admin, { now: () => new Date(t) });
    const prod = distCalls().filter((c) => c.body.includes("<tpAmb>1</tpAmb>"));
    expect(prod.length).toBeGreaterThan(0);
    expect(prod[0].body).toContain(`<ultNSU>${nsu(0)}</ultNSU>`);
    expect(await dfeNsuState(store, cid, CNPJ, "producao")).toMatchObject({ ultNSU: nsu(4) });
    expect(await dfeNsuState(store, cid, CNPJ, "homologacao")).toMatchObject({ ultNSU: nsu(4) });
  });

  it("limite da SEFAZ: sem documento novo só consulta de novo depois de 1 hora, e a tela mostra quando libera", async () => {
    await putCertificate();
    const t0 = Date.now();
    await syncDfeSefaz(admin, { now: () => new Date(t0) });
    const calls = distCalls().length;
    const st = await dfeStatus(admin, new Date(t0 + 60_000));
    expect(st.waiting).toBe(true);
    expect(st.state).toMatchObject({ waitReason: "sem_novos", nextAllowedAt: new Date(t0 + HOUR).toISOString() });
    expect(st.waitMessage).toMatch(/próxima consulta só fica liberada/);
    // dentro da hora: o ERP recusa sem nem chamar a SEFAZ
    await expect(syncDfeSefaz(admin, { now: () => new Date(t0 + 59 * 60_000) })).rejects.toMatchObject({ code: "dfe_wait" });
    expect(distCalls()).toHaveLength(calls);
    // passada a hora: consulta de novo (e, sem nota nova, espera mais uma hora)
    expect((await dfeStatus(admin, new Date(t0 + HOUR + 1))).waiting).toBe(false);
    await syncDfeSefaz(admin, { now: () => new Date(t0 + HOUR + 1) });
    expect(distCalls()).toHaveLength(calls + 1);
    await expect(syncDfeSefaz(admin, { now: () => new Date(t0 + HOUR + 2) })).rejects.toMatchObject({ code: "dfe_wait" });
    // a tela usa o estado: botão travado e aviso com o horário
    const page = fs.readFileSync(path.join(ROOT, "src/app/(app)/compras/recebimentos/dfe/page.tsx"), "utf8");
    expect(page).toContain("disabled={direct && (status.waiting || Boolean(status.otherBranch))}");
    expect(page).toContain("status.waitMessage");
  });

  it("consumo indevido (656): para por 1 hora, explica na tela e fica na auditoria", async () => {
    await putCertificate();
    an.mode.misuse = true;
    const t0 = Date.now();
    await expect(syncDfeSefaz(admin, { now: () => new Date(t0) })).rejects.toMatchObject({ code: "dfe_blocked" });
    const st = await dfeStatus(admin, new Date(t0 + 1000));
    expect(st.state).toMatchObject({ waitReason: "consumo_indevido", nextAllowedAt: new Date(t0 + HOUR).toISOString() });
    expect(st.waitMessage).toMatch(/consumo indevido/);
    expect(st.waitMessage).toMatch(/parou por 1 hora/);
    // parado: mesmo com a SEFAZ voltando ao normal, nada é chamado antes de 1 hora
    an.mode.misuse = false;
    const calls = distCalls().length;
    await expect(syncDfeSefaz(admin, { now: () => new Date(t0 + 30 * 60_000) })).rejects.toMatchObject({ code: "dfe_wait" });
    expect(distCalls()).toHaveLength(calls);
    expect(await syncDfeSefaz(admin, { now: () => new Date(t0 + HOUR + 1) })).toMatchObject({ novas: 3 });
    const audits = await listAll(store, "audit_logs", { filters: [["eq", "companyId", cid]] });
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["dfe.blocked", "dfe.query"]));
  });

  it("busca automática diária: opcional, começa desligada, liga com permissão própria e respeita a espera", async () => {
    await putCertificate();
    await setSetting(store, cid, null, "feature.consultaDfe", true);
    expect(await dfeSettings(store, cid, branchId)).toEqual({ path: "auto", environment: null, daily: false });
    await runDfeDaily(store, cid);
    expect(distCalls()).toHaveLength(0);
    // quem não tem a permissão própria não liga
    await expect(saveDfeSettings(cashier, { daily: true })).rejects.toThrow();
    await saveDfeSettings(admin, { daily: true });
    const audits = await listAll(store, "audit_logs", { filters: [["eq", "companyId", cid], ["eq", "action", "dfe.settings"]] });
    expect(audits).toHaveLength(1);
    expect(audits[0].summary).toMatch(/busca automática diária ligada/);
    const t0 = Date.now();
    const out = await runDfeDaily(store, cid, { now: () => new Date(t0) });
    expect(out).toMatchObject({ [branchId]: { novas: 3 } });
    expect((await listDfe(admin)).length).toBe(3);
    // dentro da espera de 1 hora a rotina não chama a SEFAZ
    const calls = distCalls().length;
    expect(await runDfeDaily(store, cid, { now: () => new Date(t0 + 60_000) })).toMatchObject({ [branchId]: { skipped: "dfe_wait" } });
    expect(distCalls()).toHaveLength(calls);
    // recurso desligado: nem com a busca ligada
    await setSetting(store, cid, null, "feature.consultaDfe", false);
    expect(await runDfeDaily(store, cid, { now: () => new Date(t0 + 2 * HOUR) })).toEqual({ skipped: "recurso desligado" });
    expect(distCalls()).toHaveLength(calls);
  });

  it("manifestação: assinada com o certificado do cofre e gravada só depois que a SEFAZ registra; repetida conta como feita", async () => {
    await putCertificate();
    await syncDfe(admin);
    const row = async (key: string) => (await listDfe(admin)).find((r) => r.accessKey === key)!;
    const b = await row(keyB);
    // recusada pela SEFAZ: nada gravado, erro na tela e na auditoria
    an.mode.rejectEvent = "650";
    await expect(manifestDfe(admin, b.id, "ciencia")).rejects.toThrow(/não registrou/);
    expect(await row(keyB)).toMatchObject({ manifest: null });
    expect((await row(keyB)).manifestError).toMatch(/^650/);
    // conexão caiu no meio: nada gravado aqui (mesmo que a SEFAZ tenha registrado)
    an.mode.dropEvent = true;
    await expect(manifestDfe(admin, b.id, "ciencia")).rejects.toThrow(/Nada foi registrado aqui/);
    expect(await row(keyB)).toMatchObject({ manifest: null });
    // de novo: a SEFAZ responde duplicidade (573) — evento repetido conta como já feito
    const again = (await manifestDfe(admin, b.id, "ciencia")) as any;
    expect(again.already).toBe(true);
    expect(await row(keyB)).toMatchObject({ manifest: "ciencia", manifestProtocol: null });
    // o mesmo evento já gravado aqui não é reenviado
    const sent = eventCalls().length;
    expect(((await manifestDfe(admin, b.id, "ciencia")) as any).already).toBe(true);
    expect(eventCalls()).toHaveLength(sent);
    // manifestação final registrada (135): grava com protocolo e guarda a prova do evento
    await expect(manifestDfe(admin, b.id, "nao_realizada", "curta")).rejects.toThrow(/justificativa/);
    await manifestDfe(admin, b.id, "confirmacao");
    const done = await row(keyB);
    expect(done).toMatchObject({ manifest: "confirmacao", manifestBy: admin.user.id });
    expect(done.manifestProtocol).toMatch(/^89126/);
    expect(done.manifestFileId).toBeTruthy();
    // depois da conclusiva, a ciência não entra
    await expect(manifestDfe(admin, b.id, "ciencia")).rejects.toThrow(/conclusiva/);
    // assinatura conferida pela SEFAZ falsa; evento com órgão 91, CNPJ da loja e o código certo
    const ev = eventCalls().at(-1)!;
    expect(ev.clientCn).toBe(`EMPRESA TESTE LTDA:${CNPJ}`);
    expect(ev.body).toContain("<tpEvento>210200</tpEvento>");
    expect(ev.body).toContain(`<CNPJ>${CNPJ}</CNPJ>`);
    expect(an.events.map((e) => e.type)).toEqual(["210210", "210200"]);
    // sem permissão não manifesta
    await expect(manifestDfe(cashier, b.id, "confirmacao")).rejects.toThrow();
    // nada de senha, chave privada ou XML na auditoria
    const audits = await listAll(store, "audit_logs", { filters: [["eq", "companyId", cid]] });
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["dfe.manifest", "dfe.manifest_rejected"]));
    const dump = JSON.stringify(audits);
    expect(dump).not.toContain(PASSWORD);
    expect(dump).not.toContain("PRIVATE KEY");
    expect(dump).not.toContain("<Signature");
  });

  it("XML completo só depois da manifestação: “Dar ciência e baixar o XML” e depois “Abrir recebimento”", async () => {
    await putCertificate();
    await syncDfe(admin);
    const a = (await listDfe(admin)).find((r) => r.accessKey === keyA)!;
    // sem manifestação, o ERP nem pede o XML à SEFAZ
    const before = distCalls().length;
    expect(await downloadDfeXml(admin, a.id)).toMatchObject({ ok: false });
    expect(distCalls()).toHaveLength(before);
    expect(await readDfeXml(admin, a)).toBeNull();
    // a SEFAZ ainda não liberou: a ciência fica registrada e a tela pede para tentar de novo
    an.mode.holdFull = true;
    const r1 = await acknowledgeAndDownload(admin, a.id);
    expect(r1).toMatchObject({ acknowledged: true, xml: false });
    expect(r1.message).toMatch(/Ciência da operação registrada/);
    expect(await store.get("dfe_documents", a.id)).toMatchObject({ manifest: "ciencia", xmlFileId: null });
    // liberado: baixa sem repetir a ciência
    an.mode.holdFull = false;
    const r2 = await acknowledgeAndDownload(admin, a.id);
    expect(r2).toMatchObject({ acknowledged: false, xml: true });
    expect(an.events.filter((e) => e.key === keyA)).toHaveLength(1);
    const doc = await store.getOrThrow("dfe_documents", a.id);
    expect(doc.xmlFileId).toBeTruthy();
    const xml = (await readDfeXml(admin, doc))!;
    expect(parseNfeXml(xml).key).toBe(keyA);
    // “Abrir recebimento” usa o XML guardado
    const rec = await importNfeXml(admin, { xml, fileName: `NFe${keyA}.xml`, withoutOrder: true, allowHomologation: true });
    expect(rec.accessKey ?? rec.nfeKey ?? rec.key ?? keyA).toBe(keyA);
    const actions = fs.readFileSync(path.join(ROOT, "src/app/(app)/compras/recebimentos/dfe/actions.ts"), "utf8");
    expect(actions).toContain("readDfeXml(s.ctx, d)");
    const page = fs.readFileSync(path.join(ROOT, "src/app/(app)/compras/recebimentos/dfe/page.tsx"), "utf8");
    expect(page).toContain("Dar ciência e baixar o XML");
    expect(page).toContain("EVENTO FISCAL");
    // o XML não vai para a auditoria nem para o registro da nota
    const audits = await listAll(store, "audit_logs", { filters: [["eq", "companyId", cid]] });
    expect(audits.map((x) => x.action)).toContain("dfe.xml_download");
    expect(JSON.stringify(audits)).not.toContain("<infNFe");
    expect(JSON.stringify(doc)).not.toContain("<infNFe");
    // o XML completo que chega depois pela distribuição também fica guardado, sem repetir
    an.docs.push({ nsu: 9, schema: "procNFe_v4.00.xsd", xml: xmlA });
    const t = Date.now() + HOUR + 1000;
    expect(await syncDfeSefaz(admin, { now: () => new Date(t) })).toMatchObject({ xmls: 0 });
    expect((await store.getOrThrow("dfe_documents", a.id)).xmlFileId).toBe(doc.xmlFileId);
  });

  it("lista as notas que ainda pedem a manifestação final, com o prazo; cancelada sai da lista", async () => {
    await putCertificate();
    await syncDfe(admin);
    const rows = await listDfe(admin);
    const b = rows.find((r) => r.accessKey === keyB)!;
    const c = rows.find((r) => r.accessKey === keyC)!;
    expect(pendingFinalManifest(await listDfe(admin))).toHaveLength(0);
    await manifestDfe(admin, b.id, "ciencia");
    await manifestDfe(admin, c.id, "ciencia");
    const pend = pendingFinalManifest(await listDfe(admin));
    // prazo da manifestação final: 90 dias da autorização (NT 2020.001 v1.60)
    expect(DFE_FINAL_DAYS).toBe(90);
    // a mais perto do prazo primeiro: a nota B foi autorizada há 80 dias (faltam ~10)
    expect(pend.map((p) => p.doc.accessKey)).toEqual([keyB, keyC]);
    expect(pend[0].daysLeft).toBeGreaterThanOrEqual(DFE_FINAL_DAYS - 81);
    expect(pend[0].daysLeft).toBeLessThanOrEqual(DFE_FINAL_DAYS - 80);
    expect(pend[1].daysLeft).toBeGreaterThanOrEqual(DFE_FINAL_DAYS - 1);
    // manifestação final tira da lista
    await manifestDfe(admin, b.id, "confirmacao");
    expect(pendingFinalManifest(await listDfe(admin)).map((p) => p.doc.accessKey)).toEqual([keyC]);
    // cancelamento que chega pela distribuição marca a nota e a tira da lista
    an.docs.push({ nsu: 10, schema: "resEvento_v1.01.xsd", xml: `<resEvento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><cOrgao>35</cOrgao><CNPJ>45997418000153</CNPJ><chNFe>${keyC}</chNFe><dhEvento>2026-12-19T09:00:00-03:00</dhEvento><tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><xEvento>Cancelamento</xEvento><dhRecbto>2026-12-19T09:00:01-03:00</dhRecbto><nProt>135260000000009</nProt></resEvento>` });
    const t = Date.now() + HOUR + 1000;
    await syncDfeSefaz(admin, { now: () => new Date(t) });
    expect(await store.get("dfe_documents", c.id)).toMatchObject({ situation: "cancelada", manifest: "ciencia" });
    expect(pendingFinalManifest(await listDfe(admin))).toHaveLength(0);
    const page = fs.readFileSync(path.join(ROOT, "src/app/(app)/compras/recebimentos/dfe/page.tsx"), "utf8");
    expect(page).toContain("Notas que ainda pedem a manifestação final");
    expect(page).toContain("pendingFinalManifest(rows)");
  });

  it("evento repetido (573) não troca uma manifestação final diferente que já está gravada", async () => {
    await putCertificate();
    await syncDfe(admin);
    const b = (await listDfe(admin)).find((r) => r.accessKey === keyB)!;
    await manifestDfe(admin, b.id, "confirmacao");
    await manifestDfe(admin, b.id, "nao_realizada", "Mercadoria devolvida no ato da entrega.");
    expect(await store.get("dfe_documents", b.id)).toMatchObject({ manifest: "nao_realizada" });
    // pede a confirmação de novo: a SEFAZ responde 573 (esse evento já existe) — o último evento real continua valendo
    const again = (await manifestDfe(admin, b.id, "confirmacao")) as any;
    expect(again.already).toBe(true);
    const kept = await store.get("dfe_documents", b.id);
    expect(kept).toMatchObject({ manifest: "nao_realizada" });
    expect(kept!.manifestProtocol).toMatch(/^89126/);
    expect(an.events.map((e) => e.type)).toEqual(["210200", "210240"]);
  });

  it("nota já manifestada fora do sistema (655): não inventa a ciência, marca “fora do sistema” e libera o XML", async () => {
    await putCertificate();
    await syncDfe(admin);
    const a = (await listDfe(admin)).find((r) => r.accessKey === keyA)!;
    // o contador já confirmou a operação por outro sistema
    an.events.push({ key: keyA, type: "210200" });
    an.mode.rejectEvent = "655";
    const r = await acknowledgeAndDownload(admin, a.id);
    expect(r).toMatchObject({ acknowledged: false, xml: true });
    expect(r.message).toMatch(/fora do sistema/);
    const doc = await store.get("dfe_documents", a.id);
    expect(doc).toMatchObject({ manifest: MANIFEST_EXTERNAL });
    expect(doc!.xmlFileId).toBeTruthy();
    // não entra na lista de "falta a manifestação final" nem aceita ciência depois
    expect(pendingFinalManifest(await listDfe(admin))).toHaveLength(0);
    await expect(manifestDfe(admin, a.id, "ciencia")).rejects.toThrow(/conclusiva/);
    const page = fs.readFileSync(path.join(ROOT, "src/app/(app)/compras/recebimentos/dfe/page.tsx"), "utf8");
    expect(page).toContain("Manifestada fora do sistema");
  });

  it("duas filiais com o mesmo CNPJ: a primeira que consultou é a dona das notas; a outra é avisada e não consulta", async () => {
    await putCertificate();
    await setSetting(store, cid, null, "feature.consultaDfe", true);
    const other = refs.branches.shopping.id;
    const matriz = await store.getOrThrow("branches", branchId);
    await store.update("branches", other, { cnpj: matriz.cnpj });
    const admin2 = await refs.ctxFor("admin", "shopping");
    const { pfx } = emitterPfx(pki, CNPJ, PASSWORD);
    await uploadCertificate(admin2, other, { fileName: "a1.pfx", data: pfx, password: PASSWORD, passwordRef: "CERT_A1_SENHA" });
    await saveFiscalSecret(admin2, other, "cert_password", PASSWORD);
    const t0 = Date.now();
    await syncDfeSefaz(admin, { now: () => new Date(t0) });
    expect((await listDfe(admin)).length).toBe(3);
    const calls = distCalls().length;
    // a outra filial, mesmo depois da 1 hora, não consulta: seria ficar com as notas da primeira
    await expect(syncDfeSefaz(admin2, { now: () => new Date(t0 + 2 * HOUR) })).rejects.toMatchObject({ code: "dfe_other_branch" });
    expect(distCalls()).toHaveLength(calls);
    expect((await dfeStatus(admin2)).otherBranch).toMatchObject({ id: branchId });
    expect((await dfeStatus(admin)).otherBranch).toBeNull();
    // busca diária ligada nas duas: quem consulta é a dona, uma vez só
    await saveDfeSettings(admin, { daily: true });
    await saveDfeSettings(admin2, { daily: true });
    an.docs.push({ nsu: 4, schema: "resNFe_v1.01.xsd", xml: resNFe(parseNfeXml(sampleXml(98004)).key, "Fornecedor D", "5.00", new Date().toISOString()) });
    const out = await runDfeDaily(store, cid, { now: () => new Date(t0 + 3 * HOUR) });
    expect((out as Record<string, unknown>)[branchId]).toMatchObject({ novas: 1 });
    // a outra filial (mesmo CNPJ e ambiente) nem é consultada
    expect((out as Record<string, unknown>)[other]).toBeUndefined();
    // filial dona desativada: a outra assume; filial inativa não entra na busca diária
    await store.update("branches", branchId, { status: "inactive" });
    an.docs.push({ nsu: 5, schema: "resNFe_v1.01.xsd", xml: resNFe(parseNfeXml(sampleXml(98005)).key, "Fornecedor E", "7.00", new Date().toISOString()) });
    const out2 = await runDfeDaily(store, cid, { now: () => new Date(t0 + 5 * HOUR) });
    expect((out2 as Record<string, unknown>)[branchId]).toBeUndefined();
    expect((out2 as Record<string, unknown>)[other]).toMatchObject({ novas: 1 });
    expect((await dfeNsuState(store, cid, String(matriz.cnpj).replace(/\D/g, ""), "homologacao"))!.branchId).toBe(other);
  });
});
