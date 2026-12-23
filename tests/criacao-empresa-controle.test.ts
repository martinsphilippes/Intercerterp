import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { freshStore } from "./helpers";
import { detId, listAll } from "@/lib/db";
import type { MemoryStore } from "@/lib/db/memory-store";
import { scopeStore } from "@/lib/db/scoped-store";
import { toCtxUser } from "@/lib/auth/users";
import type { Ctx } from "@/lib/core/ctx";
import { createCompanyWithDefaults } from "@/domain/setup";
import { createCompany } from "@/domain/companies";
import { createNode } from "@/domain/network";
import { baselineAllCompanies } from "@/domain/modules/baseline";
import { unfinishedCreation } from "@/domain/modules/company-setup";
import { decide, legacyModulesFor, loadCompanyModules } from "@/lib/modules/access";
import { provisionTenant } from "@/domain/tenancy/provisioning";
import { createInterosLinkCode } from "@/domain/tenancy/link-code";
import { startPilot } from "@/domain/release/pilot";
import { applyLicense } from "@/domain/licensing/license";
import { navFor } from "@/components/shell/nav";
import { modulesForPath } from "@/lib/modules/surfaces";

/** §92: toda empresa nova nasce com controle de módulos, e a criação que parou no meio continua sem duplicar. */
let store: MemoryStore;
let platform: Ctx;
let seq = 0;
/** CNPJ válido e único de teste. */
function nextCnpj() {
  const d = `2040${String(++seq).padStart(4, "0")}0001`.split("").map(Number);
  for (const w of [[5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]]) {
    const r = w.reduce((a, x, k) => a + d[k] * x, 0) % 11;
    d.push(r < 2 ? 0 : 11 - r);
  }
  return d.join("");
}
const MODULES = ["cadastros.produtos", "caixa.operacao", "vendas.pdv"];
const choice = { control: "modules" };

beforeAll(async () => {
  store = freshStore();
  const plat = await createCompanyWithDefaults(store, { name: "Intercert Plataforma", kind: "certification", key: "plat" });
  await store.update("companies", plat.company.id, { isPlatform: true });
  const u = await store.create("users", { name: "Equipe da plataforma", email: "plataforma@intercert.test", login: "plataforma", status: "active", isAdmin: true, companyIds: [], branchIds: [] });
  platform = { store: scopeStore(store, plat.company.id), companyId: plat.company.id, branchId: plat.branch.id, user: await toCtxUser(store, u, plat.company.id) };
});

/** Derruba a primeira gravação que casar (como uma queda do servidor no meio) e devolve o erro. */
async function crashOn(op: "create" | "update", collection: string, fn: () => Promise<unknown>) {
  const original = store[op].bind(store) as (...a: any[]) => Promise<any>;
  let done = false;
  const spy = vi.spyOn(store, op as "create").mockImplementation((async (c: string, ...rest: any[]) => {
    if (c === collection && !done) {
      done = true;
      throw new Error("queda simulada");
    }
    return original(c, ...rest);
  }) as any);
  try {
    await expect(fn()).rejects.toThrow(/queda simulada/);
  } finally {
    spy.mockRestore();
  }
  expect(done).toBe(true);
}
const byCnpj = (cnpj: string) => listAll(store, "companies", { filters: [["eq", "cnpj", cnpj]] });
const enabled = async (id: string) => Object.keys((await loadCompanyModules(store, id))!.modules).sort();
const count = async (c: string, companyId: string) => (await listAll(store, c, { filters: [["eq", "companyId", companyId]] })).length;

describe("Administração › Empresas", () => {
  it("sem escolha não cria nada; com controle exige ao menos um módulo", async () => {
    const cnpj = nextCnpj();
    await expect(createCompany(platform, { name: "Sem escolha", cnpj, modules: [], moduleChoice: { control: null } })).rejects.toThrow(/Escolha os módulos/);
    await expect(createCompany(platform, { name: "Sem escolha", cnpj, modules: [], moduleChoice: choice })).rejects.toThrow(/ao menos um módulo/);
    expect(await byCnpj(cnpj)).toHaveLength(0);
    const { company } = await createCompany(platform, { name: "Com escolha", cnpj, modules: MODULES, moduleChoice: choice });
    expect(await loadCompanyModules(store, company.id)).toMatchObject({ mode: "enforced", version: 1 });
    expect(await enabled(company.id)).toEqual([...MODULES].sort());
    expect(await unfinishedCreation(store, company.id)).toBeNull();
  });

  it("sem controle: só o administrador da plataforma, com motivo, e fica no histórico", async () => {
    const cnpj = nextCnpj();
    const none = (reason?: string) => ({ name: "Livre", cnpj, modules: [], moduleChoice: { control: "none", reason } });
    await expect(createCompany(platform, none())).rejects.toThrow(/motivo/);
    await expect(createCompany(platform, none("curto"))).rejects.toThrow(/motivo/);
    const prev = process.env.MULTIEMPRESA_ISOLAMENTO;
    process.env.MULTIEMPRESA_ISOLAMENTO = "observar";
    try {
      const common = { ...platform, user: { ...platform.user, isAdmin: false, permissions: { admin: { view: true, create: true, edit: true } } as any } };
      await expect(createCompany(common, none("Migração combinada com o cliente"))).rejects.toThrow(/administrador da plataforma/);
    } finally {
      if (prev === undefined) delete process.env.MULTIEMPRESA_ISOLAMENTO;
      else process.env.MULTIEMPRESA_ISOLAMENTO = prev;
    }
    expect(await byCnpj(cnpj)).toHaveLength(0);
    const { company } = await createCompany(platform, none("Migração combinada com o cliente"));
    const doc = await loadCompanyModules(store, company.id);
    expect(doc!.mode).toBe("legacy");
    expect(decide(doc, "vendas.pdv").level).toBe("full");
    const changes = await listAll(store, "module_changes", { filters: [["eq", "companyId", company.id], ["eq", "version", 1]] });
    expect(changes[0]).toMatchObject({ actor: "Equipe da plataforma" });
    expect(changes[0].reason).toMatch(/sem controle de módulos: Migração combinada/);
    const logs = await listAll(store, "audit_logs", { filters: [["eq", "companyId", company.id], ["eq", "action", "company.create"]] });
    expect(logs[0]).toMatchObject({ reason: "Migração combinada com o cliente" });
    expect(logs[0].summary).toMatch(/SEM controle/);
  });

  it.each([["create", "branches"], ["create", "price_tables"], ["create", "settings"], ["update", "companies"], ["update", "branches"]] as const)("queda em %s %s: fica com controle e só o básico; repetir continua sem duplicar", async (op, collection) => {
    const cnpj = nextCnpj();
    const input = { name: `Queda ${collection}`, cnpj, ie: "123456", modules: MODULES, moduleChoice: choice };
    await crashOn(op, collection, () => createCompany(platform, input));
    const [half] = await byCnpj(cnpj);
    expect(await loadCompanyModules(store, half.id)).toMatchObject({ mode: "enforced", version: 0, modules: {} });
    expect(decide(await loadCompanyModules(store, half.id), "vendas.pdv").level).toBe("none");
    // a rotina da noite não tira o controle
    await baselineAllCompanies(store);
    expect(await loadCompanyModules(store, half.id)).toMatchObject({ mode: "enforced", version: 0 });
    // outro tipo é recusado; o mesmo cadastro continua
    await expect(createCompany(platform, { ...input, kind: "accounting", modules: ["contabil.carteira"] })).rejects.toThrow(/mesmo tipo/);
    const { company } = await createCompany(platform, input);
    expect(company.id).toBe(half.id);
    expect(company.ie).toBe("123456");
    expect(await byCnpj(cnpj)).toHaveLength(1);
    expect(await enabled(company.id)).toEqual([...MODULES].sort());
    expect([await count("branches", company.id), await count("warehouses", company.id), await count("price_tables", company.id)]).toEqual([1, 2, 1]);
    // concluída: o CNPJ volta a ser recusado
    await expect(createCompany(platform, input)).rejects.toThrow(/CNPJ/);
  });
});

describe("empresa pela metade", () => {
  it("não entra no piloto nem gera código do Interos até a criação terminar; depois, sim", async () => {
    const cnpj = nextCnpj();
    const input = { name: "Metade", cnpj, modules: MODULES, moduleChoice: choice };
    await crashOn("create", "price_tables", () => createCompany(platform, input));
    const [half] = await byCnpj(cnpj);
    const ctx = { ...platform, store: scopeStore(store, half.id), companyId: half.id, branchId: null };
    await expect(startPilot(ctx, { codes: ["04.01"], reason: "teste da nota" })).rejects.toThrow(/não terminou/);
    await expect(createInterosLinkCode(ctx)).rejects.toThrow(/não terminou/);
    await createCompany(platform, input);
    expect((await createInterosLinkCode(ctx)).code).toBeTruthy();
  });

  it("sem CNPJ, uma homônima já concluída não atrapalha a retomada (tela e rede)", async () => {
    const alfa = { name: "Alfa", modules: MODULES, moduleChoice: choice };
    await crashOn("create", "price_tables", () => createCompany(platform, alfa));
    await createCompany(platform, { name: "Alfa", cnpj: nextCnpj(), modules: MODULES, moduleChoice: choice });
    await createCompany(platform, { ...alfa, name: "ALFA" });
    expect((await listAll(store, "companies")).filter((c) => c.name === "Alfa")).toHaveLength(2);
    await createCompany(platform, { name: "Beta", cnpj: nextCnpj(), modules: MODULES, moduleChoice: choice });
    const beta = { parentNodeId: null, level: "master" as const, company: { name: "Beta" }, admin: { name: "Beta", email: "beta@rede.test" } };
    await crashOn("create", "cert_network_nodes", () => createNode(platform, beta));
    await createNode(platform, beta);
    expect((await listAll(store, "companies")).filter((c) => c.name === "Beta")).toHaveLength(2);
  });
});

describe("Rede de certificação", () => {
  const input = (key: string, cnpj: string) => ({ parentNodeId: null, level: "master" as const, uf: "CE", cityName: key, company: { name: `${key} Certificação`, cnpj }, admin: { name: `Admin ${key}`, email: `${key.toLowerCase()}@rede.test` } });

  it("parceiro novo nasce com controle e com os módulos do tipo dele, e o menu continua inteiro", async () => {
    const { company } = await createNode(platform, input("Norte", nextCnpj()));
    const doc = await loadCompanyModules(store, company.id);
    expect(doc).toMatchObject({ mode: "enforced", version: 1 });
    expect(await enabled(company.id)).toEqual([...legacyModulesFor("certification")].sort());
    for (const kind of ["certification", "accounting"] as const) {
      const d = { companyId: "x", mode: "enforced" as const, version: 1, modules: Object.fromEntries(legacyModulesFor(kind).map((k) => [k, { state: "enabled" }])) } as any;
      for (const item of navFor(kind).flatMap((g) => g.items)) {
        const owners = modulesForPath(item.href)?.modules ?? [];
        if (owners.length) expect(owners.some((k) => decide(d, k, kind).level === "full"), `${kind} ${item.href}`).toBe(true);
      }
    }
  });

  it.each(["roles", "users", "cert_network_nodes", "company_relations"])("queda em %s: repetir continua, com um usuário, um lugar na rede e convite", async (collection) => {
    const cnpj = nextCnpj();
    const i = input(`Rede-${collection.replace(/_/g, "")}`, cnpj);
    await crashOn("create", collection, () => createNode(platform, i));
    const [half] = await byCnpj(cnpj);
    expect(await loadCompanyModules(store, half.id)).toMatchObject({ mode: "enforced", version: 0, modules: {} });
    if (collection !== "roles" && collection !== "users") await expect(createNode(platform, { ...i, admin: { name: "Outro", email: "outro@rede.test" } })).rejects.toThrow(/mesmo e-mail/);
    await expect(createNode(platform, { ...i, level: "regional" })).rejects.toThrow();
    const r = await createNode(platform, i);
    expect(r.company.id).toBe(half.id);
    expect(r.invite?.link).toBeTruthy();
    expect(await byCnpj(cnpj)).toHaveLength(1);
    expect(await listAll(store, "users", { filters: [["eq", "email", i.admin.email]] })).toHaveLength(1);
    expect(await listAll(store, "cert_network_nodes", { filters: [["eq", "nodeCompanyId", half.id]] })).toHaveLength(1);
    expect(await loadCompanyModules(store, half.id)).toMatchObject({ mode: "enforced", version: 1 });
    await expect(createNode(platform, i)).rejects.toThrow(/já/);
  });
});

describe("Interos: a API não muda", () => {
  const actor = { clientId: "interos-teste", requestId: "req_teste", scopes: [] } as any;
  const body = (conta: string, cnpj: string) => ({
    contaInterosId: conta,
    empresa: { razaoSocial: `Loja ${conta}`, cnpj, regimeTributario: "simples", endereco: { cep: "63010000", logradouro: "Rua A", numero: "1", bairro: "Centro", municipio: "Juazeiro do Norte", codigoMunicipioIbge: "2307304", uf: "CE" } },
    modulos: ["pdv", "estoque"], administrador: { nome: "Maria", email: `${conta}@loja.test` }, entregaConvite: "interos",
  });
  const license = (companyId: string, licenseVersion: number, extra = {}) => ({
    companyId, product: "erp-intercert" as const, licenseVersion, commercialStatus: "active" as const, issuedAt: new Date().toISOString(), controlMode: "enforced" as const,
    items: ["01.04", "07.01", "07.02", "08.04"].map((code) => ({ code, state: "active" as const })), ...extra,
  });

  it("cria a empresa e aplica a licença com controle ligado", async () => {
    const out = await provisionTenant(store, actor, body("conta-inteira", nextCnpj()), "https://erp.test");
    expect(out.status).toBe(201);
    const id = (out.view as any).idEmpresa;
    expect(await loadCompanyModules(store, id)).toMatchObject({ mode: "enforced", version: 1 });
    expect(await listAll(store, "module_changes", { filters: [["eq", "companyId", id]] })).toHaveLength(1);
    const r = await applyLicense(store, id, license(id, 1), { clientId: "interos-teste", source: "push" });
    expect(r.status).toBe("applied");
    const doc = await loadCompanyModules(store, id);
    expect(doc!.mode).toBe("enforced");
    expect(decide(doc, "vendas.devolucoes").level).toBe("full");
    expect(decide(doc, "estoque.transferencias").level).not.toBe("full");
  });

  it("criação interrompida: só o básico; a rotina da noite não libera nada; a retomada conclui sem duplicar", async () => {
    const b = body("conta-queda", nextCnpj());
    await crashOn("create", "warehouses", () => provisionTenant(store, actor, b, "https://erp.test"));
    const [half] = await byCnpj(b.empresa.cnpj);
    await baselineAllCompanies(store);
    // nem o piloto nem o código de vínculo atrapalham a retomada
    const ctx = { ...platform, store: scopeStore(store, half.id), companyId: half.id, branchId: null };
    await store.update("companies", half.id, { status: "active" });
    await expect(startPilot(ctx, { codes: ["04.01"], reason: "teste da nota" })).rejects.toThrow(/não terminou/);
    if (!half.interosAccountId) await expect(createInterosLinkCode(ctx)).rejects.toThrow(/não terminou/);
    await store.update("companies", half.id, { status: half.status });
    expect(await loadCompanyModules(store, half.id)).toMatchObject({ mode: "enforced", version: 0, modules: {} });
    // a tela não assume uma criação do Interos
    await expect(createCompany(platform, { name: "Pela tela", cnpj: b.empresa.cnpj, modules: MODULES, moduleChoice: choice })).rejects.toThrow(/CNPJ/);
    const out = await provisionTenant(store, actor, b, "https://erp.test");
    expect((out.view as any).idEmpresa).toBe(half.id);
    expect(await byCnpj(b.empresa.cnpj)).toHaveLength(1);
    expect(await loadCompanyModules(store, half.id)).toMatchObject({ mode: "enforced", version: 1 });
    expect(await count("branches", half.id)).toBe(1);
  });

  it("empresa antiga, de uma criação que caiu antes desta regra, nunca é assumida", async () => {
    const b = body("conta-antiga", nextCnpj());
    const { company } = await createCompanyWithDefaults(store, { key: "tenant:conta-antiga", name: "Loja antiga em uso", cnpj: b.empresa.cnpj });
    await expect(provisionTenant(store, actor, b, "https://erp.test")).rejects.toThrow(/CNPJ/);
    await baselineAllCompanies(store);
    await expect(provisionTenant(store, actor, b, "https://erp.test")).rejects.toThrow(/CNPJ/);
    expect(await store.get("companies", company.id)).toMatchObject({ name: "Loja antiga em uso", interosAccountId: company.interosAccountId ?? null });
  });

  it("licença que chega antes da retomada: vale só o contratado, nunca tudo", async () => {
    const b = body("conta-licenca", nextCnpj());
    await crashOn("create", "warehouses", () => provisionTenant(store, actor, b, "https://erp.test"));
    const [half] = await byCnpj(b.empresa.cnpj);
    expect((await applyLicense(store, half.id, license(half.id, 1, { controlMode: undefined }), { clientId: "interos-teste", source: "push" })).status).toBe("applied");
    const doc = await loadCompanyModules(store, half.id);
    expect(doc!.mode).toBe("enforced");
    expect(decide(doc, "vendas.pdv").level).toBe("full");
    expect(decide(doc, "fiscal.nfe").level).toBe("none");
  });

  it("empresa que já existia sem registro de módulos não é tocada pela criação", async () => {
    const { company } = await createCompanyWithDefaults(store, { name: "Antiga", key: "antiga" });
    await createCompanyWithDefaults(store, { name: "Antiga", key: "antiga", control: { actor: "x", actorType: "provisioning" } });
    expect(await loadCompanyModules(store, company.id)).toBeNull();
    expect(await store.get("module_changes", detId("modchg", company.id, 0))).toBeNull();
  });
});
