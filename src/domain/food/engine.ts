import { roundDiv } from "@/lib/money";
import { currentShift, isOpen, type Shift, type SpecialDay } from "./schedule";

/**
 * Food — cardápio e CÁLCULO DE PREÇO (puro, sem banco). É o único cálculo do Food: a prévia da Fase 1 e o pedido da
 * Fase 2 chamam `quoteItem` no servidor. O navegador manda só escolhas (item, tamanho, opções e quantidades); preço que
 * venha do navegador é ignorado.
 *
 * Regras (docs/regras-assumidas.md §85):
 *  - preço do item = preço no tamanho + sabores + adicionais (opção × quantidade), tudo no MESMO tamanho;
 *  - meio a meio: "highest" cobra o sabor mais caro; "average" cobra a média dos sabores (arredondada ao centavo);
 *  - cada unidade conta no mínimo e no máximo do grupo (2x bacon = 2 escolhas) e respeita o limite da própria opção;
 *  - pausar uma opção não pausa o item; se um grupo obrigatório fica sem opções suficientes, o item sai do cardápio.
 */

export type HalfRule = "highest" | "average";
export type GroupKind = "choice" | "flavor";
export const HALF_RULE_LABEL: Record<HalfRule, string> = {
  highest: "Meio a meio: vale o preço do sabor mais caro.",
  average: "Meio a meio: vale a média dos preços dos sabores.",
};
export const MAX_FLAVORS = 4;
export const MAX_ITEM_QTY = 99;

export interface EngineSize { sizeId: string; name: string; maxFlavors: number; base: number }
export interface EngineOption { id: string; name: string; description: string | null; maxQty: number; paused: boolean; pausedUntil: string | null; /** preço por tamanho ("" = item sem tamanho) */ price: Record<string, number> }
export interface EngineGroup { id: string; name: string; description: string | null; kind: GroupKind; min: number; max: number; options: EngineOption[] }
export interface EngineItem {
  id: string;
  name: string;
  description: string | null;
  imageFileId: string | null;
  categoryId: string;
  /** vazio = item sem tamanhos (usa `base`) */
  sizes: EngineSize[];
  hasSizes: boolean;
  base: number;
  groups: EngineGroup[];
  active: boolean;
  /** produto do ERP desativado ou excluído */
  productOk: boolean;
  soldHere: boolean;
  paused: boolean;
  pausedUntil: string | null;
  week: Shift[] | null;
}
export interface EngineCategory { id: string; name: string; description: string | null; active: boolean; week: Shift[] | null }
export interface EngineMenu {
  name: string;
  halfRule: HalfRule;
  tz: string;
  /** null = a filial ainda não tem horário */
  storeWeek: Shift[] | null;
  specials: SpecialDay[];
  categories: EngineCategory[];
  items: EngineItem[];
}

export type Reason = "inactive" | "product_off" | "not_sold" | "paused" | "category_off" | "off_hours" | "no_options" | "no_price";
export const REASON_LABEL: Record<Reason, string> = {
  inactive: "Item desligado no cardápio", product_off: "Produto desativado no ERP", not_sold: "Esta filial não vende", paused: "Pausado",
  category_off: "Categoria desligada", off_hours: "Fora do horário do item", no_options: "Escolha obrigatória sem opções disponíveis", no_price: "Sem preço",
};
/** O cliente ainda vê o item (apagado, com o aviso) só nestes casos; nos outros ele some do cardápio. */
export const VISIBLE_REASONS: Reason[] = ["paused", "off_hours"];

export const SIZE_NONE = "";
const optionPrice = (o: EngineOption, sizeId: string) => o.price[sizeId] ?? o.price[SIZE_NONE] ?? 0;
/**
 * Sabor esquecido sem preço num tamanho que também não tem preço base não é oferecido naquele tamanho: senão a pizza
 * sairia de graça (um sabor só) ou pela metade (média com um sabor a zero).
 */
const pricedAt = (g: EngineGroup, o: EngineOption, size: EngineSize) => g.kind !== "flavor" || size.base > 0 || optionPrice(o, size.sizeId) > 0;
const sizesOf = (item: EngineItem): EngineSize[] => (item.hasSizes ? item.sizes : [{ sizeId: SIZE_NONE, name: "", maxFlavors: 0, base: item.base }]);

/** Mínimo e máximo do grupo no tamanho escolhido (no grupo de sabores, o máximo vem do tamanho). */
export function groupLimits(g: EngineGroup, size: EngineSize): { min: number; max: number } {
  if (g.kind !== "flavor") return { min: g.min, max: g.max };
  return { min: 1, max: Math.max(1, Math.min(MAX_FLAVORS, size.maxFlavors || g.max || 1)) };
}

/** Menor custo para cumprir o mínimo do grupo (null = não dá para cumprir com o que está disponível). */
function cheapest(g: EngineGroup, size: EngineSize): number | null {
  const { min } = groupLimits(g, size);
  if (min <= 0) return 0;
  const opts = g.options.filter((o) => !o.paused && pricedAt(g, o, size)).map((o) => ({ p: optionPrice(o, size.sizeId), q: g.kind === "flavor" ? 1 : o.maxQty })).sort((a, b) => a.p - b.p);
  let left = min;
  let cost = 0;
  for (const o of opts) {
    const take = Math.min(left, o.q);
    cost += take * o.p;
    left -= take;
    if (!left) return cost;
  }
  return null;
}

/** Menor preço possível do item no tamanho (null = falta opção obrigatória). */
export function fromPrice(item: EngineItem, size: EngineSize): number | null {
  let total = size.base;
  for (const g of item.groups) {
    const c = cheapest(g, size);
    if (c === null) return null;
    total += c;
  }
  return total;
}

/** Por que o item não pode ser pedido agora (null = pode). Não olha se a loja está aberta. */
export function itemReason(menu: EngineMenu, item: EngineItem, now: Date): Reason | null {
  const cat = menu.categories.find((c) => c.id === item.categoryId);
  if (!item.active) return "inactive";
  if (!item.productOk) return "product_off";
  if (!cat?.active) return "category_off";
  if (!item.soldHere) return "not_sold";
  if (item.hasSizes && !item.sizes.length) return "no_price";
  const prices = sizesOf(item).map((s) => fromPrice(item, s));
  if (prices.every((p) => p === null)) return "no_options";
  if (!prices.some((p) => p !== null && p > 0)) return "no_price";
  if (item.paused) return "paused";
  for (const week of [cat.week, item.week]) if (week && !isOpen(now, menu.tz, week)) return "off_hours";
  return null;
}

export type StoreState = "open" | "closed" | "no_hours";
export function storeState(menu: EngineMenu, now: Date): StoreState {
  if (!menu.storeWeek) return "no_hours";
  return currentShift(now, menu.tz, menu.storeWeek, menu.specials) ? "open" : "closed";
}

// ───────────────────────────── Cálculo (servidor)

export interface Choice { groupId: string; optionId: string; qty: number }
export interface QuoteInput { itemId: string; sizeId?: string | null; choices: Choice[]; qty?: number }
export interface QuoteLine { kind: "base" | "flavor" | "option"; label: string; qty: number; unitPrice: number; total: number; optionId?: string; groupId?: string }
export type Quote =
  | { ok: true; itemId: string; name: string; sizeId: string | null; sizeName: string | null; qty: number; unitPrice: number; total: number; lines: QuoteLine[]; halfRule: { rule: HalfRule; label: string } | null; reason: Reason | null; store: StoreState }
  | { ok: false; code: string; error: string; groupId?: string };

const no = (code: string, error: string, groupId?: string): Quote => ({ ok: false, code, error, groupId });
const isQty = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0;
const times = (n: number) => (n === 1 ? "1 opção" : `${n} opções`);

/**
 * Preço do item com as escolhas do cliente. Escolha inválida devolve erro claro. Item pausado, fora do horário ou loja
 * fechada não impede a CONTA (a prévia precisa dela), mas vem em `reason` e `store`: o pedido da Fase 2 recusa por eles.
 */
export function quoteItem(menu: EngineMenu, input: QuoteInput, now: Date): Quote {
  const item = menu.items.find((i) => i.id === input.itemId);
  if (!item) return no("item_not_found", "Item não encontrado no cardápio.");
  const reason = itemReason(menu, item, now);
  if (reason && !VISIBLE_REASONS.includes(reason)) return no(reason, `${item.name}: ${REASON_LABEL[reason].toLowerCase()}.`);
  const qty = input.qty ?? 1;
  if (!isQty(qty) || qty > MAX_ITEM_QTY) return no("qty", `Quantidade de 1 a ${MAX_ITEM_QTY}.`);
  const size = item.hasSizes ? item.sizes.find((s) => s.sizeId === input.sizeId) : sizesOf(item)[0];
  if (!size) return no("size", "Escolha o tamanho.");
  if (!item.hasSizes && input.sizeId) return no("size", `${item.name} não tem tamanhos.`);
  // a mesma regra do cardápio: tamanho sem preço não é vendido (senão sairia só pelo preço dos adicionais)
  const from = fromPrice(item, size);
  if (from === null) return no("no_options", `${item.name}: falta opção obrigatória${size.name ? ` no tamanho ${size.name}` : ""}.`);
  if (from <= 0) return no("no_price", `${item.name} está sem preço${size.name ? ` no tamanho ${size.name}` : ""}.`);

  // a mesma opção repetida soma (duas linhas de 1 = uma linha de 2): não há como furar o limite dividindo
  const picked = new Map<string, number>();
  for (const c of input.choices ?? []) {
    if (!isQty(c.qty)) return no("qty", "Quantidade inválida na opção.", c.groupId);
    const g = item.groups.find((x) => x.id === c.groupId);
    if (!g || !g.options.some((o) => o.id === c.optionId)) return no("option_not_found", "Uma das opções não existe mais neste item. Atualize o cardápio.", c.groupId);
    const key = `${c.groupId}|${c.optionId}`;
    picked.set(key, (picked.get(key) ?? 0) + c.qty);
  }

  const lines: QuoteLine[] = [];
  if (size.base > 0) lines.push({ kind: "base", label: size.name ? `${item.name} (${size.name})` : item.name, qty: 1, unitPrice: size.base, total: size.base });
  let unit = size.base;
  let half: { rule: HalfRule; label: string } | null = null;
  for (const g of item.groups) {
    const mine = g.options.map((o) => ({ o, n: picked.get(`${g.id}|${o.id}`) ?? 0 })).filter((x) => x.n > 0);
    for (const { o, n } of mine) {
      if (o.paused) return no("option_paused", `${o.name} não está disponível agora.`, g.id);
      if (!pricedAt(g, o, size)) return no("option_no_price", `${o.name} não é vendido${size.name ? ` no tamanho ${size.name}` : ""}.`, g.id);
      const limit = g.kind === "flavor" ? 1 : o.maxQty;
      if (n > limit) return no("option_limit", g.kind === "flavor" ? `Sabor ${o.name}: escolha uma vez só.` : `${o.name}: no máximo ${limit}x.`, g.id);
    }
    const units = mine.reduce((a, x) => a + x.n, 0);
    const { min, max } = groupLimits(g, size);
    if (units < min) return no("group_min", `${g.name}: escolha pelo menos ${times(min)}.`, g.id);
    if (units > max) return no("group_max", g.kind === "flavor" ? `${g.name}: no máximo ${max === 1 ? "1 sabor" : `${max} sabores`} neste tamanho.` : `${g.name}: no máximo ${times(max)} (cada repetição conta).`, g.id);
    if (g.kind === "flavor") {
      const prices = mine.map((x) => optionPrice(x.o, size.sizeId));
      const charged = menu.halfRule === "average" ? roundDiv(prices.reduce((a, p) => a + p, 0), prices.length) : Math.max(...prices);
      if (mine.length > 1) half = { rule: menu.halfRule, label: HALF_RULE_LABEL[menu.halfRule] };
      lines.push({ kind: "flavor", label: mine.map((x) => (mine.length > 1 ? `1/${mine.length} ${x.o.name}` : x.o.name)).join(" + "), qty: 1, unitPrice: charged, total: charged, groupId: g.id });
      unit += charged;
      continue;
    }
    for (const { o, n } of mine) {
      const p = optionPrice(o, size.sizeId);
      lines.push({ kind: "option", label: o.name, qty: n, unitPrice: p, total: p * n, optionId: o.id, groupId: g.id });
      unit += p * n;
    }
  }
  if (unit <= 0) return no("no_price", `${item.name} está sem preço${size.name ? ` no tamanho ${size.name}` : ""}.`);
  return { ok: true, itemId: item.id, name: item.name, sizeId: size.sizeId || null, sizeName: size.name || null, qty, unitPrice: unit, total: unit * qty, lines, halfRule: half, reason, store: storeState(menu, now) };
}

// ───────────────────────────── O que o cliente vê

export interface ViewOption { id: string; name: string; description: string | null; maxQty: number; available: boolean; /** sem o tamanho na lista = não vendido nele */ price: Record<string, number> }
export interface ViewGroup { id: string; name: string; description: string | null; kind: GroupKind; min: number; max: number; options: ViewOption[] }
export interface ViewItem { id: string; name: string; description: string | null; imageFileId: string | null; available: boolean; note: string | null; from: number; hasRange: boolean; sizes: Array<{ id: string; name: string; from: number; maxFlavors: number }>; groups: ViewGroup[]; halfRule: string | null }
export interface MenuView { name: string; store: StoreState; categories: Array<{ id: string; name: string; description: string | null; items: ViewItem[] }>; hidden: Array<{ id: string; name: string; reason: Reason; label: string }> }

const hhmm = (iso: string, tz: string) => new Intl.DateTimeFormat("pt-BR", { timeZone: tz, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)).replace(",", "");

/** Cardápio como o cliente vê agora, e a lista (só para a loja) do que ficou de fora e por quê. */
export function menuView(menu: EngineMenu, now: Date): MenuView {
  const hidden: MenuView["hidden"] = [];
  const categories = menu.categories.map((c) => ({ id: c.id, name: c.name, description: c.description, items: [] as ViewItem[] }));
  for (const item of menu.items) {
    const reason = itemReason(menu, item, now);
    if (reason && !VISIBLE_REASONS.includes(reason)) {
      hidden.push({ id: item.id, name: item.name, reason, label: REASON_LABEL[reason] });
      continue;
    }
    const sizes = sizesOf(item).map((s) => ({ s, from: fromPrice(item, s) })).filter((x): x is { s: EngineSize; from: number } => x.from !== null && x.from > 0);
    const flavor = item.groups.find((g) => g.kind === "flavor");
    const canHalf = Boolean(flavor && sizes.some((x) => groupLimits(flavor, x.s).max > 1));
    categories.find((c) => c.id === item.categoryId)!.items.push({
      id: item.id, name: item.name, description: item.description, imageFileId: item.imageFileId, available: !reason,
      note: reason === "paused" ? (item.pausedUntil ? `Indisponível · volta ${hhmm(item.pausedUntil, menu.tz)}` : "Indisponível no momento") : reason === "off_hours" ? "Fora do horário" : null,
      from: Math.min(...sizes.map((x) => x.from)),
      // "a partir de" só quando o preço muda pelo que é preciso escolher (adicional opcional não conta)
      hasRange: sizes.length > 1 || item.groups.some((g) => g.kind === "flavor" || (g.min > 0 && g.options.some((o) => Object.values(o.price).some((p) => p > 0)))),
      sizes: item.hasSizes ? sizes.map((x) => ({ id: x.s.sizeId, name: x.s.name, from: x.from, maxFlavors: x.s.maxFlavors })) : [],
      groups: item.groups.map((g) => ({
        id: g.id, name: g.name, description: g.description, kind: g.kind, min: g.kind === "flavor" ? 1 : g.min, max: g.max,
        options: g.options.map((o) => ({ id: o.id, name: o.name, description: o.description, maxQty: g.kind === "flavor" ? 1 : o.maxQty, available: !o.paused, price: Object.fromEntries(sizesOf(item).filter((s) => pricedAt(g, o, s)).map((s) => [s.sizeId, optionPrice(o, s.sizeId)])) })),
      })),
      halfRule: canHalf ? HALF_RULE_LABEL[menu.halfRule] : null,
    });
  }
  return { name: menu.name, store: storeState(menu, now), categories: categories.filter((c) => c.items.length), hidden };
}
