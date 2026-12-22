import { describe, expect, it, vi } from "vitest";
import { freshStore } from "./helpers";
import { seedBase } from "@/domain/seed/base";
import { listAll } from "@/lib/db";
import { COLLECTIONS } from "@/lib/db/schema";
import { audit } from "@/lib/core/audit";
import { CONTRACTABLE } from "@/lib/modules/catalog";
import { provisionModules, takeBaseline } from "@/domain/modules/baseline";
import { createCompanyWithDefaults } from "@/domain/setup";
import { EVIDENCE, logModuleContractCensus, moduleContractCensus, runModuleContractCensusOnce } from "@/domain/maintenance/module-contract-census";

/** Contagem só de leitura: módulos pagos ligados e usados, com e sem controle (22/12/2026). */

const snapshot = async (store: any) => Object.fromEntries(await Promise.all(COLLECTIONS.map(async (c) => [c.id, JSON.stringify(await listAll(store, c.id))])));

describe("contagem de módulos e contrato", () => {
  it("separa controle, contrato, ligado e usado; não grava nada e só escreve números", async () => {
    const store = freshStore();
    const refs = await seedBase(store);
    await store.update("companies", refs.company.id, { isDemo: false });
    await takeBaseline(store, refs.company.id);
    const ctx = await refs.ctxFor("admin", "matriz");
    await audit(ctx, { module: "products", action: "labels.print", entityType: "product", entityId: null, summary: "Etiquetas" });
    // sem controle e com contrato só de PDV: usou recebimento de mercadoria, que está fora do contrato
    const legacy = (await createCompanyWithDefaults(store, { name: "Mercado Segredo", cnpj: "45997418000153", key: "legado" })).company;
    await store.update("companies", legacy.id, { contract: { modules: ["pdv"] } });
    await store.create("receipts", { companyId: legacy.id, number: 1, status: "confirmed" });
    // com controle: só produtos e etiquetas contratados
    const ctl = (await createCompanyWithDefaults(store, { name: "Loja Controlada", key: "controle" })).company;
    await provisionModules(store, ctl.id, ["cadastros.produtos", "produtos.etiquetas"], "teste");
    // demonstração não entra nos números das reais
    const demo = (await createCompanyWithDefaults(store, { name: "Demo", key: "demo" })).company;
    await store.update("companies", demo.id, { isDemo: true });

    const others = (await listAll(store, "companies")).length - 4;
    const before = await snapshot(store);
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const r = await logModuleContractCensus(store);
    const lines = spy.mock.calls.map((c) => String(c[0]));
    spy.mockRestore();
    expect(await snapshot(store)).toEqual(before);

    expect(others).toBe(0);
    expect(r.empresas).toMatchObject({ total: 4, demonstracao: 1, reais: 3, comControle: 1, semControle: 2, emObservacao: 0 });
    expect(r.semControle).toMatchObject({ comContratoRegistrado: 1, semContratoRegistrado: 1, varejo: 2 });
    expect(r.modulos["produtos.etiquetas"]).toEqual({ ligadoSemControle: 2, usadoSemControle: 1, usadoForaDoContrato: 0, ligadoComControle: 1, usadoComControle: 0 });
    // o contrato registrado já restringe a área de compras, mesmo sem controle: ligada só na outra empresa
    expect(r.modulos["compras.recebimento"]).toMatchObject({ ligadoSemControle: 1, usadoSemControle: 1, usadoForaDoContrato: 1, ligadoComControle: 0 });
    expect(r.modulos["clientes.fidelidade"].ligadoSemControle).toBe(0);
    expect(r.modulos["contabil.carteira"].ligadoSemControle).toBe(0);

    expect(lines).toHaveLength(4);
    for (const line of lines) {
      const leaves: unknown[] = [];
      const walk = (v: unknown) => (v && typeof v === "object" ? Object.values(v).forEach(walk) : leaves.push(v));
      walk(JSON.parse(line.slice(line.indexOf("] ") + 2)));
      expect(leaves.every((v) => typeof v === "number")).toBe(true);
      for (const secret of [refs.company.id, legacy.id, ctl.id, "Segredo", "Controlada", "45997418000153"]) expect(line).not.toContain(secret);
    }
  });

  it("o que o sistema cria sozinho não conta como uso; sem tempo, sai o parcial com o total de empresas", async () => {
    const store = freshStore();
    const refs = await seedBase(store);
    await store.update("companies", refs.company.id, { isDemo: false });
    const base = { companyId: refs.company.id };
    const card = await store.create("titles", { ...base, kind: "receivable", originType: "sale_card" });
    const settle = (seq: number, methodKind: string | null) => store.create("settlements", { ...base, installmentId: "i", titleId: card.id, kind: "settlement", seq, methodKind, idemKey: `s${seq}` });
    await settle(1, "card_settlement");
    await store.create("purchase_requests", { ...base, number: 1, status: "approved" });
    await store.create("receipts", { ...base, number: 1, status: "confirmed", entryKind: "no_stock" });
    await store.create("bank_imports", { ...base, accountId: "x", kind: "acquirer" });
    let r = await moduleContractCensus(store);
    for (const k of ["financeiro.contas_receber", "financeiro.contas_pagar", "compras.aprovacoes", "compras.recebimento", "financeiro.conciliacao"]) expect(r.modulos[k].usadoSemControle, k).toBe(0);
    await settle(2, null);
    r = await moduleContractCensus(store);
    expect(r.modulos["financeiro.contas_receber"].usadoSemControle).toBe(1);
    expect(r.modulos["financeiro.contas_pagar"].usadoSemControle).toBe(0);
    expect(r).toMatchObject({ completo: 1, empresasProcessadas: 1 });
    r = await moduleContractCensus(store, new Date(), -1);
    expect(r).toMatchObject({ completo: 0, empresasProcessadas: 0, empresas: { reais: 1 } });
  });

  it("uso com mais de 90 dias não conta", async () => {
    const store = freshStore();
    const refs = await seedBase(store);
    await store.update("companies", refs.company.id, { isDemo: false });
    const later = new Date(Date.now() + 91 * 86400000);
    expect(Object.values((await moduleContractCensus(store, later)).modulos).every((m) => m.usadoSemControle === 0)).toBe(true);
  });

  it("toda prova de uso aponta para módulo, tabela e campo que existem", () => {
    const keys = new Set(CONTRACTABLE.map((m) => m.key));
    for (const [key, list] of Object.entries(EVIDENCE)) {
      expect(keys.has(key), key).toBe(true);
      for (const e of list) {
        const def = COLLECTIONS.find((c) => c.id === e.collection);
        expect(def, `${key}: ${e.collection}`).toBeTruthy();
        for (const f of [["", e.date ?? "createdAt"], ["", "companyId"], ...(e.filters ?? [])]) expect(f[1] === "createdAt" || String(f[1]) in def!.fields, `${e.collection}.${f[1]}`).toBe(true);
      }
    }
  });

  it("fora da madrugada autorizada não roda; falha não derruba a rotina", async () => {
    const store = freshStore();
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const at of ["2026-12-22T18:00:00Z", "2026-12-23T15:00:00Z", "2026-12-24T03:17:00Z"]) expect(await runModuleContractCensusOnce(store, new Date(at))).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    expect(await runModuleContractCensusOnce(store, new Date("2026-12-23T03:17:00Z"))).toBe(true);
    expect(await runModuleContractCensusOnce(null as any, new Date("2026-12-23T03:17:00Z"))).toBe(false);
    expect(err).toHaveBeenCalledOnce();
    spy.mockRestore();
    err.mockRestore();
  });
});
