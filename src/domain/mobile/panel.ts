import { listAll } from "@/lib/db";
import type { Ctx } from "@/lib/core/ctx";
import { can } from "@/lib/permissions";
import { today } from "@/lib/dates";
import { commercialOverview } from "../reports";
import { pendingApprovals, type ApprovalModules } from "./approvals";

/**
 * Painel do app do gestor no celular (37.05): os números do dia, cada bloco só para quem já vê o mesmo bloco no Painel
 * do gestor do computador (mesmas permissões): vendas (vendas ou relatórios), caixa (caixa ou PDV), financeiro
 * (financeiro), aprovações (as que a pessoa decide) e avisos não lidos.
 */
export async function mobilePanel(ctx: Ctx, opts: { branchIds: string[]; consolidated: boolean; modules: ApprovalModules }) {
  const u = ctx.user;
  const ref = today();
  const inScope = (b: string | null | undefined) => (b ? opts.branchIds.includes(b) : opts.consolidated);
  const canSales = can(u, "sales") || can(u, "reports");
  const canCash = can(u, "cash") || can(u, "pdv");
  const canFin = can(u, "finance");

  const sales = canSales ? (await commercialOverview(ctx.store, { companyId: ctx.companyId, branchIds: opts.branchIds, from: ref, to: ref })).totals : null;
  const cash = canCash
    ? (await listAll(ctx.store, "cash_sessions", { filters: [["eq", "companyId", ctx.companyId], ["eq", "branchId", opts.branchIds], ["eq", "status", ["open", "reopened"]]] })).length
    : null;
  let finance: { receivableOverdue: { count: number; amount: number }; payableToday: { count: number; amount: number }; payableOverdue: { count: number; amount: number } } | null = null;
  if (canFin) {
    const open = (await listAll(ctx.store, "installments", { filters: [["eq", "companyId", ctx.companyId], ["eq", "status", ["open", "partial"]]] })).filter((i) => inScope(i.branchId));
    const sum = (rows: typeof open) => ({ count: rows.length, amount: rows.reduce((a, i) => a + (i.balance ?? 0), 0) });
    finance = {
      receivableOverdue: sum(open.filter((i) => i.kind === "receivable" && i.dueDate < ref)),
      payableToday: sum(open.filter((i) => i.kind === "payable" && i.dueDate === ref)),
      payableOverdue: sum(open.filter((i) => i.kind === "payable" && i.dueDate < ref)),
    };
  }
  const approvals = await pendingApprovals(ctx, opts.modules);
  const unread = (await listAll(ctx.store, "notifications", { filters: [["eq", "companyId", ctx.companyId], ["eq", "userId", u.id], ["isNull", "readAt"]] })).filter((n) => !n.archivedAt).length;
  return {
    ref,
    sales: sales ? { count: sales.salesCount, net: sales.netRevenue, ticket: sales.ticket } : null,
    openCash: cash,
    finance,
    approvals: { total: approvals.length, ready: approvals.filter((a) => a.ready).length },
    unread,
  };
}
