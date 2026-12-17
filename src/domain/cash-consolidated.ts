import { isConflict, listAll } from "@/lib/db";
import type { Doc, Filter } from "@/lib/db/types";
import { BusinessError, assert } from "@/lib/core/errors";
import { requireAction, requireBranch, requirePerm, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { dayRange, nowIso, today } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { consolidateSessions, periodsOverlap, type Consolidation, type ConsolidationSession } from "./cash-consolidated-calc";

/**
 * Fechamento consolidado do caixa (07.19): todas as sessões de caixa do período, por filial e forma de pagamento.
 * Só leitura do que cada fechamento de sessão já gravou (previsto, informado, diferença vinculante e totais) —
 * nada aqui altera sessão, movimento ou venda. O "registro" do consolidado é um retrato auditado do dia/período
 * (cash_day_closings), revogável com motivo.
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface ConsolidationScope {
  from: string;
  to: string;
  /** filial do recorte; null = todas as filiais (só sem filial ativa na sessão) */
  branchId: string | null;
}

function normScope(ctx: Ctx, input: ConsolidationScope): ConsolidationScope {
  assert(DATE_RE.test(input.from) && DATE_RE.test(input.to), "Informe as datas do período (de e até).", "invalid_period");
  assert(input.from <= input.to, "A data inicial deve ser anterior ou igual à final.", "invalid_period");
  // com filial ativa, o recorte é sempre a própria filial
  return { from: input.from, to: input.to, branchId: ctx.branchId ?? input.branchId ?? null };
}

async function names(ctx: Ctx, collection: string, ids: string[]) {
  const uniq = [...new Set(ids.filter(Boolean))];
  const out = new Map<string, string>();
  for (let i = 0; i < uniq.length; i += 100) {
    for (const d of await listAll(ctx.store, collection, { filters: [["eq", "id", uniq.slice(i, i + 100)]] })) out.set(d.id, d.name ?? "—");
  }
  return out;
}

function lastClosed(s: Doc): any {
  return [...(s.history ?? [])].reverse().find((h: any) => h?.event === "closed") ?? null;
}

/** Sessões do recorte (abertas no período) + abertas de antes que ainda não fecharam. */
async function scopeSessions(ctx: Ctx, sc: ConsolidationScope): Promise<Doc[]> {
  const { start, end } = dayRange(sc.from, sc.to);
  const base: Filter[] = [["eq", "companyId", ctx.companyId]];
  if (sc.branchId) base.push(["eq", "branchId", sc.branchId]);
  const sessions = await listAll(ctx.store, "cash_sessions", { filters: [...base, ["gte", "openedAt", start], ["lt", "openedAt", end]], orderBy: [{ field: "openedAt", dir: "asc" }] });
  // caixa aberto antes do período e ainda não fechado: pendência que impede o consolidado (só se o período chega a hoje)
  if (sc.to >= today()) {
    const stillOpen = await listAll(ctx.store, "cash_sessions", { filters: [...base, ["eq", "status", ["open", "reopened"]]] });
    for (const s of stillOpen) if (!sessions.some((x) => x.id === s.id) && s.openedAt < start) sessions.unshift(s);
  }
  return sessions;
}

export interface ConsolidationResult extends Consolidation {
  scope: ConsolidationScope;
  sessionVersions: Record<string, number>;
}

export async function loadConsolidation(ctx: Ctx, input: ConsolidationScope): Promise<ConsolidationResult> {
  requirePerm(ctx, "cash", "view");
  requireAction(ctx, "cash.consolidated");
  const sc = normScope(ctx, input);
  const sessions = await scopeSessions(ctx, sc);
  const [branches, terminals, users] = await Promise.all([
    names(ctx, "branches", sessions.map((s) => s.branchId)),
    names(ctx, "terminals", sessions.map((s) => s.terminalId)),
    names(ctx, "users", sessions.map((s) => s.operatorId)),
  ]);
  // recebimentos de parcelas no PDV (já líquidos dos estornos) por sessão fechada
  const closedIds = sessions.filter((s) => s.status === "closed").map((s) => s.id);
  const receivables = new Map<string, number>();
  for (let i = 0; i < closedIds.length; i += 100) {
    const movs = await listAll(ctx.store, "cash_movements", { filters: [["eq", "sessionId", closedIds.slice(i, i + 100)], ["eq", "type", "receivable"]] });
    for (const m of movs) receivables.set(m.sessionId, (receivables.get(m.sessionId) ?? 0) + (m.amount ?? 0));
  }
  const rows: ConsolidationSession[] = sessions.map((s) => {
    const closed = s.status === "closed";
    const h = closed ? lastClosed(s) : null;
    return {
      id: s.id,
      number: s.number ?? 0,
      branchId: s.branchId,
      branchName: branches.get(s.branchId) ?? "—",
      terminalName: terminals.get(s.terminalId) ?? "—",
      operatorName: users.get(s.operatorId) ?? "—",
      status: s.status,
      openedAt: s.openedAt,
      closedAt: s.closedAt ?? null,
      // aberto: nada de previsto (pode estar oculto pela conferência cega)
      expected: closed ? (s.expected ?? h?.expected ?? {}) : null,
      counted: closed ? (s.counted ?? h?.counted ?? {}) : null,
      differences: closed ? (s.differences ?? h?.differences ?? {}) : null,
      totals: closed ? (h?.totals ?? null) : null,
      receivables: closed ? (receivables.get(s.id) ?? 0) : 0,
      justification: closed ? (s.justification ?? null) : null,
    };
  });
  const sessionVersions: Record<string, number> = {};
  for (const s of sessions) if (s.status === "closed") sessionVersions[s.id] = s.version ?? 1;
  return { ...consolidateSessions(rows), scope: sc, sessionVersions };
}

/** Fechamentos consolidados registrados (ativos e revogados) do recorte. */
export async function listDayClosings(ctx: Ctx, input: { branchId: string | null; from?: string; to?: string }) {
  requirePerm(ctx, "cash", "view");
  requireAction(ctx, "cash.consolidated");
  const branchId = ctx.branchId ?? input.branchId ?? null;
  const filters: Filter[] = [["eq", "companyId", ctx.companyId]];
  if (branchId) filters.push(["eq", "branchId", branchId]);
  const rows = await listAll(ctx.store, "cash_day_closings", { filters, orderBy: [{ field: "closedAt", dir: "desc" }] });
  return rows.filter((r) => (!input.from || r.periodTo >= input.from) && (!input.to || r.periodFrom <= input.to));
}

/**
 * Sessões cobertas por um registro que mudaram depois dele (reaberta, fechada de novo): o retrato ficou desatualizado
 * e deve ser revogado e registrado de novo.
 */
export async function staleSessions(ctx: Ctx, closing: Doc): Promise<string[]> {
  const versions: Record<string, number> = closing.sessionVersions ?? {};
  const ids = Object.keys(versions);
  const stale: string[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    for (const s of await listAll(ctx.store, "cash_sessions", { filters: [["eq", "id", ids.slice(i, i + 100)]] })) {
      if (s.status !== "closed" || (s.version ?? 1) !== versions[s.id]) stale.push(s.id);
    }
  }
  // caixa aberto ou fechado no período depois do registro (ex.: registro do próprio dia e novo caixa à tarde)
  for (const s of await scopeSessions(ctx, { from: closing.periodFrom, to: closing.periodTo, branchId: closing.branchId })) {
    if (!(s.id in versions) && !stale.includes(s.id)) stale.push(s.id);
  }
  return stale;
}

/** Registra o fechamento consolidado da filial no período (exige todos os caixas fechados). */
export async function registerDayClosing(ctx: Ctx, input: { from: string; to: string; branchId?: string | null; notes?: string | null }) {
  requirePerm(ctx, "cash", "edit");
  requireAction(ctx, "cash.consolidated");
  // gravar exige filial ativa (o contexto "todas as filiais" é só para consulta, como no resto do sistema)
  const branchId = requireBranch(ctx);
  const branch = await ctx.store.get("branches", branchId);
  assert(branch && branch.companyId === ctx.companyId, "Filial não encontrada.", "branch_not_found");
  assert(input.to <= today(), "Não é possível registrar o fechamento de um dia que ainda não chegou.", "future_period");
  const c = await loadConsolidation(ctx, { from: input.from, to: input.to, branchId });
  assert(c.open.length === 0, `Há ${c.open.length} caixa(s) aberto(s) no período (${c.open.map((s) => `nº ${s.number} — ${s.terminalName}`).join(", ")}): feche todos antes de registrar o consolidado.`, "open_sessions");
  assert(c.closedCount > 0, "Nenhum caixa fechado no período: nada a consolidar.", "no_sessions");
  const active = (await listAll(ctx.store, "cash_day_closings", { filters: [["eq", "companyId", ctx.companyId], ["eq", "branchId", branchId], ["eq", "status", "active"]] }))
    .filter((r) => periodsOverlap({ from: r.periodFrom, to: r.periodTo }, c.scope));
  assert(active.length === 0, `Já existe fechamento consolidado registrado para este período nesta filial (${active.map((r) => `${r.periodFrom} a ${r.periodTo}`).join(", ")}). Revogue-o antes de registrar outro.`, "overlap");
  const closedAt = nowIso();
  // trava contra clique duplo/dois gerentes: um registro ativo por filial e período (liberada na revogação)
  const lockKey = `active:${branchId}:${c.scope.from}:${c.scope.to}`;
  let doc;
  try {
    doc = await ctx.store.create("cash_day_closings", {
    companyId: ctx.companyId, branchId, createdBy: ctx.user.id, periodFrom: c.scope.from, periodTo: c.scope.to, status: "active",
    sessionIds: c.closed.map((s) => s.id), sessionVersions: c.sessionVersions, sessionCount: c.closedCount,
    byMethod: c.byMethod, totals: c.totals, difference: c.difference, sessionsWithDiff: c.sessionsWithDiff,
    notes: input.notes?.trim().slice(0, 500) || null, closedBy: ctx.user.id, closedAt, lockKey,
    });
  } catch (e) {
    if (isConflict(e)) throw new BusinessError("Já existe fechamento consolidado registrado para este período nesta filial.", "overlap");
    throw e;
  }
  await audit(ctx, {
    module: "cash", action: "day_closing.create", entityType: "cash_day_closing", entityId: doc.id,
    summary: `Fechamento consolidado registrado na filial ${branch.name} (${c.scope.from} a ${c.scope.to}): ${c.closedCount} caixa(s), vendas ${formatMoney(c.totals.sales)}, ${c.difference ? `diferença ${formatMoney(c.difference)}` : "sem diferença"}`,
    after: { periodFrom: c.scope.from, periodTo: c.scope.to, sessionCount: c.closedCount, difference: c.difference, totals: c.totals },
  });
  return doc;
}

/** Revoga um fechamento consolidado (com motivo). O registro fica no histórico; pode-se registrar outro. */
export async function revokeDayClosing(ctx: Ctx, id: string, reason: string) {
  requirePerm(ctx, "cash", "edit");
  requireAction(ctx, "cash.consolidated");
  const branchId = requireBranch(ctx);
  const r = await ctx.store.get("cash_day_closings", id);
  assert(r && r.companyId === ctx.companyId && r.branchId === branchId, "Fechamento consolidado não encontrado.", "not_found");
  assert(r.status === "active", "Este fechamento consolidado já foi revogado.", "already_revoked");
  const why = (reason ?? "").trim();
  assert(why.length >= 5, "Informe o motivo da revogação (pelo menos 5 letras).", "reason_required");
  await ctx.store.update("cash_day_closings", id, { status: "revoked", revokedAt: nowIso(), revokedBy: ctx.user.id, revokeReason: why.slice(0, 300), lockKey: `revoked:${id}` });
  await audit(ctx, {
    module: "cash", action: "day_closing.revoke", entityType: "cash_day_closing", entityId: id,
    summary: `Fechamento consolidado de ${r.periodFrom} a ${r.periodTo} revogado`, before: { status: "active" }, after: { status: "revoked" }, reason: why,
  });
  return ctx.store.getOrThrow("cash_day_closings", id);
}
