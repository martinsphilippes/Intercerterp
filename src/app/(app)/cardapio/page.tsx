import Link from "@/components/ui/link";
import { Badge } from "@/components/ui/badge";
import { LinkButton } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, Notice } from "@/components/ui/empty";
import { PageHeader } from "@/components/ui/page-header";
import { formatMoney } from "@/lib/money";
import { fromPrice, itemReason, REASON_LABEL } from "@/domain/food/engine";
import { loadEngineMenu } from "@/domain/food/load";
import { BranchPicker } from "./_components/branch-picker";
import { branchOf, foodPage } from "./_lib";

export const metadata = { title: "Itens do cardápio" };
export const dynamic = "force-dynamic";

/** Food, fase 1: itens por categoria, com a situação na filial. */
export default async function Page({ searchParams }: { searchParams: Promise<{ filial?: string }> }) {
  const s = await foodPage("food.menu");
  const branch = branchOf(s, (await searchParams).filial);
  const now = new Date();
  const menu = await loadEngineMenu(s.ctx.store, s.ctx.companyId, branch.id, now);
  const categories = menu?.categories ?? [];
  return (
    <>
      <PageHeader title="Itens do cardápio" crumbs={[{ label: "Cardápio (Food)" }, { label: "Itens" }]} description="Monte o cardápio e veja como ele vai ficar no celular. Ainda não recebe pedidos."
        actions={<><LinkButton href={`/cardapio/previa?filial=${branch.id}`}>Ver prévia</LinkButton>{categories.length > 0 && <LinkButton href="/cardapio/itens/novo" variant="primary">Novo item</LinkButton>}</>} />
      <BranchPicker branches={s.branches as any} current={branch.id} path="/cardapio" />
      {!categories.length ? (
        <Card><EmptyState title="Comece pelas categorias" description="Crie categorias (Pizzas, Lanches, Bebidas) e, se precisar, os tamanhos. Depois inclua os itens." action={<LinkButton href="/cardapio/estrutura" variant="primary">Criar categorias</LinkButton>} /></Card>
      ) : (
        <div className="space-y-4">
          {!menu!.storeWeek && <Notice tone="warn" title={`${branch.name} está sem horário`}>Sem horário, a filial aparece como fechada. <Link href={`/cardapio/horarios?filial=${branch.id}`} className="font-medium underline">Definir horário</Link></Notice>}
          {categories.map((c) => {
            const items = menu!.items.filter((i) => i.categoryId === c.id);
            return (
              <Card key={c.id} title={<>{c.name} {!c.active && <Badge>Desligada</Badge>}</>} bodyClass="!p-0">
                {!items.length && <p className="px-4 py-3 text-sm text-slate-500">Nenhum item nesta categoria.</p>}
                <ul className="divide-y divide-line">
                  {items.map((i) => {
                    const reason = itemReason(menu!, i, now);
                    const prices = (i.hasSizes ? i.sizes : [{ sizeId: "", name: "", maxFlavors: 0, base: i.base }]).map((z) => fromPrice(i, z)).filter((p): p is number => p !== null && p > 0);
                    return (
                      <li key={i.id}>
                        <Link href={`/cardapio/itens/${i.id}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-slate-50">
                          <span className="min-w-0">
                            <span className="block font-medium text-ink">{i.name}</span>
                            <span className="block text-xs text-slate-500">{[i.hasSizes ? i.sizes.map((z) => z.name).join(" / ") : null, ...i.groups.map((g) => g.name)].filter(Boolean).join(" · ")}</span>
                          </span>
                          <span className="flex items-center gap-3">
                            <span className="tabular text-sm">{prices.length ? formatMoney(Math.min(...prices)) : "—"}</span>
                            <Badge tone={!reason ? "good" : reason === "paused" || reason === "off_hours" || reason === "not_sold" ? "warn" : reason === "inactive" ? "neutral" : "bad"}>{reason ? REASON_LABEL[reason] : "No cardápio"}</Badge>
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
