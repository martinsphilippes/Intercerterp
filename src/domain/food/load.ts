import { listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { assert } from "@/lib/core/errors";
import { resolvePrices } from "../pricing";
import { toLocalDate, addDays } from "@/lib/dates";
import { SIZE_NONE, type EngineMenu, type EngineSize, type HalfRule } from "./engine";
import { safeTz, type Shift } from "./schedule";

/** Food — leitura: junta as tabelas do cardápio, a situação da filial e os preços do ERP no formato do cálculo. */

export const TABLES = ["food_categories", "food_sizes", "food_items", "food_item_sizes", "food_groups", "food_options", "food_item_groups", "food_prices", "food_schedules", "food_special_days", "food_branch_items", "food_pauses"] as const;
export type FoodRows = Record<(typeof TABLES)[number], Doc[]>;

export async function loadRows(store: Store, companyId: string): Promise<FoodRows> {
  const lists = await Promise.all(TABLES.map((t) => listAll(store, t, { filters: [["eq", "companyId", companyId]] })));
  return Object.fromEntries(TABLES.map((t, i) => [t, lists[i]])) as FoodRows;
}

export async function menuDoc(store: Store, companyId: string): Promise<Doc | null> {
  return (await store.list("food_menus", { filters: [["eq", "companyId", companyId]], limit: 1 })).items[0] ?? null;
}

export const bySort = (a: Doc, b: Doc) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || String(a.name).localeCompare(String(b.name), "pt-BR");

export const pauseActive = (p: Doc | undefined, now: Date) => Boolean(p && !p.resumedAt && (!p.endsAt || new Date(p.endsAt).getTime() > now.getTime()));

/** Preço próprio do cardápio: a linha da filial (futura) vale antes da geral; a do tamanho antes da sem tamanho. */
export function priceIndex(rows: Doc[], branchId: string) {
  const map = new Map<string, number>();
  for (const r of rows.filter((x) => x.active !== false)) map.set(`${r.ownerType}|${r.ownerId}|${r.sizeId ?? SIZE_NONE}|${r.branchId ?? "*"}`, r.price ?? 0);
  return (ownerType: "item" | "option", ownerId: string, sizeId: string): number | null =>
    map.get(`${ownerType}|${ownerId}|${sizeId}|${branchId}`) ?? map.get(`${ownerType}|${ownerId}|${sizeId}|*`) ?? null;
}

async function byIds(store: Store, collection: string, companyId: string, ids: string[]): Promise<Doc[]> {
  const out: Doc[] = [];
  for (let i = 0; i < ids.length; i += 100) out.push(...(await listAll(store, collection, { filters: [["eq", "companyId", companyId], ["eq", "id", ids.slice(i, i + 100)]] })));
  return out;
}

async function erp(store: Store, companyId: string, branchId: string, tz: string, rows: FoodRows, now: Date) {
  const skuIds = [...new Set([...rows.food_items.map((i) => i.skuId), ...rows.food_item_sizes.map((s) => s.skuId)].filter(Boolean) as string[])];
  const productIds = [...new Set(rows.food_items.map((i) => i.productId as string))];
  const [prices, skus, products] = await Promise.all([
    resolvePrices(store, { companyId, branchId, items: skuIds.map((skuId) => ({ skuId, qty: 1000 })), date: toLocalDate(now, tz) }),
    byIds(store, "skus", companyId, skuIds),
    byIds(store, "products", companyId, productIds),
  ]);
  return { price: new Map(prices.map((p) => [p.skuId, p.listPrice])), skus: new Map(skus.map((s) => [s.id, s])), products: new Map(products.map((p) => [p.id, p])) };
}

export async function loadEngineMenu(store: Store, companyId: string, branchId: string, now = new Date()): Promise<EngineMenu | null> {
  const [menu, branch] = await Promise.all([menuDoc(store, companyId), store.get("branches", branchId)]);
  assert(branch && branch.companyId === companyId, "Filial não encontrada.");
  if (!menu) return null;
  const rows = await loadRows(store, companyId);
  const tz = safeTz(branch.timezone);
  const e = await erp(store, companyId, branchId, tz, rows, now);
  const own = priceIndex(rows.food_prices, branchId);
  const active = (d: Doc) => d.active !== false;
  const pauses = new Map(rows.food_pauses.filter((p) => p.branchId === branchId).map((p) => [`${p.targetType}|${p.targetId}`, p]));
  const paused = (type: "item" | "option", id: string) => {
    const p = pauses.get(`${type}|${id}`);
    return pauseActive(p, now) ? { paused: true, pausedUntil: (p!.endsAt as string | null) ?? null } : { paused: false, pausedUntil: null };
  };
  const week = (type: string, ownerId: string | null, branchOf: string | null): Shift[] | null => {
    const s = rows.food_schedules.find((x) => active(x) && x.ownerType === type && (x.ownerId ?? null) === ownerId && (x.branchId ?? null) === branchOf);
    return s ? ((s.week as Shift[]) ?? []) : null;
  };
  const sizeById = new Map(rows.food_sizes.filter(active).map((s) => [s.id, s]));
  const today = toLocalDate(now, tz);
  // o dia especial da filial vale antes do geral (todas as filiais)
  const specials = rows.food_special_days.filter((d) => active(d) && (!d.branchId || d.branchId === branchId) && String(d.date).slice(0, 10) >= addDays(today, -1))
    .sort((a, b) => (a.branchId ? 0 : 1) - (b.branchId ? 0 : 1)).map((d) => ({ date: String(d.date).slice(0, 10), closed: Boolean(d.closed), shifts: (d.shifts as any[]) ?? [], reason: d.reason ?? null }));
  const groupById = new Map(rows.food_groups.filter(active).map((g) => [g.id, g]));
  const notSold = new Set(rows.food_branch_items.filter((b) => b.branchId === branchId && b.sold === false).map((b) => b.itemId));

  return {
    name: menu.name, halfRule: (menu.halfRule === "average" ? "average" : "highest") as HalfRule, tz,
    storeWeek: week("store", null, branchId), specials,
    categories: rows.food_categories.sort(bySort).map((c) => ({ id: c.id, name: c.name, description: c.description ?? null, active: active(c), week: week("category", c.id, null) })),
    items: rows.food_items.sort(bySort).map((i) => {
      const linked = rows.food_item_sizes.filter((s) => s.itemId === i.id && active(s));
      const sku = e.skus.get(i.skuId);
      const product = e.products.get(i.productId);
      const groups = rows.food_item_groups.filter((g) => g.itemId === i.id && active(g) && groupById.has(g.groupId)).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
      // com sabores, quem manda é o preço do sabor: sem preço próprio o item não soma o preço do ERP (seria cobrado em dobro)
      const erp = (skuId: string | null | undefined) => (!skuId || groups.some((g) => groupById.get(g.groupId)!.kind === "flavor") ? 0 : (e.price.get(skuId) ?? 0));
      const sizes: EngineSize[] = linked.filter((s) => sizeById.has(s.sizeId)).sort((a, b) => bySort(sizeById.get(a.sizeId)!, sizeById.get(b.sizeId)!)).map((s) => ({
        sizeId: s.sizeId, name: sizeById.get(s.sizeId)!.name, maxFlavors: s.maxFlavors ?? 1,
        base: own("item", i.id, s.sizeId) ?? erp(s.skuId),
      }));
      return {
        id: i.id, name: i.name, description: i.description ?? null, imageFileId: i.imageFileId ?? product?.imageFileId ?? null, categoryId: i.categoryId,
        hasSizes: linked.length > 0, sizes, base: own("item", i.id, SIZE_NONE) ?? erp(i.skuId),
        active: active(i), productOk: Boolean(product && sku && product.active !== false && sku.active !== false), soldHere: !notSold.has(i.id), ...paused("item", i.id),
        week: week("item", i.id, null),
        groups: groups.map((ig) => {
          const g = groupById.get(ig.groupId)!;
          return {
            id: g.id, name: g.name, description: g.description ?? null, kind: g.kind === "flavor" ? ("flavor" as const) : ("choice" as const), min: g.minSelect ?? 0, max: g.maxSelect ?? 1,
            options: rows.food_options.filter((o) => o.groupId === g.id && active(o)).sort(bySort).map((o) => ({
              id: o.id, name: o.name, description: o.description ?? null, maxQty: o.maxQty ?? 1, ...paused("option", o.id),
              price: Object.fromEntries([SIZE_NONE, ...sizes.map((s) => s.sizeId)].map((sz) => [sz, own("option", o.id, sz) ?? own("option", o.id, SIZE_NONE) ?? 0])),
            })),
          };
        }),
      };
    }),
  };
}
