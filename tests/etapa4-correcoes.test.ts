import { describe, it, expect, beforeEach } from "vitest";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { listAll } from "@/lib/db";
import { MemoryStore } from "@/lib/db/memory-store";
import type { Ctx } from "@/lib/core/ctx";
import { addDays, addMonths, today } from "@/lib/dates";
import { ROLE_TEMPLATES } from "@/lib/permissions";
import { ACTIONS_BY_EQUIVALENCE, equivalencePlan, roleSyncNeeded, syncRoleTemplate, syncSystemRoles, templateSyncPlan } from "@/lib/auth/role-sync";
import { createRole } from "@/domain/roles";
import { createTitle } from "@/domain/finance";
import { computeDre } from "@/domain/finance-reports";
import { cashActivityOf, computeCashflow } from "@/domain/cashflow";
import { FINANCING_CATEGORY_NAME, registerLoan, treasuryPosition } from "@/domain/finance-plus";

/**
 * Etapa 4 (17/12/2026): correções que afetam as empresas reais — modo deferred só no armazenamento global, permissões
 * novas por equivalência, empréstimo como financiamento e vencidos a pagar na posição de hoje da tesouraria.
 */

describe("modo deferred dos testes: vale só para o armazenamento global", () => {
  it("MemoryStore avulso segue a semântica do Postgres; o global segue MEMORY_TX_MODE", () => {
    expect(new MemoryStore().deferredTx).toBe(false);
    const global = freshStore();
    expect((global as MemoryStore).deferredTx ?? false).toBe(process.env.MEMORY_TX_MODE === "deferred" && process.env.TEST_STORE !== "postgres");
  });
});

describe("permissões novas chegam aos perfis antigos só por equivalência", () => {
  const FIN5 = ["finance.recurring", "finance.loans", "finance.budget", "finance.treasury", "finance.allocation"];

  it("regra: caixa consolidado ← reabrir caixa; estoque ← ajustar estoque; financeiro ← autorizar contas a pagar", () => {
    expect(ACTIONS_BY_EQUIVALENCE).toMatchObject({ "cash.consolidated": "cash.reopen", "stock.analysis": "stock.adjust", "stock.locations": "stock.adjust" });
    for (const a of FIN5) expect(ACTIONS_BY_EQUIVALENCE[a]).toBe("finance.approve_payable");
  });

  it("perfil antigo recebe só o que tem equivalente; operador de caixa e gerente que só baixa títulos não veem empréstimos", () => {
    const gerente = equivalencePlan({ id: "r1", actions: ["cash.reopen", "cash.withdrawal", "stock.adjust", "finance.settle"] })!;
    expect(gerente.missing.sort()).toEqual(["cash.consolidated", "stock.analysis", "stock.locations"]);
    const caixa = equivalencePlan({ id: "r2", actions: ["cash.withdrawal", "sale.return", "fiscal.issue"] })!;
    expect(caixa.missing).toEqual([]);
    const financeiro = equivalencePlan({ id: "r3", actions: ["finance.settle", "finance.approve_payable"] })!;
    expect(financeiro.missing.sort()).toEqual([...FIN5].sort());
    // os modelos padrão seguem a mesma regra: quem tem a nova no modelo tem a equivalente
    for (const t of ROLE_TEMPLATES) for (const [a, eq] of Object.entries(ACTIONS_BY_EQUIVALENCE)) if ((t.actions as string[]).includes(a)) expect(t.actions, `${t.key}: ${a}`).toContain(eq);
  });

  it("avaliada uma vez: retirada depois não volta; o modelo padrão não as acrescenta por fora da regra", () => {
    const done = equivalencePlan({ id: "r1", actions: ["cash.reopen"] })!;
    expect(equivalencePlan({ id: "r1", actions: ["cash.reopen"], equivalenceApplied: done.equivalenceApplied })).toBeNull();
    // gerente de sistema já sincronizado, cujo administrador retirou "reabrir caixa": o modelo não traz o consolidado
    const tpl = ROLE_TEMPLATES.find((t) => t.key === "manager")!;
    const old = (tpl.actions as string[]).filter((a) => !["cash.consolidated", "stock.analysis", "stock.locations"].includes(a));
    const plan = templateSyncPlan({ system: true, key: "manager", actions: old.filter((a) => a !== "cash.reopen"), templateActions: old });
    expect(plan?.missing ?? []).not.toContain("cash.consolidated");
  });

  let store: MemoryStore;
  let refs: DemoRefs;
  let admin: Ctx;
  beforeEach(async () => {
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
  });

  it("perfis gravados (de sistema e da empresa) recebem pela regra, com auditoria; perfil criado agora nasce com a regra avaliada", async () => {
    const legado = await store.create("roles", { companyId: refs.company.id, name: "Supervisor de loja", permissions: {}, actions: ["cash.reopen", "finance.settle"], system: false, active: true });
    const caixa = await store.create("roles", { companyId: refs.company.id, name: "Caixa antigo", permissions: {}, actions: ["cash.withdrawal"], system: false, active: true });
    expect(roleSyncNeeded(legado)).toBe(true);
    await syncSystemRoles(store, refs.company.id);
    const l2 = await store.getOrThrow("roles", legado.id);
    expect(l2.actions).toContain("cash.consolidated");
    expect(l2.actions).not.toContain("finance.loans");
    expect((await store.getOrThrow("roles", caixa.id)).actions).toEqual(["cash.withdrawal"]);
    const audits = await listAll(store, "audit_logs", { filters: [["eq", "action", "role.equivalence_grant"], ["eq", "entityId", legado.id]] });
    expect(audits).toHaveLength(1);
    // administrador retira; nova sincronização não devolve
    await store.update("roles", legado.id, { actions: ["cash.reopen", "finance.settle"] });
    expect(roleSyncNeeded(await store.getOrThrow("roles", legado.id))).toBe(false);
    await syncRoleTemplate(store, await store.getOrThrow("roles", legado.id));
    expect((await store.getOrThrow("roles", legado.id)).actions).not.toContain("cash.consolidated");
    // perfil novo: o que o administrador marcou é o que vale
    const novo = await createRole(admin, { name: "Conferente de caixa", permissions: { cash: { view: true } } as any, actions: ["cash.reopen"], discountLimitBps: 0 });
    expect(equivalencePlan(novo)).toBeNull();
  });
});

describe("empréstimo é financiamento; tesouraria com vencidos a pagar", () => {
  let store: MemoryStore;
  let refs: DemoRefs;
  let fin: Ctx;
  let admin: Ctx;
  beforeEach(async () => {
    store = freshStore();
    refs = await seedBase(store);
    fin = await refs.ctxFor("finance", "matriz");
    admin = await refs.ctxFor("admin", "matriz");
  });

  it("atividade do fluxo de caixa pelo grupo da categoria", () => {
    expect(cashActivityOf("Financiamento", null)).toBe("financing");
    expect(cashActivityOf("Investimentos", "loan")).toBe("financing");
    expect(cashActivityOf("Investimentos", "manual")).toBe("investing");
    expect(cashActivityOf("Despesas financeiras", "loan")).toBe("operating");
    expect(cashActivityOf(null, null)).toBe("operating");
  });

  it("sem categoria escolhida: cria uma vez 'Empréstimos e financiamentos' (grupo Financiamento); fora do resultado, juros como despesa financeira; DFC em financiamento", async () => {
    const first = addMonths(today(), 1);
    const base = { lender: "Banco Bom", principal: 600_000, monthlyRateBps: 100, months: 6, system: "sac" as const, firstDue: first, accountId: refs.accounts["banco"].id };
    await expect(registerLoan(fin, { ...base, idemKey: "e4-x", principalCategoryId: refs.finCategories["aluguel"].id })).rejects.toThrow(/Financiamento/);
    const finCat = await store.create("fin_categories", { companyId: refs.company.id, branchId: null, name: "Financiamentos BNDES", type: "expense", dreGroup: "Financiamento", active: false });
    await expect(registerLoan(fin, { ...base, idemKey: "e4-j", interestCategoryId: finCat.id })).rejects.toThrow(/juros são despesa financeira/);
    const loan = await registerLoan(fin, { ...base, idemKey: "e4-1" });
    await registerLoan(fin, { ...base, idemKey: "e4-2" });
    const cats = (await listAll(store, "fin_categories", { filters: [["eq", "companyId", refs.company.id]] })).filter((c) => c.name === FINANCING_CATEGORY_NAME);
    expect(cats).toHaveLength(1);
    expect(cats[0]).toMatchObject({ dreGroup: "Financiamento", active: true });
    expect(await listAll(store, "audit_logs", { filters: [["eq", "action", "fin_category.create"]] })).toHaveLength(1);
    // DRE do mês do contrato: o valor recebido fica fora do resultado, em Financiamentos (não em Investimentos)
    const dre = await computeDre(fin, { from: today().slice(0, 7) + "-01", to: today() });
    const outside = (k: string) => dre.outside.find((s) => s.key === k)!.total;
    expect(outside("__financing")).toBe(1_200_000);
    expect(outside("__investments")).toBe(0);
    expect(dre.check.difference).toBe(0);
    // no 1º vencimento: amortização em Financiamentos; juros (sem categoria escolhida) em Despesas financeiras
    const dreNext = await computeDre(fin, { from: first.slice(0, 7) + "-01", to: first.slice(0, 7) + "-28" });
    expect(dreNext.outside.find((s) => s.key === "__financing")!.total).toBe(-2 * loan.schedule[0].principal);
    expect(dreNext.sections.find((s) => s.key === "Despesas financeiras")!.total).toBe(-2 * loan.schedule[0].interest);
    // fluxo de caixa por atividade: entrada realizada e parcelas previstas no financiamento; juros no operacional
    const cf = await computeCashflow(fin, { from: today().slice(0, 7) + "-01", to: addMonths(today(), 2), granularity: "month" });
    const act = (k: string) => cf.byActivity.find((a) => a.key === k)!;
    expect(act("financing").realizedIn).toBe(1_200_000);
    expect(act("financing").forecastOut).toBeLessThanOrEqual(-2 * loan.schedule[0].principal);
    expect(act("investing").realizedIn).toBe(0);
    expect(act("operating").forecastOut).toBeLessThanOrEqual(-2 * loan.schedule[0].interest);
  });

  it("empréstimo lançado antes do grupo Financiamento (categoria de Investimentos) aparece como financiamento", async () => {
    const inv = await store.create("fin_categories", { companyId: refs.company.id, branchId: null, name: "Empréstimos (antigo)", type: "expense", dreGroup: "Investimentos", active: true });
    await registerLoan(fin, { lender: "Banco", principal: 300_000, monthlyRateBps: 0, months: 3, system: "price", firstDue: addMonths(today(), 1), idemKey: "e4-old", principalCategoryId: inv.id, accountId: refs.accounts["banco"].id });
    const dre = await computeDre(fin, { from: today().slice(0, 7) + "-01", to: today() });
    expect(dre.outside.find((s) => s.key === "__financing")!.total).toBe(300_000);
    expect(dre.outside.find((s) => s.key === "__investments")!.total).toBe(0);
    const cf = await computeCashflow(fin, { from: today().slice(0, 7) + "-01", to: today(), granularity: "month" });
    expect(cf.byActivity.find((a) => a.key === "financing")!.realizedIn).toBe(300_000);
    // e nada no plano de categorias foi criado nem mudado
    expect((await listAll(store, "fin_categories", { filters: [["eq", "name", FINANCING_CATEGORY_NAME]] }))).toHaveLength(0);
  });

  it("tesouraria: vencidos a pagar entram na posição de hoje; vencidos a receber ficam fora, à parte", async () => {
    const before = await treasuryPosition(admin);
    expect(before.positionToday).toBe(before.cash - before.buckets.overdue.payable);
    const old = addDays(today(), -5);
    await createTitle(fin, { kind: "payable", partyName: "Fornecedor", description: "Boleto vencido", originType: "manual", issueDate: old, competenceDate: old, approvalStatus: "approved", installments: [{ dueDate: old, amount: 25_000 }], idemKey: "e4-venc-p" } as any);
    await createTitle(fin, { kind: "receivable", partyName: "Cliente", description: "Venda vencida", originType: "manual", issueDate: old, competenceDate: old, installments: [{ dueDate: old, amount: 90_000 }], idemKey: "e4-venc-r" } as any);
    const after = await treasuryPosition(admin);
    expect(after.cash).toBe(before.cash);
    expect(after.buckets.overdue.payable - before.buckets.overdue.payable).toBe(25_000);
    expect(after.buckets.overdue.receivable - before.buckets.overdue.receivable).toBe(90_000);
    expect(after.positionToday - before.positionToday).toBe(-25_000);
    for (const p of after.projection) expect(p.position - before.projection.find((x) => x.key === p.key)!.position).toBe(-25_000);
  });
});
