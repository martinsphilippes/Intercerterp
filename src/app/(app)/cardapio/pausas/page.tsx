import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty";
import { PageHeader } from "@/components/ui/page-header";
import { pauseBoard } from "@/domain/food/pause";
import { safeTz } from "@/domain/food/schedule";
import { BranchPicker } from "../_components/branch-picker";
import { PauseBoard } from "../_components/pause-board";
import { branchOf, foodPage } from "../_lib";

export const metadata = { title: "Pausar item" };
export const dynamic = "force-dynamic";

/** Tela da cozinha: pausar e voltar. Não carrega nem mostra preço. */
export default async function Page({ searchParams }: { searchParams: Promise<{ filial?: string }> }) {
  const s = await foodPage("food.pause");
  const branch = branchOf(s, (await searchParams).filial);
  const rows = await pauseBoard(s.ctx.store, s.ctx.companyId, branch.id);
  const tz = safeTz(branch.timezone);
  const until = Object.fromEntries(rows.filter((r) => r.endsAt).map((r) => [`${r.type}|${r.id}`, new Date(r.endsAt!).toLocaleString("pt-BR", { timeZone: tz, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })]));
  return (
    <div className="mx-auto max-w-xl">
      <PageHeader title="Pausar item" description={`${branch.name}: acabou? Toque em Pausar hoje. Amanhã o item volta sozinho.`} />
      <BranchPicker branches={s.branches as any} current={branch.id} path="/cardapio/pausas" />
      {rows.length ? <PauseBoard rows={rows} branchId={branch.id} until={until} /> : <Card><EmptyState title="O cardápio ainda está vazio" description="Quando houver itens, eles aparecem aqui para pausar com um toque." /></Card>}
    </div>
  );
}
