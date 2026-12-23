import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import type { Ctx } from "@/lib/core/ctx";
import type { Store } from "@/lib/db/types";
import { getFiscalConfig } from "@/domain/fiscal/service";
import { nfceValueRule } from "@/domain/fiscal/nfce-rules";
import { finalizeSale, type FinalizeSaleInput } from "@/domain/sales";
import { openSession } from "@/domain/cash";
import { provisionModules, validateSelection } from "@/domain/modules/baseline";
import { applyChanges, simulateChanges } from "@/domain/modules/changes";
import { companyModulesId, loadCompanyModules } from "@/lib/modules/access";
import { transitiveRequires } from "@/lib/modules/graph";
import { MODULES_CATALOG } from "@/lib/modules/catalog";
import { unitByCode } from "@/domain/licensing/effective";

/** Decisões de 23/12/2026 (regras-assumidas §91): CPF/CNPJ a partir de R$ 10.000,00 e NFC-e sempre com devoluções. */
let store: Store;
let refs: DemoRefs;
let ctx: Ctx;

beforeAll(async () => {
  store = freshStore();
  refs = await seedBase(store);
  ctx = await refs.ctxFor("admin", "matriz");
  await openSession(ctx, { terminalId: refs.terminals.cx1.id, openingFund: 100000 });
}, 120000);

const sell = (key: string, total: number, extra: Partial<FinalizeSaleInput> = {}) =>
  finalizeSale(ctx, {
    idemKey: key, terminalId: refs.terminals.cx1.id, items: [{ skuId: refs.skus["bone-u"].id, qty: 1000, unitPrice: total }],
    payments: [{ methodId: refs.methods.dinheiro.id, amount: total, received: total }], ...extra,
  });

describe("CPF ou CNPJ a partir de R$ 10.000,00", () => {
  it("vale em todos os estados; no Ceará, acima do valor continua a NF-e", () => {
    for (const uf of ["SP", "BA", "RS", "", null]) {
      expect(nfceValueRule(uf, 999_999)).toBeNull();
      expect(nfceValueRule(uf, 1_000_000)).toBe("buyer");
      expect(nfceValueRule(uf, 5_000_000)).toBe("buyer");
    }
    expect(nfceValueRule("CE", 1_000_000)).toBe("buyer");
    expect(nfceValueRule("CE", 1_000_001)).toBe("nfe");
  });

  it("loja em São Paulo: sem o documento recusa antes de gravar; com CPF na nota ou cliente cadastrado, vende", async () => {
    const before = (await store.list("sales", { limit: 1 })).total;
    await expect(sell("id-1", 1_000_000)).rejects.toMatchObject({ code: "nfce_buyer" });
    await expect(sell("id-2", 2_500_000)).rejects.toMatchObject({ code: "nfce_buyer" });
    expect((await store.list("sales", { limit: 1 })).total).toBe(before);
    expect((await sell("id-3", 1_200_000, { cpfOnInvoice: "52998224725" })).status).toBe("completed");
    expect((await sell("id-4", 1_200_000, { customerId: refs.customers.ana.id })).status).toBe("completed");
    expect((await sell("id-5", 999_999)).status).toBe("completed");
  });

  it("quem não emite NFC-e e a venda que já aconteceu sem internet não são afetados", async () => {
    expect((await sell("id-6", 1_200_000, { emitFiscal: false })).status).toBe("completed");
    expect((await sell("id-7", 1_200_000, { alreadyDelivered: true })).status).toBe("completed");
    const cfg = (await getFiscalConfig(store, ctx.companyId, refs.branches.matriz.id))!;
    await store.update("fiscal_configs", cfg.id, { nfceEnabled: false });
    expect((await sell("id-8", 1_200_000)).status).toBe("completed");
    await store.update("fiscal_configs", cfg.id, { nfceEnabled: cfg.nfceEnabled ?? true });
  });
});

describe("NFC-e exige a unidade de devoluções", () => {
  const base = ["vendas.pdv", "caixa.operacao", "cadastros.produtos"];
  it("catálogo: 04.02 exige 08.04 (e, por ela, a Frente de caixa); a NF-e não", () => {
    expect(unitByCode("04.02")!.requires).toEqual(["08.04"]);
    expect(unitByCode("04.01")!.requires).toEqual([]);
    expect(transitiveRequires(MODULES_CATALOG, "fiscal.nfce")).toEqual(expect.arrayContaining(["vendas.devolucoes", "vendas.pdv"]));
  });

  it("empresa nova: com a NFC-e e sem devoluções é recusada; com as duas, aceita", () => {
    expect(() => validateSelection("retail", [...base, "fiscal.nfce"])).toThrow(/exige Trocas e devoluções/);
    expect(validateSelection("retail", [...base, "fiscal.nfce", "vendas.devolucoes"]).size).toBe(5);
  });

  it("empresa que já tinha a NFC-e sem devoluções: outra mudança não liga nem desliga nada nela", async () => {
    const c = await store.create("companies", { name: "Loja antiga", tradeName: "Loja antiga", status: "active", kind: "retail" });
    await provisionModules(store, c.id, [...base, "fiscal.nfce", "vendas.devolucoes", "estoque.gestao"], "teste");
    const doc = (await loadCompanyModules(store, c.id))!;
    const { ["vendas.devolucoes"]: _, ...without } = doc.modules;
    await store.update("company_modules", companyModulesId(c.id), { modules: without });
    const who = { actor: "teste", actorType: "interos" as const, reason: "outra mudança" };
    await applyChanges(store, { companyId: c.id, changes: [{ module: "cadastros.clientes", action: "enable" }], cascade: true }, who);
    const after = (await loadCompanyModules(store, c.id))!;
    expect(after.modules["fiscal.nfce"].state).toBe("enabled");
    expect(after.modules["vendas.devolucoes"]).toBeUndefined();
    // desligar a Frente de caixa não é "outra mudança": ela sai com o que depende dela
    const sim = await simulateChanges(store, { companyId: c.id, changes: [{ module: "caixa.operacao", action: "disable" }], cascade: true });
    expect(sim.impacts.map((i) => i.module)).toContain("vendas.pdv");
  });

  it("desligar devoluções leva a NFC-e junto (em cascata) ou é recusado", async () => {
    const c = await store.create("companies", { name: "Loja nova", tradeName: "Loja nova", status: "active", kind: "retail" });
    await provisionModules(store, c.id, [...base, "fiscal.nfce", "vendas.devolucoes"], "teste");
    const change = { companyId: c.id, changes: [{ module: "vendas.devolucoes", action: "disable" as const }] };
    expect((await simulateChanges(store, change)).errors.map((e) => e.code)).toContain("dependents_enabled");
    expect((await simulateChanges(store, { ...change, cascade: true })).impacts.map((i) => i.module)).toContain("fiscal.nfce");
  });
});

describe("nota fora do prazo sem a unidade de devoluções", () => {
  const read = (f: string) => fs.readFileSync(path.resolve(__dirname, "..", f), "utf8");
  it("nem a tela nem a ação cancelam a venda; as duas dizem quem chamar", () => {
    const action = read("src/app/(app)/vendas/actions.ts");
    expect(action).not.toMatch(/allowLateNote/);
    expect(action).toMatch(/late && !returnsOn\) throw new BusinessError\([^\n]*NO_RETURNS_UNIT_TEXT/);
    const page = read("src/app/(app)/vendas/[id]/page.tsx");
    expect(page).toMatch(/!returnsOn \? NO_RETURNS_UNIT_TEXT/);
    expect(page).toMatch(/const cancelByReturn = Boolean\(lateNote\);/);
    expect(read("src/domain/fiscal/nfce-rules.ts")).toMatch(/Chame o administrador da empresa/);
  });
});
