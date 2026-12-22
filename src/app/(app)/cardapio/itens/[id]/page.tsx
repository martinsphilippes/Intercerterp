import { notFound } from "next/navigation";
import { ActionButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { LinkButton } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { resolvePrices } from "@/domain/pricing";
import type { Shift } from "@/domain/food/schedule";
import { ItemForm } from "../../_components/item-form";
import { WeekForm } from "../../_components/week-form";
import { foodPage } from "../../_lib";
import { setFoodBranchItemAction } from "../../actions";
import { itemFormData } from "../_data";

export const metadata = { title: "Item do cardápio" };
export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const s = await foodPage("food.menu");
  const { id } = await params;
  const d = await itemFormData(s, id);
  if (!d.item) notFound();
  const erp = (await resolvePrices(s.ctx.store, { companyId: s.ctx.companyId, branchId: s.ctx.branchId, items: [{ skuId: d.item.skuId, qty: 1000 }] }))[0]?.listPrice ?? 0;
  const week = (d.rows.food_schedules.find((x) => x.ownerType === "item" && x.ownerId === id && x.active !== false)?.week as Shift[]) ?? [];
  const off = new Set(d.rows.food_branch_items.filter((b) => b.itemId === id && b.sold === false).map((b) => b.branchId));
  return (
    <>
      <PageHeader title={d.item.name} crumbs={[{ label: "Cardápio (Food)" }, { label: "Itens", href: "/cardapio" }, { label: d.item.name }]} badges={d.item.active === false ? <Badge>Desligado</Badge> : undefined} actions={<LinkButton href="/cardapio/previa">Ver prévia</LinkButton>} />
      <div className="space-y-4">
        {/* a chave refaz o formulário quando o item muda no servidor (ex.: foto nova) */}
        <ItemForm key={d.item.updatedAt} value={{ ...d.value, erpPrice: erp }} categories={d.categories} sizes={d.sizes} groups={d.groups} />
        <Card title="Filiais que vendem" description="Desligue aqui quando a filial não trabalha com o item. Para uma falta do dia, use Pausar item.">
          <ul className="divide-y divide-line">
            {s.branches.map((b) => {
              const sold = !off.has(b.id);
              return (
                <li key={b.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span>{b.name} {sold ? <Badge tone="good">Vende</Badge> : <Badge tone="warn">Não vende</Badge>}</span>
                  <ActionButton size="sm" action={setFoodBranchItemAction.bind(null, id, b.id, !sold)} label={sold ? "Não vender aqui" : "Voltar a vender"} />
                </li>
              );
            })}
          </ul>
        </Card>
        <Card title="Horário do item" description="Só preencha se o item for vendido em parte do dia (ex.: almoço). Vale em todas as filiais, cada uma no próprio fuso.">
          <WeekForm ownerType="item" ownerId={id} week={week} emptyText="Segue o horário da loja" />
        </Card>
      </div>
    </>
  );
}
