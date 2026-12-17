import { notFound } from "next/navigation";
import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Notice } from "@/components/ui/empty";
import { canDo } from "@/lib/permissions";
import { featureOn } from "@/lib/server/features";
import { listAll } from "@/lib/db";
import { formatDateTime } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { CounterApp } from "./counter-app";

export const metadata = { title: "Balcão" };
export const dynamic = "force-dynamic";

/** Atendimento de balcão (14.04): o vendedor monta a pré-venda sem caixa; o cliente paga no caixa (PDV › Pré-vendas). */
export default async function Page() {
  const s = await requireSession("pdv");
  if (!(await featureOn(s, "balcao"))) notFound();
  const crumbs = [{ label: "PDV", href: "/pdv" }, { label: "Balcão" }];
  if (!canDo(s.user, "pdv.counter")) return <><PageHeader title="Balcão" crumbs={crumbs} /><Notice tone="warn" title="Sem permissão">Peça a permissão “Balcão: registrar pré-venda sem caixa aberto”.</Notice></>;
  if (!s.ctx.branchId) return <><PageHeader title="Balcão" crumbs={crumbs} /><Notice tone="warn" title="Selecione uma filial">Troque a unidade no topo da tela.</Notice></>;
  const mine = (await listAll(s.ctx.store, "carts", { filters: [["eq", "branchId", s.ctx.branchId], ["eq", "status", "parked"], ["eq", "createdBy", s.user.id]], orderBy: [{ field: "parkedAt", dir: "desc" }] }, 20))
    .filter((c) => c.origin === "counter");
  return (
    <>
      <PageHeader title="Balcão" crumbs={crumbs} description="Monte o pedido do cliente e salve como pré-venda. O cliente paga no caixa, que abre a pré-venda pelo nome em “Pré-vendas”." />
      <CounterApp />
      {mine.length > 0 && (
        <div className="mt-6">
          <p className="mb-2 text-sm font-medium text-slate-700">Suas pré-vendas aguardando o caixa</p>
          <ul className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
            {mine.map((c) => (
              <li key={c.id} className="flex justify-between px-3 py-2"><span>{c.name}</span><span className="text-slate-500">{formatMoney(c.total)} · {formatDateTime(c.parkedAt)}</span></li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
