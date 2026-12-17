import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Notice } from "@/components/ui/empty";
import { Badge } from "@/components/ui/badge";
import { FilterBar } from "@/components/ui/filters";
import { canDo } from "@/lib/permissions";
import { sp, type SearchParams } from "@/lib/list";
import { formatDate } from "@/lib/dates";
import { formatMoney, formatQty } from "@/lib/money";
import { lookups } from "@/lib/server/lookups";
import { turnoverReport } from "@/domain/stock-analysis";

export const metadata = { title: "Giro e disponibilidade futura" };
export const dynamic = "force-dynamic";

const BAND: Record<string, { label: string; tone: "bad" | "warn" | "good" | "info" | "neutral" }> = {
  stopped: { label: "Parado", tone: "bad" },
  slow: { label: "Lento", tone: "warn" },
  normal: { label: "Normal", tone: "info" },
  fast: { label: "Rápido", tone: "good" },
  none: { label: "Sem estoque", tone: "neutral" },
};
const ORDER: Record<string, string> = { giro: "giro", parado: "parado", ruptura: "ruptura", valor: "valor" };

/** Giro de estoque (10.18) e disponibilidade futura (10.30) por item da filial. */
export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = await requireSession("stock");
  const params = await searchParams;
  const crumbs = [{ label: "Produtos e estoque" }, { label: "Saldos", href: "/estoque" }, { label: "Giro e disponibilidade futura" }];
  if (!canDo(s.user, "stock.analysis")) return <><PageHeader title="Giro e disponibilidade futura" crumbs={crumbs} /><Notice tone="warn" title="Sem permissão">Peça a permissão “Estoque: ver giro, disponibilidade futura, rastreio de lote e contagem cíclica”.</Notice></>;
  if (!s.ctx.branchId) return <><PageHeader title="Giro e disponibilidade futura" crumbs={crumbs} /><Notice tone="warn" title="Selecione uma filial">O giro é calculado por filial. Troque a unidade no topo da tela.</Notice></>;
  const days = [30, 60, 90, 180, 365].includes(Number(sp(params, "dias"))) ? Number(sp(params, "dias")) : 90;
  const categories = await lookups.categories(s.ctx);
  const r = await turnoverReport(s.ctx, { days, categoryId: sp(params, "categoria") || null });
  const order = ORDER[sp(params, "ordem")] ?? "valor";
  const rows = [...r.rows].filter((x) => x.physical !== 0 || x.cogs !== 0 || x.incoming !== 0);
  rows.sort((a, b) =>
    order === "giro" ? (b.turnsYear ?? -1) - (a.turnsYear ?? -1)
    : order === "parado" ? Number(b.band === "stopped") - Number(a.band === "stopped") || b.stockValue - a.stockValue
    : order === "ruptura" ? Number(b.shortageBeforeArrival) - Number(a.shortageBeforeArrival) || (a.daysOfCover ?? 1e9) - (b.daysOfCover ?? 1e9)
    : b.stockValue - a.stockValue,
  );
  const risk = rows.filter((x) => x.shortageBeforeArrival).length;
  return (
    <>
      <PageHeader title="Giro e disponibilidade futura" crumbs={crumbs} description={`Período de ${formatDate(r.from)} a ${formatDate(r.to)}. Giro = custo das vendas ÷ estoque médio a custo (média do saldo dia a dia). Disponível futuro = disponível + pedidos de compra confirmados a receber.`} />
      <FilterBar
        basePath="/estoque/giro"
        values={params}
        filters={[
          { type: "select", name: "dias", label: "Período", options: [30, 60, 90, 180, 365].map((d) => ({ value: String(d), label: `Últimos ${d} dias` })), all: "Últimos 90 dias" },
          { type: "select", name: "categoria", label: "Categoria", options: categories },
          { type: "select", name: "ordem", label: "Ordenar por", options: [{ value: "valor", label: "Valor em estoque" }, { value: "giro", label: "Maior giro" }, { value: "parado", label: "Parados primeiro" }, { value: "ruptura", label: "Risco de faltar" }], all: "Valor em estoque" },
        ]}
      />
      <div className="my-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Valor em estoque" value={formatMoney(r.totals.stockValue)} hint="Custo médio dos depósitos de venda" />
        <Stat label="Giro no período" value={r.totals.turns == null ? "—" : `${r.totals.turns.toLocaleString("pt-BR")}×`} hint={r.totals.turnsYear == null ? undefined : `${r.totals.turnsYear.toLocaleString("pt-BR")}× ao ano`} />
        <Stat label="Itens parados" value={r.totals.stopped} tone={r.totals.stopped ? "warn" : "good"} hint={`${formatMoney(r.totals.stoppedValue)} sem venda no período`} />
        <Stat label="Risco de faltar antes da entrega" value={risk} tone={risk ? "bad" : "good"} hint="Pela média de vendas e a próxima chegada" />
      </div>
      <Card title="Itens">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-2 py-1">Item</th><th className="px-2 py-1">Giro</th><th className="px-2 py-1 text-right">Estoque</th><th className="px-2 py-1 text-right">Valor</th><th className="px-2 py-1 text-right">Custo vendido</th>
                <th className="px-2 py-1 text-right">Giro/ano</th><th className="px-2 py-1 text-right">Dias de estoque</th><th className="px-2 py-1 text-right">Disponível</th><th className="px-2 py-1 text-right">A receber</th><th className="px-2 py-1 text-right">Disp. futuro</th><th className="px-2 py-1">Próxima chegada</th><th className="px-2 py-1">Acaba em</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.slice(0, 500).map((x) => (
                <tr key={x.skuId}>
                  <td className="px-2 py-1.5"><span className="font-medium">{x.name}</span> <span className="font-mono text-xs text-slate-500">{x.sku}</span>{x.abc && <span className="ml-1 text-xs text-slate-500">· {x.abc}</span>}</td>
                  <td className="px-2 py-1.5"><Badge tone={BAND[x.band].tone}>{BAND[x.band].label}</Badge></td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{formatQty(x.physical)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{formatMoney(x.stockValue)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{formatMoney(x.cogs)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{x.turnsYear == null ? "—" : `${x.turnsYear.toLocaleString("pt-BR")}×`}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{x.daysOfStock ?? "—"}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{formatQty(x.available)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{x.incoming ? formatQty(x.incoming) : "—"}</td>
                  <td className="px-2 py-1.5 text-right font-medium tabular-nums">{formatQty(x.futureAvailable)}</td>
                  <td className="px-2 py-1.5">{x.nextArrival ? formatDate(x.nextArrival) : "—"}</td>
                  <td className="px-2 py-1.5">{x.stockoutDate ? <span className={x.shortageBeforeArrival ? "font-medium text-red-700" : ""}>{formatDate(x.stockoutDate)}</span> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > 500 && <p className="mt-2 text-xs text-slate-500">Mostrando 500 de {rows.length} itens.</p>}
        </div>
      </Card>
    </>
  );
}
