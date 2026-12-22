import { detId, isConflict } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import { audit } from "@/lib/core/audit";
import { requireAction, type Ctx } from "@/lib/core/ctx";
import { assert } from "@/lib/core/errors";
import { assertFoodCompany, branchFor } from "./menu";
import { bySort, loadRows, pauseActive } from "./load";
import { endOfToday, safeTz, type Shift } from "./schedule";

/**
 * Food, fase 1 — pausar item ou opção na filial (operação "Pausar item", `food.pause`). Nenhum preço aparece aqui: a
 * cozinha pausa sem ver preço. A volta é calculada na leitura (`endsAt`), não depende de rotina diária: passou da hora,
 * o item já está de volta.
 */

export type PauseMode = "today" | "hours" | "indefinite";
export type PauseTarget = "item" | "option";
export const PAUSE_HOURS = [1, 2, 3, 4, 6];

async function target(ctx: Ctx, type: string, id: string) {
  assert(type === "item" || type === "option", "Escolha o que pausar.");
  const d = await ctx.store.get(type === "item" ? "food_items" : "food_options", String(id ?? ""));
  assert(d && d.companyId === ctx.companyId, "Item não encontrado.", "not_found");
  return d;
}

export async function pauseTarget(ctx: Ctx, input: { branchId: string; targetType: PauseTarget; targetId: string; mode: PauseMode; hours?: number; reason?: string | null }, now = new Date()) {
  requireAction(ctx, "food.pause");
  await assertFoodCompany(ctx);
  const branch = await branchFor(ctx, input.branchId);
  const t = await target(ctx, input.targetType, input.targetId);
  const tz = safeTz(branch.timezone);
  let endsAt: string | null = null;
  if (input.mode === "today") {
    const rows = await loadRows(ctx.store, ctx.companyId);
    const week = rows.food_schedules.find((s) => s.ownerType === "store" && s.branchId === branch.id && s.active !== false)?.week as Shift[] | undefined;
    const specials = rows.food_special_days.filter((d) => d.active !== false && (!d.branchId || d.branchId === branch.id)).sort((a, b) => (a.branchId ? 0 : 1) - (b.branchId ? 0 : 1)).map((d) => ({ date: String(d.date).slice(0, 10), closed: Boolean(d.closed), shifts: (d.shifts as any[]) ?? [] }));
    endsAt = endOfToday(now, tz, week ?? [], specials).toISOString();
  } else if (input.mode === "hours") {
    const h = Number(input.hours);
    assert(Number.isInteger(h) && h >= 1 && h <= 24, "Informe de 1 a 24 horas.");
    endsAt = new Date(now.getTime() + h * 3_600_000).toISOString();
  } else assert(input.mode === "indefinite", "Escolha por quanto tempo pausar.");
  const reason = String(input.reason ?? "").trim().slice(0, 200) || null;
  const scopeKey = `${branch.id}|${input.targetType}|${t.id}`;
  const id = detId("food_pauses", scopeKey);
  const data = { companyId: ctx.companyId, branchId: branch.id, targetType: input.targetType, targetId: t.id, mode: input.mode, startsAt: now.toISOString(), endsAt, reason, pausedByName: ctx.user.name, resumedAt: null };
  const write = async () => ((await ctx.store.get("food_pauses", id)) ? ctx.store.update("food_pauses", id, data) : ctx.store.create("food_pauses", { ...data, scopeKey, createdBy: ctx.user.id }, id));
  // duas pessoas pausando juntas pela primeira vez: a segunda encontra o registro e só atualiza
  const out = await write().catch((e) => {
    if (isConflict(e)) return write();
    throw e;
  });
  const until = endsAt ? `até ${new Date(endsAt).toLocaleString("pt-BR", { timeZone: tz, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}` : "até alguém voltar";
  await audit(ctx, { module: "products", action: "food.pause", entityType: `food_${input.targetType}`, entityId: t.id, branchId: branch.id, summary: `"${t.name}" pausado na filial ${branch.name} ${until}`, reason, after: { mode: input.mode, endsAt } });
  return out;
}

export async function resumeTarget(ctx: Ctx, input: { branchId: string; targetType: PauseTarget; targetId: string }, now = new Date()) {
  requireAction(ctx, "food.pause");
  await assertFoodCompany(ctx);
  const branch = await branchFor(ctx, input.branchId);
  const t = await target(ctx, input.targetType, input.targetId);
  const p = await ctx.store.get("food_pauses", detId("food_pauses", `${branch.id}|${input.targetType}|${t.id}`));
  if (!pauseActive(p ?? undefined, now)) return; // já voltou (sozinho ou por outra pessoa)
  await ctx.store.update("food_pauses", p!.id, { resumedAt: now.toISOString() });
  await audit(ctx, { module: "products", action: "food.resume", entityType: `food_${input.targetType}`, entityId: t.id, branchId: branch.id, summary: `"${t.name}" voltou ao cardápio na filial ${branch.name}`, before: { mode: p!.mode, endsAt: p!.endsAt } });
}

export interface PauseRow { type: PauseTarget; id: string; name: string; group: string; paused: boolean; endsAt: string | null; by: string | null; reason: string | null }

/** Lista da tela de pausas: nomes e situação — nunca preço. */
export async function pauseBoard(store: Store, companyId: string, branchId: string, now = new Date()): Promise<PauseRow[]> {
  const rows = await loadRows(store, companyId);
  const pauses = new Map(rows.food_pauses.filter((p) => p.branchId === branchId).map((p) => [`${p.targetType}|${p.targetId}`, p]));
  const notSold = new Set(rows.food_branch_items.filter((b) => b.branchId === branchId && b.sold === false).map((b) => b.itemId));
  const on = (d: any) => d.active !== false;
  const row = (type: PauseTarget, d: any, group: string): PauseRow => {
    const p = pauses.get(`${type}|${d.id}`);
    const paused = pauseActive(p, now);
    return { type, id: d.id, name: d.name, group, paused, endsAt: paused ? (p!.endsAt ?? null) : null, by: paused ? (p!.pausedByName ?? null) : null, reason: paused ? (p!.reason ?? null) : null };
  };
  const items = rows.food_categories.filter(on).sort(bySort).flatMap((c) => rows.food_items.filter((i) => on(i) && i.categoryId === c.id && !notSold.has(i.id)).sort(bySort).map((i) => row("item", i, c.name)));
  const options = rows.food_groups.filter(on).sort(bySort).flatMap((g) => rows.food_options.filter((o) => on(o) && o.groupId === g.id).sort(bySort).map((o) => row("option", o, g.name)));
  return [...items, ...options];
}
