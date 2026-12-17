import Link from "@/components/ui/link";
import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Notice } from "@/components/ui/empty";
import { Badge } from "@/components/ui/badge";
import { FilterBar } from "@/components/ui/filters";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime, today } from "@/lib/dates";
import { canDo, can } from "@/lib/permissions";
import { sp, type SearchParams } from "@/lib/list";
import { lookups, nameMap } from "@/lib/server/lookups";
import { listDayClosings, loadConsolidation, staleSessions } from "@/domain/cash-consolidated";
import { CASH_METHOD_LABEL } from "@/domain/cash-consolidated-calc";
import { PrintButton, RegisterClosingForm, RevokeClosingForm } from "./forms";

export const metadata = { title: "Fechamento consolidado do caixa" };
export const dynamic = "force-dynamic";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const tone = (v: number) => (v === 0 ? "text-slate-700" : v > 0 ? "text-emerald-700" : "text-red-700");
const signed = (v: number) => (v > 0 ? `+${formatMoney(v)}` : formatMoney(v));

/** Fechamento consolidado do dia/período (07.19): todos os caixas por filial e forma de pagamento. */
export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = await requireSession("cash");
  const params = await searchParams;
  const crumbs = [{ label: "Vendas e caixa" }, { label: "Caixa", href: "/caixa" }, { label: "Fechamento consolidado" }];
  if (!canDo(s.user, "cash.consolidated")) {
    return (
      <>
        <PageHeader title="Fechamento consolidado" crumbs={crumbs} />
        <Notice tone="warn" title="Sem permissão">Peça ao administrador a permissão “Caixa: ver, registrar e revogar o fechamento consolidado”.</Notice>
      </>
    );
  }
  const t = today();
  const to = DATE_RE.test(sp(params, "ate")) ? sp(params, "ate") : t;
  const from = DATE_RE.test(sp(params, "de")) ? sp(params, "de") : to;
  const branchId = s.ctx.branchId ?? (sp(params, "filial") || null);
  const branches = await lookups.branches(s.ctx);
  const filters = (
    <FilterBar
      basePath="/caixa/consolidado"
      values={params}
      filters={[
        { type: "date", name: "de", label: "De" },
        { type: "date", name: "ate", label: "Até" },
        ...(s.ctx.branchId ? [] : [{ type: "select" as const, name: "filial", label: "Filial", options: branches }]),
      ]}
    />
  );
  if (from > to) {
    return (
      <>
        <PageHeader title="Fechamento consolidado" crumbs={crumbs} />
        {filters}
        <Notice tone="warn" title="Período inválido">A data “De” deve ser anterior ou igual à data “Até”.</Notice>
      </>
    );
  }
  const c = await loadConsolidation(s.ctx, { from, to, branchId });
  const closings = await listDayClosings(s.ctx, { branchId, from, to });
  const users = await nameMap(s.ctx, "users");
  const branchNames = new Map(branches.map((b) => [b.value, b.label]));
  const staleById = new Map<string, number>();
  for (const r of closings) if (r.status === "active") staleById.set(r.id, (await staleSessions(s.ctx, r)).length);
  const activeHere = closings.filter((r) => r.status === "active" && r.periodFrom <= to && r.periodTo >= from);
  const canRegister = Boolean(s.ctx.branchId) && can(s.user, "cash", "edit") && to <= t;
  const period = from === to ? formatDate(from) : `${formatDate(from)} a ${formatDate(to)}`;
  const cash = c.byMethod.find((m) => m.key === "cash");

  return (
    <>
      <PageHeader
        title="Fechamento consolidado"
        crumbs={crumbs}
        description={`Todos os caixas fechados de ${period}${branchId ? ` · ${branchNames.get(branchId) ?? "filial"}` : " · todas as filiais"}. Valores gravados no fechamento de cada caixa (a diferença é a registrada na conferência).`}
        actions={<PrintButton />}
      />
      {filters}

      {c.open.length > 0 && (
        <Notice tone="warn" title={`${c.open.length} caixa(s) ainda aberto(s)`}>
          Eles não entram nas somas abaixo. Feche-os para registrar o consolidado:{" "}
          {c.open.map((o, i) => (
            <span key={o.id}>
              {i > 0 && ", "}
              <Link href={`/caixa/${o.id}`} className="underline">nº {o.number} — {o.terminalName} ({o.operatorName})</Link>
            </span>
          ))}
          .
        </Notice>
      )}

      <div className="mb-4 mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Caixas fechados" value={c.closedCount} hint={c.sessionsWithDiff ? `${c.sessionsWithDiff} com diferença` : "Nenhum com diferença"} />
        <Stat label="Vendas" value={formatMoney(c.totals.sales)} hint={`${c.totals.salesCount} venda(s)`} />
        <Stat label="Dinheiro esperado na gaveta" value={formatMoney(cash?.expected ?? 0)} hint={`Contado: ${formatMoney(cash?.counted ?? 0)}`} />
        <Stat label="Diferença total" value={signed(c.difference)} tone={c.difference === 0 ? "good" : "bad"} hint="Informado − esperado (todas as formas)" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Por forma de pagamento">
          {c.byMethod.length === 0 ? (
            <p className="text-sm text-slate-500">Nenhum caixa fechado no período.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
                <tr><th className="py-1">Forma</th><th className="py-1 text-right">Esperado</th><th className="py-1 text-right">Informado</th><th className="py-1 text-right">Diferença</th></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {c.byMethod.map((m) => (
                  <tr key={m.key}>
                    <td className="py-1.5">{m.label}</td>
                    <td className="py-1.5 text-right tabular-nums">{formatMoney(m.expected)}</td>
                    <td className="py-1.5 text-right tabular-nums">{formatMoney(m.counted)}</td>
                    <td className={`py-1.5 text-right font-medium tabular-nums ${tone(m.difference)}`}>{signed(m.difference)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-line font-semibold">
                <tr>
                  <td className="py-1.5">Total <span className="text-xs font-normal text-slate-500">(dinheiro inclui o fundo de troco)</span></td>
                  <td className="py-1.5 text-right tabular-nums">{formatMoney(c.byMethod.reduce((a, m) => a + m.expected, 0))}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatMoney(c.byMethod.reduce((a, m) => a + m.counted, 0))}</td>
                  <td className={`py-1.5 text-right tabular-nums ${tone(c.difference)}`}>{signed(c.difference)}</td>
                </tr>
              </tfoot>
            </table>
          )}
        </Card>
        <Card title="Movimento do período">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
            {[
              ["Fundo de troco (abertura)", c.totals.opening],
              ["Vendas em dinheiro (líquidas do troco)", c.totals.cashSales],
              ["Recebimentos de parcelas", c.totals.receivables],
              ["Suprimentos", c.totals.supply],
              ["Sangrias", c.totals.withdrawal],
              ["Devoluções em dinheiro", c.totals.refunds],
              ["Troco entregue", c.totals.change],
            ].map(([l, v]) => (
              <div key={l as string} className="contents">
                <dt className="text-slate-600">{l}</dt>
                <dd className="text-right tabular-nums">{formatMoney(v as number)}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-xs text-slate-500">Fundo de troco não é receita; sangria não reduz faturamento.</p>
        </Card>
      </div>

      {c.byBranch.length > 1 && (
        <Card title="Por filial" className="mt-4">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
              <tr><th className="py-1">Filial</th><th className="py-1 text-right">Caixas</th><th className="py-1 text-right">Vendas</th><th className="py-1 text-right">Diferença</th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {c.byBranch.map((b) => (
                <tr key={b.branchId}>
                  <td className="py-1.5">{b.branchName}</td>
                  <td className="py-1.5 text-right">{b.sessions}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatMoney(b.sales)} <span className="text-xs text-slate-500">({b.salesCount})</span></td>
                  <td className={`py-1.5 text-right tabular-nums ${tone(b.difference)}`}>{signed(b.difference)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <Card title="Caixas incluídos" className="mt-4">
        {c.closed.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhum caixa fechado no período.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
                <tr><th className="py-1">Caixa</th>{!branchId && <th className="py-1">Filial</th>}<th className="py-1">Operador</th><th className="py-1">Fechado em</th><th className="py-1 text-right">Vendas</th><th className="py-1 text-right">Diferença</th></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {c.closed.map((r) => {
                  const d = Object.values(r.differences ?? {}).reduce((a, v) => a + Number(v), 0);
                  return (
                    <tr key={r.id}>
                      <td className="py-1.5"><Link href={`/caixa/${r.id}`} className="text-brand-700 hover:underline">nº {r.number}</Link> <span className="text-xs text-slate-500">{r.terminalName}</span></td>
                      {!branchId && <td className="py-1.5">{r.branchName}</td>}
                      <td className="py-1.5">{r.operatorName}</td>
                      <td className="py-1.5">{r.closedAt ? formatDateTime(r.closedAt) : "—"}</td>
                      <td className="py-1.5 text-right tabular-nums">{formatMoney(r.totals?.sales ?? 0)}</td>
                      <td className={`py-1.5 text-right tabular-nums ${tone(d)}`} title={r.justification ?? undefined}>{d ? signed(d) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Registro do fechamento consolidado" className="mt-4" description="O registro guarda um retrato deste quadro, com auditoria. Se um caixa for reaberto depois, o registro é marcado como desatualizado: revogue e registre de novo.">
        {!s.ctx.branchId ? (
          <p className="text-sm text-slate-600">Para registrar, entre numa filial (troque a unidade no topo da tela). Aqui, com todas as filiais, é só consulta.</p>
        ) : activeHere.length > 0 ? (
          <p className="text-sm text-slate-600">Já existe registro ativo para este período nesta filial (veja abaixo).</p>
        ) : c.open.length > 0 ? (
          <p className="text-sm text-amber-800">Feche os caixas abertos para registrar.</p>
        ) : c.closedCount === 0 ? (
          <p className="text-sm text-slate-600">Nenhum caixa fechado no período.</p>
        ) : to > t ? (
          <p className="text-sm text-slate-600">O período ainda não terminou.</p>
        ) : canRegister ? (
          <RegisterClosingForm from={from} to={to} branchId={s.ctx.branchId} />
        ) : (
          <p className="text-sm text-slate-600">Você pode consultar, mas não registrar (exige permissão de alterar o caixa).</p>
        )}
        {closings.length > 0 && (
          <ul className="mt-4 divide-y divide-line rounded border border-line">
            {closings.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
                <div>
                  <p className="font-medium">
                    {r.periodFrom === r.periodTo ? formatDate(r.periodFrom) : `${formatDate(r.periodFrom)} a ${formatDate(r.periodTo)}`} · {branchNames.get(r.branchId) ?? "—"}{" "}
                    {r.status === "active" ? (staleById.get(r.id) ? <Badge tone="warn">Desatualizado</Badge> : <Badge tone="good">Ativo</Badge>) : <Badge tone="neutral">Revogado</Badge>}
                  </p>
                  <p className="text-xs text-slate-500">
                    {r.sessionCount} caixa(s) · vendas {formatMoney(r.totals?.sales ?? 0)} · diferença {signed(r.difference ?? 0)} · registrado por {users.get(r.closedBy) ?? "—"} em {formatDateTime(r.closedAt)}
                    {r.notes ? ` · ${r.notes}` : ""}
                    {r.status === "revoked" ? ` · revogado por ${users.get(r.revokedBy) ?? "—"}: ${r.revokeReason ?? ""}` : ""}
                  </p>
                  {r.status === "active" && (r.byMethod ?? []).length > 0 && (
                    <p className="text-xs text-slate-500">{(r.byMethod as { key: string; counted: number }[]).map((m) => `${CASH_METHOD_LABEL[m.key] ?? m.key} ${formatMoney(m.counted)}`).join(" · ")}</p>
                  )}
                </div>
                {r.status === "active" && Boolean(s.ctx.branchId) && can(s.user, "cash", "edit") && <RevokeClosingForm id={r.id} />}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
