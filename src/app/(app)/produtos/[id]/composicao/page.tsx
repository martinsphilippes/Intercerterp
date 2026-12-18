import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/server/session";
import { featureOn } from "@/lib/server/features";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ActionButton } from "@/components/ui/action-form";
import { EmptyState, Notice } from "@/components/ui/empty";
import { Field, Input, Select } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { listAll } from "@/lib/db";
import { can, canDo } from "@/lib/permissions";
import { formatBps, formatMoney, formatQty, parseBps, parseMoney, parseQty, QTY } from "@/lib/money";
import { COMPOSITION_LABEL, componentRows, compositionOf } from "@/domain/product-components";
import { explodeStructure, KIT_FISCAL_LABEL, kitFiscalModeOf, leafNeeds, simulateCost, type StructureNode } from "@/domain/composition-plus";
import { kitFiscalModeAction, removeVariantOverrideAction, techSheetAction, variantOverrideAction } from "./actions";
import { TechSheetForm, VariantOverrideForm } from "./forms";

export const metadata = { title: "Composição avançada" };

type SP = { sku?: string; qty?: string; margem?: string; [k: string]: string | undefined };

function Tree({ node }: { node: StructureNode }) {
  return (
    <ul className="space-y-1 text-sm">
      {node.children.map((c, i) => (
        <li key={`${c.skuId}-${i}`} style={{ paddingLeft: `${(c.level - 1) * 16}px` }}>
          <div className="flex flex-wrap justify-between gap-2">
            <span>
              {c.sku} — {c.name} {c.composite && <Badge tone="neutral">composto</Badge>}
              {c.lossBps > 0 && <span className="text-xs text-ink-500"> (perda {formatBps(c.lossBps)})</span>}
            </span>
            <span className="tabular-nums">{formatQty(c.qty, c.unitCode)} · {formatMoney(c.cost)}</span>
          </div>
          {c.children.length > 0 && <Tree node={c} />}
        </li>
      ))}
    </ul>
  );
}

/**
 * Composição avançada do produto (Etapa 7, grupo 5): combo na nota (09.09), ficha técnica (15.03), estrutura
 * multinível (15.04), simulação de custos (15.16) e composição por variação (15.19). Cada parte só aparece com o
 * recurso ligado e a permissão própria; a página não existe sem nenhum deles.
 */
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const s = await requireSession("products");
  const { id } = await params;
  const sp = await searchParams;
  const ctx = s.ctx;
  const p = await ctx.store.get("products", id);
  if (!p || p.companyId !== ctx.companyId) notFound();
  const composition = compositionOf(p);
  const [combos, sheet, multi, sim, variable] = await Promise.all([featureOn(s, "combos"), featureOn(s, "fichaTecnica"), featureOn(s, "composicaoMultinivel"), featureOn(s, "simulacaoCustos"), featureOn(s, "composicaoVariavel")]);
  if (!composition || !(combos || sheet || multi || sim || variable)) notFound();
  const canEdit = can(s.user, "products", "edit");
  const skus = (await listAll(ctx.store, "skus", { filters: [["eq", "productId", id]] })).filter((x) => x.active !== false);
  const rows = await componentRows(ctx.store, id);
  const compSkus = rows.length ? await listAll(ctx.store, "skus", { filters: [["eq", "id", [...new Set(rows.map((r) => r.componentSkuId))]]] }) : [];
  const compSku = new Map(compSkus.map((x) => [x.id, x]));
  const skuLabel = (skuId: string) => { const k = compSku.get(skuId); return k ? `${k.sku} — ${k.name ?? ""}` : skuId; };
  const general = rows.filter((r) => !r.parentSkuId && !r.override);
  const overrides = rows.filter((r) => r.override);
  const parentSku = new Map(skus.map((x) => [x.id, x]));
  const selSku = skus.find((x) => x.id === sp.sku) ?? skus[0];
  const qty = sp.qty ? Math.max(1, parseQty(sp.qty)) : QTY;
  const base = `/produtos/${id}`;

  let structure: StructureNode | null = null;
  let structureError: string | null = null;
  if (multi && canDo(s.user, "products.structure") && selSku) {
    try {
      structure = await explodeStructure(ctx.store, selSku.id, qty, { applyLoss: sheet, costOf: (_id, fb) => fb });
    } catch (e: any) {
      structureError = e?.message ?? String(e);
    }
  }
  let simulation: Awaited<ReturnType<typeof simulateCost>> | null = null;
  let simError: string | null = null;
  const simOn = sim && canDo(s.user, "products.cost_simulation") && selSku;
  if (simOn && Object.keys(sp).some((k) => k.startsWith("c_") || k.startsWith("q_") || k === "margem")) {
    const cost: Record<string, number> = {};
    const qtyPerUnit: Record<string, number> = {};
    for (const [k, v] of Object.entries(sp)) {
      if (!v) continue;
      if (k.startsWith("c_")) cost[k.slice(2)] = parseMoney(v);
      if (k.startsWith("q_")) qtyPerUnit[k.slice(2)] = parseQty(v);
    }
    try {
      simulation = await simulateCost(ctx, { skuId: selSku!.id, qty, cost, qtyPerUnit, targetMarginBps: sp.margem ? parseBps(sp.margem) : null });
    } catch (e: any) {
      simError = e?.message ?? String(e);
    }
  }
  const mode = kitFiscalModeOf(p);

  return (
    <div className="space-y-4">
      <PageHeader title={`Composição avançada — ${p.name}`} description={COMPOSITION_LABEL[composition]} actions={<Link className="text-sm text-brand-700 hover:underline" href={`${base}?tab=componentes`}>← Voltar aos componentes</Link>} />

      {combos && composition === "kit" && (
        <Card title="Combo na nota fiscal" description="Como este kit sai na NF-e e na NFC-e.">
          <p className="mb-3 text-sm">Agora: <strong>{KIT_FISCAL_LABEL[mode ?? "components"]}</strong>{!mode && " (padrão)"}. Em componentes, cada um sai com o próprio NCM e o preço do kit é rateado entre eles; o estoque baixa cada componente.</p>
          {canEdit && canDo(s.user, "products.combo_fiscal") ? (
            <div className="flex flex-wrap gap-2">
              <ActionButton action={kitFiscalModeAction.bind(null, id, "components")} variant={(mode ?? "components") === "components" ? "primary" : "secondary"} size="sm" label="Componentes (padrão)" />
              <ActionButton action={kitFiscalModeAction.bind(null, id, "own")} variant={mode === "own" ? "primary" : "secondary"} size="sm" label="O kit com NCM próprio" />
            </div>
          ) : (
            <Notice tone="info">Sem permissão para alterar (Combo na nota fiscal).</Notice>
          )}
        </Card>
      )}

      {sheet && (
        <Card title="Ficha técnica" description="Rendimento, tempo, modo de preparo e perda de cada componente. A perda entra na baixa dos insumos na montagem.">
          {canEdit && canDo(s.user, "products.tech_sheet") ? (
            <TechSheetForm
              action={techSheetAction.bind(null, id)}
              sheet={{ yieldQty: p.techSheet?.yieldQty ? formatQty(p.techSheet.yieldQty) : "", prepMinutes: p.techSheet?.prepMinutes != null ? String(p.techSheet.prepMinutes) : "", instructions: p.techSheet?.instructions ?? "" }}
              rows={rows.filter((r) => !r.override).map((r) => ({ id: r.id, label: `${skuLabel(r.componentSkuId)}${r.parentSkuId ? ` (só ${parentSku.get(r.parentSkuId)?.sku ?? "variação"})` : ""}`, lossPct: r.lossBps ? formatBps(r.lossBps).replace("%", "").trim() : "" }))}
            />
          ) : (
            <Notice tone="info">Sem permissão para alterar a ficha técnica.</Notice>
          )}
        </Card>
      )}

      {variable && skus.length > 1 && (
        <Card title="Composição por variação" description="Troque a quantidade de um componente geral numa variação, ou tire-o dela.">
          {overrides.length ? (
            <ul className="mb-3 divide-y divide-line text-sm">
              {overrides.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>{parentSku.get(r.parentSkuId)?.sku ?? "—"}: {skuLabel(r.componentSkuId)} — {r.excluded ? <Badge tone="warn">sem este componente</Badge> : `${formatQty(r.qty)} por unidade`}</span>
                  {canEdit && canDo(s.user, "products.variable_composition") && <ActionButton action={removeVariantOverrideAction.bind(null, id, r.id)} variant="ghost" size="sm" confirm="Remover o ajuste? Volta a valer o componente geral." label="Remover" />}
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="Nenhum ajuste por variação" description="Todas as variações usam os componentes gerais." />
          )}
          {canEdit && canDo(s.user, "products.variable_composition") && general.length > 0 && (
            <VariantOverrideForm action={variantOverrideAction.bind(null, id)} variants={skus.map((x) => ({ value: x.id, label: x.sku }))} components={general.map((r) => ({ value: r.componentSkuId, label: `${skuLabel(r.componentSkuId)} (geral ${formatQty(r.qty)})` }))} />
          )}
        </Card>
      )}

      {(multi || simOn) && (
        <form className="flex flex-wrap items-end gap-2" method="get">
          <Field label="Variação"><Select name="sku" defaultValue={selSku?.id} options={skus.map((x) => ({ value: x.id, label: x.sku }))} /></Field>
          <Field label="Quantidade"><Input name="qty" inputMode="decimal" className="w-28" defaultValue={formatQty(qty)} /></Field>
          <Button type="submit" size="sm" variant="secondary">Calcular</Button>
        </form>
      )}

      {multi && canDo(s.user, "products.structure") && (
        <Card title="Estrutura (todos os níveis)" description="Compostos dentro de compostos abertos até a matéria-prima; custo pelo cadastro de cada insumo.">
          {structureError ? <Notice tone="bad">{structureError}</Notice> : structure && (
            <div className="space-y-4">
              <Tree node={structure} />
              <div>
                <p className="mb-1 text-sm font-medium">Necessidade de insumos para {formatQty(qty)}</p>
                <ul className="text-sm">
                  {leafNeeds(structure).map((n) => <li key={n.skuId} className="flex justify-between"><span>{n.sku} — {n.name}</span><span className="tabular-nums">{formatQty(n.qty, n.unitCode)} · {formatMoney(n.cost)}</span></li>)}
                </ul>
                <p className="mt-2 text-sm">Custo total: <strong>{formatMoney(structure.cost)}</strong></p>
              </div>
            </div>
          )}
        </Card>
      )}

      {simOn && (
        <Card title="Simulação de custos" description="Teste custos, quantidades e margem sem gravar nada.">
          <form method="get" className="space-y-3">
            <input type="hidden" name="sku" value={selSku!.id} />
            <input type="hidden" name="qty" value={formatQty(qty)} />
            <div className="grid gap-2 sm:grid-cols-2">
              {rows.filter((r) => !r.override && (!r.parentSkuId || r.parentSkuId === selSku!.id)).map((r) => (
                <div key={r.id} className="rounded border border-line p-2 text-sm">
                  <p className="font-medium">{skuLabel(r.componentSkuId)}</p>
                  <div className="mt-1 flex gap-2">
                    <Input name={`c_${r.componentSkuId}`} inputMode="decimal" placeholder={`Custo (${formatMoney(compSku.get(r.componentSkuId)?.costTotal ?? 0)})`} defaultValue={sp[`c_${r.componentSkuId}`] ?? ""} aria-label="Custo hipotético" />
                    <Input name={`q_${r.id}`} inputMode="decimal" placeholder={`Qtd (${formatQty(r.qty)})`} defaultValue={sp[`q_${r.id}`] ?? ""} aria-label="Quantidade hipotética" />
                  </div>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Margem desejada (%)"><Input name="margem" inputMode="decimal" className="w-28" defaultValue={sp.margem ?? ""} /></Field>
              <Button type="submit" size="sm">Simular</Button>
            </div>
          </form>
          {simError && <Notice tone="bad">{simError}</Notice>}
          {simulation && (
            <div className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
              <p>Custo atual por unidade: <strong>{formatMoney(simulation.unitCostBase)}</strong></p>
              <p>Custo simulado por unidade: <strong>{formatMoney(simulation.unitCost)}</strong></p>
              <p>Preço de venda atual: <strong>{formatMoney(simulation.price)}</strong>{simulation.marginBps != null && <> (margem {formatBps(simulation.marginBps)})</>}</p>
              {simulation.suggestedPrice != null && <p>Preço sugerido pela margem: <strong>{formatMoney(simulation.suggestedPrice)}</strong></p>}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
