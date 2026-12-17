import Link from "@/components/ui/link";
import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Notice } from "@/components/ui/empty";
import { FilterBar } from "@/components/ui/filters";
import { canDo } from "@/lib/permissions";
import { sp, type SearchParams } from "@/lib/list";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatQty } from "@/lib/money";
import { formatDoc } from "@/lib/core/text";
import { lotPolicy, lotTrace } from "@/domain/stock-analysis";
import { can } from "@/lib/permissions";
import { LotPolicyForm } from "./forms";

export const metadata = { title: "Rastreio de lote" };
export const dynamic = "force-dynamic";

/** Rastreabilidade (10.26): de qual fornecedor veio o lote, para quais clientes foi vendido e onde está o saldo. */
export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = await requireSession("stock");
  const params = await searchParams;
  const crumbs = [{ label: "Produtos e estoque" }, { label: "Validades e lotes", href: "/estoque/validades" }, { label: "Rastreio de lote" }];
  if (!canDo(s.user, "stock.analysis")) return <><PageHeader title="Rastreio de lote" crumbs={crumbs} /><Notice tone="warn" title="Sem permissão">Peça a permissão “Estoque: ver giro, disponibilidade futura, rastreio de lote e contagem cíclica”.</Notice></>;
  const lot = sp(params, "lote").trim();
  const data = lot ? await lotTrace(s.ctx, { lot }) : null;
  const policy = await lotPolicy(s.ctx);
  const inOut = data ? data.rows.reduce((a, r) => (r.qty > 0 ? { ...a, in: a.in + r.qty } : { ...a, out: a.out - r.qty }), { in: 0, out: 0 }) : null;
  return (
    <>
      <PageHeader title="Rastreio de lote" crumbs={crumbs} description="Digite o lote para ver de onde ele veio, para quais clientes foi vendido e onde ainda há saldo. Útil num recall ou numa reclamação de qualidade." />
      <FilterBar basePath="/estoque/rastreio-lote" values={params} filters={[{ type: "text", name: "lote", label: "Lote", placeholder: "Ex.: L2026-11" }]} />
      <Card title="Saída automática dos lotes" className="mb-4" description={policy === "fifo" ? "Hoje: FIFO — o lote que chegou primeiro sai primeiro." : "Hoje: FEFO — o lote que vence primeiro sai primeiro (padrão)."}>
        <p className="mb-2 text-sm text-slate-600">O lote escolhido no caixa sempre tem prioridade; lotes vencidos saem por último.</p>
        {can(s.user, "stock", "edit") && <LotPolicyForm policy={policy} />}
      </Card>
      {!data && <Notice title="Informe o lote">O rastreio mostra entradas, vendas, devoluções e transferências do lote{s.ctx.branchId ? " nesta filial" : " em todas as filiais"}.</Notice>}
      {data && (
        <>
          <div className="my-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Movimentos" value={data.rows.length} />
            <Stat label="Entrou" value={formatQty(inOut!.in)} />
            <Stat label="Saiu" value={formatQty(inOut!.out)} />
            <Stat label="Clientes que compraram" value={data.customersReached} tone={data.customersReached ? "warn" : "default"} />
          </div>
          {data.onHand.length > 0 && (
            <Card title="Saldo atual do lote" className="mb-4">
              <ul className="text-sm">
                {data.onHand.map((h, i) => <li key={i}>{h.sku} · {h.warehouseName}: <b className="tabular-nums">{formatQty(h.qty)}</b>{h.expiry ? ` · validade ${formatDate(h.expiry)}` : ""}</li>)}
              </ul>
            </Card>
          )}
          <Card title={`Lote ${data.lot}`}>
            {data.rows.length === 0 ? (
              <p className="text-sm text-slate-500">Nenhum movimento com este lote.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[820px] text-sm">
                  <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
                    <tr><th className="px-2 py-1">Quando</th><th className="px-2 py-1">Movimento</th><th className="px-2 py-1">Item</th><th className="px-2 py-1">Depósito</th><th className="px-2 py-1 text-right">Qtd.</th><th className="px-2 py-1">Documento</th><th className="px-2 py-1">Cliente / fornecedor</th></tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {data.rows.map((r) => (
                      <tr key={r.movementId}>
                        <td className="px-2 py-1.5">{formatDateTime(r.occurredAt)}</td>
                        <td className="px-2 py-1.5">{r.typeLabel}</td>
                        <td className="px-2 py-1.5">{r.name} <span className="font-mono text-xs text-slate-500">{r.sku}</span></td>
                        <td className="px-2 py-1.5">{r.warehouseName}{!s.ctx.branchId && <span className="block text-xs text-slate-500">{r.branchName}</span>}</td>
                        <td className={`py-1.5 text-right tabular-nums ${r.qty < 0 ? "text-red-700" : "text-emerald-700"}`}>{r.qty > 0 ? "+" : ""}{formatQty(r.qty)}</td>
                        <td className="px-2 py-1.5">{r.href && r.documentLabel ? <Link href={r.href} className="text-brand-700 hover:underline">{r.documentLabel}</Link> : (r.documentLabel ?? r.originLabel)}</td>
                        <td className="px-2 py-1.5">{r.partyName ?? "—"}{r.partyDoc && <span className="block text-xs text-slate-500">{formatDoc(r.partyDoc)}</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </>
  );
}
