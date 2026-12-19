/**
 * Fechamento consolidado do caixa (07.19) — cálculo puro, sem banco.
 *
 * Junta as sessões de caixa de um período (todas as filiais ou uma) em um só quadro:
 *  - por forma de pagamento: previsto, informado e diferença (a diferença é a VINCULANTE gravada no fechamento
 *    de cada sessão — na conferência cega vale a da apuração, nunca uma conta refeita aqui);
 *  - totais do movimento (fundo, vendas, suprimentos, sangrias, devoluções, troco, recebimentos);
 *  - por filial: sessões, vendido e diferença.
 * Sessões ainda abertas NÃO entram nas somas (o previsto delas muda a cada venda e pode estar oculto pela
 * conferência cega): aparecem só na lista de pendências, e o registro do fechamento consolidado fica bloqueado.
 */

export const CASH_METHOD_LABEL: Record<string, string> = {
  cash: "Dinheiro", debit: "Cartão de débito", credit: "Cartão de crédito", pix: "Pix", pix_to_verify: "Pix a conferir", store_credit: "Vale-crédito", loyalty: "Pontos de fidelidade",
  crediario: "Crediário", boleto: "Boleto", voucher: "Voucher", other: "Outros",
};

/** Ordem de exibição das formas (as desconhecidas vão ao fim, em ordem alfabética). */
const ORDER = Object.keys(CASH_METHOD_LABEL);

export interface ConsolidationSession {
  id: string;
  number: number;
  branchId: string;
  branchName: string;
  terminalName: string;
  operatorName: string;
  status: string;
  openedAt: string;
  closedAt: string | null;
  /** previsto por forma gravado no fechamento */
  expected: Record<string, number> | null;
  /** informado por forma gravado no fechamento */
  counted: Record<string, number> | null;
  /** diferença vinculante gravada no fechamento (informado − previsto) */
  differences: Record<string, number> | null;
  /** totais do movimento gravados no fechamento (histórico "closed") */
  totals: Partial<ConsolidatedTotals> | null;
  receivables?: number;
  justification?: string | null;
}

export interface ConsolidatedTotals {
  opening: number;
  sales: number;
  salesCount: number;
  supply: number;
  withdrawal: number;
  refunds: number;
  change: number;
  cashSales: number;
  receivables: number;
}

export interface ConsolidatedMethod {
  key: string;
  label: string;
  expected: number;
  counted: number;
  difference: number;
}

export interface ConsolidatedBranch {
  branchId: string;
  branchName: string;
  sessions: number;
  sales: number;
  salesCount: number;
  difference: number;
}

export interface Consolidation {
  closedCount: number;
  open: ConsolidationSession[];
  closed: ConsolidationSession[];
  byMethod: ConsolidatedMethod[];
  totals: ConsolidatedTotals;
  difference: number;
  sessionsWithDiff: number;
  byBranch: ConsolidatedBranch[];
}

const isOpen = (s: Pick<ConsolidationSession, "status">) => s.status === "open" || s.status === "reopened";
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);

export function emptyTotals(): ConsolidatedTotals {
  return { opening: 0, sales: 0, salesCount: 0, supply: 0, withdrawal: 0, refunds: 0, change: 0, cashSales: 0, receivables: 0 };
}

export function consolidateSessions(sessions: ConsolidationSession[]): Consolidation {
  const open = sessions.filter(isOpen);
  const closed = sessions.filter((s) => s.status === "closed");
  const methods = new Map<string, ConsolidatedMethod>();
  const method = (k: string) => {
    let m = methods.get(k);
    if (!m) methods.set(k, (m = { key: k, label: CASH_METHOD_LABEL[k] ?? k, expected: 0, counted: 0, difference: 0 }));
    return m;
  };
  const totals = emptyTotals();
  const branches = new Map<string, ConsolidatedBranch>();
  let difference = 0;
  let sessionsWithDiff = 0;
  for (const s of closed) {
    for (const [k, v] of Object.entries(s.expected ?? {})) method(k).expected += n(v);
    for (const [k, v] of Object.entries(s.counted ?? {})) method(k).counted += n(v);
    let own = 0;
    for (const [k, v] of Object.entries(s.differences ?? {})) {
      method(k).difference += n(v);
      own += n(v);
    }
    if (Object.keys(s.differences ?? {}).length) sessionsWithDiff += 1;
    difference += own;
    const t = s.totals ?? {};
    for (const key of Object.keys(totals) as (keyof ConsolidatedTotals)[]) if (key !== "receivables") totals[key] += n(t[key]);
    totals.receivables += n(s.receivables ?? t.receivables);
    let b = branches.get(s.branchId);
    if (!b) branches.set(s.branchId, (b = { branchId: s.branchId, branchName: s.branchName, sessions: 0, sales: 0, salesCount: 0, difference: 0 }));
    b.sessions += 1;
    b.sales += n(t.sales);
    b.salesCount += n(t.salesCount);
    b.difference += own;
  }
  const byMethod = [...methods.values()].sort((a, b) => {
    const ia = ORDER.indexOf(a.key);
    const ib = ORDER.indexOf(b.key);
    if (ia !== ib) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    return a.key.localeCompare(b.key);
  });
  return {
    closedCount: closed.length,
    open,
    closed,
    byMethod,
    totals,
    difference,
    sessionsWithDiff,
    byBranch: [...branches.values()].sort((a, b) => a.branchName.localeCompare(b.branchName)),
  };
}

/** Dois períodos [de, até] (datas AAAA-MM-DD) se sobrepõem? */
export function periodsOverlap(a: { from: string; to: string }, b: { from: string; to: string }) {
  return a.from <= b.to && b.from <= a.to;
}
