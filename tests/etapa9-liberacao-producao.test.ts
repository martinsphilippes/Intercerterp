import { describe, it, expect, beforeAll, afterAll } from "vitest";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import "@/domain/jobs-registry";
import { detId, listAll } from "@/lib/db";
import { scopeStore } from "@/lib/db/scoped-store";
import type { Store } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import { disableNumbers, getFiscalConfig, providerFor, retransmit, saveFiscalConfig, testFiscalConnection } from "@/domain/fiscal/service";
import { saveNfe, type NfeInput } from "@/domain/fiscal/nfe";
import { uploadCertificate } from "@/domain/fiscal/config";
import { saveFiscalSecret } from "@/domain/fiscal/sefaz/secrets";
import { isValidAccessKey } from "@/domain/fiscal/sefaz/access-key";
import { SEFAZ_PRODUCTION_RELEASED } from "@/domain/fiscal/sefaz/provider";
import { emissionRefusal, NFCE_BLOCKED_UF, proofNotes, releaseConditions, releaseId, releaseOverview, releaseProduction, resolveEmitterBranch, revokeProductionRelease } from "@/domain/fiscal/production-release";
import { DEFAULT_ROLES, FIRM_ROLES, PARTNER_ROLES, PLATFORM_ACTIONS, SPECIAL_ACTIONS } from "@/lib/permissions";
import { MODULES_CATALOG } from "@/lib/modules/catalog";
import { modulesForPath } from "@/lib/modules/surfaces";
import { emitterPfx, makeCa, serverCert, verifySignature, type TestPki } from "./sefaz-support";

/**
 * Etapa 9, item 2.3 — regra por UF e liberação da produção no SEFAZ direto, contra uma SEFAZ falsa com TLS mútuo.
 * Padrão fechado; liberação por filial e por modelo, só pelo administrador da plataforma; o sistema confere sozinho
 * (teste de conexão 107 e, na primeira filial da UF, nota autorizada em homologação); Santa Catarina sem NFC-e;
 * primeira nota de produção de cada UF avisa o administrador da plataforma.
 */

const ROOT = path.resolve(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");

let store: Store;
let refs: DemoRefs;
let pki: TestPki;
let server: https.Server;
const certs = new Map<string, string>();
const PASSWORD = "senha-do-a1-teste";

const sefaz = {
  statusCStat: "107",
  rejectNext: null as string | null,
  authorized: new Map<string, string>(),
  calls: [] as string[],
};
const hits = (suffix: string) => sefaz.calls.filter((c) => c.toLowerCase().endsWith(suffix)).length;

function envelope(op: string, inner: string) {
  return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/${op}">${inner}</nfeResultMsg></soap:Body></soap:Envelope>`;
}
function prot(chNFe: string, cStat: string, xMotivo: string, nProt?: string) {
  return `<protNFe versao="4.00"><infProt><tpAmb>2</tpAmb><verAplic>FAKE</verAplic><chNFe>${chNFe}</chNFe><dhRecbto>2026-12-19T10:00:01-03:00</dhRecbto>${nProt ? `<nProt>${nProt}</nProt>` : ""}<digVal>x</digVal><cStat>${cStat}</cStat><xMotivo>${xMotivo}</xMotivo></infProt></protNFe>`;
}

beforeAll(async () => {
  store = freshStore();
  refs = await seedBase(store);
  // administrador da plataforma (é quem recebe o aviso da primeira nota de produção de cada UF)
  await store.create("users", { name: "Paula Plataforma", email: "paula@plataforma.local", status: "active", isAdmin: true, companyIds: [], branchIds: [] }, "paula-plataforma");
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
      if (url.endsWith("nfestatusservico4.asmx")) return send("NFeStatusServico4", `<retConsStatServ xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>2</tpAmb><cStat>${sefaz.statusCStat}</cStat><xMotivo>${sefaz.statusCStat === "107" ? "Servico em Operacao" : "Servico Paralisado"}</xMotivo><cUF>35</cUF></retConsStatServ>`);
      if (url.endsWith("nfeautorizacao4.asmx")) {
        const nfe = body.match(/<NFe xmlns="http:\/\/www.portalfiscal.inf.br\/nfe">[\s\S]*<\/NFe>/)?.[0] ?? "";
        const ch = nfe.match(/Id="NFe(\d{44})"/)?.[1] ?? "";
        const ret = (inner: string) => send("NFeAutorizacao4", `<retEnviNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>2</tpAmb><cStat>104</cStat><xMotivo>Lote processado</xMotivo>${inner}</retEnviNFe>`);
        const cert = certs.get(ch.slice(6, 20)) ?? "";
        if (!verifySignature(nfe, cert) || !isValidAccessKey(ch)) return ret(prot(ch, "297", "Rejeicao: Assinatura difere do calculado"));
        if (sefaz.rejectNext) {
          const c = sefaz.rejectNext;
          sefaz.rejectNext = null;
          return ret(prot(ch, c, "Rejeicao: IE do emitente nao cadastrada"));
        }
        const nProt = `1352600000${String(sefaz.authorized.size + 1).padStart(5, "0")}`;
        sefaz.authorized.set(ch, nProt);
        return ret(prot(ch, "100", "Autorizado o uso da NF-e", nProt));
      }
      if (url.endsWith("nfeinutilizacao4.asmx")) return send("NFeInutilizacao4", `<retInutNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><infInut><tpAmb>1</tpAmb><verAplic>FAKE</verAplic><cStat>102</cStat><xMotivo>Inutilizacao de numero homologado</xMotivo><cUF>35</cUF><dhRecbto>2026-12-19T10:00:01-03:00</dhRecbto><nProt>135260000800001</nProt></infInut></retInutNFe>`);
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

const CNPJ = { matriz: "11222333000181", shopping: "11222333000262" } as const;

/** Administrador da plataforma operando na empresa cliente (como no modo piloto). */
async function platformCtx(branchKey: "matriz" | "shopping" = "matriz"): Promise<Ctx> {
  const ctx = await refs.ctxFor("admin", branchKey);
  return { ...ctx, user: { ...ctx.user, isAdmin: true, name: "Paula Plataforma" } };
}

async function setupSefaz(branchKey: "matriz" | "shopping", extra: Record<string, any> = {}) {
  const ctx = await refs.ctxFor("admin", branchKey);
  const branchId = refs.branches[branchKey].id;
  const { pfx, certPem } = emitterPfx(pki, CNPJ[branchKey], PASSWORD);
  certs.set(CNPJ[branchKey], certPem);
  await uploadCertificate(ctx, branchId, { fileName: "a1.pfx", data: pfx, password: PASSWORD, passwordRef: "CERT_A1_SENHA" });
  await saveFiscalSecret(ctx, branchId, "cert_password", PASSWORD);
  await saveFiscalConfig(ctx, branchId, { provider: "sefaz", environment: "homologacao", nfeEnabled: true, nfeSeries: 1, contingency: false, ...extra });
  return { ctx, branchId };
}

/**
 * Nota de prova gravada direto (NFC-e), com o estado do emissor: chave com a UF, o CNPJ e o modelo certos.
 * `state: false` grava só o documento (sem o estado do emissor); `stateEnv` muda o ambiente gravado no estado.
 */
async function fakeAuthorized(branchKey: "matriz" | "shopping", model: "nfe" | "nfce", over: Record<string, any> = {}, opts: { state?: boolean; stateEnv?: string; keyCnpj?: string; keyUf?: string } = {}) {
  const key = `${opts.keyUf ?? "35"}2612${opts.keyCnpj ?? CNPJ[branchKey]}${model === "nfce" ? "65" : "55"}0010000000${String(Math.floor(Math.random() * 90) + 10)}1123456789`.slice(0, 44);
  const ref = `prova-${model}-${branchKey}-${Math.random()}`;
  if (opts.state !== false) await store.create("fiscal_sefaz_state", { companyId: refs.company.id, branchId: refs.branches[branchKey].id, ref, model, environment: opts.stateEnv ?? "homologacao", uf: "SP", accessKey: key, status: "authorized", data: {} }, detId("sefazstate", ref));
  return store.create("fiscal_documents", {
    companyId: refs.company.id, branchId: refs.branches[branchKey].id, model, environment: "homologacao", provider: "sefaz", ref, series: "1", number: 7,
    accessKey: key, status: "authorized", protocol: "135260000099999", authorizedAt: "2026-12-18T12:00:00.000Z", isSimulated: false, total: 1000, ...over,
  });
}

const audits = async (action: string) => (await listAll(store, "audit_logs")).filter((a) => a.action === action);

describe("padrão fechado: sem liberação, a produção continua recusada", () => {
  it("a chave geral continua desligada e a NF-e de produção é recusada antes de chegar à SEFAZ", async () => {
    expect(SEFAZ_PRODUCTION_RELEASED).toBe(false);
    const { ctx, branchId } = await setupSefaz("matriz");
    await saveFiscalConfig(ctx, branchId, { environment: "producao" });
    const before = hits("nfeautorizacao4.asmx");
    const d = await saveNfe(ctx, nfeInput(branchId), { idemKey: "lib-fechado", transmit: true });
    expect(d.status).toBe("error");
    expect(d.statusCode).toBe("HOMOLOGACAO");
    expect(d.statusMessage).toMatch(/ainda não liberado para esta filial \(NF-e\)/);
    expect(d.statusMessage).toMatch(/administrador da plataforma/);
    expect(hits("nfeautorizacao4.asmx")).toBe(before);
    // inutilização de produção: mesma recusa
    const inut = await disableNumbers(ctx, { branchId, model: "nfe", series: "1", from: 900, to: 901, justification: "Teste de inutilização sem liberação" }).catch((e) => e);
    expect(JSON.stringify(inut?.statusMessage ?? inut?.message ?? inut)).toMatch(/ainda não liberado|homologação real/);
    expect(hits("nfeinutilizacao4.asmx")).toBe(0);
    await saveFiscalConfig(ctx, branchId, { environment: "homologacao" });
  });

  it("sem filial identificada a produção é recusada (a liberação é por filial)", async () => {
    const r = await emissionRefusal(store, { companyId: refs.company.id, branchId: null, model: "nfe", uf: "SP", environment: "producao" });
    expect(r?.message).toMatch(/não foi possível identificar a filial/);
    expect(await emissionRefusal(store, { companyId: refs.company.id, branchId: null, model: "nfe", uf: "SP", environment: "homologacao" })).toBeNull();
  });
});

describe("liberação: só o administrador da plataforma, e o sistema confere sozinho", () => {
  it("administrador da empresa e gerente não liberam, não revogam e não veem a tela", async () => {
    for (const who of ["admin", "manager"]) {
      const ctx = await refs.ctxFor(who, "matriz");
      await expect(releaseProduction(ctx, { branchId: refs.branches.matriz.id, model: "nfe" })).rejects.toThrow(/administrador da plataforma/);
      await expect(revokeProductionRelease(ctx, { branchId: refs.branches.matriz.id, model: "nfe", reason: "qualquer motivo" })).rejects.toThrow(/administrador da plataforma/);
      await expect(releaseOverview(ctx)).rejects.toThrow(/administrador da plataforma/);
    }
  });

  it("primeira filial da UF sem nota de homologação: não libera, diz o que falta e registra a recusa", async () => {
    const ctx = await platformCtx();
    const branchId = refs.branches.matriz.id;
    // não valem como prova: nota de simulação, de outro modelo, de outra filial, com a chave de outro CNPJ ou de outra
    // UF, gravada sem o estado do emissor, e nota que o emissor transmitiu em produção
    await fakeAuthorized("matriz", "nfe", { provider: "simulated", isSimulated: true, environment: "simulacao" });
    await fakeAuthorized("matriz", "nfce");
    await fakeAuthorized("shopping", "nfe");
    await fakeAuthorized("matriz", "nfe", {}, { keyCnpj: CNPJ.shopping });
    await fakeAuthorized("matriz", "nfe", {}, { keyUf: "33" });
    await fakeAuthorized("matriz", "nfe", {}, { state: false });
    await fakeAuthorized("matriz", "nfe", {}, { stateEnv: "producao" });
    expect(await proofNotes(store, refs.company.id, refs.company, refs.branches.matriz, "nfe", "SP")).toEqual([]);
    const e = await releaseProduction(ctx, { branchId, model: "nfe" }).catch((x) => x);
    expect(e.message).toMatch(/Não liberado/);
    expect(e.message).toMatch(/falta uma NF-e autorizada em homologação por esta filial/);
    expect(await store.get("fiscal_production_releases", releaseId(refs.company.id, branchId, "nfe"))).toBeNull();
    expect((await audits("production.release_refused")).length).toBe(1);
  });

  it("teste de conexão sem 107: não libera, mesmo com a nota de homologação", async () => {
    const ctx = await platformCtx();
    const branchId = refs.branches.matriz.id;
    const adminCtx = await refs.ctxFor("admin", "matriz");
    const hom = await saveNfe(adminCtx, nfeInput(branchId), { idemKey: "lib-hom-1", transmit: true });
    expect(hom.status).toBe("authorized");
    expect(hom.environment).toBe("homologacao");
    sefaz.statusCStat = "109";
    const e = await releaseProduction(ctx, { branchId, model: "nfe" }).catch((x) => x);
    sefaz.statusCStat = "107";
    expect(e.message).toMatch(/Teste de conexão sem a resposta 107 para a NF-e/);
    expect(await store.get("fiscal_production_releases", releaseId(refs.company.id, branchId, "nfe"))).toBeNull();
  });

  it("com 107 e a nota autorizada em homologação pela filial: libera e registra quem, quando, a UF e as notas de prova", async () => {
    const ctx = await platformCtx();
    const branchId = refs.branches.matriz.id;
    const statusBefore = hits("nfestatusservico4.asmx");
    const rel = await releaseProduction(ctx, { branchId, model: "nfe", note: "primeira loja de SP" });
    expect(hits("nfestatusservico4.asmx")).toBeGreaterThan(statusBefore); // o teste roda na hora da liberação
    expect(rel.status).toBe("released");
    expect(rel.uf).toBe("SP");
    expect(rel.cnpj).toBe(CNPJ.matriz);
    expect(rel.model).toBe("nfe");
    expect(rel.releasedByName).toBe("Paula Plataforma");
    expect(rel.releasedAt).toBeTruthy();
    expect(rel.firstOfUf).toBe(true);
    expect(rel.testCStat).toBe("107");
    expect(rel.testEnvironment).toBe("homologacao");
    expect(rel.proofs.length).toBe(1);
    expect(rel.proofs[0].accessKey).toMatch(/^35\d{4}1122233300018155/);
    expect(rel.proofs[0].protocol).toBeTruthy();
    expect(JSON.stringify(rel)).not.toMatch(/<NFe|<infNFe|senha/i); // nunca o XML nem segredo
    const a = await audits("production.release");
    expect(a.length).toBe(1);
    expect(a[0].summary).toMatch(/NF-e.*UF SP.*primeira filial da UF/);
    // liberar de novo recusa
    await expect(releaseProduction(ctx, { branchId, model: "nfe" })).rejects.toThrow(/já está liberada/);
  });

  it("os modelos são separados: NF-e liberada não libera a NFC-e da mesma filial", async () => {
    const branchId = refs.branches.matriz.id;
    expect(await emissionRefusal(store, { companyId: refs.company.id, branchId, model: "nfe", uf: "SP", environment: "producao" })).toBeNull();
    const r = await emissionRefusal(store, { companyId: refs.company.id, branchId, model: "nfce", uf: "SP", environment: "producao" });
    expect(r?.message).toMatch(/ainda não liberado para esta filial \(NFC-e\)/);
    // pelo emissor, como numa venda: a NFC-e de produção não chega à SEFAZ
    const adminCtx = await refs.ctxFor("admin", "matriz");
    await saveFiscalConfig(adminCtx, branchId, { environment: "producao" });
    const cfg = await getFiscalConfig(store, refs.company.id, branchId);
    const before = hits("nfeautorizacao4.asmx");
    const res = await providerFor(store, cfg)!.send("nfce", "lib-nfce-prod", { cnpj_emitente: CNPJ.matriz, numero: 1 });
    expect(res.status).toBe("error");
    expect(res.message).toMatch(/NFC-e/);
    expect(hits("nfeautorizacao4.asmx")).toBe(before);
    await saveFiscalConfig(adminCtx, branchId, { environment: "homologacao" });
  });

  it("NFC-e: exige o nome do contador e a data do OK (não futura), além da nota de NFC-e em homologação", async () => {
    const ctx = await platformCtx();
    const branchId = refs.branches.matriz.id;
    const adminCtx = await refs.ctxFor("admin", "matriz");
    await saveFiscalConfig(adminCtx, branchId, { nfceEnabled: true, nfceSeries: 1 });
    await expect(releaseProduction(ctx, { branchId, model: "nfce" })).rejects.toThrow(/nome do contador/);
    await expect(releaseProduction(ctx, { branchId, model: "nfce", accountantName: "Carlos Contador" })).rejects.toThrow(/data do OK/);
    await expect(releaseProduction(ctx, { branchId, model: "nfce", accountantName: "Carlos Contador", accountantOkDate: "2999-01-01" })).rejects.toThrow(/não pode ser futura/);
    await expect(releaseProduction(ctx, { branchId, model: "nfce", accountantName: "Carlos Contador", accountantOkDate: "2026-02-31" })).rejects.toThrow(/data do OK/);
    const rel = await releaseProduction(ctx, { branchId, model: "nfce", accountantName: "Carlos Contador", accountantOkDate: "2026-12-18" });
    expect(rel.status).toBe("released");
    expect(rel.accountantName).toBe("Carlos Contador");
    expect(rel.accountantOkDate).toBe("2026-12-18");
    expect(rel.firstOfUf).toBe(true);
    expect(rel.proofs[0].accessKey.slice(20, 22)).toBe("65");
    expect((await audits("production.release")).at(-1)!.summary).toMatch(/contador Carlos Contador, OK em 2026-12-18/);
  });

  it("segunda filial da mesma UF: basta o teste de conexão (sem nota de homologação)", async () => {
    await setupSefaz("shopping");
    const ctx = await platformCtx("shopping");
    const branchId = refs.branches.shopping.id;
    const check = await releaseConditions(ctx, branchId, "nfe");
    expect(check.firstOfUf).toBe(false);
    expect(check.conditions.find((c) => c.key === "connection")?.pending).toBe(true);
    const rel = await releaseProduction(ctx, { branchId, model: "nfe" });
    expect(rel.status).toBe("released");
    expect(rel.firstOfUf).toBe(false);
    expect(rel.ufProofReleaseId).toBe(releaseId(refs.company.id, refs.branches.matriz.id, "nfe"));
    expect(rel.proofs).toEqual([]);
    expect((await audits("production.release")).at(-1)!.summary).toMatch(/UF já liberada em outra filial/);
  });

  it("a UF já liberada por OUTRA empresa também conta; liberação revogada não conta", async () => {
    const ctx = await platformCtx("shopping");
    const branchId = refs.branches.shopping.id;
    // NFC-e da filial Shopping: a matriz (mesma empresa) já liberou SP → não é a primeira
    await saveFiscalConfig(await refs.ctxFor("admin", "shopping"), branchId, { nfceEnabled: true, nfceSeries: 2 });
    expect((await releaseConditions(ctx, branchId, "nfce")).firstOfUf).toBe(false);
    // só liberações de outra UF ou revogadas: volta a ser a primeira
    const other = await store.create("fiscal_production_releases", { companyId: "outra-empresa", branchId: "filial-x", model: "nfce", uf: "RJ", status: "released", releasedAt: "2026-12-01T00:00:00.000Z" });
    await store.update("fiscal_production_releases", releaseId(refs.company.id, refs.branches.matriz.id, "nfce"), { status: "revoked" });
    expect((await releaseConditions(ctx, branchId, "nfce")).firstOfUf).toBe(true);
    await store.update("fiscal_production_releases", other.id, { uf: "SP" });
    const c = await releaseConditions(ctx, branchId, "nfce");
    expect(c.firstOfUf).toBe(false);
    expect(c.ufProofReleaseId).toBe(other.id);
    await store.update("fiscal_production_releases", releaseId(refs.company.id, refs.branches.matriz.id, "nfce"), { status: "released" });
    await store.delete("fiscal_production_releases", other.id);
  });
});

describe("depois de liberada: a produção passa, e a primeira nota de produção da UF avisa a plataforma", () => {
  it("primeira NF-e de produção rejeitada avisa com o código; a primeira autorizada avisa de novo; as seguintes não", async () => {
    const adminCtx = await refs.ctxFor("admin", "matriz");
    const branchId = refs.branches.matriz.id;
    await saveFiscalConfig(adminCtx, branchId, { environment: "producao" });
    const notifs = async () => (await listAll(store, "notifications")).filter((n) => n.originType === "fiscal_production_release");
    sefaz.rejectNext = "230";
    const before = hits("nfeautorizacao4.asmx");
    const d1 = await saveNfe(adminCtx, nfeInput(branchId), { idemKey: "lib-prod-1", transmit: true });
    expect(hits("nfeautorizacao4.asmx")).toBe(before + 1); // passou pelo portão
    expect(d1.status).toBe("rejected");
    let n = await notifs();
    expect(n.length).toBeGreaterThan(0);
    expect(n[0].title).toBe("Primeira NF-e de produção em SP: rejeitada (código 230)");
    expect(n.every((x) => !/<|CPF|@/.test(`${x.title} ${x.body}`))).toBe(true);
    const users1 = new Set(n.map((x) => x.userId)).size;
    const d2 = await saveNfe(adminCtx, nfeInput(branchId), { idemKey: "lib-prod-2", transmit: true });
    expect(d2.status).toBe("authorized");
    expect(d2.environment).toBe("producao");
    n = await notifs();
    expect(n.some((x) => x.title === "Primeira NF-e de produção em SP: autorizada")).toBe(true);
    const count = n.length;
    expect(count).toBe(users1 * 2);
    const d3 = await saveNfe(adminCtx, nfeInput(branchId), { idemKey: "lib-prod-3", transmit: true });
    expect(d3.status).toBe("authorized");
    expect((await notifs()).length).toBe(count);
    const rel = await store.get("fiscal_production_releases", releaseId(refs.company.id, branchId, "nfe"));
    expect(rel!.firstProdStatus).toBe("rejected");
    expect(rel!.firstProdCode).toBe("230");
    expect(rel!.firstProdDocId).toBe(d1.id);
    expect(rel!.firstProdAuthorizedAt).toBeTruthy();
    expect((await audits("production.first_result")).length).toBe(2);
    await saveFiscalConfig(adminCtx, branchId, { environment: "homologacao" });
  });

  it("a segunda filial da UF não avisa de novo (o aviso é da primeira nota de cada UF)", async () => {
    const adminCtx = await refs.ctxFor("admin", "shopping");
    const branchId = refs.branches.shopping.id;
    await saveFiscalConfig(adminCtx, branchId, { environment: "producao" });
    const count = (await listAll(store, "notifications")).filter((n) => n.originType === "fiscal_production_release").length;
    const d = await saveNfe(adminCtx, nfeInput(branchId), { idemKey: "lib-prod-shop", transmit: true });
    expect(d.status).toBe("authorized");
    expect((await listAll(store, "notifications")).filter((n) => n.originType === "fiscal_production_release").length).toBe(count);
    const rel = await store.get("fiscal_production_releases", releaseId(refs.company.id, branchId, "nfe"));
    expect(rel!.firstProdStatus).toBe("authorized"); // o primeiro resultado da filial fica registrado
    await saveFiscalConfig(adminCtx, branchId, { environment: "homologacao" });
  });

  it("o teste de conexão em produção diz, por modelo, o que está liberado", async () => {
    const adminCtx = await refs.ctxFor("admin", "shopping");
    const branchId = refs.branches.shopping.id;
    await saveFiscalConfig(adminCtx, branchId, { environment: "producao" });
    const t = await testFiscalConnection(adminCtx, branchId);
    expect(t.message).toMatch(/Emissão em produção: NF-e liberada; NFC-e ainda não liberada/);
    await saveFiscalConfig(adminCtx, branchId, { environment: "homologacao" });
  });
});

describe("revogar e mudança de UF", () => {
  it("revogar exige motivo, fica registrado e a produção volta a ser recusada; liberar de novo guarda o histórico", async () => {
    const ctx = await platformCtx("shopping");
    const branchId = refs.branches.shopping.id;
    await expect(revokeProductionRelease(ctx, { branchId, model: "nfe", reason: "" })).rejects.toThrow(/motivo/);
    const rev = await revokeProductionRelease(ctx, { branchId, model: "nfe", reason: "Certificado trocado sem aviso" });
    expect(rev.status).toBe("revoked");
    expect(rev.revokedByName).toBe("Paula Plataforma");
    expect(rev.revokeReason).toBe("Certificado trocado sem aviso");
    expect((await audits("production.revoke")).length).toBe(1);
    const r = await emissionRefusal(store, { companyId: refs.company.id, branchId, model: "nfe", uf: "SP", environment: "producao" });
    expect(r?.message).toMatch(/ainda não liberado/);
    await expect(revokeProductionRelease(ctx, { branchId, model: "nfe", reason: "de novo, sem liberação" })).rejects.toThrow(/Não há liberação em vigor/);
    const again = await releaseProduction(ctx, { branchId, model: "nfe" });
    expect(again.status).toBe("released");
    expect(again.revokedAt).toBeNull();
    expect(again.history.length).toBe(1);
    expect(again.history[0].status).toBe("revoked");
  });

  it("filial que muda de UF depois da liberação: produção recusada até nova liberação", async () => {
    const branchId = refs.branches.shopping.id;
    const r = await emissionRefusal(store, { companyId: refs.company.id, branchId, model: "nfe", uf: "RJ", environment: "producao" });
    expect(r?.message).toMatch(/liberada para a UF SP, mas a filial agora está em RJ/);
  });

  it("liberação de outra empresa não vale para esta (o registro é por empresa, filial e modelo)", async () => {
    const r = await emissionRefusal(store, { companyId: "outra-empresa", branchId: refs.branches.matriz.id, model: "nfe", uf: "SP", environment: "producao" });
    expect(r?.message).toMatch(/ainda não liberado/);
  });
});

describe("ajustes da revisão independente", () => {
  it("nota de produção já preparada: revogar a liberação e trocar a configuração para homologação não deixa reenviar", async () => {
    const branchId = refs.branches.matriz.id;
    const platform = await platformCtx();
    await revokeProductionRelease(platform, { branchId, model: "nfe", reason: "Teste da revisão: reenvio depois de revogar" });
    // estado de uma nota de produção enviada sem resposta (tempo esgotado), com a filial agora em homologação
    const ref = "lib-prod-pendente";
    await store.create("fiscal_sefaz_state", { companyId: refs.company.id, branchId, ref, model: "nfe", environment: "producao", uf: "SP", accessKey: `352612${CNPJ.matriz}550010000000991123456789`.slice(0, 44), status: "sent", data: { sentAt: "2026-12-19T10:00:00.000Z", signedXml: "<NFe/>" } }, detId("sefazstate", ref));
    const cfg = await getFiscalConfig(store, refs.company.id, branchId);
    expect(cfg!.environment).toBe("homologacao");
    const calls = sefaz.calls.length;
    const res = await providerFor(store, cfg)!.send("nfe", ref, { cnpj_emitente: CNPJ.matriz, numero: 99 });
    expect(res.status).toBe("error");
    expect(res.statusCode).toBe("HOMOLOGACAO");
    expect(res.message).toMatch(/ainda não liberado/);
    expect(sefaz.calls.length).toBe(calls); // nem consulta nem autorização em produção
    const again = await releaseProduction(platform, { branchId, model: "nfe" });
    expect(again.status).toBe("released");
  });

  it("rascunho criado em homologação e transmitido em produção: o documento passa a dizer produção e não vale como prova", async () => {
    const adminCtx = await refs.ctxFor("admin", "shopping");
    const branchId = refs.branches.shopping.id;
    const draft = await saveNfe(adminCtx, nfeInput(branchId), { idemKey: "lib-rascunho-hom", transmit: false });
    expect(draft.environment).toBe("homologacao");
    await saveFiscalConfig(adminCtx, branchId, { environment: "producao" });
    const sent = await retransmit(adminCtx, draft.id);
    await saveFiscalConfig(adminCtx, branchId, { environment: "homologacao" });
    expect(sent.status).toBe("authorized");
    expect(sent.environment).toBe("producao");
    const proofs = await proofNotes(store, refs.company.id, refs.company, refs.branches.shopping, "nfe", "SP");
    expect(proofs.find((p) => p.id === draft.id)).toBeUndefined();
  });

  it("a liberação é do CNPJ que provou a homologação: filial que troca de CNPJ precisa de nova liberação", async () => {
    const branchId = refs.branches.matriz.id;
    expect(await emissionRefusal(store, { companyId: refs.company.id, branchId, model: "nfe", uf: "SP", cnpj: CNPJ.matriz, environment: "producao" })).toBeNull();
    const r = await emissionRefusal(store, { companyId: refs.company.id, branchId, model: "nfe", uf: "SP", cnpj: "99888777000166", environment: "producao" });
    expect(r?.message).toMatch(/liberada para o CNPJ 11222333000181, mas a filial agora emite com outro CNPJ/);
  });

  it("configuração fiscal da empresa: a filial emitente é achada pelo CNPJ quando é uma só; na dúvida, recusa", async () => {
    expect(await resolveEmitterBranch(store, refs.company.id, CNPJ.matriz)).toBe(refs.branches.matriz.id);
    expect(await resolveEmitterBranch(store, refs.company.id, "99888777000166")).toBeNull();
    expect(await resolveEmitterBranch(store, refs.company.id, "")).toBeNull();
    // duas filiais emitindo com o mesmo CNPJ: não dá para saber qual é
    const original = await store.get("branches", refs.branches.shopping.id);
    await store.update("branches", refs.branches.shopping.id, { cnpj: CNPJ.matriz });
    expect(await resolveEmitterBranch(store, refs.company.id, CNPJ.matriz)).toBeNull();
    await store.update("branches", refs.branches.shopping.id, { cnpj: original!.cnpj });
  });

  it("a tabela de liberações é da plataforma: a empresa só lê a própria e ela fica fora do backup", async () => {
    const scoped = scopeStore(store, refs.company.id);
    const id = releaseId(refs.company.id, refs.branches.matriz.id, "nfe");
    expect((await scoped.get("fiscal_production_releases", id))?.status).toBe("released");
    await expect(scoped.update("fiscal_production_releases", id, { status: "released", uf: "RJ" })).rejects.toThrow(/só pela plataforma/);
    await expect(scoped.create("fiscal_production_releases", { companyId: refs.company.id, branchId: "x", model: "nfe", uf: "SP", status: "released" })).rejects.toThrow(/só pela plataforma/);
    expect(read("src/domain/backup.ts")).toMatch(/SELF_EXCLUDED = new Set\(\[[^\]]*"fiscal_production_releases"/);
    // com a loja pelo armazenamento da empresa (como na tela), a emissão continua lendo a liberação
    expect(await emissionRefusal(scoped, { companyId: refs.company.id, branchId: refs.branches.matriz.id, model: "nfe", uf: "SP", cnpj: CNPJ.matriz, environment: "producao" })).toBeNull();
  });

  it("NFC-e com QR Code versão 2 sem CSC: o teste de conexão não basta para liberar", async () => {
    const ctx = await platformCtx("shopping");
    const c = await releaseConditions(ctx, refs.branches.shopping.id, "nfce", { ok: false, message: "CSC não configurado", detail: { provider: "sefaz", environment: "producao", uf: "SP", nfe: "107", nfce: "107", nfceQrOk: false } });
    expect(c.conditions.find((x) => x.key === "connection")?.ok).toBe(false);
    const ok = await releaseConditions(ctx, refs.branches.shopping.id, "nfce", { ok: true, message: "ok", detail: { provider: "sefaz", environment: "homologacao", uf: "SP", nfe: "107", nfce: "107", nfceQrOk: true } });
    expect(ok.conditions.find((x) => x.key === "connection")?.ok).toBe(true);
    // teste feito em outra UF não vale para esta filial
    const other = await releaseConditions(ctx, refs.branches.shopping.id, "nfce", { ok: true, message: "ok", detail: { provider: "sefaz", environment: "homologacao", uf: "RJ", nfe: "107", nfce: "107", nfceQrOk: true } });
    expect(other.conditions.find((x) => x.key === "connection")?.ok).toBe(false);
  });
});

describe("Santa Catarina: NFC-e recusada enquanto não houver programa homologado no estado", () => {
  it("emissão recusada nos dois ambientes, com mensagem clara; a NF-e de SC não é afetada", async () => {
    expect(Object.keys(NFCE_BLOCKED_UF)).toEqual(["SC"]);
    for (const environment of ["homologacao", "producao"] as const) {
      const r = await emissionRefusal(store, { companyId: refs.company.id, branchId: refs.branches.matriz.id, model: "nfce", uf: "SC", environment });
      expect(r?.code).toBe("UF_NAO_ATENDIDA");
      expect(r?.message).toMatch(/Santa Catarina: a NFC-e está recusada/);
      expect(r?.message).toMatch(/programa de caixa homologado/);
    }
    expect(await emissionRefusal(store, { companyId: refs.company.id, branchId: refs.branches.matriz.id, model: "nfe", uf: "SC", environment: "homologacao" })).toBeNull();
  });

  it("filial em SC: o emissor recusa a NFC-e, a liberação da NFC-e é recusada e o teste de conexão avisa", async () => {
    const branchId = refs.branches.shopping.id;
    const adminCtx = await refs.ctxFor("admin", "shopping");
    const original = await store.get("branches", branchId);
    await store.update("branches", branchId, { uf: "SC", address: { ...original!.address, uf: "SC" } });
    try {
      const cfg = await getFiscalConfig(store, refs.company.id, branchId);
      const before = hits("nfeautorizacao4.asmx");
      const res = await providerFor(store, cfg)!.send("nfce", "lib-nfce-sc", { cnpj_emitente: CNPJ.shopping, numero: 1 });
      expect(res.status).toBe("error");
      expect(res.statusCode).toBe("UF_NAO_ATENDIDA");
      expect(hits("nfeautorizacao4.asmx")).toBe(before);
      // o teste de conexão avisa, mas não reprova: a NF-e de SC não é afetada
      const t = await testFiscalConnection(adminCtx, branchId);
      expect(t.ok).toBe(true);
      expect(t.status).toBe("operational");
      expect(t.message).toMatch(/Santa Catarina: a NFC-e está recusada/);
      const e = await releaseProduction(await platformCtx("shopping"), { branchId, model: "nfce", accountantName: "Carlos Contador", accountantOkDate: "2026-12-18" }).catch((x) => x);
      expect(e.message).toMatch(/Não liberado.*Santa Catarina/);
    } finally {
      await store.update("branches", branchId, { uf: original!.uf, address: original!.address });
    }
  });
});

describe("permissão, tela e textos", () => {
  it("permissão própria, só da plataforma e fora de todos os modelos de perfil; rota mapeada e no menu", () => {
    expect(SPECIAL_ACTIONS.map((a) => a.key)).toContain("fiscal.production_release");
    expect(PLATFORM_ACTIONS).toContain("fiscal.production_release");
    for (const t of [...DEFAULT_ROLES, ...FIRM_ROLES, ...PARTNER_ROLES]) expect(t.actions).not.toContain("fiscal.production_release");
    expect(MODULES_CATALOG.some((m) => m.surfaces.permissions?.includes("fiscal.production_release"))).toBe(true);
    expect(modulesForPath("/administracao/liberacao-fiscal")?.modules.length).toBeGreaterThan(0);
    expect(read("src/components/shell/nav.ts").match(/\/administracao\/liberacao-fiscal", label: "Liberação da produção fiscal \(plataforma\)", module: "admin", icon: "ShieldCheck", action: "fiscal.production_release"/g)?.length).toBe(2);
  });

  it("a tela é só do administrador da plataforma, pede a empresa cliente e mostra as condições e as provas", () => {
    const page = read("src/app/(app)/administracao/liberacao-fiscal/page.tsx");
    expect(page).toContain("!s.user.isAdmin || !canDo(s.user, RELEASE_ACTION)");
    expect(page).toContain("s.company.isPlatform");
    expect(page).toContain("releaseOverview(s.ctx)");
    expect(page).toContain("Produção liberada");
    expect(page).toContain("Primeira nota de produção desta filial");
    const forms = read("src/app/(app)/administracao/liberacao-fiscal/forms.tsx");
    expect(forms).toContain("Contador que deu o OK");
    expect(forms).toContain("Motivo da revogação");
    expect(forms).not.toMatch(/passou|homologado\?/i); // ninguém digita "passou"
    const actions = read("src/app/(app)/administracao/liberacao-fiscal/actions.ts");
    expect(actions.match(/entitlement: "plataforma.administracao"/g)?.length).toBe(2);
  });

  it("a tela lista as filiais com a situação de cada modelo", async () => {
    const rows = await releaseOverview(await platformCtx());
    const matriz = rows.find((r) => r.branchId === refs.branches.matriz.id)!;
    expect(matriz.uf).toBe("SP");
    expect(matriz.provider).toBe("sefaz");
    expect(matriz.models.map((m) => m.model)).toEqual(["nfe", "nfce"]);
    expect(matriz.models.find((m) => m.model === "nfe")!.release?.status).toBe("released");
  });
});

describe("catálogo: 04.01 e 04.02", () => {
  const catalog = JSON.parse(read("docs/MODULE_CATALOG/catalogo-modulos-erp-v2.json"));
  const node = (code: string) => catalog.items.find((n: any) => n.code === code);

  it("as notas dizem o que OP quer dizer depois dos testes; a do 04.02 cita Santa Catarina e o contador", () => {
    for (const code of ["04.01", "04.02"]) {
      expect(node(code).notes).toMatch(/"OP" quer dizer homologação provada; a produção é liberada por loja/);
      expect(node(code).devStatus).toBe("EXT"); // nenhuma situação muda antes do teste real
    }
    expect(node("04.01").notes).toMatch(/teste de conexão com resposta 107/);
    expect(node("04.02").notes).toMatch(/Santa Catarina: NFC-e recusada/);
    expect(node("04.02").notes).toMatch(/nome do contador que deu o OK e a data/);
  });
});
