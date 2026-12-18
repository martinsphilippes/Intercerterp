import { detId, isConflict, listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { allocate, formatMoney, formatQty, roundDiv, QTY } from "@/lib/money";
import { BusinessError, assert } from "@/lib/core/errors";
import { requireAction, requirePerm, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { isFeatureOn } from "@/lib/core/settings";
import { componentRows, componentsForSkus, compositionOf, scaleQty, MAX_COMPONENTS, type ComponentInfo } from "./product-components";
import { resolvePrices } from "./pricing";

/**
 * Etapa 7, grupo 5 — composição (aditivo; cada parte atrás de recurso desligado e permissão própria):
 *  - 09.09 Combos (`combos`): com o recurso ligado, por padrão o combo sai na NF-e/NFC-e em componentes (NCM de cada
 *    um, preço rateado pelo preço de tabela dos componentes; sem preço, pelo custo; sem custo, pela quantidade) e o
 *    estoque baixa cada componente. O kit sai como um item com NCM próprio só se a empresa cadastrar assim ("own").
 *    Recurso desligado: o kit sai como hoje (um item).
 *  - 15.03 Ficha técnica (`fichaTecnica`): rendimento, tempo e modo de preparo, perda por componente. A perda só
 *    entra na baixa de insumos da montagem com o recurso ligado (começa desligado).
 *  - 15.04 Composição multinível (`composicaoMultinivel`): estrutura explodida até a matéria-prima, necessidade de
 *    insumos e custo somado por nível. Composição circular é recusada em qualquer nível.
 *  - 15.16 Simulação de custos (`simulacaoCustos`): custo com valores hipotéticos e preço sugerido pela margem; não grava.
 *  - 15.19 Composição variável (`composicaoVariavel`): por variação, trocar a quantidade de um componente geral ou
 *    tirá-lo daquela variação.
 */

export const COMBO_FEATURE = "combos";
export const TECH_SHEET_FEATURE = "fichaTecnica";
export type KitFiscalMode = "components" | "own";
export const KIT_FISCAL_LABEL: Record<KitFiscalMode, string> = { components: "Componentes (NCM de cada um, preço rateado)", own: "O kit como um item (NCM próprio)" };
export const MAX_DEPTH = 6;
export const MAX_LOSS_BPS = 5000;

async function assertProduct(ctx: Ctx, productId: string) {
  const p = await ctx.store.getOrThrow("products", productId);
  assert(p.companyId === ctx.companyId, "Produto de outra empresa.");
  return p;
}

// ───────────────────────────── 09.09 Combos — modo na nota fiscal

/** Modo gravado no kit (null = padrão: componentes com o recurso ligado). */
export function kitFiscalModeOf(p: Doc | null | undefined): KitFiscalMode | null {
  return p?.kitFiscalMode === "components" || p?.kitFiscalMode === "own" ? p.kitFiscalMode : null;
}

export async function setKitFiscalMode(ctx: Ctx, productId: string, mode: KitFiscalMode) {
  requirePerm(ctx, "products", "edit");
  requireAction(ctx, "products.combo_fiscal");
  const p = await assertProduct(ctx, productId);
  assert(compositionOf(p) === "kit", "Só kits (combos) têm modo na nota fiscal.");
  assert(mode === "components" || mode === "own", "Modo inválido.");
  if (mode === "own") assert(String(p.ncm ?? "").replace(/\D/g, "").length === 8, "Para o kit sair com NCM próprio, cadastre o NCM do kit (8 dígitos) no produto.");
  const before = kitFiscalModeOf(p);
  if (before === mode) return p;
  const after = await ctx.store.update("products", productId, { kitFiscalMode: mode });
  await audit(ctx, { module: "products", action: "product.kit_fiscal_mode", entityType: "product", entityId: productId, summary: `Combo ${p.name} na nota fiscal: ${KIT_FISCAL_LABEL[before ?? "components"]} → ${KIT_FISCAL_LABEL[mode]}`, before: { kitFiscalMode: before }, after: { kitFiscalMode: mode } });
  return after;
}

export interface FiscalLine {
  skuId: string;
  qty: number;
  unitPrice: number;
  discount: number;
  description?: string;
  cfopOverride?: string;
  xPed?: string | null;
  nItemPed?: number | null;
  rastro?: unknown[] | null;
  kitOf?: string | null;
}

/**
 * Pesos do rateio do preço do combo entre os componentes: preço de tabela × quantidade; sem preço em algum,
 * custo × quantidade; sem custo, a quantidade.
 */
export function comboWeights(comps: Array<{ qty: number; price: number; cost: number }>) {
  if (comps.every((c) => c.price > 0)) return comps.map((c) => c.price * c.qty);
  if (comps.every((c) => c.cost > 0)) return comps.map((c) => c.cost * c.qty);
  return comps.map((c) => c.qty);
}

/**
 * Divide uma linha de combo em linhas de componente com o mesmo total: bruto e desconto rateados (maior resto); o preço
 * unitário de cada componente é arredondado para cima e a sobra entra no desconto da própria linha (total exato).
 */
export function splitComboLine(line: FiscalLine, comps: Array<{ skuId: string; qty: number; price: number; cost: number; name: string }>, kitName: string): FiscalLine[] {
  const gross = roundDiv(line.unitPrice * line.qty, QTY);
  const qtys = comps.map((c) => scaleQty(line.qty, c.qty));
  const w = comboWeights(comps.map((c, i) => ({ qty: qtys[i], price: c.price, cost: c.cost })));
  const grossShares = allocate(gross, w);
  const discShares = allocate(line.discount ?? 0, w);
  const out: FiscalLine[] = [];
  comps.forEach((c, i) => {
    const q = qtys[i];
    if (q <= 0) return;
    const unit = Math.ceil((grossShares[i] * QTY) / q);
    const lineGross = roundDiv(unit * q, QTY);
    out.push({
      skuId: c.skuId,
      qty: q,
      unitPrice: unit,
      discount: discShares[i] + (lineGross - grossShares[i]),
      description: `${c.name} (${kitName})`.slice(0, 120),
      // a natureza (CFOP) escolhida vale para os componentes; grupo tributário e CST vêm do cadastro de cada um
      ...(line.cfopOverride ? { cfopOverride: line.cfopOverride } : {}),
      kitOf: line.skuId,
    });
  });
  return out;
}

/**
 * Linhas fiscais com os combos em componentes (09.09). Só age com o recurso `combos` ligado; kit marcado "NCM próprio"
 * e qualquer outra linha seguem iguais. Linha de pedido de venda (xPed) ou com lote não é dividida.
 */
export async function expandComboLines<T extends FiscalLine>(ctx: Pick<Ctx, "store" | "companyId">, lines: T[], branchId: string | null): Promise<T[]> {
  if (!lines.length) return lines;
  if (!(await isFeatureOn(ctx.store, ctx.companyId, branchId, COMBO_FEATURE, false))) return lines;
  const skuIds = [...new Set(lines.map((l) => l.skuId))];
  const skus = await listAll(ctx.store, "skus", { filters: [["eq", "id", skuIds]] });
  const products = new Map((await listAll(ctx.store, "products", { filters: [["eq", "id", [...new Set(skus.map((s) => s.productId))]]] })).map((p) => [p.id, p]));
  const combos = skus.filter((s) => { const p = products.get(s.productId); return compositionOf(p) === "kit" && kitFiscalModeOf(p) !== "own" && s.companyId === ctx.companyId; });
  if (!combos.length) return lines;
  const comps = await componentsForSkus(ctx.store, combos.map((s) => ({ id: s.id, productId: s.productId })));
  const allComp = [...new Set([...comps.values()].flat().map((c) => c.skuId))];
  const prices = new Map((await resolvePrices(ctx.store, { companyId: ctx.companyId, branchId, items: allComp.map((skuId) => ({ skuId, qty: QTY })) })).map((p) => [p.skuId, p.price]));
  const out: T[] = [];
  for (const l of lines) {
    const list = comps.get(l.skuId);
    const sku = combos.find((s) => s.id === l.skuId);
    if (!sku || !list?.length || l.xPed || l.rastro?.length || l.kitOf) {
      out.push(l);
      continue;
    }
    const name = sku.name ?? products.get(sku.productId)?.name ?? sku.sku;
    out.push(...(splitComboLine(l, list.map((c) => ({ skuId: c.skuId, qty: c.qty, price: prices.get(c.skuId) ?? 0, cost: c.costTotal ?? 0, name: c.name })), name) as T[]));
  }
  return out;
}

// ───────────────────────────── 15.03 Ficha técnica

export interface TechSheetInput {
  yieldQty?: number | null;
  prepMinutes?: number | null;
  instructions?: string | null;
  /** perda por linha de componente (pontos-base: 500 = 5%) */
  losses?: Record<string, number>;
}

export async function saveTechSheet(ctx: Ctx, productId: string, input: TechSheetInput) {
  requirePerm(ctx, "products", "edit");
  requireAction(ctx, "products.tech_sheet");
  const p = await assertProduct(ctx, productId);
  assert(compositionOf(p), "A ficha técnica é de produtos com composição (kit ou composto).");
  const yieldQty = input.yieldQty == null ? null : Number(input.yieldQty);
  assert(yieldQty == null || (Number.isInteger(yieldQty) && yieldQty > 0), "Rendimento inválido.");
  const prep = input.prepMinutes == null ? null : Number(input.prepMinutes);
  assert(prep == null || (Number.isInteger(prep) && prep >= 0 && prep <= 10080), "Tempo de preparo inválido (0 a 10080 minutos).");
  const sheet = { yieldQty, prepMinutes: prep, instructions: (input.instructions ?? "").trim().slice(0, 4000) || null };
  const rows = await componentRows(ctx.store, productId);
  const changes: string[] = [];
  for (const [rowId, bps] of Object.entries(input.losses ?? {})) {
    const r = rows.find((x) => x.id === rowId);
    assert(r, "Linha de componente não encontrada.");
    assert(Number.isInteger(bps) && bps >= 0 && bps <= MAX_LOSS_BPS, `Perda inválida (0% a ${MAX_LOSS_BPS / 100}%).`);
    if ((r!.lossBps ?? 0) !== bps) {
      await ctx.store.update("product_components", r!.id, { lossBps: bps });
      changes.push(`perda ${r!.componentSkuId}: ${(r!.lossBps ?? 0) / 100}% → ${bps / 100}%`);
    }
  }
  const before = p.techSheet ?? null;
  await ctx.store.update("products", productId, { techSheet: sheet });
  await audit(ctx, { module: "products", action: "product.tech_sheet", entityType: "product", entityId: productId, summary: `Ficha técnica de ${p.name} salva${changes.length ? ` (${changes.length} perda(s) alterada(s))` : ""}`, before: { techSheet: before }, after: { techSheet: sheet, losses: changes } });
  return ctx.store.getOrThrow("products", productId);
}

/** Quantidade a baixar com a perda (milésimos, arredondada para cima: nunca falta insumo). */
export function withLoss(qty: number, lossBps: number) {
  return lossBps > 0 ? Math.ceil((qty * (10000 + lossBps)) / 10000) : qty;
}

export async function techSheetOn(ctx: Pick<Ctx, "store" | "companyId" | "branchId">) {
  return isFeatureOn(ctx.store, ctx.companyId, ctx.branchId, TECH_SHEET_FEATURE, false);
}

// ───────────────────────────── 15.19 Composição variável (por variação)

/** Troca a quantidade de um componente geral numa variação, ou o tira dela (`excluded`). */
export async function saveVariantOverride(ctx: Ctx, input: { productId: string; parentSkuId: string; componentSkuId: string; qty?: number | null; excluded?: boolean }) {
  requirePerm(ctx, "products", "edit");
  requireAction(ctx, "products.variable_composition");
  const p = await assertProduct(ctx, input.productId);
  assert(compositionOf(p), "Defina a composição do produto antes.");
  const ps = await ctx.store.getOrThrow("skus", input.parentSkuId);
  assert(ps.productId === p.id, "A variação informada não pertence a este produto.");
  const rows = await componentRows(ctx.store, p.id);
  const general = rows.find((r) => !r.parentSkuId && r.componentSkuId === input.componentSkuId && !r.override);
  assert(general, "Escolha um componente que vale para todas as variações.");
  const excluded = Boolean(input.excluded);
  const qty = excluded ? 0 : Number(input.qty);
  if (!excluded) assert(Number.isInteger(qty) && qty > 0, "Informe a quantidade nesta variação (maior que zero).");
  const id = detId("pcomp", p.id, ps.id, input.componentSkuId);
  const cur = rows.find((r) => r.id === id);
  assert(!cur || cur.override, "Este componente já está cadastrado só para esta variação; altere a linha existente.");
  if (!cur) assert(rows.length < MAX_COMPONENTS, `Máximo de ${MAX_COMPONENTS} linhas por produto.`);
  const data = { qty, excluded, override: true };
  let doc: Doc;
  if (cur) doc = await ctx.store.update("product_components", id, data);
  else {
    try {
      doc = await ctx.store.create("product_components", { companyId: ctx.companyId, createdBy: ctx.user.id, productId: p.id, parentSkuId: ps.id, componentSkuId: general!.componentSkuId, componentProductId: general!.componentProductId, seq: general!.seq ?? 0, notes: null, ...data }, id);
    } catch (e) {
      if (!isConflict(e)) throw e;
      doc = await ctx.store.update("product_components", id, data);
    }
  }
  await audit(ctx, { module: "products", action: "product.variant_override", entityType: "product", entityId: p.id, summary: `${p.name} — variação ${ps.sku}: ${excluded ? "sem o componente" : `componente com ${formatQty(qty)} por unidade`} (geral ${formatQty(general!.qty)})`, before: cur ? { qty: cur.qty, excluded: Boolean(cur.excluded) } : null, after: { qty, excluded }, related: [`sku:${ps.id}`, `sku:${input.componentSkuId}`] });
  return doc;
}

export async function removeVariantOverride(ctx: Ctx, id: string) {
  requirePerm(ctx, "products", "edit");
  requireAction(ctx, "products.variable_composition");
  const row = await ctx.store.getOrThrow("product_components", id);
  assert(row.companyId === ctx.companyId && row.override, "Ajuste de variação não encontrado.");
  await ctx.store.delete("product_components", id);
  await audit(ctx, { module: "products", action: "product.variant_override_remove", entityType: "product", entityId: row.productId, summary: "Ajuste de componente por variação removido (volta a valer o geral)", before: { parentSkuId: row.parentSkuId, componentSkuId: row.componentSkuId, qty: row.qty, excluded: Boolean(row.excluded) } });
}

// ───────────────────────────── 15.04 Multinível — estrutura explodida e ciclo

export interface StructureNode {
  skuId: string;
  sku: string;
  name: string;
  unitCode: string;
  level: number;
  /** quantidade para a quantidade pedida do topo (milésimos, com perda quando aplicada) */
  qty: number;
  lossBps: number;
  composite: boolean;
  unitCost: number;
  /** custo (centavos): folha = qty × custo; composto = soma dos filhos */
  cost: number;
  children: StructureNode[];
}

/** Custo unitário de referência: custo médio do depósito informado; sem ele, o custo do cadastro. */
type CostOf = (skuId: string, fallback: number) => number;

/**
 * Explode a composição até a matéria-prima. Compostos dentro de compostos abrem em níveis (até MAX_DEPTH); kit não
 * entra como componente. Composição circular → erro. `applyLoss` soma a perda da ficha técnica.
 */
export async function explodeStructure(store: Store, skuId: string, qty: number, opts: { applyLoss: boolean; costOf: CostOf; overrides?: { cost?: Record<string, number>; qty?: Record<string, number>; loss?: Record<string, number> } }): Promise<StructureNode> {
  const walk = async (id: string, q: number, level: number, path: string[], lossBps: number): Promise<StructureNode> => {
    if (path.includes(id)) throw new BusinessError("Composição circular: um produto aparece dentro dele mesmo em algum nível.", "circular");
    assert(level <= MAX_DEPTH, `Estrutura com mais de ${MAX_DEPTH} níveis.`);
    const sku = await store.getOrThrow("skus", id);
    const p = await store.getOrThrow("products", sku.productId);
    const comp = compositionOf(p);
    const node: StructureNode = { skuId: id, sku: sku.sku, name: sku.name ?? p.name, unitCode: sku.unitCode ?? p.unitCode ?? "UN", level, qty: q, lossBps, composite: Boolean(comp) && level === 0 ? true : comp === "composite", unitCost: 0, cost: 0, children: [] };
    if ((level === 0 && comp) || comp === "composite") {
      const list: ComponentInfo[] = (await componentsForSkus(store, [{ id, productId: p.id }])).get(id) ?? [];
      for (const c of list) {
        const per = opts.overrides?.qty?.[c.rowId] ?? c.qty;
        const loss = opts.overrides?.loss?.[c.rowId] ?? (opts.applyLoss ? c.lossBps ?? 0 : 0);
        const childQty = opts.applyLoss || opts.overrides?.loss?.[c.rowId] != null ? withLoss(scaleQty(q, per), loss) : scaleQty(q, per);
        node.children.push(await walk(c.skuId, childQty, level + 1, [...path, id], loss));
      }
    }
    if (node.children.length) {
      node.cost = node.children.reduce((a, c) => a + c.cost, 0);
      node.unitCost = q ? roundDiv(node.cost * QTY, q) : 0;
    } else {
      node.unitCost = opts.overrides?.cost?.[id] ?? opts.costOf(id, sku.costTotal ?? 0);
      node.cost = roundDiv(q * node.unitCost, QTY);
    }
    return node;
  };
  return walk(skuId, qty, 0, [], 0);
}

/** Insumos finais (folhas) somados por SKU. */
export function leafNeeds(root: StructureNode) {
  const m = new Map<string, { skuId: string; sku: string; name: string; unitCode: string; qty: number; cost: number }>();
  const visit = (n: StructureNode) => {
    if (!n.children.length && n.level > 0) {
      const cur = m.get(n.skuId) ?? { skuId: n.skuId, sku: n.sku, name: n.name, unitCode: n.unitCode, qty: 0, cost: 0 };
      cur.qty += n.qty;
      cur.cost += n.cost;
      m.set(n.skuId, cur);
    }
    n.children.forEach(visit);
  };
  visit(root);
  return [...m.values()].sort((a, b) => b.cost - a.cost);
}

/** Recusa composição circular em qualquer nível: o componente (ou algo dentro dele) não pode usar o produto pai. */
export async function assertNoCycle(store: Store, parentProductId: string, componentProductId: string) {
  const parentSkus = new Set((await listAll(store, "skus", { filters: [["eq", "productId", parentProductId]] })).map((s) => s.id));
  const seen = new Set<string>();
  const stack = [componentProductId];
  let depth = 0;
  while (stack.length && depth < 200) {
    depth++;
    const pid = stack.pop()!;
    if (pid === parentProductId) throw new BusinessError("Composição circular: o componente (ou algo dentro dele) já usa este produto.", "circular");
    if (seen.has(pid)) continue;
    seen.add(pid);
    for (const r of await componentRows(store, pid)) {
      if (parentSkus.has(r.componentSkuId)) throw new BusinessError("Composição circular: o componente (ou algo dentro dele) já usa este produto.", "circular");
      if (r.componentProductId) stack.push(r.componentProductId);
    }
  }
}

// ───────────────────────────── 15.16 Simulação de custos (não grava)

export interface SimulationInput {
  skuId: string;
  qty?: number;
  /** custo unitário hipotético por SKU de insumo (centavos) */
  cost?: Record<string, number>;
  /** quantidade hipotética por linha de componente (milésimos por unidade) */
  qtyPerUnit?: Record<string, number>;
  /** perda hipotética por linha (pontos-base) */
  loss?: Record<string, number>;
  /** margem desejada sobre o preço (pontos-base: 3000 = 30%) */
  targetMarginBps?: number | null;
  warehouseId?: string | null;
}

export async function simulateCost(ctx: Ctx, input: SimulationInput) {
  requireAction(ctx, "products.cost_simulation");
  const sku = await ctx.store.getOrThrow("skus", input.skuId);
  assert(sku.companyId === ctx.companyId, "SKU de outra empresa.");
  const qty = input.qty && input.qty > 0 ? input.qty : QTY;
  const avg = new Map<string, number>();
  if (input.warehouseId) {
    const wh = await ctx.store.get("warehouses", input.warehouseId);
    assert(wh && wh.companyId === ctx.companyId, "Depósito inválido.");
    for (const b of await listAll(ctx.store, "stock_balances", { filters: [["eq", "warehouseId", input.warehouseId]] })) if (b.avgCost) avg.set(b.skuId, b.avgCost);
  }
  const applyLoss = await techSheetOn(ctx);
  const base = await explodeStructure(ctx.store, sku.id, qty, { applyLoss, costOf: (id, fb) => avg.get(id) ?? fb });
  const sim = await explodeStructure(ctx.store, sku.id, qty, { applyLoss, costOf: (id, fb) => avg.get(id) ?? fb, overrides: { cost: input.cost, qty: input.qtyPerUnit, loss: input.loss } });
  const [price] = await resolvePrices(ctx.store, { companyId: ctx.companyId, branchId: ctx.branchId, items: [{ skuId: sku.id, qty: QTY }] });
  const unitCost = roundDiv(sim.cost * QTY, qty);
  const margin = (p: number) => (p > 0 ? Math.round(((p - unitCost) * 10000) / p) : null);
  const t = input.targetMarginBps;
  assert(t == null || (Number.isInteger(t) && t >= 0 && t < 10000), "Margem desejada inválida (0% a 99,99%).");
  const suggested = t == null ? null : Math.ceil((unitCost * 10000) / (10000 - t));
  return { base, sim, unitCostBase: roundDiv(base.cost * QTY, qty), unitCost, price: price?.price ?? 0, marginBps: margin(price?.price ?? 0), suggestedPrice: suggested, summary: `${formatMoney(unitCost)} por unidade` };
}
