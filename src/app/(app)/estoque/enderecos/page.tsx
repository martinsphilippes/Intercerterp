import { requireSession } from "@/lib/server/session";
import { LinkButton } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Notice } from "@/components/ui/empty";
import { FilterBar } from "@/components/ui/filters";
import { canDo, can } from "@/lib/permissions";
import { sp, type SearchParams } from "@/lib/list";
import { formatQty } from "@/lib/money";
import { warehouseOptions } from "../queries";
import { locationList } from "@/domain/stock-analysis";
import { LocationForm } from "./forms";

export const metadata = { title: "Endereços de armazenagem" };
export const dynamic = "force-dynamic";

/** Endereçamento (10.19): rua-módulo-nível-posição de cada item no depósito, na ordem de separação. */
export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = await requireSession("stock");
  const params = await searchParams;
  const crumbs = [{ label: "Produtos e estoque" }, { label: "Saldos", href: "/estoque" }, { label: "Endereços" }];
  if (!canDo(s.user, "stock.locations")) return <><PageHeader title="Endereços de armazenagem" crumbs={crumbs} /><Notice tone="warn" title="Sem permissão">Peça a permissão “Estoque: definir o endereço de armazenagem”.</Notice></>;
  if (!s.ctx.branchId) return <><PageHeader title="Endereços de armazenagem" crumbs={crumbs} /><Notice tone="warn" title="Selecione uma filial">Os endereços são por depósito da filial. Troque a unidade no topo da tela.</Notice></>;
  const warehouses = await warehouseOptions(s.ctx, s.ctx.branchId);
  const warehouseId = sp(params, "deposito") || warehouses[0]?.value;
  if (!warehouseId) return <><PageHeader title="Endereços de armazenagem" crumbs={crumbs} /><Notice tone="warn" title="Sem depósito">Cadastre um depósito na filial.</Notice></>;
  const data = await locationList(s.ctx, { warehouseId, q: sp(params, "q") || null, onlyMissing: sp(params, "sem") === "1" });
  const canEdit = can(s.user, "stock", "edit");
  return (
    <>
      <PageHeader title="Endereços de armazenagem" crumbs={crumbs} description="Onde cada item fica no depósito: rua-módulo-nível-posição (ex.: A-03-02-1). A lista sai na ordem de separação; o inventário por localização usa o começo do endereço (ex.: “A-03”)." actions={<LinkButton href={`/estoque/enderecos/mapa?deposito=${warehouseId}`} variant="secondary" size="sm">Ver mapa</LinkButton>} />
      <FilterBar basePath="/estoque/enderecos" values={params} filters={[{ type: "select", name: "deposito", label: "Depósito", options: warehouses }, { type: "text", name: "q", label: "Buscar" }, { type: "select", name: "sem", label: "Mostrar", options: [{ value: "1", label: "Só sem endereço" }] }]} />
      <div className="my-4 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Stat label="Itens" value={data.rows.length} />
        <Stat label="Sem endereço" value={data.missing} tone={data.missing ? "warn" : "good"} />
      </div>
      <Card title={data.warehouse.name}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-2 py-1">Item</th><th className="px-2 py-1 text-right">Saldo</th><th className="px-2 py-1">Endereço</th></tr></thead>
            <tbody className="divide-y divide-line">
              {data.rows.slice(0, 400).map((r) => (
                <tr key={r.skuId}>
                  <td className="px-2 py-1.5"><span className="font-medium">{r.name}</span> <span className="font-mono text-xs text-slate-500">{r.sku}</span></td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{formatQty(r.physical)}</td>
                  <td className="px-2 py-1.5">{canEdit ? <LocationForm warehouseId={warehouseId} skuId={r.skuId} location={r.location} /> : <span className="font-mono">{r.location ?? "—"}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
