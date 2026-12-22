import { Button, LinkButton } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty";
import { Field, Input } from "@/components/ui/form";
import { PageHeader } from "@/components/ui/page-header";
import { menuView } from "@/domain/food/engine";
import { loadEngineMenu } from "@/domain/food/load";
import { safeTz } from "@/domain/food/schedule";
import { BranchPicker } from "../_components/branch-picker";
import { PhonePreview } from "../_components/phone-preview";
import { branchOf, foodPage, whenOf } from "../_lib";

export const metadata = { title: "Prévia do cardápio" };
export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<{ filial?: string; quando?: string }> }) {
  const s = await foodPage("food.menu");
  const q = await searchParams;
  const branch = branchOf(s, q.filial);
  const now = whenOf(q.quando, safeTz(branch.timezone));
  const menu = await loadEngineMenu(s.ctx.store, s.ctx.companyId, branch.id, now);
  const view = menu && menuView(menu, now);
  return (
    <>
      <PageHeader title="Prévia no celular" crumbs={[{ label: "Cardápio (Food)" }, { label: "Prévia" }]} description="É assim que o cliente vai ver. O preço é calculado no servidor, com a mesma conta que a loja vai usar." />
      <BranchPicker branches={s.branches as any} current={branch.id} path="/cardapio/previa" />
      {!view ? (
        <Card><EmptyState title="Monte o cardápio primeiro" action={<LinkButton href="/cardapio/estrutura" variant="primary">Começar</LinkButton>} /></Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[420px_1fr]">
          <PhonePreview key={`${branch.id}${q.quando ?? ""}`} view={view} branchName={branch.name} branchId={branch.id} when={q.quando ?? ""} />
          <div className="space-y-4">
            <Card title="Ver em outro dia e hora" description="Para conferir horários, feriados e pausas.">
              <form className="flex flex-wrap items-end gap-3">
                <input type="hidden" name="filial" value={branch.id} />
                <Field label="Dia e hora na filial"><Input type="datetime-local" name="quando" defaultValue={q.quando ?? ""} aria-label="Dia e hora" /></Field>
                <Button type="submit">Ver</Button>
                {q.quando && <LinkButton href={`/cardapio/previa?filial=${branch.id}`} variant="ghost">Voltar para agora</LinkButton>}
              </form>
            </Card>
            <Card title="Fora do cardápio agora" description="O cliente não vê estes itens.">
              {!view.hidden.length ? <p className="text-sm text-slate-500">Nenhum.</p> : <ul className="space-y-1 text-sm">{view.hidden.map((h) => <li key={h.id}><b>{h.name}</b>: {h.label.toLowerCase()}</li>)}</ul>}
            </Card>
          </div>
        </div>
      )}
    </>
  );
}
