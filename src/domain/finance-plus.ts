import { detId, isConflict, listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { BusinessError, assert } from "@/lib/core/errors";
import { requireAction, requireBranch, requirePerm, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { diffDays, today } from "@/lib/dates";
import { competenceItems } from "./cashflow";
import { approvePayable, createTitle, postEntry } from "./finance";
import { effectiveDreGroup } from "./chart-of-accounts";
import { canDo } from "@/lib/permissions";
import { dreGroupOf } from "./finance-reports";
import { assertPeriodOpen } from "./period-close";
import {
  budgetStatus,
  isMonth,
  loanSchedule,
  normalizeAllocations,
  normalizeBudgetMonths,
  recurringApplies,
  recurringDueDate,
  splitByAllocation,
  treasuryBucket,
  TREASURY_BUCKETS,
  validateLoan,
  validateRecurring,
  type Allocation,
  type LoanSystem,
  type TreasuryBucket,
} from "./finance-plus-calc";

/**
 * Financeiro — área 18, parte 2: cobranças recorrentes (18.07), rateio (18.28), orçamento (18.30), empréstimos (18.32),
 * tesouraria (18.36) e resultado por centro de custo (18.38). Tudo ADITIVO: usa os títulos, parcelas e lançamentos de
 * sempre (createTitle/postEntry) — nenhuma regra antiga muda.
 */

/** Filiais visíveis: a ativa; no consolidado, todas (administrador) ou as liberadas ao usuário. */
function scopeBranches(ctx: Ctx): string[] | null {
  if (ctx.branchId) return [ctx.branchId];
  return ctx.user.isAdmin || !ctx.user.branchIds?.length ? null : ctx.user.branchIds;
}
const inScope = (scope: string[] | null, branchId: string | null | undefined) => !scope || !branchId || scope.includes(branchId);

// ───────────────────────────── 18.07 Cobranças recorrentes

export interface RecurringInput {
  kind: "receivable" | "payable";
  partyType?: "customer" | "supplier" | "other";
  partyId?: string | null;
  partyName: string;
  description: string;
  amount: number;
  dueDay: number;
  startMonth: string;
  endMonth?: string | null;
  categoryId?: string | null;
  costCenterId?: string | null;
  methodKind?: string | null;
}

export async function listRecurring(ctx: Ctx) {
  requirePerm(ctx, "finance", "view");
  const scope = scopeBranches(ctx);
  return (await listAll(ctx.store, "recurring_titles", { filters: [["eq", "companyId", ctx.companyId]] }))
    .filter((r) => inScope(scope, r.branchId))
    .sort((a, b) => (a.active === b.active ? String(a.description).localeCompare(String(b.description)) : a.active ? -1 : 1));
}

export async function saveRecurring(ctx: Ctx, id: string | null, input: RecurringInput) {
  requirePerm(ctx, "finance", "edit");
  requireAction(ctx, "finance.recurring");
  const branchId = requireBranch(ctx);
  const err = validateRecurring(input);
  if (err) throw new BusinessError(err);
  if (input.categoryId) {
    const cat = await ctx.store.get("fin_categories", input.categoryId);
    assert(cat && cat.companyId === ctx.companyId, "Categoria inválida.");
    assert(cat!.type === (input.kind === "receivable" ? "revenue" : "expense"), input.kind === "receivable" ? "Use uma categoria de receita." : "Use uma categoria de despesa.");
  }
  if (input.costCenterId) {
    const cc = await ctx.store.get("cost_centers", input.costCenterId);
    assert(cc && cc.companyId === ctx.companyId, "Centro de custo inválido.");
  }
  const data = {
    kind: input.kind,
    partyType: input.partyType ?? (input.kind === "receivable" ? "customer" : "supplier"),
    partyId: input.partyId ?? null,
    partyName: input.partyName.trim(),
    description: input.description.trim(),
    amount: input.amount,
    dueDay: input.dueDay,
    startMonth: input.startMonth,
    endMonth: input.endMonth || null,
    categoryId: input.categoryId || null,
    costCenterId: input.costCenterId || null,
    methodKind: input.methodKind || null,
  };
  if (id) {
    const before = await ctx.store.getOrThrow("recurring_titles", id);
    assert(before.companyId === ctx.companyId, "Cobrança recorrente não encontrada.");
    assert(before.branchId === branchId, "Cobrança recorrente de outra filial: troque a filial no topo da tela.");
    const after = await ctx.store.update("recurring_titles", id, data, { companyId: ctx.companyId });
    await audit(ctx, { module: "finance", action: "recurring.update", entityType: "recurring_title", entityId: id, summary: `Cobrança recorrente "${data.description}" alterada`, before, after: data });
    return after;
  }
  const doc = await ctx.store.create("recurring_titles", { ...data, companyId: ctx.companyId, branchId, active: true, lastMonth: null, generatedCount: 0, createdBy: ctx.user.id });
  await audit(ctx, { module: "finance", action: "recurring.create", entityType: "recurring_title", entityId: doc.id, summary: `Cobrança recorrente "${data.description}" criada (${data.kind === "receivable" ? "a receber" : "a pagar"})`, after: data });
  return doc;
}

export async function setRecurringActive(ctx: Ctx, id: string, active: boolean, reason?: string | null) {
  requirePerm(ctx, "finance", "edit");
  requireAction(ctx, "finance.recurring");
  const r = await ctx.store.getOrThrow("recurring_titles", id);
  assert(r.companyId === ctx.companyId, "Cobrança recorrente não encontrada.");
  assert(inScope(scopeBranches(ctx), r.branchId), "Cobrança recorrente de outra filial.");
  if (!active) assert((reason ?? "").trim().length >= 5, "Informe o motivo do encerramento (ao menos 5 letras).");
  const doc = await ctx.store.update("recurring_titles", id, { active }, { companyId: ctx.companyId });
  await audit(ctx, { module: "finance", action: active ? "recurring.activate" : "recurring.revoke", entityType: "recurring_title", entityId: id, summary: `Cobrança recorrente "${r.description}" ${active ? "reativada" : "encerrada"}`, reason: reason ?? null });
  return doc;
}

/** Id determinístico do título de um modelo num mês: gerar de novo nunca duplica. */
export const recurringIdem = (tplId: string, month: string) => `recurring:${tplId}:${month}`;

/**
 * Gera os títulos do mês para os modelos ativos (da filial ativa). Idempotente: mês já gerado é pulado. Um modelo com
 * erro (ex.: período fechado) não impede os demais — volta na lista de erros.
 */
export async function generateRecurring(ctx: Ctx, month: string) {
  requirePerm(ctx, "finance", "edit");
  requireAction(ctx, "finance.recurring");
  const branchId = requireBranch(ctx);
  assert(isMonth(month), "Mês inválido.");
  const tpls = (await listAll(ctx.store, "recurring_titles", { filters: [["eq", "companyId", ctx.companyId], ["eq", "branchId", branchId]] })).filter((t) => recurringApplies(t as any, month));
  const created: Doc[] = [];
  const skipped: string[] = [];
  const errors: Array<{ description: string; error: string }> = [];
  for (const t of tpls) {
    const idemKey = recurringIdem(t.id, month);
    if (await ctx.store.get("titles", detId("title", idemKey))) {
      skipped.push(t.description);
      continue;
    }
    try {
      const startedAt = new Date(Date.now() - 1000).toISOString();
      const dueDate = recurringDueDate(month, t.dueDay);
      const title = await createTitle(ctx, {
        kind: t.kind,
        partyType: t.partyType,
        partyId: t.partyId,
        partyName: t.partyName,
        description: `${t.description} — ${month.slice(5)}/${month.slice(0, 4)}`,
        originType: "recurring",
        originId: t.id,
        issueDate: today() < dueDate ? today() : dueDate,
        competenceDate: `${month}-01`,
        categoryId: t.categoryId,
        costCenterId: t.costCenterId,
        installments: [{ dueDate, amount: t.amount, methodKind: t.methodKind ?? undefined }],
        idemKey,
        branchId,
      });
      // corrida: outra geração simultânea criou o mesmo título (createTitle devolve o existente) — não conta de novo
      if (String(title.createdAt ?? "") < startedAt || title.createdBy !== ctx.user.id) {
        skipped.push(t.description);
        continue;
      }
      created.push(title);
      await ctx.store.update("recurring_titles", t.id, { lastMonth: t.lastMonth && t.lastMonth > month ? t.lastMonth : month, generatedCount: (t.generatedCount ?? 0) + 1 }, { companyId: ctx.companyId });
    } catch (e) {
      if (isConflict(e)) skipped.push(t.description);
      else errors.push({ description: t.description, error: e instanceof Error ? e.message : String(e) });
    }
  }
  if (created.length) await audit(ctx, { module: "finance", action: "recurring.generate", entityType: "recurring_title", entityId: null, summary: `${created.length} título(s) recorrente(s) gerado(s) para ${month}`, after: { month, titles: created.map((c) => c.id) } });
  return { created, skipped, errors };
}

/** Modelos que ainda não geraram o mês (aviso na tela). */
export async function recurringPending(ctx: Ctx, month: string) {
  const list = (await listRecurring(ctx)).filter((t) => recurringApplies(t as any, month));
  const out: Doc[] = [];
  for (const t of list) if (!(await ctx.store.get("titles", detId("title", recurringIdem(t.id, month))))) out.push(t);
  return out;
}

// ───────────────────────────── 18.32 Empréstimos e financiamentos

export interface LoanInput {
  lender: string;
  description?: string | null;
  principal: number;
  monthlyRateBps: number;
  months: number;
  system: LoanSystem;
  firstDue: string;
  contractDate?: string | null;
  /** conta que recebeu o dinheiro (lança a entrada); vazio = só as parcelas */
  accountId?: string | null;
  /**
   * categoria do principal: do grupo Financiamento (fora do resultado; atividade de financiamento no fluxo de caixa) —
   * empréstimo não é receita nem despesa. Vazio = a categoria "Empréstimos e financiamentos" (criada na 1ª vez).
   */
  principalCategoryId?: string | null;
  /** categoria dos juros (despesa; sugestão: "Despesas financeiras") */
  interestCategoryId?: string | null;
  idemKey: string;
}

/**
 * Registra o empréstimo: tabela Price/SAC e, por parcela, um título a pagar da AMORTIZAÇÃO e outro dos JUROS, cada um
 * com competência no próprio vencimento (o DRE mostra os juros mês a mês; o principal fica fora do resultado). Com conta
 * informada, lança a entrada do valor recebido. Cada passo é idempotente (mesma chave): repetir completa o que faltou,
 * sem duplicar — e cada título é gravado na sua própria transação (limite de escritas por transação).
 */
export async function registerLoan(ctx: Ctx, input: LoanInput) {
  requirePerm(ctx, "finance", "edit");
  requireAction(ctx, "finance.loans");
  const branchId = requireBranch(ctx);
  const err = validateLoan(input);
  if (err) throw new BusinessError(err);
  const id = detId("loan", ctx.companyId, input.idemKey);
  const existing = await ctx.store.get("loans", id);
  if (existing) {
    assert(existing.companyId === ctx.companyId, "Empréstimo não encontrado.");
    return existing;
  }
  const contractDate = input.contractDate || today();
  await assertPeriodOpen(ctx.store, ctx.companyId, contractDate, "empréstimo (data do contrato)");
  const cats = new Map((await listAll(ctx.store, "fin_categories", { filters: [["eq", "companyId", ctx.companyId]] })).map((c) => [c.id, c]));
  if (input.principalCategoryId) {
    assert(cats.has(input.principalCategoryId), "Categoria do principal inválida.");
    // Investimentos: aceito só pelos planos/registros anteriores ao grupo Financiamento (17/12/2026) — o principal do
    // empréstimo (origem "loan") aparece como financiamento no DRE e no fluxo de caixa de qualquer forma
    const g = effectiveDreGroup(input.principalCategoryId, cats as Map<string, any>);
    assert(cats.get(input.principalCategoryId)?.type === "expense", "A categoria do principal deve ser de despesa (é ela que recebe a amortização).");
    assert(g === FINANCING_GROUP || g === "Investimentos", "A categoria do principal deve ser do grupo Financiamento (fora do resultado; planos antigos: Investimentos): empréstimo não é receita nem despesa.");
  }
  const principalCategoryId = input.principalCategoryId || (await financingCategory(ctx, cats)).id;
  if (input.interestCategoryId) {
    assert(cats.get(input.interestCategoryId)?.type === "expense", "A categoria dos juros deve ser de despesa.");
    // juros são despesa financeira (no resultado): categoria de Financiamento ou Investimentos os tiraria do resultado
    const ig = effectiveDreGroup(input.interestCategoryId, cats as Map<string, any>);
    assert(ig !== FINANCING_GROUP && ig !== "Investimentos", "Os juros são despesa financeira: escolha uma categoria de despesa fora dos grupos Financiamento e Investimentos (ideal: Despesas financeiras).");
  }
  if (input.accountId) {
    const acc = await ctx.store.get("financial_accounts", input.accountId);
    assert(acc && acc.companyId === ctx.companyId && acc.active !== false, "Conta financeira inválida ou inativa.");
  }
  const schedule = loanSchedule(input);
  const interestTotal = schedule.reduce((a, r) => a + r.interest, 0);
  const lender = input.lender.trim();
  const desc = input.description?.trim() || `Empréstimo ${lender}`;
  // a conta a pagar só nasce autorizada para quem pode autorizar; senão segue o fluxo normal de autorização
  const canApprove = canDo(ctx.user, "finance.approve_payable");
  const titleIds: Array<{ number: number; principal: string | null; interest: string | null }> = [];
  const part = async (kind: "principal" | "interest", r: (typeof schedule)[number]) => {
    const amount = kind === "principal" ? r.principal : r.interest;
    if (amount <= 0) return null;
    const t = await createTitle(ctx, {
      kind: "payable", partyType: "other", partyName: lender, originType: "loan", originId: id,
      description: `${desc} — ${kind === "principal" ? "amortização" : "juros"} ${r.number}/${schedule.length}`,
      issueDate: contractDate, competenceDate: r.dueDate,
      categoryId: kind === "principal" ? principalCategoryId : (input.interestCategoryId ?? null), approvalStatus: "pending",
      installments: [{ dueDate: r.dueDate, amount }], idemKey: `loan:${id}:${kind}:${r.number}`, branchId,
    });
    if (canApprove && t.approvalStatus !== "approved") await approvePayable(ctx, t.id, "Empréstimo registrado por quem pode autorizar");
    return t.id as string;
  };
  for (const r of schedule) titleIds.push({ number: r.number, principal: await part("principal", r), interest: await part("interest", r) });
  let entryId: string | null = null;
  if (input.accountId) {
    const idemKey = `loan:${id}:entry`;
    try {
      entryId = (await ctx.store.transaction((t: Store) => postEntry(ctx, t, { accountId: input.accountId!, date: contractDate, amount: input.principal, kind: "receipt", description: `${desc} — valor recebido`, categoryId: principalCategoryId, originType: "loan", originId: id, idemKey, branchId }))).id;
    } catch (e) {
      if (!isConflict(e)) throw e;
      entryId = (await listAll(ctx.store, "account_entries", { filters: [["eq", "idemKey", idemKey]] }))[0]?.id ?? null;
    }
  }
  let loan: Doc;
  try {
    loan = await ctx.store.create("loans", {
      companyId: ctx.companyId, branchId, lender, description: desc, principal: input.principal, monthlyRateBps: input.monthlyRateBps, months: input.months,
      system: input.system, firstDue: input.firstDue, contractDate, schedule, interestTotal, titleIds,
      accountId: input.accountId ?? null, entryId, status: "active", idemKey: `${ctx.companyId}:${input.idemKey}`, createdBy: ctx.user.id,
    }, id);
  } catch (e) {
    if (!isConflict(e)) throw e;
    const again = await ctx.store.get("loans", id);
    assert(again && again.companyId === ctx.companyId, "Empréstimo não encontrado.");
    return again!;
  }
  await audit(ctx, {
    module: "finance", action: "loan.create", entityType: "loan", entityId: id,
    summary: `Empréstimo com ${lender} registrado: ${input.months} parcela(s) (${input.system === "price" ? "Price" : "SAC"})`,
    after: { principal: input.principal, monthlyRateBps: input.monthlyRateBps, months: input.months, interestTotal },
  });
  return loan;
}

/** Grupo do plano de categorias para empréstimos e financiamentos (fora do resultado). */
export const FINANCING_GROUP = "Financiamento";
export const FINANCING_CATEGORY_NAME = "Empréstimos e financiamentos";

/**
 * Categoria do principal quando o usuário não escolhe: a ativa do grupo Financiamento (a de nome padrão primeiro) ou,
 * se o plano não tiver nenhuma, cria "Empréstimos e financiamentos" (id fixo por empresa: dois registros simultâneos
 * criam uma só). Só acrescenta — nada do plano existente muda.
 */
export async function financingCategory(ctx: Ctx, cats: Map<string, Doc>): Promise<Doc> {
  const inGroup = [...cats.values()].filter((c) => c.active !== false && c.type === "expense" && effectiveDreGroup(c.id, cats as Map<string, any>) === FINANCING_GROUP);
  const found = inGroup.find((c) => c.name === FINANCING_CATEGORY_NAME) ?? inGroup[0];
  if (found) return found;
  const id = detId("fincat-financing", ctx.companyId);
  try {
    const c = await ctx.store.create("fin_categories", { companyId: ctx.companyId, name: FINANCING_CATEGORY_NAME, type: "expense", dreGroup: FINANCING_GROUP, active: true, createdBy: ctx.user.id }, id);
    await audit(ctx, {
      module: "finance", action: "fin_category.create", entityType: "fin_category", entityId: id,
      summary: `Categoria "${FINANCING_CATEGORY_NAME}" (grupo Financiamento, fora do resultado) criada para o principal dos empréstimos`,
      after: { name: FINANCING_CATEGORY_NAME, dreGroup: FINANCING_GROUP },
    });
    return c;
  } catch (e) {
    if (!isConflict(e)) throw e;
    const again = await ctx.store.get("fin_categories", id);
    assert(again && again.companyId === ctx.companyId, "Categoria de financiamento indisponível.");
    assert(again!.active !== false && again!.dreGroup === FINANCING_GROUP, `A categoria "${FINANCING_CATEGORY_NAME}" foi desativada ou mudou de grupo: reative-a (grupo Financiamento) ou escolha outra do grupo Financiamento.`);
    return again!;
  }
}

/** Opções de categorias ativas cujo grupo efetivo (próprio ou herdado) é `group` — para o formulário do empréstimo. */
export async function finCategoriesOfGroup(ctx: Ctx, group: string) {
  const cats = new Map((await listAll(ctx.store, "fin_categories", { filters: [["eq", "companyId", ctx.companyId]] })).map((c) => [c.id, c]));
  return [...cats.values()]
    .filter((c) => c.active !== false && c.type === "expense" && effectiveDreGroup(c.id, cats as Map<string, any>) === group)
    .map((c) => ({ value: c.id as string, label: c.name as string }))
    .sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
}

/** Opções para a categoria dos juros: despesas ativas fora dos grupos Financiamento e Investimentos. */
export async function interestCategoryOptions(ctx: Ctx) {
  const cats = new Map((await listAll(ctx.store, "fin_categories", { filters: [["eq", "companyId", ctx.companyId]] })).map((c) => [c.id, c]));
  return [...cats.values()]
    .filter((c) => c.active !== false && c.type === "expense" && ![FINANCING_GROUP, "Investimentos"].includes(effectiveDreGroup(c.id, cats as Map<string, any>) ?? ""))
    .map((c) => ({ value: c.id as string, label: c.name as string }))
    .sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
}

/** Empréstimos com o saldo devedor de hoje (soma em aberto dos títulos de amortização e de juros). */
export async function listLoans(ctx: Ctx) {
  requirePerm(ctx, "finance", "view");
  const scope = scopeBranches(ctx);
  const loans = (await listAll(ctx.store, "loans", { filters: [["eq", "companyId", ctx.companyId]] })).filter((l) => inScope(scope, l.branchId));
  const out = [];
  for (const l of loans) {
    const titles = await listAll(ctx.store, "titles", { filters: [["eq", "companyId", ctx.companyId], ["eq", "originType", "loan"], ["eq", "originId", l.id]] });
    const open = (kind: string) => titles.filter((t) => t.status !== "cancelled" && String(t.description).includes(` — ${kind} `)).reduce((a, t) => a + (t.balance ?? 0), 0);
    const next = (l.schedule as Array<{ dueDate: string; amount: number }>).find((r) => r.dueDate >= today());
    out.push({ ...l, principalOpen: open("amortização"), interestOpen: open("juros"), next: next ?? null });
  }
  return out.sort((a, b) => String(b.contractDate).localeCompare(String(a.contractDate)));
}

// ───────────────────────────── 18.28 Rateio por centro de custo

/** Grava (ou remove, com lista vazia) o rateio de um título entre centros de custo. */
export async function setTitleAllocation(ctx: Ctx, titleId: string, list: Array<{ costCenterId?: string | null; bps?: number | null }>, reason?: string | null) {
  requirePerm(ctx, "finance", "edit");
  requireAction(ctx, "finance.allocation");
  const title = await ctx.store.getOrThrow("titles", titleId);
  assert(title.companyId === ctx.companyId, "Título não encontrado.");
  assert(inScope(scopeBranches(ctx), title.branchId), "Título de outra filial.");
  assert(title.status !== "cancelled", "Título cancelado não pode ser rateado.");
  await assertPeriodOpen(ctx.store, ctx.companyId, title.competenceDate ?? title.issueDate, "rateio (competência do título)");
  const allocs = normalizeAllocations(list);
  if (typeof allocs === "string") throw new BusinessError(allocs);
  if (allocs.length) {
    const ccs = new Map((await listAll(ctx.store, "cost_centers", { filters: [["eq", "companyId", ctx.companyId]] })).map((c) => [c.id, c]));
    for (const a of allocs) assert(ccs.has(a.costCenterId), "Centro de custo inválido no rateio.");
  }
  const after = await ctx.store.update("titles", titleId, { allocations: allocs.length ? allocs : null }, { companyId: ctx.companyId });
  await audit(ctx, {
    module: "finance", action: allocs.length ? "title.allocation" : "title.allocation_revoke", entityType: "title", entityId: titleId,
    summary: allocs.length ? `Rateio do título nº ${title.number} em ${allocs.length} centros de custo` : `Rateio do título nº ${title.number} removido`,
    before: { allocations: title.allocations ?? null }, after: { allocations: allocs }, reason: reason ?? null,
  });
  return after;
}

// ───────────────────────────── 18.38 Resultado por centro de custo (unidade de negócio)

export interface CostCenterResultRow {
  costCenterId: string | null;
  revenue: number;
  expense: number;
  result: number;
  months: Record<string, number>;
}

/**
 * Resultado por centro de custo no regime de competência — mesma base e mesmos grupos do DRE (compras de mercadoria,
 * investimentos e adiantamentos ficam fora). Título rateado é dividido pelos percentuais do rateio.
 */
export async function costCenterResult(ctx: Ctx, f: { from: string; to: string }) {
  requirePerm(ctx, "finance", "view");
  requireAction(ctx, "finance.budget");
  const scope = scopeBranches(ctx);
  const { items } = await competenceItems(ctx, { from: f.from, to: f.to, branchId: ctx.branchId });
  const cats = new Map((await listAll(ctx.store, "fin_categories", { filters: [["eq", "companyId", ctx.companyId]] })).map((c) => [c.id, c]));
  const titleIds = [...new Set(items.map((i) => i.titleId).filter(Boolean) as string[])];
  const allocByTitle = new Map<string, Allocation[]>();
  for (let k = 0; k < titleIds.length; k += 200) {
    const chunk = titleIds.slice(k, k + 200);
    for (const t of await listAll(ctx.store, "titles", { filters: [["eq", "id", chunk]] })) if (Array.isArray(t.allocations) && t.allocations.length) allocByTitle.set(t.id, t.allocations);
  }
  const rows = new Map<string, CostCenterResultRow>();
  const add = (cc: string | null, month: string, amount: number) => {
    const key = cc ?? "__none__";
    let r = rows.get(key);
    if (!r) rows.set(key, (r = { costCenterId: cc, revenue: 0, expense: 0, result: 0, months: {} }));
    if (amount >= 0) r.revenue += amount;
    else r.expense += -amount;
    r.result += amount;
    r.months[month] = (r.months[month] ?? 0) + amount;
  };
  let outside = 0;
  for (const it of items) {
    if (!inScope(scope, it.branchId)) continue;
    const { group } = dreGroupOf(it, cats);
    if (group.startsWith("__")) {
      outside += it.amount;
      continue;
    }
    const month = it.date.slice(0, 7);
    const allocs = it.titleId ? allocByTitle.get(it.titleId) : undefined;
    if (allocs) for (const p of splitByAllocation(it.amount, allocs)) add(p.costCenterId, month, p.amount);
    else add(it.costCenterId ?? null, month, it.amount);
  }
  const list = [...rows.values()].sort((a, b) => (a.costCenterId === null ? 1 : b.costCenterId === null ? -1 : b.result - a.result));
  const total = list.reduce((a, r) => ({ revenue: a.revenue + r.revenue, expense: a.expense + r.expense, result: a.result + r.result }), { revenue: 0, expense: 0, result: 0 });
  return { rows: list, total, outside, allocatedTitles: allocByTitle.size };
}

// ───────────────────────────── 18.30 Orçamento financeiro

export async function saveBudget(ctx: Ctx, input: { year: number; categoryId: string; months: Array<number | null | undefined> }) {
  requirePerm(ctx, "finance", "edit");
  requireAction(ctx, "finance.budget");
  assert(Number.isInteger(input.year) && input.year >= 2000 && input.year <= 2100, "Ano inválido.");
  const cat = await ctx.store.get("fin_categories", input.categoryId);
  assert(cat && cat.companyId === ctx.companyId, "Categoria inválida.");
  const months = normalizeBudgetMonths(input.months);
  if (typeof months === "string") throw new BusinessError(months);
  const id = detId("budget", ctx.companyId, String(input.year), input.categoryId);
  const before = await ctx.store.get("finance_budgets", id);
  const total = months.reduce((a, v) => a + v, 0);
  const doc = before
    ? await ctx.store.update("finance_budgets", id, { months, total, updatedBy: ctx.user.id }, { companyId: ctx.companyId })
    : await ctx.store.create("finance_budgets", { companyId: ctx.companyId, branchId: null, year: input.year, categoryId: input.categoryId, months, total, createdBy: ctx.user.id, updatedBy: ctx.user.id }, id);
  await audit(ctx, { module: "finance", action: before ? "budget.update" : "budget.create", entityType: "finance_budget", entityId: id, summary: `Orçamento ${input.year} da categoria "${cat!.name}" ${before ? "alterado" : "criado"}`, before: before ? { months: before.months } : undefined, after: { months } });
  return doc;
}

export async function deleteBudget(ctx: Ctx, id: string) {
  requirePerm(ctx, "finance", "edit");
  requireAction(ctx, "finance.budget");
  const b = await ctx.store.getOrThrow("finance_budgets", id);
  assert(b.companyId === ctx.companyId, "Orçamento não encontrado.");
  await ctx.store.delete("finance_budgets", id, { companyId: ctx.companyId });
  await audit(ctx, { module: "finance", action: "budget.revoke", entityType: "finance_budget", entityId: id, summary: `Orçamento ${b.year} de uma categoria removido`, before: { months: b.months } });
}

/** Orçado × realizado por categoria e mês (realizado = DRE gerencial por competência, sem sinal). */
export async function budgetReport(ctx: Ctx, year: number) {
  requirePerm(ctx, "finance", "view");
  requireAction(ctx, "finance.budget");
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const scope = scopeBranches(ctx);
  const [budgets, cats, { items }] = await Promise.all([
    listAll(ctx.store, "finance_budgets", { filters: [["eq", "companyId", ctx.companyId], ["eq", "year", year]] }),
    listAll(ctx.store, "fin_categories", { filters: [["eq", "companyId", ctx.companyId]] }),
    competenceItems(ctx, { from, to, branchId: ctx.branchId }),
  ]);
  const catMap = new Map(cats.map((c) => [c.id, c]));
  const actual = new Map<string, number[]>();
  for (const it of items) {
    if (!it.categoryId || !inScope(scope, it.branchId)) continue;
    const m = Number(it.date.slice(5, 7)) - 1;
    const arr = actual.get(it.categoryId) ?? Array(12).fill(0);
    arr[m] += it.amount;
    actual.set(it.categoryId, arr);
  }
  const rows = budgets.map((b) => {
    const cat = catMap.get(b.categoryId);
    const type: "revenue" | "expense" = cat?.type === "revenue" ? "revenue" : "expense";
    const act = (actual.get(b.categoryId) ?? Array(12).fill(0)).map((v) => Math.abs(v));
    const budgetTotal = (b.months as number[]).reduce((a, v) => a + v, 0);
    const actualTotal = act.reduce((a, v) => a + v, 0);
    return { id: b.id, categoryId: b.categoryId, categoryName: cat?.name ?? "—", type, budget: b.months as number[], actual: act, budgetTotal, actualTotal, status: budgetStatus(actualTotal, budgetTotal, type) };
  });
  return rows.sort((a, b) => (a.type === b.type ? a.categoryName.localeCompare(b.categoryName) : a.type === "revenue" ? -1 : 1));
}

// ───────────────────────────── 18.36 Tesouraria

/**
 * Posição de caixa: saldo de cada conta hoje, a posição de hoje (saldo − vencidos a pagar) e o que vence a receber/pagar
 * por faixa (até 90 dias), acumulado a partir da posição de hoje. Vencidos a receber ficam fora da posição, à parte.
 */
export async function treasuryPosition(ctx: Ctx) {
  requirePerm(ctx, "finance", "view");
  requireAction(ctx, "finance.treasury");
  const scope = scopeBranches(ctx);
  const t0 = today();
  const accounts = (await listAll(ctx.store, "financial_accounts", { filters: [["eq", "companyId", ctx.companyId]] }))
    .filter((a) => a.active !== false && inScope(scope, a.branchId))
    .map((a) => ({ id: a.id, name: a.name as string, kind: a.kind as string, balance: (a.balance as number) ?? 0 }))
    .sort((a, b) => b.balance - a.balance);
  const cash = accounts.reduce((s, a) => s + a.balance, 0);
  const horizon = new Date(Date.parse(`${t0}T00:00:00Z`) + 90 * 86_400_000).toISOString().slice(0, 10);
  const open = (await listAll(ctx.store, "installments", { filters: [["eq", "companyId", ctx.companyId], ["eq", "status", ["open", "partial"]], ["lte", "dueDate", horizon]] }))
    .filter((i) => (i.balance ?? 0) > 0 && inScope(scope, i.branchId));
  const forecastTitles = new Set<string>();
  const titleIds = [...new Set(open.map((i) => i.titleId as string))];
  for (let k = 0; k < titleIds.length; k += 200) for (const t of await listAll(ctx.store, "titles", { filters: [["eq", "id", titleIds.slice(k, k + 200)]] })) if (t.forecast) forecastTitles.add(t.id);
  const buckets = Object.fromEntries(TREASURY_BUCKETS.map((b) => [b.key, { receivable: 0, payable: 0 }])) as Record<TreasuryBucket, { receivable: number; payable: number }>;
  for (const i of open) {
    const b = treasuryBucket(diffDays(t0, i.dueDate));
    if (!b) continue;
    buckets[b][i.kind === "receivable" ? "receivable" : "payable"] += i.balance;
  }
  // posição de hoje (17/12/2026): os vencidos A PAGAR já entram — é dinheiro que vai sair; os vencidos A RECEBER ficam
  // fora (não se sabe se e quando entram) e aparecem à parte
  const positionToday = cash - buckets.overdue.payable;
  let running = positionToday;
  const projection = TREASURY_BUCKETS.filter((b) => b.key !== "overdue").map((b) => {
    running += buckets[b.key].receivable - buckets[b.key].payable;
    return { key: b.key, label: b.label, position: running };
  });
  return { date: t0, accounts, cash, positionToday, buckets, projection, forecastCount: forecastTitles.size };
}
