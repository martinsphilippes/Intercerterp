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
import { setTenantModules } from "@/domain/tenancy/provisioning";
import { applyLicense, maintainLicense } from "@/domain/licensing/license";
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

  describe("licença do Interos em empresa que já tinha a NFC-e", () => {
    const meta = { clientId: "teste", source: "push" as const };
    const items = ["01.04", "07.01", "07.02"].map((code) => ({ code, state: "active" as const }));
    const snap = (companyId: string, licenseVersion: number, extra: Record<string, unknown> = {}) => ({ companyId, product: "erp-intercert", licenseVersion, commercialStatus: "active", issuedAt: new Date().toISOString(), items, ...extra });
    const novo = async (name: string, withReturns: boolean) => {
      const c = await store.create("companies", { name, tradeName: name, status: "active", kind: "retail" });
      await provisionModules(store, c.id, [...base, "fiscal.nfce", "vendas.devolucoes"], "teste");
      if (!withReturns) {
        const { ["vendas.devolucoes"]: _, ...rest } = (await loadCompanyModules(store, c.id))!.modules;
        await store.update("company_modules", companyModulesId(c.id), { modules: rest });
      }
      return c.id;
    };
    const nfce = async (id: string) => (await loadCompanyModules(store, id))!.modules["fiscal.nfce"].state;

    it.each([[false], [true]])("licença sem a 08.04 não desliga a NFC-e nem é recusada (04.02 listada: %s)", async (listed) => {
      const id = await novo(`Licença ${listed}`, true);
      const r = await applyLicense(store, id, snap(id, 1, listed ? { items: [...items, { code: "04.02", state: "active" }] } : {}), meta);
      expect(r.status).toBe("applied");
      expect(await nfce(id)).toBe("enabled");
      expect(r.plan!.preservedAccess).toContain("fiscal.nfce");
      expect(r.plan!.warnings.some((w) => w.code === "04.02" && /inclua a 08\.04/.test(w.message))).toBe(true);
    });

    it.each([[false], [true]])("suspensa e reativada, recebe a NFC-e de volta (04.02 listada: %s)", async (listed) => {
      const id = await novo(`Reativada ${listed}`, false);
      const extra = listed ? { items: [...items, { code: "04.02", state: "active" }] } : {};
      expect((await applyLicense(store, id, snap(id, 1, { ...extra, commercialStatus: "suspended" }), meta)).status).toBe("applied");
      expect(await nfce(id)).not.toBe("enabled");
      const back = await applyLicense(store, id, snap(id, 2, extra), meta);
      expect(back.status).toBe("applied");
      expect(await nfce(id)).toBe("enabled");
      expect((await loadCompanyModules(store, id))!.modules["vendas.devolucoes"]).toBeUndefined();
    });

    it("fim do teste da 08.04 pela rotina diária não leva a NFC-e junto", async () => {
      const id = await novo("Teste vencido", true);
      const until = new Date(Date.now() + 86_400_000).toISOString();
      const all = [...items, { code: "04.02", state: "active" }, { code: "08.04", state: "trial", until }];
      expect((await applyLicense(store, id, snap(id, 1, { items: all }), meta)).status).toBe("applied");
      await maintainLicense(store, id, new Date(Date.now() + 30 * 86_400_000));
      expect((await loadCompanyModules(store, id))!.modules["vendas.devolucoes"].state).toBe("disabled");
      expect(await nfce(id)).toBe("enabled");
    });

    it("suspensa com volta agendada: na data, a rotina diária religa tudo, com a NFC-e", async () => {
      const id = await novo("Volta agendada", false);
      const all = [...items, { code: "04.02", state: "active" }];
      await applyLicense(store, id, snap(id, 1, { items: all, commercialStatus: "suspended" }), meta);
      const activationAt = new Date(Date.now() + 86_400_000).toISOString();
      await applyLicense(store, id, snap(id, 2, { items: all, activationAt }), meta);
      expect(await nfce(id)).not.toBe("enabled");
      await maintainLicense(store, id, new Date(Date.now() + 2 * 86_400_000));
      expect(await nfce(id)).toBe("enabled");
      expect((await loadCompanyModules(store, id))!.modules["vendas.pdv"].state).toBe("enabled");
    });

    it("contrato sem a área do PDV (empresa sem licença) desliga as devoluções e mantém a NFC-e", async () => {
      const id = await novo("Contrato menor", true);
      await store.update("companies", id, { interosAccountId: "conta-teste" });
      await setTenantModules(store, { clientId: "teste" } as any, id, { modulos: ["estoque"] });
      expect((await loadCompanyModules(store, id))!.modules["vendas.devolucoes"].state).not.toBe("enabled");
      expect(await nfce(id)).toBe("enabled");
    });

    it("repetir “ligar NFC-e” em quem já a tem só avisa; empresa nova sem a 08.04 é recusada", async () => {
      const change = [{ module: "fiscal.nfce", action: "enable" as const }];
      expect((await simulateChanges(store, { companyId: await novo("Repetida", false), changes: change })).valid).toBe(true);
      const c = await store.create("companies", { name: "Sem nada", tradeName: "Sem nada", status: "active", kind: "retail" });
      await provisionModules(store, c.id, base, "teste");
      expect((await simulateChanges(store, { companyId: c.id, changes: change })).errors.map((e) => e.code)).toContain("dependency_missing");
    });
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
