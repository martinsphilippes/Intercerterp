import { randomUUID } from "node:crypto";
import { detId } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { audit } from "@/lib/core/audit";
import { requireAction, type Ctx } from "@/lib/core/ctx";
import { assert, BusinessError, PermissionError } from "@/lib/core/errors";
import { saveFile } from "@/lib/core/files";
import { listAll } from "@/lib/db";
import { formatMoney } from "@/lib/money";
import { STORE_IMAGE_MAX_BYTES, sniffImage } from "../ecommerce/images";
import { MAX_FLAVORS, SIZE_NONE, type GroupKind, type HalfRule } from "./engine";
import { menuDoc } from "./load";
import { cleanShifts, cleanWeek, describeWeek } from "./schedule";

/**
 * Food, fase 1 — montar o cardápio (operação "Montar cardápio", `food.menu`). Tudo fica em tabelas próprias: nada do
 * produto, do preço ou da loja virtual do ERP é alterado daqui. Nada é apagado: o que sai é desligado (`active: false`).
 */

export async function assertFoodCompany(ctx: Ctx) {
  const c = await ctx.store.get("companies", ctx.companyId);
  assert(c && (c.kind ?? "retail") === "retail", "O cardápio vale só para empresas de varejo.", "food_kind");
}

async function guard(ctx: Ctx) {
  requireAction(ctx, "food.menu");
  await assertFoodCompany(ctx);
}

const text = (v: unknown, max: number) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, max);
const int = (v: unknown, label: string, min: number, max: number) => {
  const n = Number(v);
  assert(Number.isInteger(n) && n >= min && n <= max, `${label}: use um número de ${min} a ${max}.`);
  return n;
};
const cents = (v: unknown, label: string): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  assert(Number.isInteger(n) && n >= 0 && n <= 100_000_00, `${label}: preço inválido.`);
  return n;
};

const log = (ctx: Ctx, action: string, entityType: string, entityId: string, summary: string, before?: unknown, after?: unknown, related: string[] = []) =>
  audit(ctx, { module: "products", action: `food.${action}`, entityType, entityId, summary, before, after, related });

async function own(ctx: Ctx, collection: string, id: string, what: string): Promise<Doc> {
  const d = await ctx.store.get(collection, String(id ?? ""));
  assert(d && d.companyId === ctx.companyId, `${what} não encontrado(a).`, "not_found");
  return d;
}

/** Grava pela chave única (cria ou altera): repetir a mesma ação não duplica. */
async function upsert(store: Store, collection: string, scopeKey: string, data: Record<string, any>, createdBy: string) {
  const id = detId(collection, scopeKey);
  return (await store.get(collection, id)) ? store.update(collection, id, data) : store.create(collection, { ...data, scopeKey, createdBy }, id);
}

const STALE = "Outra pessoa alterou isto enquanto você editava. Recarregue a página para não desfazer a mudança dela.";
/** Tela antiga não grava por cima: `version` é o `updatedAt` que a tela carregou (conferido dentro da transação). */
async function checkVersion(tx: Store, collection: string, id: string, version: string | null | undefined) {
  if (!version) return;
  const now = await tx.get(collection, id);
  if (now?.updatedAt !== version) throw new BusinessError(STALE, "conflict");
}

/** Repetir o mesmo envio (internet lenta, erro no meio) altera o que já foi criado, em vez de criar outro. */
async function byIdem(ctx: Ctx, collection: string, id: string | null | undefined, idemKey: string | null | undefined) {
  const newId = !id && idemKey ? detId(collection, `${ctx.companyId}|${idemKey}`) : undefined;
  return { newId, foundId: id || (newId && (await ctx.store.get(collection, newId)) ? newId : null) };
}

/** Preços antes → depois: resumo curto e a lista inteira no detalhe (em partes: a auditoria corta listas longas). */
async function logPrices(ctx: Ctx, entityType: string, entityId: string, what: string, changes: string[], related: string[] = []) {
  for (let i = 0; i < changes.length; i += 100) {
    const part = changes.slice(i, i + 100);
    const full = `${what}: ${part.join("; ")}`;
    await log(ctx, "price_change", entityType, entityId, full.length <= 480 ? full : `${what}: ${part.length} preços alterados (lista no detalhe)`, undefined, { changes: part }, related);
  }
}

/** Cardápio da empresa (criado na primeira vez, com a regra "sabor mais caro"). */
export async function ensureMenu(ctx: Ctx): Promise<Doc> {
  await guard(ctx);
  const found = await menuDoc(ctx.store, ctx.companyId);
  if (found) return found;
  const m = await upsert(ctx.store, "food_menus", ctx.companyId, { companyId: ctx.companyId, name: "Cardápio", halfRule: "highest", active: true }, ctx.user.id);
  await log(ctx, "menu_create", "food_menu", m.id, "Cardápio criado");
  return m;
}

export async function saveMenuSettings(ctx: Ctx, input: { name: string; halfRule: string }) {
  const m = await ensureMenu(ctx);
  const name = text(input.name, 120);
  assert(name, "Dê um nome ao cardápio.");
  assert(input.halfRule === "highest" || input.halfRule === "average", "Escolha a regra do meio a meio.");
  const out = await ctx.store.update("food_menus", m.id, { name, halfRule: input.halfRule as HalfRule });
  await log(ctx, "menu_update", "food_menu", m.id, `Cardápio: meio a meio pela regra "${input.halfRule === "average" ? "média dos sabores" : "sabor mais caro"}"`, { name: m.name, halfRule: m.halfRule }, { name, halfRule: input.halfRule });
  return out;
}

// ───────────────────────────── Categorias e tamanhos

async function saveNamed(ctx: Ctx, collection: "food_categories" | "food_sizes", type: string, what: string, input: { id?: string | null; name: string; description?: string | null; sortOrder?: number; active?: boolean }) {
  await ensureMenu(ctx);
  const name = text(input.name, collection === "food_sizes" ? 60 : 120);
  assert(name, `Dê um nome (${what}).`);
  const before = input.id ? await own(ctx, collection, input.id, what) : null;
  const same = (await listAll(ctx.store, collection, { filters: [["eq", "companyId", ctx.companyId]] })).find((x) => x.id !== before?.id && x.active !== false && String(x.name).toLowerCase() === name.toLowerCase());
  assert(!same, `Já existe ${what.toLowerCase()} com o nome "${name}".`);
  const data = { name, sortOrder: int(input.sortOrder ?? before?.sortOrder ?? 0, "Ordem", 0, 9999), active: input.active ?? true, ...(collection === "food_categories" ? { description: text(input.description, 500) || null } : {}) };
  const out = before ? await ctx.store.update(collection, before.id, data) : await ctx.store.create(collection, { companyId: ctx.companyId, createdBy: ctx.user.id, ...data });
  await log(ctx, before ? `${type}_update` : `${type}_create`, `food_${type}`, out.id, `${what} "${name}" ${before ? (data.active ? "alterado(a)" : "desligado(a)") : "criado(a)"}`, before && { name: before.name, sortOrder: before.sortOrder, active: before.active }, data);
  return out;
}
export const saveCategory = (ctx: Ctx, input: { id?: string | null; name: string; description?: string | null; sortOrder?: number; active?: boolean }) => saveNamed(ctx, "food_categories", "category", "Categoria", input);
export const saveSize = (ctx: Ctx, input: { id?: string | null; name: string; sortOrder?: number; active?: boolean }) => saveNamed(ctx, "food_sizes", "size", "Tamanho", input);

// ───────────────────────────── Preços

/** Uma gravação, feita dentro da transação. */
type Op = (tx: Store) => Promise<unknown>;
/** Teto de gravações por transação (o do sistema é 100). */
const TX_OPS = 90;

const priceKey = (ownerType: string, ownerId: string, sizeId: string, branchId: string | null) => `${ownerType}|${ownerId}|${sizeId || "*"}|${branchId ?? "*"}`;

/**
 * Preço do item ou da opção por tamanho (chave "" = sem tamanho / todos). `null` tira o preço próprio (o item volta ao
 * preço do ERP). A Fase 1 grava sempre sem filial; o preço por filial entra depois só preenchendo `branchId`.
 */
function planPrices(ctx: Ctx, ownerType: "item" | "option", ownerId: string, prices: Record<string, number | null>, current: Doc[]) {
  const changes: string[] = [];
  const ops: Op[] = [];
  for (const [sizeId, price] of Object.entries(prices)) {
    const key = priceKey(ownerType, ownerId, sizeId, null);
    const row = current.find((p) => p.scopeKey === key);
    const before = row && row.active !== false ? (row.price as number) : null;
    if (before === price) continue;
    changes.push(`${sizeId ? `[${sizeId}] ` : ""}${before === null ? "sem preço" : formatMoney(before)} → ${price === null ? "sem preço" : formatMoney(price)}`);
    if (row) ops.push((tx) => tx.update("food_prices", row.id, { price: price ?? 0, active: price !== null }));
    else ops.push((tx) => tx.create("food_prices", { companyId: ctx.companyId, branchId: null, createdBy: ctx.user.id, scopeKey: key, ownerType, ownerId, sizeId: sizeId || null, price: price ?? 0, active: true }, detId("food_prices", key)));
  }
  return { changes, ops };
}

// ───────────────────────────── Itens

export interface ItemInput {
  id?: string | null;
  version?: string | null;
  idemKey?: string | null;
  categoryId: string;
  /** produto que já existe no ERP */
  skuId: string;
  /** nome no cardápio (vazio = nome do produto) */
  name?: string | null;
  description?: string | null;
  sortOrder?: number;
  active?: boolean;
  /** item sem tamanhos: preço do cardápio (null = usa o preço do ERP) */
  price?: number | null;
  sizes?: Array<{ sizeId: string; price: number | null; maxFlavors?: number; skuId?: string | null }>;
  /** grupos na ordem em que aparecem para o cliente */
  groupIds?: string[];
}

export async function saveItem(ctx: Ctx, input: ItemInput) {
  await ensureMenu(ctx);
  const { newId, foundId } = await byIdem(ctx, "food_items", input.id, input.idemKey);
  const before = foundId ? await own(ctx, "food_items", foundId, "Item") : null;
  const category = await own(ctx, "food_categories", input.categoryId, "Categoria");
  const sku = await own(ctx, "skus", input.skuId, "Produto");
  const product = await own(ctx, "products", sku.productId, "Produto");
  const name = text(input.name, 200) || text(product.name, 200);
  const sizes = input.sizes ?? [];
  assert(new Set(sizes.map((s) => s.sizeId)).size === sizes.length, "O mesmo tamanho foi informado duas vezes.");
  const cleanSizes: Array<{ sizeId: string; name: string; price: number | null; maxFlavors: number; skuId: string | null }> = [];
  for (const s of sizes) {
    const d = await own(ctx, "food_sizes", s.sizeId, "Tamanho");
    if (s.skuId) await own(ctx, "skus", s.skuId, "Produto do tamanho");
    cleanSizes.push({ sizeId: d.id, name: d.name, price: cents(s.price, `Preço do tamanho ${d.name}`), maxFlavors: int(s.maxFlavors ?? 1, `Sabores no tamanho ${d.name}`, 1, MAX_FLAVORS), skuId: s.skuId || null });
  }
  const groupIds = [...new Set(input.groupIds ?? [])];
  const groups = await Promise.all(groupIds.map((g) => own(ctx, "food_groups", g, "Grupo")));
  assert(groups.filter((g) => g.kind === "flavor").length <= 1, "Use só um grupo de sabores por item.");
  const price = cleanSizes.length ? null : cents(input.price, "Preço");
  const data = { categoryId: category.id, productId: product.id, skuId: sku.id, name, description: text(input.description, 1000) || null, sortOrder: int(input.sortOrder ?? before?.sortOrder ?? 0, "Ordem", 0, 9999), active: input.active ?? true };

  const filters: any = [["eq", "companyId", ctx.companyId]];
  const [oldSizes, oldGroups, oldPrices] = before
    ? await Promise.all([
        listAll(ctx.store, "food_item_sizes", { filters: [...filters, ["eq", "itemId", before.id]] }),
        listAll(ctx.store, "food_item_groups", { filters: [...filters, ["eq", "itemId", before.id]] }),
        listAll(ctx.store, "food_prices", { filters: [...filters, ["eq", "ownerId", before.id]] }),
      ])
    : [[], [], []];

  const { item, changes } = await ctx.store.transaction(async (tx) => {
    if (before) await checkVersion(tx, "food_items", before.id, input.version);
    const item = before ? await tx.update("food_items", before.id, data) : await tx.create("food_items", { companyId: ctx.companyId, createdBy: ctx.user.id, ...data }, newId);
    for (const s of cleanSizes) {
      const row = oldSizes.find((o) => o.sizeId === s.sizeId);
      const patch = { maxFlavors: s.maxFlavors, skuId: s.skuId, active: true };
      const key = `${item.id}|${s.sizeId}`;
      if (row) await tx.update("food_item_sizes", row.id, patch);
      else await tx.create("food_item_sizes", { companyId: ctx.companyId, createdBy: ctx.user.id, scopeKey: key, itemId: item.id, sizeId: s.sizeId, ...patch }, detId("food_item_sizes", key));
    }
    for (const o of oldSizes) if (o.active !== false && !cleanSizes.some((s) => s.sizeId === o.sizeId)) await tx.update("food_item_sizes", o.id, { active: false });
    for (const [i, g] of groupIds.entries()) {
      const row = oldGroups.find((o) => o.groupId === g);
      const key = `${item.id}|${g}`;
      if (row) await tx.update("food_item_groups", row.id, { sortOrder: i, active: true });
      else await tx.create("food_item_groups", { companyId: ctx.companyId, createdBy: ctx.user.id, scopeKey: key, itemId: item.id, groupId: g, sortOrder: i, active: true }, detId("food_item_groups", key));
    }
    for (const o of oldGroups) if (o.active !== false && !groupIds.includes(o.groupId)) await tx.update("food_item_groups", o.id, { active: false });
    // sem tamanhos: o preço geral; com tamanhos: um por tamanho (o geral antigo sai para não valer escondido)
    const prices: Record<string, number | null> = cleanSizes.length ? { [SIZE_NONE]: null, ...Object.fromEntries(cleanSizes.map((s) => [s.sizeId, s.price])) } : { [SIZE_NONE]: price };
    const plan = planPrices(ctx, "item", item.id, prices, oldPrices);
    for (const op of plan.ops) await op(tx);
    return { item, changes: plan.changes.map((c) => c.replace(/\[([^\]]+)\]/, (_, id) => cleanSizes.find((s) => s.sizeId === id)?.name ?? "")) };
  });
  const rel = [`product:${product.id}`];
  await log(ctx, before ? "item_update" : "item_create", "food_item", item.id, `Item "${name}" ${before ? (data.active ? "alterado" : "desligado") : "criado"}`, before && { name: before.name, categoryId: before.categoryId, active: before.active, sortOrder: before.sortOrder }, { ...data, sizes: cleanSizes.map(({ name: n, maxFlavors }) => ({ size: n, maxFlavors })), groups: groups.map((g) => g.name) }, rel);
  await logPrices(ctx, "food_item", item.id, `Preço de "${name}" no cardápio`, changes, rel);
  return item;
}

/** Confere a foto (tamanho e conteúdo). Usada também ANTES de criar o item, para foto recusada não deixar item pela metade. */
export function checkItemImage(data: Buffer) {
  assert(data.length > 0, "Arquivo vazio.");
  if (data.length > STORE_IMAGE_MAX_BYTES) throw new BusinessError("Imagem acima de 2 MB: reduza o tamanho antes de enviar.", "image_too_large");
  const mime = sniffImage(data);
  if (!mime) throw new BusinessError("Formato não aceito: envie PNG, JPEG ou WebP.", "image_format");
  return mime;
}

export async function setItemImage(ctx: Ctx, itemId: string, file: { name: string; data: Buffer } | null) {
  await guard(ctx);
  const item = await own(ctx, "food_items", itemId, "Item");
  let imageFileId: string | null = null;
  if (file) {
    const mime = checkItemImage(file.data);
    imageFileId = (await saveFile(ctx, { bucket: "images", name: `cardapio-${item.id}.${mime.split("/")[1]}`, mime, data: file.data, entityType: "food_item", entityId: item.id, kind: "food_image", branchId: null })).id;
  }
  await ctx.store.update("food_items", item.id, { imageFileId });
  await log(ctx, "item_image", "food_item", item.id, `Foto de "${item.name}" ${file ? "trocada" : "removida (volta a foto do produto)"}`);
}

// ───────────────────────────── Grupos de escolha

export interface OptionInput { id?: string | null; name: string; description?: string | null; skuId?: string | null; maxQty?: number; active?: boolean; /** "" = todos os tamanhos; por id do tamanho; null = sem preço próprio */ prices: Record<string, number | null> }
export interface GroupInput { id?: string | null; version?: string | null; idemKey?: string | null; name: string; description?: string | null; kind: string; minSelect?: number; maxSelect?: number; sortOrder?: number; active?: boolean; options: OptionInput[] }

export async function saveGroup(ctx: Ctx, input: GroupInput) {
  await ensureMenu(ctx);
  const { newId, foundId } = await byIdem(ctx, "food_groups", input.id, input.idemKey);
  const before = foundId ? await own(ctx, "food_groups", foundId, "Grupo") : null;
  const name = text(input.name, 120);
  assert(name, "Dê um nome ao grupo (ex.: Adicionais).");
  assert(input.kind === "choice" || input.kind === "flavor", "Escolha o tipo do grupo.");
  const kind = input.kind as GroupKind;
  if (before) assert(before.kind === kind, "O tipo do grupo não muda depois de criado: crie outro grupo.");
  // sabores: sempre obrigatório; quantos cabem é definido no tamanho de cada item (o máximo daqui vale para item sem tamanho)
  const minSelect = kind === "flavor" ? 1 : int(input.minSelect ?? 0, "Mínimo", 0, 50);
  const maxSelect = int(input.maxSelect ?? 1, "Máximo", 1, kind === "flavor" ? MAX_FLAVORS : 50);
  assert(maxSelect >= minSelect, "O máximo do grupo não pode ser menor que o mínimo.");
  assert(input.options.length <= 200, "No máximo 200 opções por grupo.");

  const sizes = new Map((await listAll(ctx.store, "food_sizes", { filters: [["eq", "companyId", ctx.companyId]] })).map((s) => [s.id, s.name as string]));
  const filters: any = [["eq", "companyId", ctx.companyId]];
  const oldOptions = before ? await listAll(ctx.store, "food_options", { filters: [...filters, ["eq", "groupId", before.id]] }) : [];
  const names = new Set<string>();
  const options: Array<{ id: string | null; data: Record<string, any>; prices: Record<string, number | null> }> = [];
  for (const [i, o] of input.options.entries()) {
    const oname = text(o.name, 200);
    assert(oname, "Toda opção precisa de nome.");
    const active = o.active ?? true;
    if (active) {
      assert(!names.has(oname.toLowerCase()), `A opção "${oname}" está repetida no grupo.`);
      names.add(oname.toLowerCase());
    }
    if (o.id) assert(oldOptions.some((x) => x.id === o.id), "Uma das opções não é deste grupo.");
    let productId: string | null = null;
    if (o.skuId) productId = (await own(ctx, "skus", o.skuId, "Produto da opção")).productId;
    const maxQty = kind === "flavor" ? 1 : int(o.maxQty ?? 1, `Limite de "${oname}"`, 1, 50);
    assert(kind === "flavor" || maxQty <= maxSelect, `"${oname}": o limite da opção (${maxQty}x) é maior que o máximo do grupo (${maxSelect}). Cada repetição conta no máximo.`);
    const prices: Record<string, number | null> = {};
    for (const [sizeId, v] of Object.entries(o.prices ?? {})) {
      assert(sizeId === SIZE_NONE || sizes.has(sizeId), "Tamanho não encontrado.");
      prices[sizeId] = cents(v, `Preço de "${oname}"`);
    }
    options.push({ id: o.id ?? null, data: { name: oname, description: text(o.description, 300) || null, productId, skuId: o.skuId || null, maxQty, sortOrder: i, active }, prices });
  }
  const capacity = options.filter((o) => o.data.active).reduce((a, o) => a + o.data.maxQty, 0);
  assert((input.active ?? true) === false || capacity >= minSelect, `O grupo pede no mínimo ${minSelect}, mas as opções só permitem ${capacity}. Inclua opções ou aumente o limite de repetição.`);

  const oldPrices: Doc[] = [];
  const oldIds = oldOptions.map((o) => o.id);
  for (let i = 0; i < oldIds.length; i += 100) oldPrices.push(...(await listAll(ctx.store, "food_prices", { filters: [...filters, ["eq", "ownerId", oldIds.slice(i, i + 100)]] })));
  const data = { name, description: text(input.description, 300) || null, kind, minSelect, maxSelect, sortOrder: int(input.sortOrder ?? before?.sortOrder ?? 0, "Ordem", 0, 9999), active: input.active ?? true };
  const removed = oldOptions.filter((x) => x.active !== false && !options.some((o) => o.id === x.id));
  const groupId = before?.id ?? newId ?? randomUUID();
  const changes: string[] = [];
  // preço antes da opção: se parar no meio, nunca fica opção paga aparecendo sem preço
  const ops: Op[] = options.flatMap((o) => {
    const id = o.id ?? randomUUID();
    const plan = planPrices(ctx, "option", id, o.prices, oldPrices);
    for (const c of plan.changes) changes.push(`${o.data.name} ${c.replace(/\[([^\]]+)\]/, (_, z) => sizes.get(z) ?? "")}`);
    return [...plan.ops, (tx: Store) => (o.id ? tx.update("food_options", id, o.data) : tx.create("food_options", { companyId: ctx.companyId, createdBy: ctx.user.id, groupId, ...o.data }, id))];
  });
  // opção que saiu da lista é desligada (nunca apagada: o pedido antigo vai continuar apontando para ela)
  for (const x of removed) ops.push((tx) => tx.update("food_options", x.id, { active: false }));
  // Grupo grande passa do teto de uma transação e vai em partes. O grupo novo nasce desligado e só liga na última; no
  // grupo alterado, a versão só muda na última. Assim, repetir o envio depois de uma falha no meio conclui o trabalho.
  const parts = Math.max(1, Math.ceil(ops.length / TX_OPS));
  let group!: Doc;
  for (let p = 0; p < parts; p++)
    await ctx.store.transaction(async (tx) => {
      const last = p === parts - 1;
      if (before) await checkVersion(tx, "food_groups", before.id, input.version);
      else if (p === 0) group = await tx.create("food_groups", { companyId: ctx.companyId, createdBy: ctx.user.id, ...data, active: last && data.active }, groupId);
      for (const op of ops.slice(p * TX_OPS, (p + 1) * TX_OPS)) await op(tx);
      if (last && (before || parts > 1)) group = await tx.update("food_groups", groupId, data);
    });
  await log(ctx, before ? "group_update" : "group_create", "food_group", group.id, `Grupo "${name}" ${before ? (data.active ? "alterado" : "desligado") : "criado"}: ${options.filter((o) => o.data.active).length} opções, mínimo ${minSelect}, máximo ${maxSelect}${removed.length ? `; retiradas: ${removed.map((x) => x.name).join(", ").slice(0, 250)}` : ""}`, before && { name: before.name, minSelect: before.minSelect, maxSelect: before.maxSelect, active: before.active }, { ...data, options: options.map((o) => ({ name: o.data.name, maxQty: o.data.maxQty, active: o.data.active })) });
  await logPrices(ctx, "food_group", group.id, `Preços do grupo "${name}"`, changes);
  return group;
}

// ───────────────────────────── Horários, feriados e filiais

/** Filial da empresa, à qual o usuário tem acesso. */
export async function branchFor(ctx: Ctx, branchId: string): Promise<Doc> {
  const b = await own(ctx, "branches", branchId, "Filial");
  if (!ctx.user.isAdmin && (ctx.user.branchIds ?? []).length && !ctx.user.branchIds.includes(b.id)) throw new PermissionError("Você não tem acesso a esta filial.");
  return b;
}

/**
 * Horário da loja (por filial), da categoria ou do item (valem em todas as filiais, cada uma no próprio fuso).
 * Categoria e item com semana vazia = sem restrição (seguem o horário da loja).
 */
export async function saveSchedule(ctx: Ctx, input: { ownerType: string; ownerId?: string | null; branchId?: string | null; week: unknown }) {
  await ensureMenu(ctx);
  const week = cleanWeek(input.week);
  let label: string;
  let ownerId: string | null = null;
  let branchId: string | null = null;
  if (input.ownerType === "store") {
    const b = await branchFor(ctx, input.branchId ?? "");
    branchId = b.id;
    label = `Horário da filial ${b.name}`;
  } else {
    assert(input.ownerType === "category" || input.ownerType === "item", "Horário inválido.");
    const d = await own(ctx, input.ownerType === "category" ? "food_categories" : "food_items", input.ownerId ?? "", input.ownerType === "category" ? "Categoria" : "Item");
    ownerId = d.id;
    label = `Horário ${input.ownerType === "category" ? "da categoria" : "do item"} "${d.name}"`;
  }
  const key = `${ctx.companyId}|${input.ownerType}|${ownerId ?? "*"}|${branchId ?? "*"}`;
  const before = await ctx.store.get("food_schedules", detId("food_schedules", key));
  const active = input.ownerType === "store" || week.length > 0;
  const out = await upsert(ctx.store, "food_schedules", key, { companyId: ctx.companyId, branchId, ownerType: input.ownerType, ownerId, week, active }, ctx.user.id);
  await log(ctx, "schedule_update", "food_schedule", out.id, `${label}: ${active ? describeWeek(week) : "segue o horário da loja"}`, before && { week: before.week }, { week });
  return out;
}

/** Feriado ou dia especial: fecha o dia ou troca o horário. `branchId` vazio = todas as filiais. */
export async function saveSpecialDay(ctx: Ctx, input: { date: string; branchId?: string | null; closed: boolean; shifts?: unknown; reason?: string | null }) {
  await ensureMenu(ctx);
  const date = String(input.date ?? "");
  assert(/^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date, "Informe a data.");
  const branch = input.branchId ? await branchFor(ctx, input.branchId) : null;
  if (!branch) assert(ctx.user.isAdmin || !(ctx.user.branchIds ?? []).length, "Você só pode mudar dias especiais das suas filiais.");
  const shifts = input.closed ? [] : cleanShifts(input.shifts, "Dia especial");
  assert(input.closed || shifts.length, "Informe o horário do dia, ou marque como fechado.");
  const key = `${ctx.companyId}|${branch?.id ?? "*"}|${date}`;
  const reason = text(input.reason, 200) || null;
  const out = await upsert(ctx.store, "food_special_days", key, { companyId: ctx.companyId, branchId: branch?.id ?? null, date, closed: input.closed, shifts, reason, active: true }, ctx.user.id);
  await log(ctx, "special_day", "food_special_day", out.id, `Dia ${date.split("-").reverse().join("/")} (${branch?.name ?? "todas as filiais"}): ${input.closed ? "fechado" : shifts.map((s) => `${s.from}–${s.to}`).join(", ")}${reason ? ` — ${reason}` : ""}`);
  return out;
}

export async function removeSpecialDay(ctx: Ctx, id: string) {
  await guard(ctx);
  const d = await own(ctx, "food_special_days", id, "Dia especial");
  if (d.branchId) await branchFor(ctx, d.branchId);
  else assert(ctx.user.isAdmin || !(ctx.user.branchIds ?? []).length, "Você só pode mudar dias especiais das suas filiais.");
  await ctx.store.update("food_special_days", d.id, { active: false });
  await log(ctx, "special_day_remove", "food_special_day", d.id, `Dia especial ${String(d.date).slice(0, 10).split("-").reverse().join("/")} retirado: volta o horário normal`);
}

/** Filial vende ou não vende o item (sem prazo; é separado da pausa). */
export async function setBranchItem(ctx: Ctx, input: { itemId: string; branchId: string; sold: boolean }) {
  await guard(ctx);
  const item = await own(ctx, "food_items", input.itemId, "Item");
  const b = await branchFor(ctx, input.branchId);
  const out = await upsert(ctx.store, "food_branch_items", `${item.id}|${b.id}`, { companyId: ctx.companyId, branchId: b.id, itemId: item.id, sold: input.sold }, ctx.user.id);
  await log(ctx, input.sold ? "branch_sells" : "branch_not_sold", "food_item", item.id, `Filial ${b.name} ${input.sold ? "voltou a vender" : "não vende"} "${item.name}"`);
  return out;
}
