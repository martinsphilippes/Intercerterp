import { describe, it, expect, beforeEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrap: async () => undefined }));
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { listAll } from "@/lib/db";
import type { MemoryStore } from "@/lib/db/memory-store";
import { addDays, today } from "@/lib/dates";
import { createTitle, settleInstallment } from "@/domain/finance";
import { createCompanyWithDefaults } from "@/domain/setup";
import { applyChanges } from "@/domain/modules/changes";
import { takeBaseline } from "@/domain/modules/baseline";
import { systemCtx } from "@/lib/core/ctx";
import { CREDIARIO_PDV_MODULE, crediarioPdvOn, moduleDecision } from "@/lib/server/modules";
import { CATALOG_V2_VERSION, INCLUDED_IN, UNITS_V2 } from "@/lib/modules/units-v2.generated";
import { MODULE_MAP } from "@/lib/modules/catalog";

/**
 * Etapa 8, item 5 (decisão do titular): o crediário é vendido à parte. O 18.25 sai do 07.01 e vem dentro do 07.27
 * ("Crediário: venda e recebimento de parcelas no PDV", exige 07.01 e 18.02). Sem o 07.27, a forma de pagamento
 * crediário não aparece no PDV; parcela já vendida continua recebível em Financeiro › Contas a receber.
 */

const root = path.join(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
const catalog = JSON.parse(read("docs/MODULE_CATALOG/catalogo-modulos-erp-v2.json"));
const node = (code: string) => catalog.items.find((n: any) => n.code === code);
const who = { actor: "teste@interos", actorType: "interos" as const, reason: "Teste automatizado" };

let store: MemoryStore;
let refs: DemoRefs;

beforeEach(async () => {
  store = freshStore();
  refs = await seedBase(store);
});

describe("crediário no PDV é a unidade 07.27", () => {
  it("empresa sem controle de módulos (anterior): segue com o crediário no PDV", async () => {
    const ctx = systemCtx(store, refs.company.id);
    expect(await crediarioPdvOn(ctx, refs.company)).toBe(true);
  });

  it("sem o 07.27 o crediário não é forma de pagamento do PDV; o PDV e o Contas a receber seguem; outra empresa não muda", async () => {
    const other = (await createCompanyWithDefaults(store, { name: "Outra Loja Ficticia Ltda", cnpj: "22222222000191", key: "outra" })).company;
    await takeBaseline(store, refs.company.id);
    await applyChanges(store, { companyId: refs.company.id, changes: [{ module: CREDIARIO_PDV_MODULE, action: "disable" }], mode: "enforced" }, who);
    const ctx = systemCtx(store, refs.company.id);
    expect(await crediarioPdvOn(ctx, refs.company)).toBe(false);
    expect((await moduleDecision(ctx, refs.company, "vendas.pdv")).level).toBe("full");
    expect((await moduleDecision(ctx, refs.company, "financeiro.contas_receber")).level).toBe("full");
    expect(await crediarioPdvOn(systemCtx(store, other.id), other)).toBe(true);
    // religar devolve o crediário ao PDV
    await applyChanges(store, { companyId: refs.company.id, changes: [{ module: CREDIARIO_PDV_MODULE, action: "enable" }], mode: "enforced" }, who);
    expect(await crediarioPdvOn(ctx, refs.company)).toBe(true);
  });

  it("a tela de pagamento do PDV esconde o crediário e a conclusão da venda recusa, pelos dois caminhos", () => {
    const page = read("src/app/(app)/pdv/pagamento/page.tsx");
    expect(page).toContain("crediarioPdvOn(s.ctx, s.company)");
    expect(page).toMatch(/m\.kind !== "crediario" \|\| crediarioOn/);
    const actions = read("src/app/(app)/pdv/actions.ts");
    expect(actions).toMatch(/m\.kind === "crediario"\) && !\(await crediarioPdvOn\(s\.ctx, s\.company\)\)/);
    expect(actions).toContain("Venda no crediário indisponível");
  });

  it("parcela já vendida continua sendo recebida no Financeiro com o 07.27 desligado; nada é apagado", async () => {
    const admin = await refs.ctxFor("admin", "matriz");
    const c = refs.customers[Object.keys(refs.customers)[0]];
    const t = await createTitle(admin, {
      kind: "receivable", partyType: "customer", partyId: c.id, partyName: c.name, description: "Crediário já vendido", originType: "manual", issueDate: addDays(today(), -30), competenceDate: addDays(today(), -30),
      installments: [{ dueDate: addDays(today(), 5), amount: 10000 }], idemKey: "test:cred-antigo", branchId: refs.branches.matriz.id,
    });
    const before = (await listAll(store, "titles")).length;
    await takeBaseline(store, refs.company.id);
    await applyChanges(store, { companyId: refs.company.id, changes: [{ module: CREDIARIO_PDV_MODULE, action: "disable" }], mode: "enforced" }, who);
    expect(await crediarioPdvOn(systemCtx(store, refs.company.id), refs.company)).toBe(false);
    const inst = (await listAll(store, "installments", { filters: [["eq", "titleId", t.id]] }))[0];
    const bank = Object.values(refs.accounts)[0].id;
    const s = await settleInstallment(admin, { installmentId: inst.id, date: today(), principal: 10000, accountId: bank, idemKey: "test:baixa-cred-antigo" });
    expect(s.principal).toBe(10000);
    expect((await store.getOrThrow("installments", inst.id)).status).toBe("paid");
    expect((await listAll(store, "titles")).length).toBe(before);
  });
});

describe("catálogo: 18.25 dentro do 07.27", () => {
  it("18.25 sai do 07.01 e vem no 07.27, que muda de nome e mantém código, slug e dependências", () => {
    expect(String(CATALOG_V2_VERSION).split("-")[0].split(".").map(Number).reduce((a, n) => a * 1000 + n, 0)).toBeGreaterThanOrEqual(2008012);
    expect(node("18.25").includedIn).toBe("07.27");
    expect(INCLUDED_IN["18.25"]).toBe("07.27");
    expect(node("18.25").devStatus).toBe("OP");
    const u = node("07.27");
    expect(u.name).toBe("Crediário: venda e recebimento de parcelas no PDV");
    expect(u.slug).toBe("pdv.recebimento_parcelas_crediario_pdv");
    expect(u.commercialUnit).toBe("07.27");
    expect(u.dependencies.required).toEqual(["07.01", "18.02"]);
    expect(u.sellable).toBe(true);
    const unit = UNITS_V2.find((x) => x.code === "07.27")!;
    expect(unit.v1Key).toBe(CREDIARIO_PDV_MODULE);
    expect(unit.name).toBe("Crediário: venda e recebimento de parcelas no PDV");
    expect(MODULE_MAP.get(CREDIARIO_PDV_MODULE)!.name).toBe("Crediário: venda e recebimento de parcelas no PDV");
    // o 07.01 continua unidade vendável, sem o crediário dentro
    expect(node("07.01").commercialUnit).toBe("07.01");
    expect(catalog.items.filter((n: any) => n.includedIn === "07.01").map((n: any) => n.code)).not.toContain("18.25");
  });
});
