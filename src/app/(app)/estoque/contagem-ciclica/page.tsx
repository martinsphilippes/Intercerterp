import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Notice } from "@/components/ui/empty";
import { Badge } from "@/components/ui/badge";
import { FilterBar } from "@/components/ui/filters";
import { canDo, can } from "@/lib/permissions";
import { sp, type SearchParams } from "@/lib/list";
import { formatDate } from "@/lib/dates";
import { formatQty } from "@/lib/money";
import { warehouseOptions } from "../queries";
import { cycleCountPlan } from "@/domain/stock-analysis";
import { CreateCycleInventoryForm, CycleConfigForm } from "./forms";

export const metadata = { title: "Contagem cíclica" };
export const dynamic = "force-dynamic";

/** Contagem cíclica (10.25): itens a contar por classe ABC e data da última contagem; abre inventário só com eles. */
export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = await requireSession("stock");
  const params = await searchParams;
  const crumbs = [{ label: "Produtos e estoque" }, { label: "Inventário", href: "/estoque/inventarios" }, { label: "Contagem cíclica" }];
  if (!canDo(s.user, "stock.analysis")) return <><PageHeader title="Contagem cíclica" crumbs={crumbs} /><Notice tone="warn" title="Sem permissão">Peça a permissão “Estoque: ver giro, disponibilidade futura, rastreio de lote e contagem cíclica”.</Notice></>;
  if (!s.ctx.branchId) return <><PageHeader title="Contagem cíclica" crumbs={crumbs} /><Notice tone="warn" title="Selecione uma filial">A contagem cíclica é por depósito da filial. Troque a unidade no topo da tela.</Notice></>;
  const warehouses = await warehouseOptions(s.ctx, s.ctx.branchId);
  const warehouseId = sp(params, "deposito") || warehouses[0]?.value;
  if (!warehouseId) return <><PageHeader title="Contagem cíclica" crumbs={crumbs} /><Notice tone="warn" title="Sem depósito">Cadastre um depósito na filial.</Notice></>;
  const plan = await cycleCountPlan(s.ctx, { warehouseId });
  const due = plan.rows.filter((r) => r.due);
  return (
    <>
      <PageHeader title="Contagem cíclica" crumbs={crumbs} description="Conte um pouco por vez, sem parar a loja: itens da classe A (os que mais vendem) são contados com mais frequência. A contagem usa o inventário normal, só com os itens vencidos." />
      <FilterBar basePath="/estoque/contagem-ciclica" values={params} filters={[{ type: "select", name: "deposito", label: "Depósito", options: warehouses }]} />
      <div className="my-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Itens no depósito" value={plan.rows.length} />
        <Stat label="Contagem vencida" value={due.length} tone={due.length ? "warn" : "good"} hint="Inclui os nunca contados" />
        <Stat label="Classe A vencida" value={due.filter((r) => r.abc === "A").length} tone={due.some((r) => r.abc === "A") ? "bad" : "good"} />
        <Stat label="Regra" value={`${plan.cfg.daysA} / ${plan.cfg.daysB} / ${plan.cfg.daysC} dias`} hint="A / B / C" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {can(s.user, "stock", "create") && (
          <Card title="Contar agora" description="Abre um inventário do depósito só com os itens vencidos, os mais atrasados primeiro.">
            <CreateCycleInventoryForm warehouseId={warehouseId} due={due.length} />
          </Card>
        )}
        {can(s.user, "stock", "edit") && (
          <Card title="Regra da contagem" description="De quantos em quantos dias cada classe deve ser contada (classe ABC pela receita da reposição).">
            <CycleConfigForm {...plan.cfg} />
          </Card>
        )}
      </div>
      <Card title={`Itens (${plan.warehouse.name})`} className="mt-4">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
              <tr><th className="px-2 py-1">Item</th><th className="px-2 py-1">Classe</th><th className="px-2 py-1">Endereço</th><th className="px-2 py-1 text-right">Saldo</th><th className="px-2 py-1">Última contagem</th><th className="px-2 py-1">Situação</th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {plan.rows.slice(0, 300).map((r) => (
                <tr key={r.skuId}>
                  <td className="px-2 py-1.5"><span className="font-medium">{r.name}</span> <span className="font-mono text-xs text-slate-500">{r.sku}</span></td>
                  <td className="px-2 py-1.5">{r.abc ?? "—"}</td>
                  <td className="px-2 py-1.5 font-mono text-xs">{r.location ?? "—"}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{formatQty(r.physical)}</td>
                  <td className="px-2 py-1.5">{r.lastCount ? formatDate(r.lastCount.slice(0, 10)) : "nunca"}</td>
                  <td className="px-2 py-1.5">{r.due ? <Badge tone={r.abc === "A" ? "bad" : "warn"}>{r.overdueDays == null ? "nunca contado" : `vencida há ${r.overdueDays} dia(s)`}</Badge> : <Badge tone="good">em dia até {formatDate(r.dueDate)}</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {plan.rows.length > 300 && <p className="mt-2 text-xs text-slate-500">Mostrando os 300 primeiros (os mais atrasados).</p>}
        </div>
      </Card>
    </>
  );
}
