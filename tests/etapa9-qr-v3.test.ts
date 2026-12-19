import { describe, it, expect, beforeAll, afterAll } from "vitest";
import https from "node:https";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import "@/domain/jobs-registry";
import { detId, listAll } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import { readFile } from "@/lib/core/files";
import { getFiscalConfig, queryDocument, saveFiscalConfig, testFiscalConnection } from "@/domain/fiscal/service";
import { openSession } from "@/domain/cash";
import { finalizeSale } from "@/domain/sales";
import { runDueJobs } from "@/lib/core/jobs";
import { uploadCertificate } from "@/domain/fiscal/config";
import { saveFiscalSecret } from "@/domain/fiscal/sefaz/secrets";
import { isValidAccessKey } from "@/domain/fiscal/sefaz/access-key";
import { nfceQr, nfceUrls } from "@/domain/fiscal/sefaz/qrcode";
import { UF_CODE } from "@/domain/fiscal/sefaz/uf";
import { releaseId } from "@/domain/fiscal/production-release";
import { emitterPfx, makeCa, serverCert, verifySignature, type TestPki } from "./sefaz-support";

/**
 * Etapa 9, item 2.4 — QR Code da NFC-e na versão 3 (NT 2025.001, sem CSC) como padrão nos DOIS ambientes; a versão 2
 * (com CSC) fica como opção da filial, só em produção. Contra uma SEFAZ falsa com TLS mútuo, pelo caminho da venda.
 */

const ROOT = path.resolve(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");

let store: Store;
let refs: DemoRefs;
let pki: TestPki;
let emitterCert: string;
let server: https.Server;
const PASSWORD = "senha-do-a1-teste";
const CNPJ = "11222333000181";
const CSC = "A1B2C3D4E5F6A7B8C9D0E1F2A3B4C5D6";

const sefaz = { authorized: new Map<string, string>(), calls: [] as string[] };
const sent = () => sefaz.calls.filter((c) => c.toLowerCase().endsWith("nfeautorizacao4.asmx")).length;

function envelope(op: string, inner: string) {
  return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/${op}">${inner}</nfeResultMsg></soap:Body></soap:Envelope>`;
}

let seq = 0;
async function sell(ctx: any, amount = 4490) {
  const sale = await finalizeSale(ctx, { idemKey: `qr-v3-${++seq}`, terminalId: refs.terminals.cx1.id, items: [{ skuId: refs.skus["bone-u"].id, qty: 1000 }], payments: [{ methodId: refs.methods.dinheiro.id, amount, received: amount }] });
  await runDueJobs(store, { limit: 50 });
  const s = (await store.get("sales", sale.id))!;
  return (await store.get("fiscal_documents", s.fiscalDocumentId))!;
}

beforeAll(async () => {
  delete process.env.NFCE_CSC;
  store = freshStore();
  refs = await seedBase(store);
  pki = makeCa();
  const srv = serverCert(pki);
  server = https.createServer({ key: srv.keyPem, cert: srv.certPem, ca: [pki.caPem], requestCert: true, rejectUnauthorized: true }, (req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      sefaz.calls.push(req.url ?? "");
      const send = (op: string, inner: string) => {
        res.writeHead(200, { "Content-Type": "application/soap+xml; charset=utf-8" });
        res.end(envelope(op, inner));
      };
      const url = (req.url ?? "").toLowerCase();
      if (url.endsWith("nfestatusservico4.asmx")) return send("NFeStatusServico4", `<retConsStatServ xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>1</tpAmb><cStat>107</cStat><xMotivo>Servico em Operacao</xMotivo><cUF>35</cUF></retConsStatServ>`);
      if (url.endsWith("nfeautorizacao4.asmx")) {
        const nfe = body.match(/<NFe xmlns="http:\/\/www.portalfiscal.inf.br\/nfe">[\s\S]*<\/NFe>/)?.[0] ?? "";
        const ch = nfe.match(/Id="NFe(\d{44})"/)?.[1] ?? "";
        const tpAmb = nfe.match(/<tpAmb>(\d)<\/tpAmb>/)?.[1] ?? "2";
        const ok = verifySignature(nfe, emitterCert) && isValidAccessKey(ch);
        const nProt = `1352600000${String(sefaz.authorized.size + 1).padStart(5, "0")}`;
        if (ok) sefaz.authorized.set(ch, nProt);
        return send(
          "NFeAutorizacao4",
          `<retEnviNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>${tpAmb}</tpAmb><cStat>104</cStat><xMotivo>Lote processado</xMotivo><protNFe versao="4.00"><infProt><tpAmb>${tpAmb}</tpAmb><verAplic>FAKE</verAplic><chNFe>${ch}</chNFe><dhRecbto>2026-12-19T10:00:01-03:00</dhRecbto>${ok ? `<nProt>${nProt}</nProt>` : ""}<digVal>x</digVal><cStat>${ok ? "100" : "297"}</cStat><xMotivo>${ok ? "Autorizado o uso da NF-e" : "Rejeicao: Assinatura difere do calculado"}</xMotivo></infProt></protNFe></retEnviNFe>`,
        );
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  process.env.SEFAZ_BASE_URL = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.SEFAZ_EXTRA_CA_PEM = pki.caPem;

  const ctx = await refs.ctxFor("admin", "matriz");
  const branchId = refs.branches.matriz.id;
  const { pfx, certPem } = emitterPfx(pki, CNPJ, PASSWORD);
  emitterCert = certPem;
  await uploadCertificate(ctx, branchId, { fileName: "a1.pfx", data: pfx, password: PASSWORD, passwordRef: "CERT_A1_SENHA" });
  await saveFiscalSecret(ctx, branchId, "cert_password", PASSWORD);
  // filial sem CSC nenhum: nem ID, nem cofre, nem variável
  await saveFiscalConfig(ctx, branchId, { provider: "sefaz", environment: "homologacao", nfeEnabled: true, nfceEnabled: true, contingency: false, cscId: null, cscTokenRef: null });
  await openSession(ctx, { terminalId: refs.terminals.cx1.id, openingFund: 10000 });
  // produção liberada para a NFC-e desta filial (a liberação em si é provada em etapa9-liberacao-producao.test.ts)
  await store.create(
    "fiscal_production_releases",
    { companyId: refs.company.id, branchId, model: "nfce", uf: "SP", cnpj: CNPJ, status: "released", releasedAt: "2026-12-19T12:00:00.000Z", releasedBy: "paula-plataforma", releasedByName: "Paula Plataforma", firstOfUf: true, proofs: [], history: [] },
    releaseId(refs.company.id, branchId, "nfce"),
  );
});

afterAll(() => {
  server.close();
  delete process.env.SEFAZ_BASE_URL;
  delete process.env.SEFAZ_EXTRA_CA_PEM;
});

describe("versão do QR Code que o sistema usa", () => {
  it("versão 3 nos dois ambientes em todas as UFs; versão 2 só em produção e só com a opção da filial", () => {
    for (const uf of Object.keys(UF_CODE)) {
      for (const env of ["homologacao", "producao"] as const) {
        const t = nfceUrls(uf, env);
        expect(nfceQr(uf, env)).toEqual({ qrUrl: t.qrUrl, urlChave: t.urlChave, version: "300" });
        expect(nfceQr(uf, env, { v2: false }).version).toBe("300");
        expect(nfceQr(uf, env, { v2: null }).version).toBe("300");
      }
      expect(nfceQr(uf, "producao", { v2: true }).version).toBe("200");
      // em homologação a opção não vale: o CSC guardado é um só, o de produção
      expect(nfceQr(uf, "homologacao", { v2: true }).version).toBe("300");
    }
    expect(() => nfceQr("XX", "producao")).toThrow(/sem endereço/);
  });
});

describe("NFC-e de produção pelo SEFAZ direto", () => {
  it("padrão: QR Code versão 3 em produção, sem CSC — on-line autorizada", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    const branchId = refs.branches.matriz.id;
    await saveFiscalConfig(ctx, branchId, { environment: "producao" });
    const t = await testFiscalConnection(ctx, branchId);
    expect(t.ok).toBe(true);
    expect(t.message).toMatch(/QR Code v3\./);
    expect((t as any).detail?.nfceQrOk).toBe(true);
    const doc = await sell(ctx);
    expect(doc.model).toBe("nfce");
    expect(doc.environment).toBe("producao");
    expect(doc.status).toBe("authorized");
    expect(doc.qrCodeUrl).toBe(`https://www.nfce.fazenda.sp.gov.br/qrcode?p=${doc.accessKey}|3|1`);
    const xml = (await readFile(ctx, doc.xmlFileId)).data.toString();
    expect(xml).toMatch(/<\/infNFe><infNFeSupl><qrCode>[^<]+\|3\|1<\/qrCode><urlChave>https:\/\/www\.nfce\.fazenda\.sp\.gov\.br\/NFCeConsultaPublica<\/urlChave><\/infNFeSupl><Signature/);
    expect(xml).toContain("<tpAmb>1</tpAmb>");
    expect(xml).not.toContain("SEM VALOR FISCAL");
    expect(sefaz.authorized.has(doc.accessKey)).toBe(true);
  });

  it("produção sem conexão: QR Code versão 3 off-line, assinado com o certificado (sem CSC)", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    const realBase = process.env.SEFAZ_BASE_URL!;
    process.env.SEFAZ_BASE_URL = "https://127.0.0.1:9";
    try {
      const doc = await sell(ctx);
      expect(doc.contingency).toBe(true);
      expect(doc.accessKey[34]).toBe("9");
      const p = decodeURIComponent(doc.qrCodeUrl.split("?p=")[1]).split("|");
      expect(doc.qrCodeUrl.startsWith("https://www.nfce.fazenda.sp.gov.br/qrcode?p=")).toBe(true);
      expect(p.slice(0, 7)).toEqual([doc.accessKey, "3", "1", p[3], "44.90", "", ""]);
      expect(crypto.verify("sha1", Buffer.from(p.slice(0, 7).join("|")), emitterCert, Buffer.from(p[7], "base64"))).toBe(true);
      process.env.SEFAZ_BASE_URL = realBase;
      const after = await queryDocument(ctx, doc.id);
      expect(after.status).toBe("authorized");
      expect(after.accessKey).toBe(doc.accessKey);
    } finally {
      process.env.SEFAZ_BASE_URL = realBase;
    }
  });

  it("opção da filial “versão 2” sem CSC: pede teste novo, o teste reprova e a nota não vai à SEFAZ", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    const branchId = refs.branches.matriz.id;
    expect((await getFiscalConfig(store, refs.company.id, branchId))!.connectionStatus).not.toBe("configured_untested");
    // gravar o mesmo valor (desmarcado) não muda a situação da conexão
    await saveFiscalConfig(ctx, branchId, { nfceQrV2: false });
    expect((await getFiscalConfig(store, refs.company.id, branchId))!.connectionStatus).not.toBe("configured_untested");
    await saveFiscalConfig(ctx, branchId, { nfceQrV2: true });
    const cfg = (await getFiscalConfig(store, refs.company.id, branchId))!;
    expect(cfg.nfceQrV2).toBe(true);
    expect(cfg.connectionStatus).toBe("configured_untested");
    // a troca fica na auditoria, com o antes e o depois
    const log = (await listAll(store, "audit_logs")).filter((a) => a.action === "config.save" && a.after?.nfceQrV2 === true);
    expect(log.length).toBe(1);
    expect(Boolean(log[0].before?.nfceQrV2)).toBe(false);
    const t = await testFiscalConnection(ctx, branchId);
    expect(t.ok).toBe(false);
    expect(t.message).toMatch(/QR Code v2 — CSC ou ID do CSC não configurado/);
    expect((t as any).detail?.nfceQrOk).toBe(false);
    const before = sent();
    const doc = await sell(ctx);
    expect(doc.status).not.toBe("authorized");
    expect(doc.statusMessage).toMatch(/CSC e ID do CSC da NFC-e não configurados/);
    expect(sent()).toBe(before);
  });

  it("opção “versão 2” com CSC no cofre e ID: QR Code versão 2 com o hash conferido; o CSC não aparece na nota nem na auditoria", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    const branchId = refs.branches.matriz.id;
    await saveFiscalSecret(ctx, branchId, "csc", CSC);
    await saveFiscalConfig(ctx, branchId, { cscId: "000001" });
    const t = await testFiscalConnection(ctx, branchId);
    expect(t.ok).toBe(true);
    expect(t.message).toMatch(/QR Code v2 com CSC/);
    const doc = await sell(ctx);
    expect(doc.status).toBe("authorized");
    const text = `${doc.accessKey}|2|1|1`;
    const hash = crypto.createHash("sha1").update(text + CSC, "utf8").digest("hex").toUpperCase();
    expect(doc.qrCodeUrl).toBe(`https://www.nfce.fazenda.sp.gov.br/qrcode?p=${text}|${hash}`);
    const xml = (await readFile(ctx, doc.xmlFileId)).data.toString();
    expect(xml).not.toContain(CSC);
    expect(JSON.stringify(await listAll(store, "audit_logs"))).not.toContain(CSC);
    expect(JSON.stringify(await store.get("fiscal_sefaz_state", detId("sefazstate", doc.ref)))).not.toContain(CSC);
  });

  it("em homologação a opção “versão 2” não tem efeito: continua versão 3", async () => {
    const ctx = await refs.ctxFor("admin", "matriz");
    const branchId = refs.branches.matriz.id;
    await saveFiscalConfig(ctx, branchId, { environment: "homologacao" });
    expect((await getFiscalConfig(store, refs.company.id, branchId))!.nfceQrV2).toBe(true);
    const doc = await sell(ctx);
    expect(doc.status).toBe("authorized");
    expect(doc.qrCodeUrl).toBe(`https://www.homologacao.nfce.fazenda.sp.gov.br/qrcode?p=${doc.accessKey}|3|2`);
    // desmarcar volta ao padrão também em produção
    await saveFiscalConfig(ctx, branchId, { nfceQrV2: false, environment: "producao" });
    const prod = await sell(ctx);
    expect(prod.qrCodeUrl).toBe(`https://www.nfce.fazenda.sp.gov.br/qrcode?p=${prod.accessKey}|3|1`);
    await saveFiscalConfig(ctx, branchId, { environment: "homologacao" });
  });
});

describe("tela, textos e catálogo", () => {
  it("a opção fica na aba de conexão da filial, desmarcada por padrão, e a tela da NFC-e não cobra CSC na versão 3", () => {
    const page = read("src/app/(app)/fiscal/configuracoes/page.tsx");
    expect(page).toMatch(/name="nfceQrV2"/);
    expect(page).toMatch(/defaultChecked=\{cfg\.nfceQrV2 === true\}/);
    expect(page).toMatch(/marque só se a SEFAZ do estado recusar a versão 3/);
    expect(read("src/app/(app)/fiscal/actions.ts")).toMatch(/nfceQrV2: fbool\(fd, "nfceQrV2"\)/);
    expect(read("src/app/(app)/fiscal/nfce/page.tsx")).toMatch(/não exigido \(QR Code versão 3\)/);
    expect(read("src/lib/db/schema.ts")).toMatch(/nfceQrV2: bool/);
  });

  it("regras assumidas e nota do 04.02 dizem a versão em uso e até quando a versão 2 vale", () => {
    const rules = read("docs/regras-assumidas.md");
    expect(rules).toMatch(/QR Code da NFC-e: versão 3 nos dois ambientes/);
    expect(rules).toMatch(/não fixa data para o fim da versão 2/);
    const catalog = JSON.parse(read("docs/MODULE_CATALOG/catalogo-modulos-erp-v2.json"));
    const item = catalog.items.find((i: any) => i.code === "04.02");
    expect(String(item.notes)).toMatch(/QR Code versão 3 \(sem CSC\) em homologação e em produção/);
    expect(item.devStatus).not.toBe("OP");
  });
});
