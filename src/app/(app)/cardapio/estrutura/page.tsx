import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox, Field, Input, Select } from "@/components/ui/form";
import { PageHeader } from "@/components/ui/page-header";
import type { Doc } from "@/lib/db/types";
import { bySort, loadRows, menuDoc } from "@/domain/food/load";
import { foodPage } from "../_lib";
import { saveFoodCategoryAction, saveFoodSettingsAction, saveFoodSizeAction } from "../actions";

export const metadata = { title: "Categorias e tamanhos" };
export const dynamic = "force-dynamic";

function Row({ d, action, next, placeholder }: { d?: Doc; action: typeof saveFoodSizeAction; next: number; placeholder: string }) {
  return (
    <li className="py-3">
      <ActionForm action={action} resetOnSuccess={!d}>
        <div className="flex flex-wrap items-end gap-3">
          {d && <input type="hidden" name="id" value={d.id} />}
          <Field label={d ? "Nome" : "Novo"} className="min-w-40 flex-1"><Input name="name" required maxLength={60} defaultValue={d?.name ?? ""} placeholder={placeholder} aria-label="Nome" /></Field>
          <Field label="Ordem" className="w-20"><Input name="sortOrder" type="number" min={0} defaultValue={d?.sortOrder ?? next} aria-label="Ordem" /></Field>
          <Checkbox className="h-9" name="active" label="Ligado" defaultChecked={d ? d.active !== false : true} />
          <Button type="submit" variant={d ? "secondary" : "primary"}>{d ? "Salvar" : "Incluir"}</Button>
        </div>
      </ActionForm>
    </li>
  );
}

export default async function Page() {
  const s = await foodPage("food.menu");
  const [menu, rows] = await Promise.all([menuDoc(s.ctx.store, s.ctx.companyId), loadRows(s.ctx.store, s.ctx.companyId)]);
  const next = (l: Doc[]) => Math.max(0, ...l.map((x) => x.sortOrder ?? 0)) + 1;
  const list = (title: string, description: string, rowsOf: Doc[], action: typeof saveFoodSizeAction, placeholder: string) => (
    <Card title={title} description={description}>
      <ul className="divide-y divide-line">
        {rowsOf.sort(bySort).map((d) => <Row key={`${d.id}${d.updatedAt}`} d={d} action={action} next={0} placeholder={placeholder} />)}
        <Row key={`novo-${rowsOf.length}`} action={action} next={next(rowsOf)} placeholder={placeholder} />
      </ul>
    </Card>
  );
  return (
    <>
      <PageHeader title="Categorias e tamanhos" crumbs={[{ label: "Cardápio (Food)" }, { label: "Categorias e tamanhos" }]} description="O cardápio é um só para todas as filiais. Horário, pausa e o que cada filial vende são por filial." />
      <div className="space-y-4">
        <Card title="Cardápio">
          <ActionForm action={saveFoodSettingsAction}>
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Nome que o cliente vê" className="min-w-48 flex-1"><Input name="name" required maxLength={120} defaultValue={menu?.name ?? "Cardápio"} aria-label="Nome do cardápio" /></Field>
              <Field label="Preço do meio a meio" className="min-w-64 flex-1"><Select name="halfRule" aria-label="Preço do meio a meio" defaultValue={menu?.halfRule ?? "highest"} options={[{ value: "highest", label: "Sabor mais caro (padrão)" }, { value: "average", label: "Média dos sabores" }]} /></Field>
              <Button type="submit" variant="primary">Salvar</Button>
            </div>
            <p className="mt-2 text-xs text-slate-500">A regra escolhida aparece para o cliente. Os sabores são comparados no mesmo tamanho.</p>
          </ActionForm>
        </Card>
        {list("Categorias", "Ex.: Pizzas, Lanches, Bebidas.", rows.food_categories, saveFoodCategoryAction, "Nome da categoria")}
        {list("Tamanhos", "Ex.: P, M e G; ou 300 ml e 500 ml. Valem para os itens que você escolher.", rows.food_sizes, saveFoodSizeAction, "Nome do tamanho")}
      </div>
    </>
  );
}
