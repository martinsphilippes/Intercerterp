import { listAll } from "@/lib/db";
import type { Doc, Filter } from "@/lib/db/types";
import { assert } from "@/lib/core/errors";
import { requireAction, requireBranch, requirePerm, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { getSetting, setSetting } from "@/lib/core/settings";
import { addDays, dayRange, today } from "@/lib/dates";
import { computeBranchReplenishment } from "./replenishment";
import { MOVEMENT_LABEL, type MovementType } from "./stock";
import {
  compareLocation, computeTurnover, cycleStatus, lotQtyInMovement, normalizeCycleConfig, normalizeLocation, turnoverBand, type CycleConfig, type TurnoverResult,
} from "./stock-analysis-calc";

/**
 * Análises de estoque (área 10): giro e disponibilidade futura (10.18/10.30), rastreio de lote (10.26),
 * contagem cíclica (10.25) e endereçamento (10.19). Tudo é leitura, exceto gravar o endereço do item e a regra da
 * contagem cíclica (com auditoria). Nada muda no saldo ou no custo.
 */

async function inChunks<T>(ids: string[], fn: (chunk: string[]) => Promise<T[]>) {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) out.push(...(await fn(ids.slice(i, i + 100))));
  return out;
}

/** Depósitos de venda/almoxarifado ativos da filial (os que formam o disponível). */
async function availableWarehouses(ctx: Ctx, branchId: string) {
  const whs = await listAll(ctx.store, "warehouses", { filters: [["eq", "companyId", ctx.companyId], ["eq", "branchId", branchId]] });
  return whs.filter((w) => w.kind === "available" && (w.status ?? "active") !== "inactive");
}

// ─────────────────────────── giro e disponibilidade futura

export interface TurnoverRow extends TurnoverResult {
  skuId: string;
  sku: string;
  name: string;
  unitCode: string;
  categoryId: string | null;
  abc: "A" | "B" | "C" | null;
  physical: number;
  available: number;
  avgCost: number;
  stockValue: number;
  band: ReturnType<typeof turnoverBand>;
  /** a receber de pedidos de compra confirmados (no horizonte e fora dele) */
  incoming: number;
  nextArrival: string | null;
  /** disponível + a receber */
  futureAvailable: number;
  daysOfCover: number | null;
  stockoutDate: string | null;
  shortageBeforeArrival: boolean;
}

export async function turnoverReport(ctx: Ctx, input: { days?: number; categoryId?: string | null }) {
  requirePerm(ctx, "stock", "view");
  requireAction(ctx, "stock.analysis");
  const branchId = requireBranch(ctx);
  const days = Math.min(365, Math.max(7, Math.round(input.days ?? 90)));
  const end = today();
  const from = addDays(end, -(days - 1));
  const { start, end: endIso } = dayRange(from, end);
  const repl = await computeBranchReplenishment(ctx.store, ctx.companyId, { branchId, historyDays: days, categoryId: input.categoryId ?? null });
  const whs = await availableWarehouses(ctx, branchId);
  const whIds = whs.map((w) => w.id);
  const skuIds = repl.map((r) => r.skuId);
  const balances = whIds.length && skuIds.length ? await inChunks(skuIds, (c) => listAll(ctx.store, "stock_balances", { filters: [["eq", "warehouseId", whIds], ["eq", "skuId", c]] })) : [];
  const balBySku = new Map<string, { physical: number; value: number; lastAvg: number }>();
  for (const b of balances) {
    const cur = balBySku.get(b.skuId) ?? { physical: 0, value: 0, lastAvg: 0 };
    cur.lastAvg = Math.max(cur.lastAvg, b.avgCost ?? 0);
    cur.physical += b.physical ?? 0;
    cur.value += Math.round(((b.physical ?? 0) * (b.avgCost ?? 0)) / 1000);
    balBySku.set(b.skuId, cur);
  }
  const movements = whIds.length && skuIds.length
    ? await inChunks(skuIds, (c) => listAll(ctx.store, "stock_movements", { filters: [["eq", "warehouseId", whIds], ["eq", "skuId", c], ["gte", "occurredAt", start], ["lt", "occurredAt", endIso]] }))
    : [];
  const movBySku = new Map<string, Doc[]>();
  for (const m of movements) movBySku.set(m.skuId, [...(movBySku.get(m.skuId) ?? []), m]);
  const rows: TurnoverRow[] = repl.map((r) => {
    const bal = balBySku.get(r.skuId) ?? { physical: 0, value: 0, lastAvg: 0 };
    // custo médio ponderado dos depósitos do disponível (saldo zero: o médio gravado no saldo; sem ele, o do item)
    const avgCost = bal.physical > 0 ? Math.round((bal.value * 1000) / bal.physical) : bal.lastAvg || r.unitCost;
    const t = computeTurnover({ currentQty: bal.physical, avgCost, movements: (movBySku.get(r.skuId) ?? []).map((m) => ({ qty: m.qty, type: m.type, totalCost: m.totalCost, occurredAt: m.occurredAt })), start, end: endIso });
    const incoming = r.confirmedInHorizon + r.confirmedOutside;
    return {
      ...t,
      skuId: r.skuId, sku: r.sku, name: r.name, unitCode: r.unitCode, categoryId: r.categoryId, abc: r.abc,
      physical: bal.physical, available: r.available, avgCost, stockValue: bal.value, band: turnoverBand(t),
      incoming, nextArrival: r.nextArrival, futureAvailable: r.available + incoming,
      daysOfCover: r.daysOfCover, stockoutDate: r.stockoutDate, shortageBeforeArrival: r.shortageBeforeArrival,
    };
  });
  const totals = rows.reduce(
    (a, r) => ({ stockValue: a.stockValue + r.stockValue, cogs: a.cogs + r.cogs, avgValue: a.avgValue + r.avgValue, stopped: a.stopped + (r.band === "stopped" ? 1 : 0), stoppedValue: a.stoppedValue + (r.band === "stopped" ? r.stockValue : 0) }),
    { stockValue: 0, cogs: 0, avgValue: 0, stopped: 0, stoppedValue: 0 },
  );
  const turns = totals.avgValue > 0 ? Math.round((totals.cogs / totals.avgValue) * 100) / 100 : null;
  return { from, to: end, days, rows, totals: { ...totals, turns, turnsYear: turns == null ? null : Math.round(((turns * 365) / days) * 100) / 100 } };
}

// ─────────────────────────── rastreio de lote

const ORIGIN_LABEL: Record<string, string> = {
  sale: "Venda", sale_cancel: "Cancelamento de venda", return: "Devolução de cliente", purchase_receipt: "Recebimento de compra", transfer: "Transferência",
  inventory: "Inventário", manual: "Ajuste manual", supplier_return: "Devolução ao fornecedor", assembly: "Montagem", seed: "Saldo inicial", initial_balance: "Saldo inicial",
};

export interface LotTraceRow {
  movementId: string;
  occurredAt: string;
  type: string;
  typeLabel: string;
  qty: number;
  skuId: string;
  sku: string;
  name: string;
  warehouseName: string;
  branchName: string;
  originType: string | null;
  originLabel: string;
  originId: string | null;
  /** venda/devolução: cliente; recebimento: fornecedor */
  partyName: string | null;
  partyDoc: string | null;
  documentLabel: string | null;
  href: string | null;
}

/** Rastreio de um lote: de onde veio (fornecedor) e para quem foi (clientes), com saldo atual por depósito. */
export async function lotTrace(ctx: Ctx, input: { lot: string; skuId?: string | null }) {
  requirePerm(ctx, "stock", "view");
  requireAction(ctx, "stock.analysis");
  const raw = input.lot.trim();
  const lot = raw.toUpperCase();
  assert(lot.length >= 1 && lot.length <= 60, "Informe o lote.", "lot_required");
  const filters: Filter[] = [["eq", "companyId", ctx.companyId]];
  // filial ativa; no consolidado, só as filiais que o usuário pode ver (o rastreio lista clientes)
  const allowed = ctx.user.isAdmin || !(ctx.user.branchIds ?? []).length ? null : (ctx.user.branchIds as string[]);
  if (ctx.branchId) filters.push(["eq", "branchId", ctx.branchId]);
  else if (allowed) filters.push(["eq", "branchId", allowed]);
  if (input.skuId) filters.push(["eq", "skuId", input.skuId]);
  // o lote único do movimento cobre o caso comum; a divisão por lote é conferida nos movimentos dos SKUs com controle
  // o lote é gravado como digitado: procura as grafias comuns (a comparação final ignora maiúsculas)
  const spellings = [...new Set([raw, lot, raw.toLowerCase()])];
  const direct = await listAll(ctx.store, "stock_movements", { filters: [...filters, ["eq", "lot", spellings]] });
  const lotSkus = new Set(direct.map((m) => m.skuId));
  // movimentos divididos entre lotes: procura só a partir da primeira entrada conhecida do lote (limite de leitura)
  const since = direct.reduce((a, m) => (String(m.occurredAt) < a ? String(m.occurredAt) : a), "9999");
  const split = lotSkus.size
    ? (await inChunks([...lotSkus], (c) => listAll(ctx.store, "stock_movements", { filters: [...filters, ["eq", "skuId", c], ["gte", "occurredAt", since]] }))).filter((m) => Array.isArray(m.lots) && m.lots.length > 1)
    : [];
  const byId = new Map<string, Doc>();
  for (const m of [...direct, ...split]) byId.set(m.id, m);
  const moves = [...byId.values()].map((m) => ({ m, q: lotQtyInMovement(m as any, lot) })).filter((x) => x.q !== 0);
  moves.sort((a, b) => String(a.m.occurredAt).localeCompare(String(b.m.occurredAt)));
  const skuIds = [...new Set(moves.map((x) => x.m.skuId))];
  const skus = new Map((await inChunks(skuIds, (c) => listAll(ctx.store, "skus", { filters: [["eq", "id", c]] }))).map((s) => [s.id, s]));
  const whs = new Map((await listAll(ctx.store, "warehouses", { filters: [["eq", "companyId", ctx.companyId]] })).map((w) => [w.id, w]));
  const branches = new Map((await listAll(ctx.store, "branches", { filters: [["eq", "companyId", ctx.companyId]] })).map((b) => [b.id, b.name]));
  const saleIds = new Set<string>();
  const returnIds = new Set<string>();
  const receiptIds = new Set<string>();
  for (const { m } of moves) {
    if (!m.originId) continue;
    if (m.originType === "sale" || m.originType === "sale_cancel") saleIds.add(m.originId);
    else if (m.originType === "return") returnIds.add(m.originId);
    else if (m.originType === "purchase_receipt") receiptIds.add(m.originId);
  }
  const returns = new Map((await inChunks([...returnIds], (c) => listAll(ctx.store, "returns", { filters: [["eq", "id", c]] }))).map((r) => [r.id, r]));
  for (const r of returns.values()) if (r.saleId) saleIds.add(r.saleId);
  const sales = new Map((await inChunks([...saleIds], (c) => listAll(ctx.store, "sales", { filters: [["eq", "id", c]] }))).map((s) => [s.id, s]));
  const receipts = new Map((await inChunks([...receiptIds], (c) => listAll(ctx.store, "receipts", { filters: [["eq", "id", c]] }))).map((r) => [r.id, r]));
  const customerIds = [...new Set([...sales.values()].map((s) => s.customerId).filter(Boolean))] as string[];
  const supplierIds = [...new Set([...receipts.values()].map((r) => r.supplierId).filter(Boolean))] as string[];
  const customers = new Map((await inChunks(customerIds, (c) => listAll(ctx.store, "customers", { filters: [["eq", "id", c]] }))).map((c) => [c.id, c]));
  const suppliers = new Map((await inChunks(supplierIds, (c) => listAll(ctx.store, "suppliers", { filters: [["eq", "id", c]] }))).map((c) => [c.id, c]));

  const rows: LotTraceRow[] = moves.map(({ m, q }) => {
    const sku = skus.get(m.skuId);
    const wh = whs.get(m.warehouseId);
    let partyName: string | null = null;
    let partyDoc: string | null = null;
    let documentLabel: string | null = null;
    let href: string | null = null;
    if (m.originType === "sale" || m.originType === "sale_cancel") {
      const s = sales.get(m.originId);
      if (s) {
        const c = s.customerId ? customers.get(s.customerId) : null;
        partyName = c?.name ?? s.customerSnapshot?.name ?? "Consumidor não identificado";
        partyDoc = c?.doc ?? s.customerSnapshot?.doc ?? null;
        documentLabel = `Venda nº ${s.number}`;
        href = `/vendas/${s.id}`;
      }
    } else if (m.originType === "return") {
      const r = returns.get(m.originId);
      const s = r?.saleId ? sales.get(r.saleId) : null;
      const c = (r?.customerId ?? s?.customerId) ? customers.get(r?.customerId ?? s?.customerId) : null;
      partyName = c?.name ?? s?.customerSnapshot?.name ?? null;
      partyDoc = c?.doc ?? null;
      documentLabel = r ? `Devolução nº ${r.number}` : null;
      href = r ? `/vendas/devolucoes/${r.id}` : null;
    } else if (m.originType === "purchase_receipt") {
      const r = receipts.get(m.originId);
      if (r) {
        const sp = r.supplierId ? suppliers.get(r.supplierId) : null;
        partyName = sp?.name ?? r.supplierSnapshot?.name ?? null;
        partyDoc = sp?.doc ?? null;
        documentLabel = `Recebimento nº ${r.number}${r.nfeNumber ? ` · NF ${r.nfeNumber}` : ""}`;
        href = `/compras/recebimentos/${r.id}`;
      }
    }
    return {
      movementId: m.id, occurredAt: m.occurredAt, type: m.type, typeLabel: MOVEMENT_LABEL[m.type as MovementType] ?? m.type, qty: q,
      skuId: m.skuId, sku: sku?.sku ?? "—", name: sku?.name ?? "—", warehouseName: wh?.name ?? "—", branchName: branches.get(m.branchId) ?? "—",
      originType: m.originType ?? null, originLabel: ORIGIN_LABEL[m.originType] ?? m.originType ?? "—", originId: m.originId ?? null,
      partyName, partyDoc, documentLabel, href,
    };
  });
  // saldo atual do lote por depósito
  const balances = skuIds.length ? await inChunks(skuIds, (c) => listAll(ctx.store, "stock_balances", { filters: [["eq", "skuId", c], ...(ctx.branchId ? [["eq", "branchId", ctx.branchId] as Filter] : allowed ? [["eq", "branchId", allowed] as Filter] : [])] })) : [];
  const onHand = balances
    .filter((b) => b.companyId === ctx.companyId)
    .map((b) => {
      const l = (b.lots ?? []).find((x: any) => String(x.lot ?? "").toUpperCase() === lot);
      return l && l.qty ? { warehouseName: whs.get(b.warehouseId)?.name ?? "—", sku: skus.get(b.skuId)?.sku ?? "—", qty: l.qty as number, expiry: (l.expiry ?? null) as string | null } : null;
    })
    .filter(Boolean) as Array<{ warehouseName: string; sku: string; qty: number; expiry: string | null }>;
  const customersReached = new Set(rows.filter((r) => r.originType === "sale" && r.qty < 0 && r.partyName).map((r) => `${r.partyName}|${r.partyDoc ?? ""}`));
  await audit(ctx, { module: "stock", action: "lot.trace", entityType: "lot", entityId: lot, summary: `Rastreio do lote ${lot} consultado (${rows.length} movimento(s))` });
  return { lot: raw, rows, onHand, customersReached: customersReached.size };
}

// ─────────────────────────── contagem cíclica

export async function cycleConfig(ctx: Ctx, branchId: string): Promise<CycleConfig> {
  return normalizeCycleConfig(await getSetting(ctx.store, ctx.companyId, branchId, "stock.cycleCount", null));
}

export async function saveCycleConfig(ctx: Ctx, raw: Partial<CycleConfig>) {
  requirePerm(ctx, "stock", "edit");
  requireAction(ctx, "stock.analysis");
  const branchId = requireBranch(ctx);
  const before = await cycleConfig(ctx, branchId);
  const next = normalizeCycleConfig(raw);
  await setSetting(ctx.store, ctx.companyId, branchId, "stock.cycleCount", next, ctx.user.id);
  await audit(ctx, { module: "stock", action: "cycle_count.settings", entityType: "branch", entityId: branchId, summary: `Contagem cíclica: A a cada ${next.daysA} dias, B ${next.daysB}, C ${next.daysC}`, before: { ...before }, after: { ...next } });
  return next;
}

export interface CycleRow {
  skuId: string;
  sku: string;
  name: string;
  abc: "A" | "B" | "C" | null;
  physical: number;
  location: string | null;
  lastCount: string | null;
  every: number;
  dueDate: string | null;
  overdueDays: number | null;
  due: boolean;
}

/** Itens do depósito com a contagem cíclica vencida (pela classe ABC e pela última contagem concluída). */
export async function cycleCountPlan(ctx: Ctx, input: { warehouseId: string }) {
  requirePerm(ctx, "stock", "view");
  requireAction(ctx, "stock.analysis");
  const branchId = requireBranch(ctx);
  const wh = await ctx.store.get("warehouses", input.warehouseId);
  assert(wh && wh.companyId === ctx.companyId && wh.branchId === branchId, "Depósito não encontrado nesta filial.", "warehouse_not_found");
  const cfg = await cycleConfig(ctx, branchId);
  const repl = await computeBranchReplenishment(ctx.store, ctx.companyId, { branchId });
  const abcBySku = new Map(repl.map((r) => [r.skuId, r.abc]));
  const balances = await listAll(ctx.store, "stock_balances", { filters: [["eq", "warehouseId", wh.id]] });
  // basta olhar a janela do maior intervalo: contagem mais antiga que isso já deixa o item vencido de qualquer forma
  const windowStart = dayRange(addDays(today(), -Math.max(cfg.daysA, cfg.daysB, cfg.daysC) - 1), today()).start;
  const inventories = await listAll(ctx.store, "inventories", { filters: [["eq", "companyId", ctx.companyId], ["eq", "warehouseId", wh.id], ["eq", "status", "completed"], ["gte", "baseAt", windowStart]] });
  const invDate = new Map(inventories.map((i) => [i.id, (i.completedAt ?? i.baseAt) as string]));
  const last = new Map<string, string>();
  if (inventories.length) {
    const counts = await inChunks(inventories.map((i) => i.id), (c) => listAll(ctx.store, "inventory_counts", { filters: [["eq", "inventoryId", c]] }));
    for (const c of counts) {
      if (!c.counted && c.countedQty == null) continue;
      const at = invDate.get(c.inventoryId) ?? c.countedAt;
      if (at && (!last.has(c.skuId) || at > last.get(c.skuId)!)) last.set(c.skuId, at);
    }
  }
  const skuIds = balances.map((b) => b.skuId);
  const skus = new Map((await inChunks(skuIds, (c) => listAll(ctx.store, "skus", { filters: [["eq", "id", c]] }))).map((s) => [s.id, s]));
  const t = today();
  const rows: CycleRow[] = balances
    .filter((b) => (b.physical ?? 0) !== 0 || last.has(b.skuId))
    .map((b) => {
      const s = skus.get(b.skuId);
      const abc = abcBySku.get(b.skuId) ?? null;
      const st = cycleStatus({ abc, lastCount: last.get(b.skuId) ?? null, today: t, cfg });
      return { skuId: b.skuId, sku: s?.sku ?? "—", name: s?.name ?? "—", abc, physical: b.physical ?? 0, location: b.location ?? null, lastCount: last.get(b.skuId) ?? null, ...st };
    })
    .filter((r) => skus.get(r.skuId)?.active !== false);
  rows.sort((a, b) => Number(b.due) - Number(a.due) || (b.overdueDays ?? 9999) - (a.overdueDays ?? 9999) || compareLocation(a.location, b.location));
  return { warehouse: { id: wh.id, name: wh.name as string }, cfg, rows, dueCount: rows.filter((r) => r.due).length };
}

// ─────────────────────────── endereçamento

/** Grava o endereço de armazenagem do item no depósito (padrão rua-módulo-nível-posição). */
export async function setSkuLocation(ctx: Ctx, input: { warehouseId: string; skuId: string; location: string | null }) {
  requirePerm(ctx, "stock", "edit");
  requireAction(ctx, "stock.locations");
  const branchId = requireBranch(ctx);
  const wh = await ctx.store.get("warehouses", input.warehouseId);
  assert(wh && wh.companyId === ctx.companyId && wh.branchId === branchId, "Depósito não encontrado nesta filial.", "warehouse_not_found");
  const loc = normalizeLocation(input.location);
  assert(loc !== false, "Endereço inválido. Use até 4 partes de letras ou números, como A-03-02-1 (rua, módulo, nível, posição).", "invalid_location");
  const bal = (await listAll(ctx.store, "stock_balances", { filters: [["eq", "warehouseId", wh.id], ["eq", "skuId", input.skuId]] }))[0];
  assert(bal && bal.companyId === ctx.companyId, "Este item ainda não tem saldo neste depósito.", "balance_not_found");
  if ((bal.location ?? null) === loc) return bal;
  // só o campo de endereço muda (o saldo é alterado apenas pelos movimentos)
  const updated = await ctx.store.update("stock_balances", bal.id, { location: loc });
  await audit(ctx, { module: "stock", action: "location.set", entityType: "stock_balance", entityId: bal.id, summary: `Endereço do item no depósito ${wh.name}: ${bal.location ?? "sem endereço"} → ${loc ?? "sem endereço"}`, before: { location: bal.location ?? null }, after: { location: loc } });
  return updated;
}

/** Itens do depósito para endereçar (com saldo ou já endereçados), na ordem de separação. */
export async function locationList(ctx: Ctx, input: { warehouseId: string; q?: string | null; onlyMissing?: boolean }) {
  requirePerm(ctx, "stock", "view");
  requireAction(ctx, "stock.locations");
  const branchId = requireBranch(ctx);
  const wh = await ctx.store.get("warehouses", input.warehouseId);
  assert(wh && wh.companyId === ctx.companyId && wh.branchId === branchId, "Depósito não encontrado nesta filial.", "warehouse_not_found");
  const balances = (await listAll(ctx.store, "stock_balances", { filters: [["eq", "warehouseId", wh.id]] })).filter((b) => (b.physical ?? 0) !== 0 || b.location);
  const skus = new Map((await inChunks(balances.map((b) => b.skuId), (c) => listAll(ctx.store, "skus", { filters: [["eq", "id", c]] }))).map((s) => [s.id, s]));
  const q = (input.q ?? "").trim().toLowerCase();
  const rows = balances
    .map((b) => ({ skuId: b.skuId, sku: (skus.get(b.skuId)?.sku ?? "—") as string, name: (skus.get(b.skuId)?.name ?? "—") as string, physical: (b.physical ?? 0) as number, location: (b.location ?? null) as string | null }))
    .filter((r) => (!q || r.sku.toLowerCase().includes(q) || r.name.toLowerCase().includes(q) || (r.location ?? "").toLowerCase().includes(q)) && (!input.onlyMissing || !r.location));
  rows.sort((a, b) => compareLocation(a.location, b.location) || a.name.localeCompare(b.name, "pt-BR"));
  return { warehouse: { id: wh.id, name: wh.name as string }, rows, missing: rows.filter((r) => !r.location).length };
}

// ─────────────────────────── política de saída dos lotes (10.29)

export type LotPolicy = "fefo" | "fifo";

export async function lotPolicy(ctx: Ctx): Promise<LotPolicy> {
  return (await getSetting(ctx.store, ctx.companyId, null, "stock.lotPolicy", "fefo")) === "fifo" ? "fifo" : "fefo";
}

/**
 * FEFO (padrão: vence primeiro, sai primeiro) ou FIFO (chegou primeiro, sai primeiro) para a baixa automática dos
 * lotes. Vale para a empresa toda; o lote escolhido no PDV continua tendo prioridade e lotes vencidos saem por último.
 */
export async function saveLotPolicy(ctx: Ctx, policy: string) {
  requirePerm(ctx, "stock", "edit");
  requireAction(ctx, "stock.analysis");
  assert(policy === "fefo" || policy === "fifo", "Escolha FEFO ou FIFO.", "invalid_policy");
  const before = await lotPolicy(ctx);
  if (before === policy) return policy;
  await setSetting(ctx.store, ctx.companyId, null, "stock.lotPolicy", policy, ctx.user.id);
  await audit(ctx, { module: "stock", action: "lot.policy", entityType: "company", entityId: ctx.companyId, summary: `Saída automática dos lotes: ${before.toUpperCase()} → ${policy.toUpperCase()}`, before: { policy: before }, after: { policy } });
  return policy as LotPolicy;
}
