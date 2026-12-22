import Link from "@/components/ui/link";
import { Badge } from "@/components/ui/badge";
import { LinkButton } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty";
import { PageHeader } from "@/components/ui/page-header";
import { bySort, loadRows } from "@/domain/food/load";
import { foodPage } from "../_lib";

export const metadata = { title: "Adicionais e sabores" };
export const dynamic = "force-dynamic";

export default async function Page() {
  const s = await foodPage("food.menu");
  const rows = await loadRows(s.ctx.store, s.ctx.companyId);
  const on = (d: any) => d.active !== false;
  const groups = rows.food_groups.sort(bySort);
  return (
    <>
      <PageHeader title="Adicionais e sabores" crumbs={[{ label: "Cardápio (Food)" }, { label: "Adicionais e sabores" }]} description="Um grupo pode ser usado em vários itens: mudou aqui, mudou em todos." actions={<LinkButton href="/cardapio/grupos/novo" variant="primary">Novo grupo</LinkButton>} />
      <Card bodyClass="!p-0">
        {!groups.length && <EmptyState title="Nenhum grupo ainda" description="Exemplos: Adicionais, Ponto da carne, Escolha a bebida, Sabores da pizza." />}
        <ul className="divide-y divide-line">
          {groups.map((g) => {
            const options = rows.food_options.filter((o) => o.groupId === g.id && on(o)).sort(bySort);
            const used = rows.food_item_groups.filter((x) => x.groupId === g.id && on(x)).length;
            return (
              <li key={g.id}>
                <Link href={`/cardapio/grupos/${g.id}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-slate-50">
                  <span className="min-w-0">
                    <span className="block font-medium text-ink">{g.name}</span>
                    <span className="block text-xs text-slate-500">{options.slice(0, 6).map((o) => o.name).join(", ") || "Sem opções"}{options.length > 6 ? "…" : ""}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2 text-xs">
                    <Badge tone="info">{g.kind === "flavor" ? "Sabores" : g.minSelect > 0 ? `Obrigatório: ${g.minSelect} a ${g.maxSelect}` : `Opcional: até ${g.maxSelect}`}</Badge>
                    <span className="text-slate-500">{used === 1 ? "1 item" : `${used} itens`}</span>
                    {!on(g) && <Badge>Desligado</Badge>}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </Card>
    </>
  );
}
