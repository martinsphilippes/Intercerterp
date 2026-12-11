import { describe, it, expect, beforeAll, afterAll } from "vitest";
import https from "node:https";
import { gunzipSync, gzipSync } from "node:zlib";
import type { AddressInfo } from "node:net";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import "@/domain/jobs-registry";
import { listAll, detId } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import { readFile } from "@/lib/core/files";
import { runDueJobs } from "@/lib/core/jobs";
import { cancelDocument, createNfse, getFiscalConfig, queryDocument, retransmit, saveFiscalConfig, testFiscalConnection, type NfseInput } from "@/domain/fiscal/service";
import { uploadCertificate } from "@/domain/fiscal/config";
import { saveFiscalSecret } from "@/domain/fiscal/sefaz/secrets";
import { fiscalProviderFrom } from "@/domain/fiscal/providers";
import { today } from "@/lib/dates";
import { emitterPfx, makeCa, serverCert, verifySignature, type TestPki } from "./sefaz-support";

/**
 * Contrato do provedor "nfse_nacional" (e da NFS-e pelo "sefaz") contra uma Sefin Nacional / ADN falsa: JSON com
 * XML GZip+Base64, TLS mútuo com o certificado do prestador conferido pela AC de teste, passando pelo serviço fiscal
 * inteiro — o mesmo caminho da tela.
 */

let store: Store;
let refs: DemoRefs;
let pki: TestPki;
let emitterCert: string;
let server: https.Server;
const PASSWORD = "senha-do-a1-nfse";

type Mode = { dropAfterGenerate?: boolean; rejectNext?: { code: string; text: string }; dropAfterEvent?: boolean; convenio?: "ativo" | "inativo" };
const sefin = {
  mode: { convenio: "ativo" } as Mode,
  /** NFS-e geradas por Id de DPS */
  byDps: new Map<string, { key: string; nfse: string; dps: string }>(),
  byKey: new Map<string, { dpsId: string; nfse: string }>(),
  events: new Map<string, string>(),
  calls: [] as Array<{ method: string; path: string; clientCn: string | null }>,
};
const count = (method: string, re: RegExp) => sefin.calls.filter((c) => c.method === method && re.test(c.path)).length;
const gz = (s: string) => gzipSync(Buffer.from(s, "utf8")).toString("base64");
const ungz = (b: string) => gunzipSync(Buffer.from(b, "base64")).toString("utf8");
const header = { tipoAmbiente: 2, versaoAplicativo: "FAKE", dataHoraProcessamento: "2026-12-11T10:00:05-03:00" };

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
      const url = req.url ?? "";
      sefin.calls.push({ method: req.method ?? "", path: url, clientCn: peer?.subject?.CN ?? null });
      const reply = (status: number, json: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(json));
      };
      let m: RegExpMatchArray | null;
      if ((m = url.match(/^\/parametrizacao\/(\d{7})\/convenio$/))) {
        const on = sefin.mode.convenio !== "inativo";
        return reply(200, { mensagem: null, parametrosConvenio: { aderenteAmbienteNacional: on ? 1 : 0, aderenteEmissorNacional: on ? 1 : 0, aderenteMAN: 0 } });
      }
      if (req.method === "POST" && url === "/SefinNacional/nfse") {
        const dps = ungz(JSON.parse(body).dpsXmlGZipB64);
        const id = dps.match(/<infDPS Id="(DPS\d{42})"/)?.[1] ?? "";
        // a Sefin falsa confere a assinatura com uma biblioteca independente
        if (!verifySignature(dps, emitterCert)) return reply(400, { ...header, idDPS: id, erros: [{ codigo: "E0714", descricao: "Assinatura inválida" }] });
        if (sefin.byDps.has(id)) return reply(400, { ...header, idDPS: id, erros: [{ codigo: "E0014", descricao: "Conjunto de Série, Número, Código do Município Emissor e CNPJ/CPF informado nesta DPS já existe em uma NFS-e gerada" }] });
        if (sefin.mode.rejectNext) {
          const r = sefin.mode.rejectNext;
          sefin.mode.rejectNext = undefined;
          return reply(400, { ...header, idDPS: id, erros: [{ codigo: r.code, descricao: r.text }] });
        }
        const n = sefin.byDps.size + 1;
        // chave oficial (50): município(7) + ambiente gerador(1) + tipo de inscrição(1) + inscrição(14) + nº NFS-e(13) + AAMM(4) + código(9) + DV(1)
        const key = `3550308` + `2` + `2` + `11222333000181` + String(n).padStart(13, "0") + `2612` + String(123456780 + n).padStart(9, "0") + `7`;
        const nfse = `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01"><infNFSe Id="NFS${key}"><xLocEmi>São Paulo</xLocEmi><nNFSe>${n}</nNFSe><verAplic>FAKE</verAplic><ambGer>2</ambGer><tpEmis>1</tpEmis><cStat>100</cStat><dhProc>2026-12-11T10:00:05-03:00</dhProc><nDFSe>${n}</nDFSe>${dps}</infNFSe></NFSe>`;
        sefin.byDps.set(id, { key, nfse, dps });
        sefin.byKey.set(key, { dpsId: id, nfse });
        if (sefin.mode.dropAfterGenerate) {
          sefin.mode.dropAfterGenerate = false;
          return req.socket.destroy();
        }
        return reply(201, { ...header, idDps: id, chaveAcesso: key, nfseXmlGZipB64: gz(nfse), alertas: [] });
      }
      if (req.method === "GET" && (m = url.match(/^\/SefinNacional\/dps\/(DPS\d{42})$/))) {
        const d = sefin.byDps.get(m[1]);
        return d ? reply(200, { ...header, idDps: m[1], chaveAcesso: d.key }) : reply(404, { ...header, erro: { codigo: "E2404", descricao: "Não foi gerada uma NFS-e com o identificador de DPS informado" } });
      }
      if (req.method === "GET" && (m = url.match(/^\/SefinNacional\/nfse\/(\d{50})$/))) {
        const d = sefin.byKey.get(m[1]);
        return d ? reply(200, { ...header, chaveAcesso: m[1], nfseXmlGZipB64: gz(d.nfse) }) : reply(404, { ...header, erro: { codigo: "E2404", descricao: "NFS-e não encontrada" } });
      }
      if (req.method === "POST" && (m = url.match(/^\/SefinNacional\/nfse\/(\d{50})\/eventos$/))) {
        const ped = ungz(JSON.parse(body).pedidoRegistroEventoXmlGZipB64);
        if (!verifySignature(ped, emitterCert)) return reply(400, { ...header, erros: [{ codigo: "E0714", descricao: "Assinatura inválida" }] });
        if (!sefin.byKey.has(m[1]) || !ped.includes(`<chNFSe>${m[1]}</chNFSe>`)) return reply(400, { ...header, erros: [{ codigo: "E0840", descricao: "NFS-e inexistente" }] });
        if (sefin.events.has(m[1])) return reply(400, { ...header, erros: [{ codigo: "E0841", descricao: "Evento de cancelamento já registrado para a NFS-e" }] });
        const evt = `<evento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01"><infEvento Id="EVT${m[1]}101101001"><verAplic>FAKE</verAplic><ambGer>2</ambGer><nSeqEvento>1</nSeqEvento><dhProc>2026-12-11T10:10:00-03:00</dhProc><nDFSe>1</nDFSe>${ped}</infEvento></evento>`;
        sefin.events.set(m[1], evt);
        if (sefin.mode.dropAfterEvent) {
          sefin.mode.dropAfterEvent = false;
          return req.socket.destroy();
        }
        return reply(201, { ...header, eventoXmlGZipB64: gz(evt) });
      }
      if (req.method === "GET" && (m = url.match(/^\/SefinNacional\/nfse\/(\d{50})\/eventos\/101101\/1$/))) {
        const e = sefin.events.get(m[1]);
        return e ? reply(200, { ...header, eventoXmlGZipB64: gz(e) }) : reply(404, { ...header, erro: { codigo: "E2404", descricao: "Nenhum evento encontrado para a NFS-e" } });
      }
      reply(404, { ...header, erro: { codigo: "404", descricao: "rota desconhecida" } });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  process.env.NFSE_NACIONAL_BASE_URL = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.SEFAZ_EXTRA_CA_PEM = pki.caPem;
});

afterAll(() => {
  server.close();
  delete process.env.NFSE_NACIONAL_BASE_URL;
  delete process.env.SEFAZ_EXTRA_CA_PEM;
});

const nfseInput = (idemKey: string, over: Partial<NfseInput> = {}): NfseInput => {
  const c = refs.customers.mercado;
  return {
    branchId: refs.branches.matriz.id,
    recipient: { name: c.name, doc: c.doc, email: c.email, address: c.addresses[0] },
    customerId: c.id,
    serviceProductId: refs.products.consultoria.id,
    competence: today(),
    description: "Consultoria de imagem — 2 horas",
    serviceListItem: "17.01",
    nationalCode: "170101",
    calc: { amount: 36000, issRateBps: 500, issWithheld: true, irBps: 150, withhold: { ir: true } },
    idemKey,
    ...over,
  };
};

async function setup(provider: "nfse_nacional" | "sefaz" = "nfse_nacional") {
  const ctx = await refs.ctxFor("admin", "matriz");
  const branchId = refs.branches.matriz.id;
  if (!emitterCert) {
    const { pfx, certPem } = emitterPfx(pki, "11222333000181", PASSWORD);
    emitterCert = certPem;
    await uploadCertificate(ctx, branchId, { fileName: "a1.pfx", data: pfx, password: PASSWORD, passwordRef: "CERT_A1_SENHA" });
    await saveFiscalSecret(ctx, branchId, "cert_password", PASSWORD);
  }
  await saveFiscalConfig(ctx, branchId, { provider, environment: "homologacao", nfseEnabled: true, nfseStandard: "nacional", contingency: false });
  return { ctx, branchId };
}

async function emit(idemKey: string, over: Partial<NfseInput> = {}) {
  const { ctx } = await setup();
  const doc = await createNfse(ctx, nfseInput(idemKey, over));
  await runDueJobs(store, { limit: 20 });
  return { ctx, doc: (await store.get("fiscal_documents", doc.id))! };
}

describe("NFS-e Padrão Nacional direta — contrato com Sefin/ADN falsos (TLS mútuo)", () => {
  it("teste de conexão: convênio do município (ADN) e Sefin com o certificado do prestador", async () => {
    const { ctx, branchId } = await setup();
    const conn = await testFiscalConnection(ctx, branchId);
    expect(conn.ok).toBe(true);
    expect(conn.status).toBe("operational");
    expect(conn.message).toMatch(/3550308 conveniado/);
    expect(sefin.calls.at(-1)!.clientCn).toBe("EMPRESA TESTE LTDA:11222333000181");
    expect(sefin.calls.some((c) => c.path === "/parametrizacao/3550308/convenio")).toBe(true);
  });

  it("emite: DPS assinada, chave de 50 dígitos, número, XML da NFS-e guardado; nenhum segredo ou XML nos eventos", async () => {
    const { ctx, doc } = await emit("nfsen-1");
    expect(doc.provider).toBe("nfse_nacional");
    expect(doc.status).toBe("authorized");
    expect(doc.accessKey).toMatch(/^\d{50}$/);
    expect(doc.number).toBeGreaterThan(0);
    const xml = (await readFile(ctx, doc.xmlFileId)).data.toString();
    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?><NFSe xmlns="http:\/\/www.sped.fazenda.gov.br\/nfse"/);
    expect(xml).toContain(`Id="NFS${doc.accessKey}"`);
    const dps = xml.match(/<DPS [\s\S]*<\/DPS>/)![0];
    expect(verifySignature(dps, emitterCert)).toBe(true);
    // empresa do Simples (ME/EPP) com ISS retido: regApTribSN 1 e pAliq informada (E0621); prestador sem xNome (E0121)
    expect(dps).toContain("<regApTribSN>1</regApTribSN>");
    expect(dps).toContain("<pAliq>5.00</pAliq>");
    expect(dps).not.toMatch(/<prest>[\s\S]*<xNome>[\s\S]*<\/prest>/);
    expect(dps).toContain(`<nDPS>${doc.rpsNumber}</nDPS>`);
    const events = await listAll(store, "fiscal_events", { filters: [["eq", "documentId", doc.id]] });
    const dump = JSON.stringify(events);
    expect(dump).not.toContain(PASSWORD);
    expect(dump).not.toContain("<DPS");
    expect(dump).not.toContain("<NFSe");
    expect(dump).not.toContain("PRIVATE KEY");
    // já gerada: consultar não toca a Sefin
    const before = sefin.calls.length;
    expect((await queryDocument(ctx, doc.id)).status).toBe("authorized");
    expect(sefin.calls.length).toBe(before);
  });

  it("conexão cai depois de a Sefin gerar a NFS-e: consulta pela DPS e recupera — uma nota só, sem reenvio", async () => {
    sefin.mode.dropAfterGenerate = true;
    const { ctx, doc } = await emit("nfsen-2");
    expect(doc.status).toBe("error");
    const st = (await store.get("fiscal_nfsen_state", detId("nfsenstate", doc.ref)))!;
    expect(st.status).toBe("sent");
    const posts = count("POST", /^\/SefinNacional\/nfse$/);
    const again = await retransmit(ctx, doc.id);
    expect(again.status).toBe("authorized");
    expect(count("POST", /^\/SefinNacional\/nfse$/)).toBe(posts);
    expect([...sefin.byDps.keys()].filter((k) => k === st.dpsId)).toHaveLength(1);
    expect(again.accessKey).toBe(sefin.byDps.get(st.dpsId)!.key);
  });

  it("rejeição da Sefin vira 'rejeitado' com o código; retransmitida, autoriza com a MESMA DPS (mesmo número)", async () => {
    sefin.mode.rejectNext = { code: "E0312", text: "Código de tributação nacional não administrado pelo município" };
    const { ctx, doc } = await emit("nfsen-3");
    expect(doc.status).toBe("rejected");
    expect(doc.statusCode).toBe("E0312");
    expect(doc.statusMessage).toMatch(/E0312 — Código de tributação/);
    const firstId = (await store.get("fiscal_nfsen_state", detId("nfsenstate", doc.ref)))!.dpsId;
    const ok = await retransmit(ctx, doc.id);
    expect(ok.status).toBe("authorized");
    expect((await store.get("fiscal_nfsen_state", detId("nfsenstate", doc.ref)))!.dpsId).toBe(firstId);
  });

  it("município sem convênio ativo e prestador não optante: pAliq obrigatória (E0619); com convênio, omitida (E0617)", async () => {
    const company = await store.get("companies", refs.company.id);
    await store.update("companies", refs.company.id, { regime: "presumido" });
    try {
      sefin.mode.convenio = "inativo";
      const a = await emit("nfsen-4a", { calc: { amount: 20000, issRateBps: 300, issWithheld: false } });
      expect(a.doc.status).toBe("authorized");
      expect(sefin.byKey.get(a.doc.accessKey)!.nfse).toContain("<pAliq>3.00</pAliq>");
      sefin.mode.convenio = "ativo";
      const b = await emit("nfsen-4b", { calc: { amount: 20000, issRateBps: 300, issWithheld: false } });
      expect(b.doc.status).toBe("authorized");
      expect(sefin.byKey.get(b.doc.accessKey)!.nfse).not.toContain("<pAliq>");
      expect(sefin.byKey.get(b.doc.accessKey)!.nfse).toContain("<opSimpNac>1</opSimpNac>");
    } finally {
      sefin.mode.convenio = "ativo";
      await store.update("companies", refs.company.id, { regime: company!.regime });
    }
  });

  it("cancelamento (e101101): evento assinado; tempo esgotado → consulta o evento, um pedido só; idempotente", async () => {
    const { ctx, doc } = await emit("nfsen-5");
    expect(doc.status).toBe("authorized");
    sefin.mode.dropAfterEvent = true;
    await expect(cancelDocument(ctx, doc.id, "Serviço não prestado: cliente desistiu do contrato")).rejects.toThrow();
    expect((await store.get("fiscal_documents", doc.id))!.status).toBe("authorized");
    const posts = count("POST", /\/eventos$/);
    const cancelled = await cancelDocument(ctx, doc.id, "Serviço não prestado: cliente desistiu do contrato");
    expect(cancelled.status).toBe("cancelled");
    expect(count("POST", /\/eventos$/)).toBe(posts);
    const st = (await store.get("fiscal_nfsen_state", detId("nfsenstate", doc.ref)))!;
    expect(st.status).toBe("cancelled");
    expect(st.data.cancel.eventXml).toContain("<cMotivo>2</cMotivo>");
    expect(verifySignature(st.data.cancel.eventXml.match(/<pedRegEvento[\s\S]*<\/pedRegEvento>/)[0], emitterCert)).toBe(true);
    const again = await cancelDocument(ctx, doc.id, "Serviço não prestado: cliente desistiu do contrato");
    expect(again.status).toBe("cancelled");
    expect(count("POST", /\/eventos$/)).toBe(posts);
  });

  it("padrão municipal não sai sem provedor: rejeitado com orientação, nada enviado", async () => {
    const { ctx, branchId } = await setup();
    await saveFiscalConfig(ctx, branchId, { nfseStandard: "municipal" });
    const posts = count("POST", /^\/SefinNacional\/nfse$/);
    const doc = await createNfse(ctx, nfseInput("nfsen-6"));
    await runDueJobs(store, { limit: 20 });
    const d = (await store.get("fiscal_documents", doc.id))!;
    expect(d.status).toBe("rejected");
    expect(d.statusMessage).toMatch(/padrão municipal/);
    expect(count("POST", /^\/SefinNacional\/nfse$/)).toBe(posts);
    await saveFiscalConfig(ctx, branchId, { nfseStandard: "nacional" });
  });

  it("SEFAZ direto emite a NFS-e pelo padrão nacional (mesmo A1); NF-e no provedor NFS-e nacional é recusada com orientação", async () => {
    const { ctx } = await setup("sefaz");
    const doc = await createNfse(ctx, nfseInput("nfsen-7"));
    await runDueJobs(store, { limit: 20 });
    const d = (await store.get("fiscal_documents", doc.id))!;
    expect(d.provider).toBe("sefaz");
    expect(d.status).toBe("authorized");
    expect(d.accessKey).toMatch(/^\d{50}$/);
    const cfg = await getFiscalConfig(store, ctx.companyId, refs.branches.matriz.id);
    const p = fiscalProviderFrom({ ...cfg!, provider: "nfse_nacional" }, store)!;
    expect(p.id).toBe("nfse_nacional");
    const r = await p.send("nfe", "qualquer", {});
    expect(r.status).toBe("error");
    expect(r.message).toMatch(/SEFAZ direto/);
  });

  it("nota emitida pela NFS-e nacional segue com ela depois da troca para Simulação (consulta e cancelamento)", async () => {
    const { ctx, doc } = await emit("nfsen-8");
    expect(doc.status).toBe("authorized");
    await saveFiscalConfig(ctx, refs.branches.matriz.id, { provider: "simulated" });
    const before = sefin.calls.length;
    expect((await queryDocument(ctx, doc.id)).status).toBe("authorized");
    expect(sefin.calls.length).toBe(before);
    const posts = count("POST", /\/eventos$/);
    const c = await cancelDocument(ctx, doc.id, "Erro na emissão: valor do serviço incorreto");
    expect(c.status).toBe("cancelled");
    expect(count("POST", /\/eventos$/)).toBe(posts + 1);
    expect((await getFiscalConfig(store, ctx.companyId, refs.branches.matriz.id))!.provider).toBe("simulated");
  });
});
