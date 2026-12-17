import Link from "@/components/ui/link";
import { requireSession } from "@/lib/server/session";
import { PageHeader } from "@/components/ui/page-header";
import { Card, Stat } from "@/components/ui/card";
import { Notice } from "@/components/ui/empty";
import { FilterBar } from "@/components/ui/filters";
import { canDo } from "@/lib/permissions";
import { sp, type SearchParams } from "@/lib/list";
import { formatQty } from "@/lib/money";
import { warehouseOptions } from "../../queries";
import { locationList } from "@/domain/stock-analysis";
import { buildLocationMap, locationConflicts, type LocationMapNode } from "@/domain/stock-analysis-calc";

export const metadata = { title: "Mapa de endereços" };
export const dynamic = "force-dynamic";

function Node({ n, depth }: { n: LocationMapNode; depth: number }) {
  return (
    <details open={depth < 1 || n.conflict} className="ml-3 border-l border-line pl-3">
      <summary className="cursor-pointer py-1 text-sm">
        <span className="font-medium">{n.label}</span> <span className="font-mono text-xs text-slate-500">{n.key}</span>{" "}
        <span className="text-xs text-slate-500">· {n.itemCount} item(ns)</span>
        {n.conflict && <span className="ml-2 rounded bg-amber-100 px-1.5 text-xs text-amber-900">mais de um produto na posição</span>}
      </summary>
      {n.items.map((r) => (
        <p key={r.skuId} className="ml-3 py-0.5 text-sm">
          {r.name} <span className="font-mono text-xs text-slate-500">{r.sku}</span> · <span className="tabular-nums">{formatQty(r.physical)}</span>
        </p>
      ))}
      {n.children.map((c) => <Node key={c.key} n={c} depth={depth + 1} />)}
    </details>
  );
}

/** Mapa do depósito (41.02): rua → módulo → nível → posição, com o que está em cada endereço. Só leitura. */
export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = await requireSession("stock");
  const params = await searchParams;
  const crumbs = [{ label: "Produtos e estoque" }, { label: "Endereços", href: "/estoque/enderecos" }, { label: "Mapa" }];
  if (!canDo(s.user, "stock.locations")) return <><PageHeader title="Mapa de endereços" crumbs={crumbs} /><Notice tone="warn" title="Sem permissão">Peça a permissão “Estoque: definir o endereço de armazenagem”.</Notice></>;
  if (!s.ctx.branchId) return <><PageHeader title="Mapa de endereços" crumbs={crumbs} /><Notice tone="warn" title="Selecione uma filial">Os endereços são por depósito da filial.</Notice></>;
  const warehouses = await warehouseOptions(s.ctx, s.ctx.branchId);
  const warehouseId = sp(params, "deposito") || warehouses[0]?.value;
  if (!warehouseId) return <><PageHeader title="Mapa de endereços" crumbs={crumbs} /><Notice tone="warn" title="Sem depósito">Cadastre um depósito na filial.</Notice></>;
  const data = await locationList(s.ctx, { warehouseId });
  const map = buildLocationMap(data.rows);
  const conflicts = locationConflicts(map);
  return (
    <>
      <PageHeader title="Mapa de endereços" crumbs={crumbs} description="O depósito por rua, módulo, nível e posição, com os produtos e saldos de cada endereço." />
      <FilterBar basePath="/estoque/enderecos/mapa" values={params} filters={[{ type: "select", name: "deposito", label: "Depósito", options: warehouses }]} />
      <div className="my-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Ruas" value={map.length} />
        <Stat label="Itens endereçados" value={data.rows.length - data.missing} />
        <Stat label="Sem endereço" value={data.missing} tone={data.missing ? "warn" : "good"} />
        <Stat label="Posições com mais de um produto" value={conflicts.length} tone={conflicts.length ? "warn" : "good"} />
      </div>
      <Card title={data.warehouse.name}>
        {map.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhum endereço definido neste depósito. <Link className="text-brand-700 underline" href="/estoque/enderecos">Definir endereços</Link></p>
        ) : (
          <div className="-ml-3">{map.map((n) => <Node key={n.key} n={n} depth={0} />)}</div>
        )}
      </Card>
    </>
  );
}
