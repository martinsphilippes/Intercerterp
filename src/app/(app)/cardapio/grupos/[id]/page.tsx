import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { bySort, loadRows } from "@/domain/food/load";
import { GroupForm } from "../../_components/group-form";
import { foodPage } from "../../_lib";

export const metadata = { title: "Grupo do cardápio" };
export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const s = await foodPage("food.menu");
  const { id } = await params;
  const rows = await loadRows(s.ctx.store, s.ctx.companyId);
  const g = rows.food_groups.find((x) => x.id === id);
  if (!g) notFound();
  const sizes = rows.food_sizes.filter((z) => z.active !== false).sort(bySort).map((z) => ({ id: z.id, name: z.name as string }));
  const options = rows.food_options.filter((o) => o.groupId === id).sort((a, b) => Number(b.active !== false) - Number(a.active !== false) || bySort(a, b));
  const skuIds = [...new Set(options.map((o) => o.skuId).filter(Boolean) as string[])];
  const skus = new Map(await Promise.all(skuIds.map(async (x) => [x, (await s.ctx.store.get("skus", x))?.name ?? "Produto excluído"] as const)));
  const prices = (optionId: string) => Object.fromEntries(rows.food_prices.filter((p) => p.ownerType === "option" && p.ownerId === optionId && !p.branchId && p.active !== false && (!p.sizeId || sizes.some((z) => z.id === p.sizeId))).map((p) => [p.sizeId ?? "", p.price as number]));
  const all = options.map((o, k) => ({ on: o.active !== false, v: { id: o.id as string, k, name: o.name as string, maxQty: o.maxQty ?? 1, sku: o.skuId ? { id: o.skuId as string, name: skus.get(o.skuId)! } : null, prices: prices(o.id) } }));
  return (
    <>
      <PageHeader title={g.name} crumbs={[{ label: "Cardápio (Food)" }, { label: "Adicionais e sabores", href: "/cardapio/grupos" }, { label: g.name }]} />
      <GroupForm key={g.updatedAt} sizes={sizes} value={{
        id: g.id, version: g.updatedAt, name: g.name, description: g.description ?? "", kind: g.kind === "flavor" ? "flavor" : "choice", minSelect: g.minSelect ?? 0, maxSelect: g.maxSelect ?? 1, sortOrder: g.sortOrder ?? 0, active: g.active !== false,
        options: all.filter((o) => o.on).map((o) => o.v), removed: all.filter((o) => !o.on).map((o) => o.v),
      }} />
    </>
  );
}
