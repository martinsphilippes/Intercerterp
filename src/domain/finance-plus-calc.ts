import { addMonths } from "@/lib/dates";
import { allocate, splitInstallments } from "@/lib/money";

/**
 * Regras puras do Financeiro — parte 2 da área (18.07 recorrentes, 18.28 rateio, 18.30 orçamento, 18.32 empréstimos,
 * 18.36 tesouraria, 18.38 resultado por centro de custo). Sem banco: testáveis isoladamente.
 */

// ───────────────────────────── Empréstimos (18.32)

export type LoanSystem = "price" | "sac";

export interface LoanRow {
  number: number;
  dueDate: string;
  /** amortização do principal (centavos) */
  principal: number;
  /** juros da parcela (centavos) */
  interest: number;
  /** principal + juros */
  amount: number;
  /** saldo devedor depois da parcela */
  balanceAfter: number;
}

/**
 * Tabela do empréstimo. Price: parcela constante; SAC: amortização constante. Taxa ao mês em bps (199 = 1,99%).
 * A amortização soma exatamente o principal (a última parcela absorve o arredondamento).
 */
export function loanSchedule(input: { principal: number; monthlyRateBps: number; months: number; system: LoanSystem; firstDue: string }): LoanRow[] {
  const { principal, monthlyRateBps, months, system, firstDue } = input;
  const i = monthlyRateBps / 10000;
  const rows: LoanRow[] = [];
  let balance = principal;
  const sacParts = splitInstallments(principal, months);
  const pmt = i === 0 ? principal / months : (principal * i) / (1 - Math.pow(1 + i, -months));
  for (let n = 1; n <= months; n++) {
    const interest = Math.round(balance * i);
    let amort = system === "sac" ? sacParts[n - 1] : Math.round(pmt) - interest;
    if (n === months || amort > balance) amort = balance;
    if (amort < 0) amort = 0;
    balance -= amort;
    rows.push({ number: n, dueDate: addMonths(firstDue, n - 1), principal: amort, interest, amount: amort + interest, balanceAfter: balance });
  }
  return rows;
}

export function validateLoan(input: { principal: number; monthlyRateBps: number; months: number; system: string; firstDue: string; lender: string }): string | null {
  if (!input.lender.trim()) return "Informe o banco ou credor.";
  if (!Number.isInteger(input.principal) || input.principal <= 0) return "Informe o valor emprestado.";
  if (!Number.isInteger(input.monthlyRateBps) || input.monthlyRateBps < 0 || input.monthlyRateBps > 2000) return "Taxa ao mês inválida (de 0% a 20%).";
  if (!Number.isInteger(input.months) || input.months < 1 || input.months > 120) return "Número de parcelas inválido (1 a 120).";
  if (input.principal < input.months * 100) return "Valor emprestado pequeno demais para o número de parcelas.";
  if (input.system !== "price" && input.system !== "sac") return "Escolha o sistema: Price ou SAC.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.firstDue)) return "Informe o primeiro vencimento.";
  return null;
}

// ───────────────────────────── Rateio (18.28)

export interface Allocation {
  costCenterId: string;
  /** participação em bps (10000 = 100%) */
  bps: number;
}

/** Valida e normaliza o rateio: 2 a 20 centros distintos, cada um > 0, somando 100%. Lista vazia = sem rateio. */
export function normalizeAllocations(list: Array<{ costCenterId?: string | null; bps?: number | null }>): Allocation[] | string {
  const rows = list.filter((r) => r.costCenterId && (r.bps ?? 0) !== 0).map((r) => ({ costCenterId: String(r.costCenterId), bps: Number(r.bps) }));
  if (rows.length === 0) return [];
  if (rows.length < 2) return "O rateio precisa de ao menos 2 centros de custo (para um só, use o centro de custo do título).";
  if (rows.length > 20) return "No máximo 20 centros de custo no rateio.";
  if (new Set(rows.map((r) => r.costCenterId)).size !== rows.length) return "Centro de custo repetido no rateio.";
  if (rows.some((r) => !Number.isInteger(r.bps) || r.bps <= 0)) return "Cada participação deve ser maior que zero.";
  const sum = rows.reduce((a, r) => a + r.bps, 0);
  if (sum !== 10000) return `O rateio deve somar 100% (está em ${(sum / 100).toLocaleString("pt-BR")}%).`;
  return rows;
}

/** Divide um valor (com sinal) pelo rateio, sem perder centavo. */
export function splitByAllocation(amount: number, allocs: Allocation[]): Array<{ costCenterId: string; amount: number }> {
  const parts = allocate(Math.abs(amount), allocs.map((a) => a.bps));
  const sign = amount < 0 ? -1 : 1;
  return allocs.map((a, i) => ({ costCenterId: a.costCenterId, amount: sign * parts[i] }));
}

// ───────────────────────────── Recorrentes (18.07)

export const isMonth = (m: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);

/** O modelo vale no mês? (início ≤ mês ≤ fim, quando houver fim) */
export function recurringApplies(tpl: { startMonth: string; endMonth?: string | null; active?: boolean | null }, month: string): boolean {
  if (tpl.active === false) return false;
  if (month < tpl.startMonth) return false;
  if (tpl.endMonth && month > tpl.endMonth) return false;
  return true;
}

/** Vencimento no mês: o dia escolhido (1 a 28, sempre existe em todo mês). */
export const recurringDueDate = (month: string, dueDay: number) => `${month}-${String(dueDay).padStart(2, "0")}`;

export function validateRecurring(input: { kind: string; description: string; amount: number; dueDay: number; startMonth: string; endMonth?: string | null; partyName?: string | null }): string | null {
  if (input.kind !== "receivable" && input.kind !== "payable") return "Escolha se é a receber ou a pagar.";
  if (!input.description.trim()) return "Informe a descrição.";
  if (!input.partyName?.trim()) return "Informe o cliente ou fornecedor.";
  if (!Number.isInteger(input.amount) || input.amount <= 0) return "Informe o valor mensal.";
  if (!Number.isInteger(input.dueDay) || input.dueDay < 1 || input.dueDay > 28) return "Dia de vencimento de 1 a 28.";
  if (!isMonth(input.startMonth)) return "Informe o mês de início.";
  if (input.endMonth && (!isMonth(input.endMonth) || input.endMonth < input.startMonth)) return "O mês final deve ser igual ou depois do início.";
  return null;
}

// ───────────────────────────── Orçamento (18.30)

/** 12 valores mensais (centavos, ≥ 0). */
export function normalizeBudgetMonths(values: Array<number | null | undefined>): number[] | string {
  const out = Array.from({ length: 12 }, (_, i) => Number(values[i] ?? 0));
  if (out.some((v) => !Number.isInteger(v) || v < 0)) return "Os valores do orçamento devem ser zero ou positivos.";
  return out;
}

/** Percentual realizado do orçado (bps) — null quando não há orçamento. */
export const budgetUsageBps = (actual: number, budget: number) => (budget > 0 ? Math.round((actual * 10000) / budget) : null);

/** Situação: dentro (até 100%), atenção (100–110%) ou estourado (> 110%) — para despesas; receitas invertem. */
export function budgetStatus(actual: number, budget: number, type: "revenue" | "expense"): "ok" | "warn" | "over" | "none" {
  if (budget <= 0) return actual > 0 ? (type === "expense" ? "over" : "ok") : "none";
  const u = (actual * 10000) / budget;
  if (type === "revenue") return u >= 10000 ? "ok" : u >= 9000 ? "warn" : "over";
  return u <= 10000 ? "ok" : u <= 11000 ? "warn" : "over";
}

// ───────────────────────────── Tesouraria (18.36)

export const TREASURY_BUCKETS = [
  { key: "overdue", label: "Vencidos", from: -Infinity, to: -1 },
  { key: "d7", label: "Até 7 dias", from: 0, to: 7 },
  { key: "d30", label: "8 a 30 dias", from: 8, to: 30 },
  { key: "d60", label: "31 a 60 dias", from: 31, to: 60 },
  { key: "d90", label: "61 a 90 dias", from: 61, to: 90 },
] as const;
export type TreasuryBucket = (typeof TREASURY_BUCKETS)[number]["key"];

export function treasuryBucket(daysFromToday: number): TreasuryBucket | null {
  for (const b of TREASURY_BUCKETS) if (daysFromToday >= b.from && daysFromToday <= b.to) return b.key;
  return null;
}

