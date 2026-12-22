import type { SessionInfo } from "@/lib/server/session";
import { bySort, loadRows } from "@/domain/food/load";
import type { ItemFormValue } from "../_components/item-form";

/** Listas do formulário do item (só o que está ligado, mais o que o item já usa). */
export async function itemFormData(s: SessionInfo, itemId?: string) {
  const rows = await loadRows(s.ctx.store, s.ctx.companyId);
  const on = (d: any) => d.active !== false;
  const item = itemId ? rows.food_items.find((i) => i.id === itemId) : undefined;
  const linked = rows.food_item_sizes.filter((x) => x.itemId === itemId && on(x));
  const groupIds = rows.food_item_groups.filter((g) => g.itemId === itemId && on(g)).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)).map((g) => g.groupId as string);
  const names = new Map<string, string>();
  for (const id of new Set([item?.skuId, ...linked.map((x) => x.skuId)].filter(Boolean) as string[])) names.set(id, (await s.ctx.store.get("skus", id))?.name ?? "Produto excluído");
  const price = (sizeId: string | null) => {
    const p = rows.food_prices.find((x) => x.ownerType === "item" && x.ownerId === itemId && (x.sizeId ?? null) === sizeId && !x.branchId && on(x));
    return p ? (p.price as number) : null;
  };
  const sizes = rows.food_sizes.filter((z) => on(z) || linked.some((x) => x.sizeId === z.id)).sort(bySort);
  const groups = rows.food_groups.filter((g) => on(g) || groupIds.includes(g.id)).sort(bySort);
  const value: ItemFormValue = {
    id: item?.id ?? null, version: item?.updatedAt ?? null, categoryId: item?.categoryId ?? "", sku: item ? { id: item.skuId, name: names.get(item.skuId)! } : null, erpPrice: 0, name: item?.name ?? "", description: item?.description ?? "",
    sortOrder: item?.sortOrder ?? 0, active: item ? on(item) : true, price: item ? price(null) : null, imageFileId: item?.imageFileId ?? null,
    sizes: linked.filter((x) => sizes.some((z) => z.id === x.sizeId)).map((x) => ({ sizeId: x.sizeId, price: price(x.sizeId), maxFlavors: x.maxFlavors ?? 1, sku: x.skuId ? { id: x.skuId, name: names.get(x.skuId)! } : null })),
    groupIds: groupIds.filter((g) => groups.some((x) => x.id === g)),
  };
  return {
    rows, item, value,
    categories: rows.food_categories.filter((c) => on(c) || c.id === item?.categoryId).sort(bySort).map((c) => ({ id: c.id, name: c.name as string })),
    sizes: sizes.map((z) => ({ id: z.id, name: `${z.name}${on(z) ? "" : " (desligado)"}` })),
    groups: groups.map((g) => ({ id: g.id, name: g.name as string, kind: g.kind as string, summary: g.kind === "flavor" ? "sabores" : `mín. ${g.minSelect ?? 0}, máx. ${g.maxSelect ?? 1}` })),
  };
}
