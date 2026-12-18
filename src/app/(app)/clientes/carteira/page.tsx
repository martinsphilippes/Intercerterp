import Link from "@/components/ui/link";
import { requireSession } from "@/lib/server/session";
import { requireFeaturePage } from "@/lib/server/features";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Notice } from "@/components/ui/empty";
import { can, canDo } from "@/lib/permissions";
import { sp, type SearchParams } from "@/lib/list";
import { lookups } from "@/lib/server/lookups";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { walletCustomers, walletSummary } from "@/domain/customer-wallet";
import { TransferForm } from "./transfer-form";

export const metadata = { title: "Carteira de clientes" };

/** Carteira de clientes por vendedor (06.22). */
export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = await requireSession("customers");
  await requireFeaturePage(s, "carteiraClientes");
  const params = await searchParams;
  const sellers = await lookups.users(s.ctx);
  const name = new Map(sellers.map((x) => [x.value, x.label]));
  const rows = await walletCustomers(s.ctx);
  const summary = walletSummary(rows);
  const seller = sp(params, "vendedor");
  const onlyInactive = sp(params, "inativos") === "1";
  const list = seller ? rows.filter((r) => (seller === "none" ? !r.sellerId : r.sellerId === seller)).filter((r) => !onlyInactive || r.inactive) : [];
  const canTransfer = can(s.user, "customers", "edit") && canDo(s.user, "customers.wallet");
  const label = (id: string | null) => (id ? (name.get(id) ?? "Usuário removido") : "Sem vendedor");
  return (
    <>
      <PageHeader title="Carteira de clientes" crumbs={[{ label: "Clientes", href: "/clientes" }, { label: "Carteira" }]} description="Clientes por vendedor responsável, sem compra há 90 dias e saldo a receber. O vendedor da venda continua sendo o escolhido no PDV." />
      <section aria-label="Resumo" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Clientes ativos" value={rows.length} />
        <Stat label="Sem vendedor" value={rows.filter((r) => !r.sellerId).length} tone={rows.some((r) => !r.sellerId) ? "warn" : "default"} />
        <Stat label="Sem comprar há 90 dias" value={rows.filter((r) => r.inactive).length} />
        <Stat label="Em atraso (total)" value={formatMoney(rows.reduce((a, r) => a + r.overdueReceivable, 0))} />
      </section>
      <Card title="Por vendedor" bodyClass="p-0" className="mb-4">
        <div className="overflow-x-auto">
          <table className="table-base w-full text-sm">
            <thead><tr><th>Vendedor</th><th className="text-right">Clientes</th><th className="text-right">Sem comprar</th><th className="text-right">Em aberto</th><th className="text-right">Em atraso</th><th /></tr></thead>
            <tbody>
              {summary.map((w) => (
                <tr key={w.sellerId ?? "none"} className={seller === (w.sellerId ?? "none") ? "bg-brand-50/60" : undefined}>
                  <td className="font-medium text-ink">{label(w.sellerId)}</td>
                  <td className="tabular text-right">{w.customers}</td>
                  <td className="tabular text-right">{w.inactive}</td>
                  <td className="tabular text-right">{formatMoney(w.openReceivable)}</td>
                  <td className="tabular text-right">{formatMoney(w.overdueReceivable)}</td>
                  <td className="text-right"><Link href={`/clientes/carteira?vendedor=${w.sellerId ?? "none"}#lista`}>Ver clientes</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {seller ? (
        <Card title={`Clientes — ${label(seller === "none" ? null : seller)}`} bodyClass="p-0" actions={<Link href={`/clientes/carteira?vendedor=${seller}${onlyInactive ? "" : "&inativos=1"}#lista`}>{onlyInactive ? "Mostrar todos" : "Só sem comprar"}</Link>}>
          <div id="lista" className="scroll-mt-20">
            <TransferForm
              key={`${seller}:${onlyInactive}`}
              canTransfer={canTransfer}
              sellers={sellers}
              items={list.map((r) => ({ id: r.id, name: r.name, seller: label(r.sellerId), lastSale: r.lastSaleAt ? formatDate(r.lastSaleAt.slice(0, 10)) : "—", open: formatMoney(r.openReceivable), overdue: formatMoney(r.overdueReceivable), inactive: r.inactive }))}
            />
          </div>
          {!canTransfer && <p className="border-t border-line px-4 py-2 text-xs text-slate-500">Para transferir clientes é preciso a permissão “Carteira de clientes”.</p>}
        </Card>
      ) : (
        <Notice tone="info">Escolha um vendedor para ver os clientes e transferir.</Notice>
      )}
    </>
  );
}
