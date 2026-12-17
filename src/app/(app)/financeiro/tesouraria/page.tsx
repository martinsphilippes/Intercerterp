import Link from "@/components/ui/link";
import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Notice } from "@/components/ui/empty";
import { canDo } from "@/lib/permissions";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { TREASURY_BUCKETS } from "@/domain/finance-plus-calc";
import { treasuryPosition } from "@/domain/finance-plus";

export const metadata = { title: "Tesouraria" };
export const dynamic = "force-dynamic";

/** 18.36 — tesouraria: saldo de cada conta hoje e posição projetada para 90 dias. */
export default async function Page() {
  const s = await requireSession("finance");
  const crumbs = [{ label: "Financeiro" }, { label: "Tesouraria" }];
  if (!canDo(s.user, "finance.treasury")) return <><PageHeader title="Tesouraria" crumbs={crumbs} /><Notice tone="warn" title="Sem permissão">Peça a permissão “Tesouraria (posição de caixa)”.</Notice></>;
  const r = await treasuryPosition(s.ctx);
  const low = r.projection.find((p) => p.position < 0);
  return (
    <>
      <PageHeader title="Tesouraria" crumbs={crumbs} description={`Posição em ${formatDate(r.date)}: quanto há em cada conta e quanto vai sobrar depois do que vence a receber e a pagar. Transferências entre contas ficam no fluxo de caixa.`} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Saldo em contas hoje" value={formatMoney(r.cash)} tone={r.cash < 0 ? "bad" : "good"} />
        <Stat label="Vencidos a receber" value={formatMoney(r.buckets.overdue.receivable)} tone={r.buckets.overdue.receivable ? "warn" : "default"} href="/financeiro/receber" />
        <Stat label="Vencidos a pagar" value={formatMoney(r.buckets.overdue.payable)} tone={r.buckets.overdue.payable ? "bad" : "default"} href="/financeiro/pagar" />
        <Stat label="Posição em 90 dias" value={formatMoney(r.projection[r.projection.length - 1]?.position ?? r.cash)} tone={(r.projection[r.projection.length - 1]?.position ?? 0) < 0 ? "bad" : "good"} />
      </div>
      {low && <div className="mb-4"><Notice tone="bad" title="Falta de caixa prevista">Na faixa “{low.label}” a posição fica negativa ({formatMoney(low.position)}). Antecipe recebimentos, negocie prazos ou transfira saldo.</Notice></div>}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Saldo por conta" bodyClass="p-0">
          <table className="w-full text-sm">
            <tbody className="divide-y divide-line">
              {r.accounts.map((a) => (
                <tr key={a.id}><td className="px-3 py-2"><Link className="text-brand-700 hover:underline" href={`/financeiro/contas/${a.id}`}>{a.name}</Link></td><td className={`px-3 py-2 text-right tabular-nums ${a.balance < 0 ? "text-red-700" : ""}`}>{formatMoney(a.balance)}</td></tr>
              ))}
              <tr className="bg-slate-50 font-medium"><td className="px-3 py-2">Total</td><td className="px-3 py-2 text-right tabular-nums">{formatMoney(r.cash)}</td></tr>
            </tbody>
          </table>
        </Card>
        <Card title="Próximos 90 dias" description="Parcelas em aberto por vencimento. A posição soma o saldo de hoje com o que entra e sai em cada faixa (vencidos ficam de fora)." bodyClass="p-0">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Faixa</th><th className="px-3 py-2 text-right">A receber</th><th className="px-3 py-2 text-right">A pagar</th><th className="px-3 py-2 text-right">Posição</th></tr></thead>
            <tbody className="divide-y divide-line">
              {TREASURY_BUCKETS.map((b) => {
                const p = r.projection.find((x) => x.key === b.key);
                return (
                  <tr key={b.key}><td className="px-3 py-2">{b.label}</td><td className="px-3 py-2 text-right tabular-nums text-emerald-700">{formatMoney(r.buckets[b.key].receivable)}</td><td className="px-3 py-2 text-right tabular-nums text-red-700">{formatMoney(r.buckets[b.key].payable)}</td><td className={`px-3 py-2 text-right tabular-nums font-medium ${p && p.position < 0 ? "text-red-700" : ""}`}>{p ? formatMoney(p.position) : "—"}</td></tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      </div>
    </>
  );
}
