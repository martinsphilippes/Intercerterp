import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrap: async () => undefined }));

import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { freshStore } from "./helpers";
import type { Store } from "@/lib/db/types";
import { setServiceCredentials } from "@/lib/service/credentials";
import { resetServiceRateLimits } from "@/lib/service/http";
import { signBody } from "@/lib/service/signature";
import { createCompanyWithDefaults } from "@/domain/setup";
import { listAll } from "@/lib/db";
import { takeBaseline } from "@/domain/modules/baseline";
import { applyLicense } from "@/domain/licensing/license";
import { decide, loadCompanyModules } from "@/lib/modules/access";
import { UNITS_V2 } from "@/lib/modules/units-v2.generated";

/**
 * Pendência 2 da integração (docs/interos/credenciais.md): UM registro (`INTEROS_CREDENCIAIS`), UM formato de token
 * (`Bearer <id>.<segredo>`) nas três APIs, famílias de escopo separadas, restrição às empresas do piloto, assinatura
 * HMAC das gravações e rotação sem parada (credencial e segredo novos valendo junto com os antigos).
 */
const S = (c: string) => c.repeat(43);
const PROV = `interos-prov.${S("p")}`;
const PROV_PILOTO = `interos-prov-piloto.${S("q")}`;
const PROV_ASSINADA = `interos-prov-assinada.${S("r")}`;
const TORRE = `interos-torre.${S("t")}`;
const LIC = `interos-licencas.${S("l")}`;
const LIC_NOVA = `interos-licencas-2.${S("n")}`;
const SIGN_OLD = "a".repeat(40);
const SIGN_NEW = "b".repeat(40);

let store: Store;
let alfa: string;
let beta: string;

function creds(extra: Array<Record<string, any>> = []) {
  setServiceCredentials([
    { id: "interos-prov", escopos: ["provisionamento:leitura", "provisionamento:escrita"], segredo: S("p") },
    { id: "interos-prov-piloto", escopos: ["provisionamento:leitura", "provisionamento:escrita"], segredo: S("q"), empresas: [beta] },
    { id: "interos-prov-assinada", escopos: ["provisionamento:leitura", "provisionamento:escrita"], segredo: S("r"), assinatura: "TESTE_ASSINATURA_NOVA" },
    { id: "interos-torre", escopos: ["torre:resumo", "torre:detalhe"], segredo: S("t") },
    // rotação: a credencial antiga e a nova valem juntas; o segredo de assinatura também (lista com os dois nomes)
    { id: "interos-licencas", escopos: ["erp.license.read", "erp.license.write", "erp.usage.read"], segredo: S("l"), empresas: [beta], assinatura: ["TESTE_ASSINATURA_NOVA", "TESTE_ASSINATURA_ANTIGA"] },
    { id: "interos-licencas-2", escopos: ["erp.license.read", "erp.license.write", "erp.usage.read"], segredo: S("n"), empresas: [beta], assinatura: "TESTE_ASSINATURA_NOVA" },
    ...(extra as any[]),
  ]);
}

async function prov(method: "GET" | "POST", path: string, routeFile: string, token: string, opts: { body?: unknown; key?: string; params?: Record<string, string>; headers?: Record<string, string> } = {}) {
  const mod = await import(`@/app/api/interos/v1/${routeFile}/route`);
  const headers: Record<string, string> = { "content-type": "application/json", authorization: `Bearer ${token}`, ...(opts.headers ?? {}) };
  if (opts.key) headers["idempotency-key"] = opts.key;
  const res: Response = await mod[method](new NextRequest(`http://erp.test/api/interos/v1${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }), { params: Promise.resolve(opts.params ?? {}) });
  return { status: res.status, body: await res.json() };
}

beforeAll(async () => {
  store = freshStore();
  alfa = (await createCompanyWithDefaults(store, { name: "Alfa Credenciais Ltda", cnpj: "45723174000110", key: "cred-alfa" })).company.id;
  beta = (await createCompanyWithDefaults(store, { name: "Beta Credenciais Ltda", cnpj: "11222333000181", key: "cred-beta" })).company.id;
  // as duas empresas vinculadas ao Interos (aparecem na lista do provisionamento)
  await store.update("companies", alfa, { interosAccountId: "acc-cred-alfa" });
  await store.update("companies", beta, { interosAccountId: "acc-cred-beta" });
});

beforeEach(() => {
  resetServiceRateLimits();
  process.env.TESTE_ASSINATURA_ANTIGA = SIGN_OLD;
  process.env.TESTE_ASSINATURA_NOVA = SIGN_NEW;
  creds();
});

afterEach(() => {
  delete process.env.TESTE_ASSINATURA_ANTIGA;
  delete process.env.TESTE_ASSINATURA_NOVA;
});

describe("um esquema de credencial nas três APIs", () => {
  it("o mesmo formato de token autentica provisionamento, Torre e licenças; cada família só na sua API", async () => {
    const st = await prov("GET", "/status", "status", LIC);
    expect(st.status).toBe(200);
    expect(st.body.cliente).toMatchObject({ id: "interos-licencas", familia: "licencas", empresas: [beta], assinaturaExigida: true });
    expect((await prov("GET", "/status", "status", TORRE)).body.cliente.familia).toBe("torre");

    // licenças não provisiona nem consulta a Torre
    expect((await prov("GET", "/empresas", "empresas", LIC)).status).toBe(403);
    expect((await prov("GET", `/empresas/${beta}/torre/resumo`, "empresas/[idEmpresa]/torre/resumo", LIC, { params: { idEmpresa: beta } })).status).toBe(403);
    // provisionamento e Torre não leem licenças
    const lic = await import("@/app/api/interos/v2/companies/[companyId]/license/route");
    for (const t of [PROV, TORRE]) {
      const r = await lic.GET(new Request("http://erp.test/x", { headers: { authorization: `Bearer ${t}` } }), { params: Promise.resolve({ companyId: beta }) });
      expect(r.status).toBe(403);
      expect((await r.json()).error.code).toBe("insufficient_scope");
    }
    // e a credencial de licenças lê a licença da empresa do piloto
    const ok = await lic.GET(new Request("http://erp.test/x", { headers: { authorization: `Bearer ${LIC}` } }), { params: Promise.resolve({ companyId: beta }) });
    expect(ok.status).toBe(200);
  });

  it("credencial com escopos de duas famílias é recusada inteira", async () => {
    creds([{ id: "interos-mista", escopos: ["provisionamento:leitura", "erp.license.read"], segredo: S("m") }]);
    expect((await prov("GET", "/status", "status", `interos-mista.${S("m")}`)).status).toBe(401);
    expect((await prov("GET", "/status", "status", PROV)).status).toBe(200);
  });
});

describe("empresas do piloto (`empresas`)", () => {
  it("provisionamento restrito: só a empresa dele — não cria, não vincula, não lê nem altera outra", async () => {
    const other = await prov("GET", `/empresas/${alfa}`, "empresas/[idEmpresa]", PROV_PILOTO, { params: { idEmpresa: alfa } });
    expect(other.status).toBe(403);
    expect(other.body.erro.codigo).toBe("empresa_nao_permitida");
    const susp = await prov("POST", `/empresas/${alfa}/suspender`, "empresas/[idEmpresa]/suspender", PROV_PILOTO, { params: { idEmpresa: alfa }, key: "k-piloto-susp-01", body: { modo: "bloqueio", motivo: "teste" } });
    expect(susp.status).toBe(403);
    const criar = await prov("POST", "/empresas", "empresas", PROV_PILOTO, { key: "k-piloto-criar-01", body: { contaInterosId: "acc-x" } });
    expect(criar.status).toBe(403);
    expect(criar.body.erro.codigo).toBe("empresa_nao_permitida");
    const vincular = await prov("POST", "/empresas/vincular", "empresas/vincular", PROV_PILOTO, { key: "k-piloto-vinc-01", body: {} });
    expect(vincular.status).toBe(403);
    // a própria empresa responde; a lista só mostra ela
    expect((await prov("GET", `/empresas/${beta}`, "empresas/[idEmpresa]", PROV_PILOTO, { params: { idEmpresa: beta } })).status).toBe(200);
    const list = await prov("GET", "/empresas", "empresas", PROV_PILOTO);
    expect(list.body.itens.map((e: any) => e.idEmpresa)).toEqual([beta]);
    // a credencial sem restrição vê as duas
    const all = await prov("GET", "/empresas", "empresas", PROV);
    expect(all.body.itens.map((e: any) => e.idEmpresa).sort()).toEqual([alfa, beta].sort());
  });

  it("licenças restrita: outra empresa responde 403 company_not_allowed; a lista só mostra as do piloto", async () => {
    const lic = await import("@/app/api/interos/v2/companies/[companyId]/license/route");
    const r = await lic.GET(new Request("http://erp.test/x", { headers: { authorization: `Bearer ${LIC}` } }), { params: Promise.resolve({ companyId: alfa }) });
    expect(r.status).toBe(403);
    expect((await r.json()).error.code).toBe("company_not_allowed");
    const list = await (await import("@/app/api/interos/v2/companies/route")).GET(new Request("http://erp.test/x", { headers: { authorization: `Bearer ${LIC}` } }));
    expect((await list.json()).data.map((c: any) => c.companyId)).toEqual([beta]);
  });
});

describe("credencial de licenças sem `empresas` (produção): só as empresas ligadas ao Interos", () => {
  // como na produção: sem lista, com os escopos de licença e de módulos
  const LIC_PRD = `interos-licencas-prd.${S("w")}`;
  const LIC_GAMA = `interos-licencas-gama.${S("g")}`;
  // como a de produção, com escrita e assinatura
  const LIC_PRD_W = `interos-licencas-prd-w.${S("x")}`;
  let gama: string;
  const auth = (t: string) => ({ headers: { authorization: `Bearer ${t}` } });
  const licenseOf = async (token: string, companyId: string) => {
    const r = await (await import("@/app/api/interos/v2/companies/[companyId]/license/route")).GET(new Request("http://erp.test/x", auth(token)), { params: Promise.resolve({ companyId }) });
    return { status: r.status, body: await r.json() };
  };
  const v2List = async (token: string) => (await (await (await import("@/app/api/interos/v2/companies/route")).GET(new Request("http://erp.test/x", auth(token)))).json()).data.map((c: any) => c.companyId).sort();
  const v1List = async (token: string) => (await (await (await import("@/app/api/interos/v1/companies/route")).GET(new Request("http://erp.test/x", auth(token)))).json()).data.map((c: any) => c.companyId).sort();

  beforeAll(async () => {
    // empresa que já usa o ERP e ainda não foi vinculada ao Interos
    gama = (await createCompanyWithDefaults(store, { name: "Gama Sem Vínculo Ltda", cnpj: "60581234000100", key: "cred-gama" })).company.id;
  });
  beforeEach(() =>
    creds([
      { id: "interos-licencas-prd", escopos: ["erp.license.read", "erp.modules.read", "erp.usage.read"], segredo: S("w") },
      // credencial com lista (homologação): vale para a lista, vinculada ou não
      { id: "interos-licencas-gama", escopos: ["erp.license.read"], segredo: S("g"), empresas: [gama] },
      { id: "interos-licencas-prd-w", escopos: ["erp.license.read", "erp.license.write", "erp.modules.read", "erp.modules.write"], segredo: S("x"), assinatura: "TESTE_ASSINATURA_NOVA" },
    ]),
  );
  const ofGama = async (collection: string) => (await listAll(store, collection, { filters: [["eq", "companyId", gama]] })).length;

  it("lê e lista só as empresas ligadas; a não vinculada responde 404 como inexistente, na v2 e na v1 de módulos", async () => {
    expect((await licenseOf(LIC_PRD, alfa)).status).toBe(200);
    const denied = await licenseOf(LIC_PRD, gama);
    expect(denied.status).toBe(404);
    expect(denied.body.error.code).toBe("company_not_found");
    // mesma resposta de uma empresa que não existe: o Interos não descobre empresas não vinculadas
    const ghost = await licenseOf(LIC_PRD, "naoexiste");
    expect([ghost.status, ghost.body.error.code]).toEqual([404, "company_not_found"]);
    expect(await v2List(LIC_PRD)).toEqual([alfa, beta].sort());
    expect(await v1List(LIC_PRD)).toEqual([alfa, beta].sort());
    const mod = await (await import("@/app/api/interos/v1/companies/[companyId]/modules/route")).GET(new Request("http://erp.test/x", auth(LIC_PRD)), { params: Promise.resolve({ companyId: gama }) });
    expect(mod.status).toBe(404);
    expect((await mod.json()).error.code).toBe("company_not_found");
  });

  it("os pedidos de contratação da empresa não vinculada não aparecem para o Interos", async () => {
    await store.create("upsell_requests", { companyId: gama, userId: "u-gama", code: "05.02", module: "compras.cotacoes", note: "teste", status: "open" });
    await store.create("upsell_requests", { companyId: alfa, userId: "u-alfa", code: "05.02", module: "compras.cotacoes", note: "teste", status: "open" });
    const r = await (await import("@/app/api/interos/v2/upsell-requests/route")).GET(new Request("http://erp.test/x", auth(LIC_PRD)));
    const companies = (await r.json()).data.map((u: any) => u.companyId);
    expect(companies).toContain(alfa);
    expect(companies).not.toContain(gama);
  });

  it("a credencial com lista alcança a empresa da lista mesmo sem vínculo (homologação)", async () => {
    expect((await licenseOf(LIC_GAMA, gama)).status).toBe(200);
    expect((await licenseOf(LIC_GAMA, alfa)).status).toBe(403);
    expect(await v2List(LIC_GAMA)).toEqual([gama]);
  });

  it("gravações na empresa não vinculada respondem 404 e não gravam nada (licença assinada e aplicação de módulos)", async () => {
    const before = { events: await ofGama("interos_events"), history: await ofGama("license_history"), licenses: await ofGama("company_licenses"), ops: await ofGama("module_operations") };
    const lic = JSON.stringify({ licenseVersion: 1, companyId: gama, product: "erp-intercert", commercialStatus: "active", items: [{ code: "01.02", state: "active" }], issuedAt: new Date().toISOString() });
    const put = await (await import("@/app/api/interos/v2/companies/[companyId]/license/route")).PUT(
      new Request("http://erp.test/x", { method: "PUT", body: lic, headers: { authorization: `Bearer ${LIC_PRD_W}`, "content-type": "application/json", "x-interos-signature": signBody(SIGN_NEW, lic), "x-interos-event-id": `evt-gama-${crypto.randomBytes(4).toString("hex")}` } }),
      { params: Promise.resolve({ companyId: gama }) },
    );
    expect([put.status, (await put.json()).error.code]).toEqual([404, "company_not_found"]);
    const apply = JSON.stringify({ changes: [{ module: "fiscal.sped", action: "disable" }], reason: "teste" });
    const ap = await (await import("@/app/api/interos/v1/companies/[companyId]/modules/apply/route")).POST(
      new Request("http://erp.test/x", { method: "POST", body: apply, headers: { authorization: `Bearer ${LIC_PRD_W}`, "content-type": "application/json", "idempotency-key": "k-gama-apply-0001", "x-interos-actor": "teste", "x-interos-signature": signBody(SIGN_NEW, apply) } }),
      { params: Promise.resolve({ companyId: gama }) },
    );
    expect(ap.status).toBe(404);
    expect({ events: await ofGama("interos_events"), history: await ofGama("license_history"), licenses: await ofGama("company_licenses"), ops: await ofGama("module_operations") }).toEqual(before);
  });

  it("erros e operações da empresa não vinculada não aparecem para o Interos", async () => {
    const at = new Date().toISOString();
    await store.create("license_history", { companyId: gama, licenseVersion: 9, status: "rejected", source: "push", at, result: { plan: { rejectedItems: [] } } });
    await store.create("license_history", { companyId: alfa, licenseVersion: 9, status: "rejected", source: "push", at, result: { plan: { rejectedItems: [] } } });
    const errors = (await (await (await import("@/app/api/interos/v2/errors/route")).GET(new Request("http://erp.test/x", auth(LIC_PRD)))).json()).data.map((e: any) => e.companyId);
    expect(errors).toContain(alfa);
    expect(errors).not.toContain(gama);
    const opId = crypto.randomBytes(16).toString("hex");
    await store.create("module_operations", { clientId: "interos-licencas-prd", companyId: gama, status: "scheduled", scheduledFor: new Date(Date.now() + 86400000).toISOString(), request: {}, actor: "teste" }, opId);
    const op = await (await import("@/app/api/interos/v1/operations/[operationId]/route")).GET(new Request("http://erp.test/x", auth(LIC_PRD)), { params: Promise.resolve({ operationId: opId }) });
    expect([op.status, (await op.json()).error.code]).toEqual([404, "operation_not_found"]);
  });

  it("a lista de empresas não aplica a transição vencida de uma empresa não vinculada", async () => {
    const day = 86400000;
    const t0 = Date.now();
    await takeBaseline(store, gama);
    // licença gravada antes (por uma credencial com lista, por exemplo), com teste de 05.02 que vence amanhã
    const units = UNITS_V2.filter((u) => u.sellable && u.v1Key && !/^(contabil|rede|ecommerce)\./.test(u.v1Key)).map((u) => u.code);
    const items = [...units.filter((c) => c !== "05.02").map((code) => ({ code, state: "active" })), { code: "05.02", state: "trial", until: new Date(t0 + day).toISOString() }];
    const res = await applyLicense(store, gama, { licenseVersion: 1, companyId: gama, product: "erp-intercert", commercialStatus: "active", controlMode: "enforced", items, issuedAt: new Date(t0).toISOString() } as any, { clientId: "credencial-com-lista", source: "push" });
    expect(res.status).toBe("applied");
    expect(decide(await loadCompanyModules(store, gama), "compras.cotacoes").level).toBe("full");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(t0 + 10 * day));
      for (const route of ["@/app/api/interos/v2/companies/route", "@/app/api/interos/v1/companies/route"]) {
        const r = await (await import(route)).GET(new Request("http://erp.test/x", auth(LIC_PRD)));
        expect((await r.json()).data.map((c: any) => c.companyId)).not.toContain(gama);
      }
      // o teste vencido de 05.02 fica para a rotina do ERP ou para a próxima requisição da própria empresa
      expect(decide(await loadCompanyModules(store, gama), "compras.cotacoes").level).toBe("full");
    } finally {
      vi.useRealTimers();
    }
  });

  it("depois de vinculada (criada pelo Interos ou com o código do administrador), passa a ser alcançada", async () => {
    await store.update("companies", gama, { interosAccountId: "acc-cred-gama" });
    try {
      expect((await licenseOf(LIC_PRD, gama)).status).toBe(200);
      expect(await v2List(LIC_PRD)).toEqual([alfa, beta, gama].sort());
    } finally {
      await store.update("companies", gama, { interosAccountId: null });
    }
  });
});

describe("assinatura das gravações e rotação sem parada", () => {
  const put = async (token: string, body: string, headers: Record<string, string>) => {
    const lic = await import("@/app/api/interos/v2/companies/[companyId]/license/route");
    return lic.PUT(new Request("http://erp.test/x", { method: "PUT", body, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers } }), { params: Promise.resolve({ companyId: beta }) });
  };
  const evt = () => `evt-${crypto.randomBytes(6).toString("hex")}`;

  it("licenças: assinatura com o segredo novo OU o antigo vale durante a troca; outro segredo é recusado", async () => {
    const body = JSON.stringify({ licenseVersion: "x" });
    for (const secret of [SIGN_NEW, SIGN_OLD]) {
      const r = await put(LIC, body, { "x-interos-signature": signBody(secret, body), "x-interos-event-id": evt() });
      // passa da assinatura (o corpo é que é inválido)
      expect(r.status).not.toBe(401);
    }
    const bad = await put(LIC, body, { "x-interos-signature": signBody("c".repeat(40), body), "x-interos-event-id": evt() });
    expect(bad.status).toBe(401);
    expect((await bad.json()).error.code).toBe("signature_invalid");
    const none = await put(LIC, body, { "x-interos-event-id": evt() });
    expect((await none.json()).error.code).toBe("signature_required");
  });

  it("cada chamada v2 deixa uma linha de log sem segredo: token errado, 401 signature_invalid e o reenvio com o mesmo Event-Id", async () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const body = JSON.stringify({ licenseVersion: "x" });
      const id = evt();
      await put(`interos-licencas.${S("z")}`, body, { "x-interos-signature": signBody(SIGN_NEW, body), "x-interos-event-id": id });
      await put(LIC, body, { "x-interos-signature": signBody("c".repeat(40), body), "x-interos-event-id": id, "x-request-id": "erp-teste-log" });
      await put(LIC, body, { "x-interos-signature": signBody(SIGN_NEW, body), "x-interos-event-id": id });
      const raw = spy.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('"servico":"interos.v2"'));
      const lines = raw.map((l) => JSON.parse(l));
      expect(lines).toEqual([
        expect.objectContaining({ metodo: "PUT", rota: "/x", cliente: null, status: 401, codigo: "unauthenticated", evento: id }),
        expect.objectContaining({ metodo: "PUT", rota: "/x", cliente: "interos-licencas", status: 401, codigo: "signature_invalid", evento: id, requestId: "erp-teste-log" }),
        expect.objectContaining({ metodo: "PUT", rota: "/x", cliente: "interos-licencas", evento: id }),
      ]);
      // o reenvio passa da assinatura (o corpo é que é inválido)
      expect(lines[2].status).not.toBe(401);
      expect(typeof lines[2].ms).toBe("number");
      for (const secret of [S("z"), S("l"), SIGN_NEW, "c".repeat(40)]) expect(raw.join("\n")).not.toContain(secret);
    } finally {
      spy.mockRestore();
    }
  });

  it("credencial antiga e nova valem ao mesmo tempo; retirar a antiga não afeta a nova", async () => {
    const body = JSON.stringify({ licenseVersion: "x" });
    for (const t of [LIC, LIC_NOVA]) expect((await put(t, body, { "x-interos-signature": signBody(SIGN_NEW, body), "x-interos-event-id": evt() })).status).not.toBe(401);
    setServiceCredentials([{ id: "interos-licencas-2", escopos: ["erp.license.read", "erp.license.write"], segredo: S("n"), empresas: [beta], assinatura: "TESTE_ASSINATURA_NOVA" }]);
    expect((await put(LIC, body, { "x-interos-signature": signBody(SIGN_NEW, body), "x-interos-event-id": evt() })).status).toBe(401);
    expect((await put(LIC_NOVA, body, { "x-interos-signature": signBody(SIGN_NEW, body), "x-interos-event-id": evt() })).status).not.toBe(401);
  });

  it("licenças sem segredo de assinatura configurado: gravação recusada com 503 (nunca aceita sem assinatura)", async () => {
    delete process.env.TESTE_ASSINATURA_NOVA;
    delete process.env.TESTE_ASSINATURA_ANTIGA;
    const body = JSON.stringify({});
    const r = await put(LIC_NOVA, body, { "x-interos-signature": signBody(SIGN_NEW, body), "x-interos-event-id": evt() });
    expect(r.status).toBe(503);
    expect((await r.json()).error.code).toBe("signing_not_configured");
  });

  it("provisionamento com `assinatura`: gravação sem assinatura ou com assinatura errada é recusada; assinada passa", async () => {
    const payload = { modo: "somente_leitura", motivo: "teste de assinatura" };
    const raw = JSON.stringify(payload);
    const sem = await prov("POST", `/empresas/${beta}/suspender`, "empresas/[idEmpresa]/suspender", PROV_ASSINADA, { params: { idEmpresa: beta }, key: "k-assin-0001", body: payload });
    expect(sem.status).toBe(401);
    expect(sem.body.erro.codigo).toBe("assinatura_obrigatoria");
    const errada = await prov("POST", `/empresas/${beta}/suspender`, "empresas/[idEmpresa]/suspender", PROV_ASSINADA, { params: { idEmpresa: beta }, key: "k-assin-0002", body: payload, headers: { "x-interos-signature": signBody("c".repeat(40), raw) } });
    expect(errada.status).toBe(401);
    expect(errada.body.erro.codigo).toBe("assinatura_invalida");
    const certa = await prov("POST", `/empresas/${beta}/suspender`, "empresas/[idEmpresa]/suspender", PROV_ASSINADA, { params: { idEmpresa: beta }, key: "k-assin-0003", body: payload, headers: { "x-interos-signature": signBody(SIGN_NEW, raw) } });
    expect(certa.status).not.toBe(401);
    // leitura não exige assinatura
    expect((await prov("GET", `/empresas/${beta}`, "empresas/[idEmpresa]", PROV_ASSINADA, { params: { idEmpresa: beta } })).status).toBe(200);
  });
});

describe("variável adicional (`INTEROS_CREDENCIAIS_EXTRA`): credencial nova sem reescrever a principal", () => {
  const hash = (segredo: string) => `sha256:${crypto.createHash("sha256").update(segredo, "utf8").digest("hex")}`;
  const TEMP = `interos-prov-temp.${S("x")}`;
  const PROV_ESCOPOS = ["provisionamento:leitura", "provisionamento:escrita"];
  let delta: string;

  beforeAll(async () => {
    // empresa própria: as anteriores podem ter sido suspensas pelos testes de assinatura
    delta = (await createCompanyWithDefaults(store, { name: "Delta Reserva Ltda", cnpj: "73190524000166", key: "cred-delta" })).company.id;
    await store.update("companies", delta, { interosAccountId: "acc-cred-delta" });
  });

  afterEach(() => {
    delete process.env.INTEROS_CREDENCIAIS;
    delete process.env.INTEROS_CREDENCIAIS_EXTRA;
  });

  function fromEnv(extra: unknown) {
    setServiceCredentials(null);
    process.env.INTEROS_CREDENCIAIS = JSON.stringify([{ id: "interos-prov", escopos: PROV_ESCOPOS, hash: hash(S("p")) }]);
    process.env.INTEROS_CREDENCIAIS_EXTRA = typeof extra === "string" ? extra : JSON.stringify(extra);
  }

  it("vale junto com a principal, só nas empresas da lista, e convida um administrador novo; id repetido não redefine a principal", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      fromEnv([
        { id: "interos-prov-temp", escopos: PROV_ESCOPOS, hash: hash(S("x")), empresas: [delta] },
        { id: "interos-prov", escopos: PROV_ESCOPOS, hash: hash(S("z")) },
      ]);
      expect((await prov("GET", "/status", "status", PROV)).status).toBe(200);
      expect((await prov("GET", "/status", "status", TEMP)).status).toBe(200);
      // o segredo repetido da adicional não entra: a principal continua mandando no id
      expect((await prov("GET", "/status", "status", `interos-prov.${S("z")}`)).status).toBe(401);
      expect(warn.mock.calls.flat().join(" ")).toContain('"interos-prov" repetida em INTEROS_CREDENCIAIS_EXTRA');
      // a temporária só alcança a empresa da lista
      const fora = await prov("GET", `/empresas/${alfa}`, "empresas/[idEmpresa]", TEMP, { params: { idEmpresa: alfa } });
      expect(fora.status).toBe(403);
      expect(fora.body.erro.codigo).toBe("empresa_nao_permitida");
      // administrador novo com o link de ativação devolvido na primeira resposta (e só nela)
      const body = { administrador: { nome: "Administradora de reserva", email: "reserva@delta-reserva.example" }, entregaConvite: "interos" };
      const opts = { params: { idEmpresa: delta }, key: "k-temp-admin-0001", body };
      const r = await prov("POST", `/empresas/${delta}/administradores`, "empresas/[idEmpresa]/administradores", TEMP, opts);
      expect(r.status).toBe(201);
      expect(r.body.convite.link).toMatch(/\/convite\/[0-9a-f]{48}$/);
      const again = await prov("POST", `/empresas/${delta}/administradores`, "empresas/[idEmpresa]/administradores", TEMP, opts);
      expect(again.body.convite.link).toBeNull();
      expect(again.body.convite.linkRedigido).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it("adicional com JSON inválido não derruba a principal; sem a adicional, a temporária deixa de valer", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      fromEnv("{ não é json");
      expect((await prov("GET", "/status", "status", PROV)).status).toBe(200);
      expect((await prov("GET", "/status", "status", TEMP)).status).toBe(401);
      expect(warn.mock.calls.flat().join(" ")).toContain("INTEROS_CREDENCIAIS_EXTRA não é um JSON válido");
      fromEnv([{ id: "interos-prov-temp", escopos: PROV_ESCOPOS, hash: hash(S("x")), empresas: [delta] }]);
      expect((await prov("GET", "/status", "status", TEMP)).status).toBe(200);
      delete process.env.INTEROS_CREDENCIAIS_EXTRA;
      expect((await prov("GET", "/status", "status", TEMP)).status).toBe(401);
      expect((await prov("GET", "/status", "status", PROV)).status).toBe(200);
    } finally {
      warn.mockRestore();
    }
  });
});
