import { describe, it, expect, beforeEach } from "vitest";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { listAll } from "@/lib/db";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { addMonths, today } from "@/lib/dates";
import { DEFAULT_ROLES, SPECIAL_ACTIONS } from "@/lib/permissions";
import { MODULES_CATALOG } from "@/lib/modules/catalog";
import { NAV } from "@/components/shell/nav";
import { createTitle, settleInstallment } from "@/domain/finance";
import { computeDre } from "@/domain/finance-reports";
import {
  budgetStatus, loanSchedule, normalizeAllocations, normalizeBudgetMonths, recurringApplies, splitByAllocation, treasuryBucket, validateLoan, validateRecurring,
} from "@/domain/finance-plus-calc";
import {
  budgetReport, costCenterResult, generateRecurring, listLoans, recurringPending, registerLoan, saveBudget, saveRecurring, setRecurringActive, setTitleAllocation, treasuryPosition,
} from "@/domain/finance-plus";

const NEW_ACTIONS = ["finance.recurring", "finance.loans", "finance.budget", "finance.treasury", "finance.allocation"];

describe("financeiro parte 2 — regras puras", () => {
  it("tabela Price: parcela constante, amortização soma o principal, saldo zera", () => {
    const rows = loanSchedule({ principal: 1_000_000, monthlyRateBps: 200, months: 12, system: "price", firstDue: "2027-01-10" });
    expect(rows).toHaveLength(12);
    expect(rows.reduce((a, r) => a + r.principal, 0)).toBe(1_000_000);
    expect(rows[11].balanceAfter).toBe(0);
    expect(rows[0].interest).toBe(20_000);
    expect(rows[0].amount).toBe(94_560); // PMT de 10.000 a 2% em 12x = 945,60
    for (const r of rows.slice(0, 11)) expect(Math.abs(r.amount - 94_560)).toBeLessThanOrEqual(1);
    expect(rows[1].dueDate).toBe("2027-02-10");
  });

  it("tabela SAC: amortização constante, juros caem; taxa zero só divide", () => {
    const sac = loanSchedule({ principal: 120_000, monthlyRateBps: 100, months: 12, system: "sac", firstDue: "2027-01-05" });
    expect(sac.every((r) => r.principal === 10_000)).toBe(true);
    expect(sac[0].interest).toBe(1_200);
    expect(sac[11].interest).toBe(100);
    const zero = loanSchedule({ principal: 100_000, monthlyRateBps: 0, months: 3, system: "price", firstDue: "2027-01-05" });
    expect(zero.map((r) => r.amount)).toEqual([33_333, 33_333, 33_334]);
    expect(zero.every((r) => r.interest === 0)).toBe(true);
    expect(validateLoan({ lender: "", principal: 1, monthlyRateBps: 0, months: 1, system: "price", firstDue: "2027-01-01" })).toMatch(/credor/);
    expect(validateLoan({ lender: "Banco", principal: 1, monthlyRateBps: 5000, months: 1, system: "price", firstDue: "2027-01-01" })).toMatch(/Taxa/);
  });

  it("rateio: 2+ centros, soma 100%, sem repetir; divisão sem perder centavo", () => {
    expect(normalizeAllocations([])).toEqual([]);
    expect(normalizeAllocations([{ costCenterId: "a", bps: 10000 }])).toMatch(/ao menos 2/);
    expect(normalizeAllocations([{ costCenterId: "a", bps: 5000 }, { costCenterId: "a", bps: 5000 }])).toMatch(/repetido/);
    expect(normalizeAllocations([{ costCenterId: "a", bps: 6000 }, { costCenterId: "b", bps: 3000 }])).toMatch(/somar 100%/);
    const ok = normalizeAllocations([{ costCenterId: "a", bps: 3333 }, { costCenterId: "b", bps: 6667 }]);
    expect(ok).toHaveLength(2);
    const parts = splitByAllocation(-1001, ok as any);
    expect(parts.reduce((a, p) => a + p.amount, 0)).toBe(-1001);
    expect(parts.every((p) => p.amount < 0)).toBe(true);
  });

  it("recorrente, orçamento e faixas da tesouraria", () => {
    expect(recurringApplies({ startMonth: "2027-01", endMonth: "2027-03" }, "2027-02")).toBe(true);
    expect(recurringApplies({ startMonth: "2027-01", endMonth: "2027-03" }, "2027-04")).toBe(false);
    expect(recurringApplies({ startMonth: "2027-01", active: false }, "2027-02")).toBe(false);
    expect(validateRecurring({ kind: "receivable", description: "x", partyName: "y", amount: 100, dueDay: 31, startMonth: "2027-01" })).toMatch(/1 a 28/);
    expect(validateRecurring({ kind: "receivable", description: "x", partyName: "y", amount: 100, dueDay: 5, startMonth: "2027-03", endMonth: "2027-01" })).toMatch(/mês final/);
    expect(normalizeBudgetMonths([100, -1])).toMatch(/positivos/);
    expect(normalizeBudgetMonths([100])).toEqual([100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(budgetStatus(105, 100, "expense")).toBe("warn");
    expect(budgetStatus(120, 100, "expense")).toBe("over");
    expect(budgetStatus(80, 100, "revenue")).toBe("over");
    expect(treasuryBucket(-3)).toBe("overdue");
    expect(treasuryBucket(0)).toBe("d7");
    expect(treasuryBucket(45)).toBe("d60");
    expect(treasuryBucket(91)).toBeNull();
  });
});

describe("financeiro parte 2 — com banco", () => {
  let store: MemoryStore;
  let refs: DemoRefs;
  let admin: Ctx;
  let fin: Ctx;
  let cashier: Ctx;

  beforeEach(async () => {
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
    fin = await refs.ctxFor("finance", "matriz");
    cashier = await refs.ctxFor("cashier", "matriz");
  });

  const audits = async (action: string) => listAll(store, "audit_logs", { filters: [["eq", "action", action]] });

  it("permissões próprias no catálogo, perfis e menu", () => {
    const fromCatalog = new Set(MODULES_CATALOG.flatMap((m) => m.surfaces.permissions ?? []));
    for (const k of NEW_ACTIONS) {
      expect(SPECIAL_ACTIONS.some((a) => a.key === k)).toBe(true);
      expect(fromCatalog.has(k)).toBe(true);
    }
    const finRole = DEFAULT_ROLES.find((r) => r.key === "finance")!;
    for (const k of NEW_ACTIONS) expect(finRole.actions).toContain(k);
    const hrefs = NAV.flatMap((g) => g.items.map((i) => i.href));
    for (const h of ["/financeiro/tesouraria", "/financeiro/recorrentes", "/financeiro/emprestimos", "/financeiro/orcamento", "/financeiro/resultado-centros"]) expect(hrefs).toContain(h);
  });

  it("cobrança recorrente (18.07): gera o mês uma vez só, respeita vigência e encerramento", async () => {
    const month = today().slice(0, 7);
    await expect(saveRecurring(cashier, null, { kind: "receivable", partyName: "Cliente", description: "Mensalidade", amount: 15000, dueDay: 10, startMonth: month })).rejects.toThrow();
    const tpl = await saveRecurring(fin, null, { kind: "receivable", partyName: "Cliente X", description: "Mensalidade", amount: 15000, dueDay: 10, startMonth: month, categoryId: refs.finCategories["servicos"].id });
    await saveRecurring(fin, null, { kind: "payable", partyName: "Imobiliária", description: "Aluguel", amount: 300000, dueDay: 5, startMonth: addMonths(`${month}-01`, 1).slice(0, 7) });
    expect((await recurringPending(fin, month)).map((t) => t.description)).toEqual(["Mensalidade"]);
    const r1 = await generateRecurring(fin, month);
    expect(r1.created).toHaveLength(1);
    expect(r1.created[0]).toMatchObject({ kind: "receivable", total: 15000, originType: "recurring", originId: tpl.id, competenceDate: `${month}-01` });
    const inst = (await listAll(store, "installments", { filters: [["eq", "titleId", r1.created[0].id]] }))[0];
    expect(inst.dueDate).toBe(`${month}-10`);
    const r2 = await generateRecurring(fin, month);
    expect(r2.created).toHaveLength(0);
    expect(r2.skipped).toEqual(["Mensalidade"]);
    expect(await recurringPending(fin, month)).toHaveLength(0);
    await expect(setRecurringActive(fin, tpl.id, false, "")).rejects.toThrow(/motivo/);
    await setRecurringActive(fin, tpl.id, false, "Contrato encerrado");
    const next = addMonths(`${month}-01`, 1).slice(0, 7);
    const r3 = await generateRecurring(fin, next);
    expect(r3.created.map((t) => t.description)).toEqual([`Aluguel — ${next.slice(5)}/${next.slice(0, 4)}`]);
    expect(r3.created[0].approvalStatus).toBe("pending");
    expect(await audits("recurring.create")).toHaveLength(2);
    expect(await audits("recurring.generate")).toHaveLength(2);
    expect(await audits("recurring.revoke")).toHaveLength(1);
    // categoria de outro tipo e outra filial são recusadas
    await expect(saveRecurring(fin, null, { kind: "receivable", partyName: "C", description: "D", amount: 100, dueDay: 5, startMonth: month, categoryId: refs.finCategories["aluguel"].id })).rejects.toThrow(/receita/);
    const shop = await refs.ctxFor("finance", "shopping");
    await expect(saveRecurring(shop, tpl.id, { kind: "receivable", partyName: "C", description: "D", amount: 100, dueDay: 5, startMonth: month })).rejects.toThrow(/outra filial/);
    // sem filial ativa não grava
    await expect(generateRecurring(await refs.ctxFor("finance", null), month)).rejects.toThrow(/filial/);
  });

  it("empréstimo (18.32): títulos por parcela com competência no vencimento, juros no DRE mês a mês, principal fora", async () => {
    const inv = await store.create("fin_categories", { companyId: refs.company.id, branchId: null, name: "Empréstimos (principal)", type: "expense", dreGroup: "Investimentos", active: true });
    const first = addMonths(today(), 1);
    const base = { lender: "Banco Bom", principal: 1_000_000, monthlyRateBps: 200, months: 12, system: "price" as const, firstDue: first, idemKey: "loan-1", principalCategoryId: inv.id };
    await expect(registerLoan(cashier, base)).rejects.toThrow();
    await expect(registerLoan(fin, { ...base, principalCategoryId: refs.finCategories["aluguel"].id })).rejects.toThrow(/Investimentos/);
    await expect(registerLoan(fin, { ...base, principal: 1_000, months: 12 })).rejects.toThrow(/pequeno/);
    const loan = await registerLoan(fin, { ...base, accountId: refs.accounts["banco"].id, interestCategoryId: refs.finCategories["tarifas"].id });
    expect(await registerLoan(fin, { ...base, accountId: refs.accounts["banco"].id })).toMatchObject({ id: loan.id }); // repetição não duplica
    const titles = await listAll(store, "titles", { filters: [["eq", "originType", "loan"], ["eq", "originId", loan.id]] });
    expect(titles).toHaveLength(24);
    const amort = titles.filter((t) => t.description.includes("amortização"));
    const juros = titles.filter((t) => t.description.includes("juros"));
    expect(amort.reduce((a, t) => a + t.total, 0)).toBe(1_000_000);
    expect(juros.reduce((a, t) => a + t.total, 0)).toBe(loan.interestTotal);
    const j1 = juros.find((t) => t.description.endsWith("juros 1/12"))!;
    expect(j1).toMatchObject({ competenceDate: first, total: loan.schedule[0].interest, kind: "payable" });
    // Financeiro autoriza contas a pagar: nasce autorizada, com quem autorizou e auditoria
    expect(titles.every((t) => t.approvalStatus === "approved" && t.approvedBy === fin.user.id)).toBe(true);
    expect((await audits("payable.approve")).length).toBe(24);
    const entry = await store.getOrThrow("account_entries", loan.entryId);
    expect(entry).toMatchObject({ amount: 1_000_000, kind: "receipt", originType: "loan" });
    const [l] = await listLoans(fin);
    expect(l.principalOpen).toBe(1_000_000);
    expect(l.interestOpen).toBe(loan.interestTotal);
    expect(l.next.amount).toBe(loan.schedule[0].amount);
    // DRE: no mês do contrato nada (principal fora do resultado); no 1º vencimento, só os juros da 1ª parcela
    const dreNow = await computeDre(fin, { from: today().slice(0, 7) + "-01", to: today() });
    expect(dreNow.sections.find((s) => s.key === "Despesas financeiras")!.total).toBe(0);
    const dreNext = await computeDre(fin, { from: first.slice(0, 7) + "-01", to: first.slice(0, 7) + "-28" });
    expect(dreNext.sections.find((s) => s.key === "Despesas financeiras")!.total).toBe(-loan.schedule[0].interest);
    expect(await audits("loan.create")).toHaveLength(1);
  });

  it("empréstimo de quem não autoriza contas a pagar nasce pendente", async () => {
    const inv = await store.create("fin_categories", { companyId: refs.company.id, branchId: null, name: "Empréstimos", type: "expense", dreGroup: "Investimentos", active: true });
    const role = await store.create("roles", { companyId: refs.company.id, name: "Só empréstimos", permissions: { finance: { view: true, edit: true } }, actions: ["finance.loans"] });
    const u = await store.update("users", fin.user.id, { roleId: role.id });
    const ctx = { ...fin, user: { ...fin.user, actions: ["finance.loans"] } } as Ctx;
    const loan = await registerLoan(ctx, { lender: "Banco", principal: 300_000, monthlyRateBps: 0, months: 3, system: "price", firstDue: addMonths(today(), 1), idemKey: "loan-p", principalCategoryId: inv.id });
    const titles = await listAll(store, "titles", { filters: [["eq", "originId", loan.id]] });
    expect(titles).toHaveLength(3); // taxa zero: sem títulos de juros
    expect(titles.every((t) => t.approvalStatus === "pending")).toBe(true);
    expect(u.id).toBeTruthy();
  });

  it("rateio (18.28) e resultado por centro de custo (18.38)", async () => {
    const cc = refs.costCenters;
    const t = await createTitle(fin, { kind: "payable", partyName: "Energia SA", description: "Conta de luz", originType: "manual", categoryId: refs.finCategories["energia"].id, costCenterId: cc["adm"].id, installments: [{ dueDate: today(), amount: 10_001 }], idemKey: "luz" });
    const r = await createTitle(fin, { kind: "receivable", partyName: "Cliente", description: "Serviço", originType: "manual", categoryId: refs.finCategories["servicos"].id, costCenterId: cc["loja-matriz"].id, installments: [{ dueDate: today(), amount: 50_000 }], idemKey: "srv" });
    await expect(setTitleAllocation(cashier, t.id, [])).rejects.toThrow();
    await expect(setTitleAllocation(fin, t.id, [{ costCenterId: cc["loja-matriz"].id, bps: 7000 }, { costCenterId: cc["loja-shopping"].id, bps: 2000 }])).rejects.toThrow(/100%/);
    await setTitleAllocation(fin, t.id, [{ costCenterId: cc["loja-matriz"].id, bps: 7000 }, { costCenterId: cc["loja-shopping"].id, bps: 3000 }]);
    const from = today().slice(0, 7) + "-01";
    const res = await costCenterResult(fin, { from, to: today() });
    const row = (id: string | null) => res.rows.find((x) => x.costCenterId === id);
    expect(row(cc["loja-matriz"].id)).toMatchObject({ revenue: 50_000, expense: 7_001, result: 42_999 });
    expect(row(cc["loja-shopping"].id)).toMatchObject({ expense: 3_000 });
    expect(row(cc["adm"].id)).toBeUndefined();
    expect(res.allocatedTitles).toBe(1);
    // sem vendas no período (sem CMV), o total bate com o resultado do DRE
    const dre = await computeDre(fin, { from, to: today() });
    expect(res.total.result).toBe(dre.subtotals.result.total);
    await setTitleAllocation(fin, t.id, [], "voltou a um centro");
    expect((await store.getOrThrow("titles", t.id)).allocations).toBeNull();
    expect(await audits("title.allocation")).toHaveLength(1);
    expect(await audits("title.allocation_revoke")).toHaveLength(1);
    expect(r.id).toBeTruthy();
  });

  it("orçamento (18.30): orçado × realizado por mês, gravar de novo substitui", async () => {
    const year = Number(today().slice(0, 4));
    const m = Number(today().slice(5, 7));
    const months = Array(12).fill(0);
    months[m - 1] = 20_000;
    await expect(saveBudget(cashier, { year, categoryId: refs.finCategories["aluguel"].id, months })).rejects.toThrow();
    await saveBudget(fin, { year, categoryId: refs.finCategories["aluguel"].id, months });
    months[m - 1] = 25_000;
    await saveBudget(fin, { year, categoryId: refs.finCategories["aluguel"].id, months });
    await createTitle(fin, { kind: "payable", partyName: "Imobiliária", description: "Aluguel", originType: "manual", categoryId: refs.finCategories["aluguel"].id, installments: [{ dueDate: today(), amount: 30_000 }], idemKey: "alug" });
    const rows = await budgetReport(fin, year);
    const a = rows.find((x) => x.categoryId === refs.finCategories["aluguel"].id)!;
    expect(a.budget[m - 1]).toBe(25_000);
    expect(a.actual[m - 1]).toBe(30_000);
    expect(a.status).toBe("over");
    expect(await listAll(store, "finance_budgets")).toHaveLength(1);
    expect(await audits("budget.create")).toHaveLength(1);
    expect(await audits("budget.update")).toHaveLength(1);
  });

  it("tesouraria (18.36): saldo das contas e posição projetada", async () => {
    await expect(treasuryPosition(cashier)).rejects.toThrow();
    const before = await treasuryPosition(admin);
    await createTitle(fin, { kind: "payable", partyName: "Fornecedor", description: "Boleto", originType: "manual", approvalStatus: "approved", installments: [{ dueDate: today(), amount: 70_000 }], idemKey: "bol" });
    const t = await createTitle(fin, { kind: "receivable", partyName: "Cliente", description: "Venda a prazo", originType: "manual", installments: [{ dueDate: addMonths(today(), 1), amount: 40_000 }], idemKey: "rec" });
    const after = await treasuryPosition(admin);
    expect(after.cash).toBe(before.cash);
    expect(after.buckets.d7.payable - before.buckets.d7.payable).toBe(70_000);
    const d7 = after.projection.find((p) => p.key === "d7")!.position - before.projection.find((p) => p.key === "d7")!.position;
    expect(d7).toBe(-70_000);
    const last = after.projection[after.projection.length - 1].position - before.projection[before.projection.length - 1].position;
    expect(last).toBe(-30_000);
    // baixa do recebimento move o valor do previsto para o saldo
    const inst = (await listAll(store, "installments", { filters: [["eq", "titleId", t.id]] }))[0];
    await settleInstallment(fin, { installmentId: inst.id, principal: 40_000, date: today(), accountId: refs.accounts["banco"].id, idemKey: "baixa-rec" } as any);
    const settled = await treasuryPosition(admin);
    expect(settled.cash - after.cash).toBe(40_000);
  });
});
