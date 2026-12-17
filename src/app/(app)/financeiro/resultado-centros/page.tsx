import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { EmptyState, Notice } from "@/components/ui/empty";
import { FilterBar } from "@/components/ui/filters";
import { canDo } from "@/lib/permissions";
import { sp, type SearchParams } from "@/lib/list";
import { formatMoney } from "@/lib/money";
import { formatDate, monthStart, today } from "@/lib/dates";
import { nameMap } from "@/lib/server/lookups";
import { costCenterResult } from "@/domain/finance-plus";

export const metadata = { title: "Resultado por centro de custo" };
export const dynamic = "force-dynamic";

const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

/** 18.38 — resultado por unidade de negócio (centro de custo), com rateio (18.28). */
export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = await requireSession("finance");
  const params = await searchParams;
  const crumbs = [{ label: "Financeiro" }, { label: "Resultado por centro de custo" }];
  if (!canDo(s.user, "finance.budget")) return <><PageHeader title="Resultado por centro de custo" crumbs={crumbs} /><Notice tone="warn" title="Sem permissão">Peça a permissão “Orçamento financeiro e resultado por centro de custo”.</Notice></>;
  const t0 = today();
  const from = isDate(sp(params, "de")) ? sp(params, "de") : `${t0.slice(0, 4)}-01-01`;
  const to = isDate(sp(params, "ate")) ? sp(params, "ate") : t0;
  const [r, ccs] = await Promise.all([costCenterResult(s.ctx, { from: from <= to ? from : monthStart(to), to }), nameMap(s.ctx, "cost_centers")]);
  return (
    <>
      <PageHeader title="Resultado por centro de custo" crumbs={crumbs} description={`De ${formatDate(from)} a ${formatDate(to)}, por competência e com os mesmos grupos do DRE. Cada centro de custo funciona como uma unidade de negócio; títulos rateados são divididos pelos percentuais do rateio. O custo das mercadorias vendidas (CMV) não entra aqui — ele está no DRE —, por isso o total pode ser maior que o resultado do DRE.`} />
      <FilterBar basePath="/financeiro/resultado-centros" values={params} filters={[{ type: "date", name: "de", label: "De" }, { type: "date", name: "ate", label: "Até" }]} />
      <div className="my-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Receitas" value={formatMoney(r.total.revenue)} tone="good" />
        <Stat label="Despesas" value={formatMoney(r.total.expense)} />
        <Stat label="Resultado" value={formatMoney(r.total.result)} tone={r.total.result < 0 ? "bad" : "good"} />
        <Stat label="Títulos rateados" value={r.allocatedTitles} hint={`Fora do resultado: ${formatMoney(r.outside)}`} />
      </div>
      <Card title="Por centro de custo" bodyClass="p-0">
        {r.rows.length === 0 ? <EmptyState title="Sem movimento no período" /> : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Centro de custo</th><th className="px-3 py-2 text-right">Receitas</th><th className="px-3 py-2 text-right">Despesas</th><th className="px-3 py-2 text-right">Resultado</th><th className="px-3 py-2 text-right">Margem</th></tr></thead>
            <tbody className="divide-y divide-line">
              {r.rows.map((x) => (
                <tr key={x.costCenterId ?? "none"}>
                  <td className="px-3 py-2">{x.costCenterId ? (ccs.get(x.costCenterId) ?? "—") : <span className="text-slate-500">Sem centro de custo</span>}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatMoney(x.revenue)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatMoney(x.expense)}</td>
                  <td className={`px-3 py-2 text-right tabular-nums font-medium ${x.result < 0 ? "text-red-700" : ""}`}>{formatMoney(x.result)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{x.revenue > 0 ? `${((x.result / x.revenue) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
