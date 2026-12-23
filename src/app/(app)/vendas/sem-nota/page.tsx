import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { DataTable, type Column } from "@/components/ui/data-table";
import { FilterBar } from "@/components/ui/filters";
import { Card, Stat } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/badge";
import { paginate, parseList, qs, type SearchParams } from "@/lib/list";
import { formatBps, formatMoney } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";
import { lookups } from "@/lib/server/lookups";
import { groupNoNote, NO_NOTE_KIND_LABEL, type NoNoteKind } from "@/domain/no-note-rules";
import { queryNoNoteSales, salesPeriod, type NoNoteRow } from "../queries";

export const metadata = { title: "Vendas sem nota" };

/** §93: vendas sem nota por loja e por operador; começa pelas que tiveram "Emitir NFC-e" desmarcada no caixa. */
export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = await requireSession("sales");
  const params = await searchParams;
  const p = parseList(params, { sort: "completedAt", dir: "desc" });
  const { from, to } = salesPeriod(p.f);
  const { rows: list, period } = await queryNoNoteSales(s.ctx, p);
  const { rows, total } = paginate(list, p);
  const groups = groupNoNote(period);
  const sum = (k: "unchecked" | "noDocument" | "pending") => groups.reduce((a, g) => a + g[k], 0);
  const money = (k: "uncheckedTotal" | "noDocumentTotal" | "pendingTotal") => formatMoney(groups.reduce((a, g) => a + g[k], 0));
  const [users, branches] = await Promise.all([lookups.users(s.ctx), lookups.branches(s.ctx)]);
  const base = "/vendas/sem-nota";
  const link = (tipo: NoNoteKind) => `${base}${qs({ tipo, page: null }, params)}`;
  const columns: Column<NoNoteRow>[] = [
    { key: "number", label: "Venda", sortable: true, fixed: true, cell: (r) => `nº ${r.number}` },
    { key: "completedAt", label: "Data e hora", sortable: true, cell: (r) => formatDateTime(r.completedAt) },
    { key: "branchName", label: "Filial", hidden: Boolean(s.ctx.branchId), sortable: true, cell: (r) => r.branchName },
    { key: "operatorName", label: "Operador", sortable: true, cell: (r) => r.operatorName },
    { key: "kindLabel", label: "Situação", cell: (r) => <span>{r.kindLabel}{r.kind === "pending" && <span className="block"><StatusBadge kind="fiscal" status={r.fiscalStatus} /></span>}</span> },
    { key: "noNoteReason", label: "Motivo", cell: (r) => <span className="line-clamp-2 max-w-xs">{r.noNoteReason ?? "—"}</span> },
    { key: "noNoteByName", label: "Autorizado por", sortable: true, cell: (r) => r.noNoteByName ?? "—" },
    { key: "total", label: "Valor", align: "right", sortable: true, cell: (r) => formatMoney(r.total) },
  ];
  return (
    <>
      <PageHeader title="Vendas sem nota" crumbs={[{ label: "Vendas e caixa" }, { label: "Histórico de vendas", href: "/vendas" }, { label: "Vendas sem nota" }]} description={`Vendas concluídas de ${formatDate(from)} a ${formatDate(to)} sem nota autorizada. Venda cancelada não entra.`} />
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Stat label="Desmarcadas no caixa" value={sum("unchecked")} tone={sum("unchecked") ? "warn" : "default"} hint={money("uncheckedTotal")} href={link("unchecked")} />
        <Stat label="Nota não autorizada" value={sum("pending")} tone={sum("pending") ? "warn" : "default"} hint={money("pendingTotal")} href={link("pending")} />
        <Stat label="Sem emissão de nota" value={sum("noDocument")} hint={`${money("noDocumentTotal")} · loja sem NFC-e ou venda anterior a esta regra`} href={link("no_document")} />
      </div>
      <FilterBar
        basePath={base}
        values={params}
        filters={[
          { type: "date", name: "de", label: "De" },
          { type: "date", name: "ate", label: "Até" },
          { type: "select", name: "tipo", label: "Situação", options: Object.entries(NO_NOTE_KIND_LABEL).map(([value, label]) => ({ value, label })), all: "Todas sem nota" },
          { type: "select", name: "operador", label: "Operador", options: users },
          ...(s.ctx.branchId ? [] : [{ type: "select" as const, name: "filial", label: "Filial", options: branches }]),
        ]}
      />
      <div className="mb-4">
        <Card title="Por loja e por operador" bodyClass="p-0">
          {groups.length === 0 ? (
            <p className="p-6 text-center text-sm text-slate-500">Nenhuma venda sem nota no período.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="table-base w-full text-sm">
                <thead><tr><th>Loja</th><th>Operador</th><th className="text-right">Desmarcadas</th><th className="text-right">Valor</th><th className="text-right">% das vendas</th><th className="text-right">Nota não autorizada</th><th className="text-right">Sem emissão</th></tr></thead>
                <tbody>
                  {groups.map((g) => (
                    <tr key={g.key}>
                      <td>{g.branchName}</td><td>{g.operatorName}</td>
                      <td className="text-right tabular font-semibold">{g.unchecked}</td>
                      <td className="text-right tabular">{formatMoney(g.uncheckedTotal)}</td>
                      <td className="text-right tabular">{formatBps(Math.round((g.unchecked * 10000) / g.sales))}</td>
                      <td className="text-right tabular">{g.pending}</td>
                      <td className="text-right tabular">{g.noDocument}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
      <DataTable
        id="sales-no-note"
        basePath={base}
        params={params}
        columns={columns}
        rows={rows}
        total={total}
        page={p.page}
        pageSize={p.pageSize}
        exportKey="sales-no-note"
        rowHref={(r) => `/vendas/${r.id}`}
        totals={{ total: formatMoney(list.reduce((a, r) => a + (r.total ?? 0), 0)) }}
        empty={<div className="p-10 text-center text-sm text-slate-500">Nenhuma venda sem nota no recorte.</div>}
      />
    </>
  );
}
