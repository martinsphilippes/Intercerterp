import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState, Notice } from "@/components/ui/empty";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Field, FormGrid, Input, Select } from "@/components/ui/form";
import { FilterBar } from "@/components/ui/filters";
import { can, canDo } from "@/lib/permissions";
import { sp, type SearchParams } from "@/lib/list";
import { formatMoney } from "@/lib/money";
import { today } from "@/lib/dates";
import { lookups } from "@/lib/server/lookups";
import { budgetUsageBps } from "@/domain/finance-plus-calc";
import { budgetReport } from "@/domain/finance-plus";
import { deleteBudgetAction, saveBudgetAction } from "./actions";

export const metadata = { title: "Orçamento financeiro" };
export const dynamic = "force-dynamic";

const MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const STATUS = { ok: { label: "Dentro", tone: "good" }, warn: { label: "Atenção", tone: "warn" }, over: { label: "Fora do orçado", tone: "bad" }, none: { label: "Sem orçamento", tone: "neutral" } } as const;

/** 18.30 — orçamento anual por categoria × realizado (mesma base do DRE gerencial). */
export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = await requireSession("finance");
  const params = await searchParams;
  const crumbs = [{ label: "Financeiro" }, { label: "Orçamento financeiro" }];
  if (!canDo(s.user, "finance.budget")) return <><PageHeader title="Orçamento financeiro" crumbs={crumbs} /><Notice tone="warn" title="Sem permissão">Peça a permissão “Orçamento financeiro e resultado por centro de custo”.</Notice></>;
  const thisYear = Number(today().slice(0, 4));
  const year = Number(sp(params, "ano")) || thisYear;
  const [rows, cats] = await Promise.all([budgetReport(s.ctx, year), lookups.finCategories(s.ctx)]);
  const canEdit = can(s.user, "finance", "edit");
  const exp = rows.filter((r) => r.type === "expense");
  const over = rows.filter((r) => r.status === "over").length;
  const curMonth = year === thisYear ? Number(today().slice(5, 7)) : 12;
  return (
    <>
      <PageHeader title="Orçamento financeiro" crumbs={crumbs} description="Quanto se planeja receber e gastar por categoria em cada mês, comparado com o realizado (regime de competência, a mesma base do DRE)." />
      <FilterBar basePath="/financeiro/orcamento" values={params} filters={[{ type: "select", name: "ano", label: "Ano", options: [thisYear - 1, thisYear, thisYear + 1].map((y) => ({ value: String(y), label: String(y) })), all: String(thisYear) }]} />
      <div className="my-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Categorias orçadas" value={rows.length} />
        <Stat label="Despesas orçadas no ano" value={formatMoney(exp.reduce((a, r) => a + r.budgetTotal, 0))} />
        <Stat label="Despesas realizadas" value={formatMoney(exp.reduce((a, r) => a + r.actualTotal, 0))} />
        <Stat label="Fora do orçado" value={over} tone={over ? "bad" : "good"} />
      </div>
      <Card title="Orçar uma categoria" description="Preencha um valor igual para todos os meses ou mês a mês. Gravar de novo a mesma categoria substitui.">
        <ActionForm action={saveBudgetAction} className="space-y-3">
          <fieldset disabled={!canEdit} className="space-y-3">
            <input type="hidden" name="year" value={year} />
            <FormGrid cols={3}>
              <Field label="Categoria" required><Select name="categoryId" options={cats} placeholder="Escolha" required /></Field>
              <Field label={`Valor de todos os meses de ${year} (R$)`} hint="Os meses preenchidos abaixo valem mais"><Input name="all" inputMode="decimal" /></Field>
            </FormGrid>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 lg:grid-cols-12">
              {MONTHS.map((m, i) => <label key={m} className="text-xs"><span className="mb-1 block text-slate-500">{m}</span><Input name={`m${i + 1}`} inputMode="decimal" /></label>)}
            </div>
            <div className="flex justify-end"><Button type="submit" variant="primary">Gravar orçamento</Button></div>
          </fieldset>
        </ActionForm>
      </Card>
      <Card title={`Orçado × realizado — ${year}`} className="mt-4" bodyClass="p-0">
        {rows.length === 0 ? <EmptyState title="Nenhuma categoria orçada neste ano" /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-left uppercase text-slate-500">
                <tr><th className="px-2 py-2">Categoria</th>{MONTHS.map((m) => <th key={m} className="px-2 py-2 text-right">{m}</th>)}<th className="px-2 py-2 text-right">Ano</th><th className="px-2 py-2">Situação</th><th className="px-2 py-2" /></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => {
                  const st = STATUS[r.status];
                  return (
                    <tr key={r.id} className="align-top">
                      <td className="px-2 py-2"><div className="font-medium">{r.categoryName}</div><div className="text-slate-500">{r.type === "revenue" ? "Receita" : "Despesa"} · orçado / realizado</div></td>
                      {r.budget.map((b, i) => {
                        const u = budgetUsageBps(r.actual[i], b);
                        const bad = i < curMonth && u != null && (r.type === "expense" ? u > 10000 : u < 10000);
                        return <td key={i} className="px-2 py-2 text-right tabular-nums"><div className="text-slate-500">{formatMoney(b)}</div><div className={bad ? "font-medium text-red-700" : ""}>{formatMoney(r.actual[i])}</div></td>;
                      })}
                      <td className="px-2 py-2 text-right tabular-nums"><div className="text-slate-500">{formatMoney(r.budgetTotal)}</div><div className="font-medium">{formatMoney(r.actualTotal)}</div></td>
                      <td className="px-2 py-2"><Badge tone={st.tone}>{st.label}</Badge></td>
                      <td className="px-2 py-2">{canEdit && <ActionForm action={deleteBudgetAction.bind(null, r.id)} confirm="Remover o orçamento desta categoria?"><Button type="submit" size="sm">Remover</Button></ActionForm>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
