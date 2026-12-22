import { PageHeader } from "@/components/ui/page-header";
import { bySort, loadRows } from "@/domain/food/load";
import { GroupForm } from "../../_components/group-form";
import { foodPage } from "../../_lib";

export const metadata = { title: "Novo grupo" };
export const dynamic = "force-dynamic";

export default async function Page() {
  const s = await foodPage("food.menu");
  const rows = await loadRows(s.ctx.store, s.ctx.companyId);
  const sizes = rows.food_sizes.filter((z) => z.active !== false).sort(bySort).map((z) => ({ id: z.id, name: z.name as string }));
  return (
    <>
      <PageHeader title="Novo grupo" crumbs={[{ label: "Cardápio (Food)" }, { label: "Adicionais e sabores", href: "/cardapio/grupos" }, { label: "Novo" }]} />
      <GroupForm sizes={sizes} value={{ id: null, version: null, removed: [], name: "", description: "", kind: "choice", minSelect: 0, maxSelect: 1, sortOrder: 0, active: true, options: [{ id: null, k: 0, name: "", maxQty: 1, sku: null, prices: {} }] }} />
    </>
  );
}
