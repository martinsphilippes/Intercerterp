import fs from "node:fs";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { listAll } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import { ACTIONS_NOT_SYNCED, templateSyncPlan } from "@/lib/auth/role-sync";
import { FEATURE_DEFAULTS } from "@/lib/core/settings";
import { COLLECTION_MAP } from "@/lib/db/schema";
import { ROLE_TEMPLATES, SPECIAL_ACTIONS } from "@/lib/permissions";
import { CONTRACTABLE, MODULE_MAP } from "@/lib/modules/catalog";
import { UNITS_V2 } from "@/lib/modules/units-v2.generated";
import { NAV } from "@/components/shell/nav";
import { catalogV2Document } from "../scripts/modules/build-catalog-v2";
import { menuView, quoteItem, type Choice, type EngineGroup, type EngineItem, type EngineMenu, type EngineOption, type Quote } from "@/domain/food/engine";
import { cleanWeek, endOfToday, isOpen, nextOpening } from "@/domain/food/schedule";
import { loadEngineMenu } from "@/domain/food/load";
import { ensureMenu, removeSpecialDay, saveCategory, saveGroup, saveItem, saveMenuSettings, saveSchedule, saveSize, saveSpecialDay, setBranchItem, setItemImage } from "@/domain/food/menu";
import { itemFormData } from "@/app/(app)/cardapio/itens/_data";
import { pauseBoard, pauseTarget, resumeTarget } from "@/domain/food/pause";

/** Food, fase 1: cardápio, cálculo de preço no servidor, horários e pausas (docs/regras-assumidas.md §85). */

const SP = "America/Sao_Paulo";
const MANAUS = "America/Manaus"; // UTC−4: uma hora a menos que São Paulo
/** sexta, 05/03/2027 */
const at = (hm: string, day = "05") => new Date(`2027-03-${day}T${hm}:00-03:00`);
const WEEK = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, from: "18:00", to: "02:00" }));

const opt = (id: string, price: Record<string, number>, extra: Partial<EngineOption> = {}): EngineOption => ({ id, name: id, description: null, maxQty: 1, paused: false, pausedUntil: null, price, ...extra });
const group = (id: string, options: EngineOption[], extra: Partial<EngineGroup> = {}): EngineGroup => ({ id, name: id, description: null, kind: "choice", min: 0, max: 1, options, ...extra });
const item = (id: string, extra: Partial<EngineItem> = {}): EngineItem => ({ id, name: id, description: null, imageFileId: null, categoryId: "c", sizes: [], hasSizes: false, base: 2000, groups: [], active: true, productOk: true, soldHere: true, paused: false, pausedUntil: null, week: null, ...extra });
const menuOf = (items: EngineItem[], extra: Partial<EngineMenu> = {}): EngineMenu => ({ name: "m", halfRule: "highest", tz: SP, storeWeek: WEEK, specials: [], categories: [{ id: "c", name: "c", description: null, active: true, week: null }], items, ...extra });
const pick = (groupId: string, optionId: string, qty = 1): Choice => ({ groupId, optionId, qty });
const good = (q: Quote) => {
  if (!q.ok) throw new Error(q.error);
  return q;
};

const pizza = () => item("pizza", {
  hasSizes: true, base: 0,
  sizes: [{ sizeId: "P", name: "P", maxFlavors: 1, base: 0 }, { sizeId: "M", name: "M", maxFlavors: 2, base: 0 }, { sizeId: "G", name: "G", maxFlavors: 2, base: 0 }],
  groups: [
    group("sabores", [opt("calabresa", { P: 3000, M: 4000, G: 5001 }), opt("camarao", { P: 5000, M: 7000, G: 9000 }), opt("so-grande", { G: 6000 })], { kind: "flavor", min: 1, max: 1 }),
    group("borda", [opt("catupiry", { "": 900, P: 600, G: 1200 })]),
  ],
});

describe("cálculo de preço", () => {
  it("ajuste A: tamanho muda o preço do sabor e do adicional; meio a meio compara no mesmo tamanho", () => {
    const m = menuOf([pizza()]);
    const q = (sizeId: string, choices: Choice[], menu = m) => quoteItem(menu, { itemId: "pizza", sizeId, choices }, at("19:00"));
    expect(good(q("P", [pick("sabores", "calabresa")])).unitPrice).toBe(3000);
    expect(good(q("G", [pick("sabores", "calabresa")])).unitPrice).toBe(5001);
    // adicional: preço do tamanho quando há; senão, o geral
    expect(good(q("P", [pick("sabores", "calabresa"), pick("borda", "catupiry")])).unitPrice).toBe(3600);
    expect(good(q("M", [pick("sabores", "calabresa"), pick("borda", "catupiry")])).unitPrice).toBe(4900);
    // sabor mais caro (padrão) × média (arredonda o meio centavo para cima)
    const half = [pick("sabores", "calabresa"), pick("sabores", "camarao")];
    expect(good(q("G", half))).toMatchObject({ unitPrice: 9000, halfRule: { rule: "highest" } });
    expect(good(q("G", half, menuOf([pizza()], { halfRule: "average" })))).toMatchObject({ unitPrice: 7001, halfRule: { rule: "average" } });
    expect(good(q("M", half)).unitPrice).toBe(7000);
    // um sabor só: não há regra de meio a meio
    expect(good(q("G", [pick("sabores", "camarao")])).halfRule).toBeNull();
    // tamanho P aceita um sabor; sabor repetido não vale
    expect(q("P", half)).toMatchObject({ ok: false, code: "group_max" });
    expect(q("G", [pick("sabores", "calabresa", 2)])).toMatchObject({ ok: false, code: "option_limit" });
    expect(q("G", [])).toMatchObject({ ok: false, code: "group_min" });
    expect(q("X", half)).toMatchObject({ ok: false, code: "size" });
  });

  it("sabor sem preço num tamanho não é oferecido nele (não sai de graça nem derruba a média)", () => {
    const m = menuOf([pizza()], { halfRule: "average" });
    expect(quoteItem(m, { itemId: "pizza", sizeId: "M", choices: [pick("sabores", "so-grande"), pick("sabores", "camarao")] }, at("19:00"))).toMatchObject({ ok: false, code: "option_no_price" });
    expect(good(quoteItem(m, { itemId: "pizza", sizeId: "G", choices: [pick("sabores", "so-grande")] }, at("19:00"))).unitPrice).toBe(6000);
    const view = menuView(m, at("19:00")).categories[0].items[0];
    expect(Object.keys(view.groups[0].options.find((o) => o.id === "so-grande")!.price)).toEqual(["G"]);
    expect(view.halfRule).toContain("média");
  });

  it("tamanho sem preço não é vendido só pelo preço dos adicionais", () => {
    const m = menuOf([item("burger", { hasSizes: true, base: 0, sizes: [{ sizeId: "M", name: "M", maxFlavors: 1, base: 2000 }, { sizeId: "G", name: "G", maxFlavors: 1, base: 0 }], groups: [group("g", [opt("bacon", { "": 500 })])] })]);
    expect(quoteItem(m, { itemId: "burger", sizeId: "G", choices: [pick("g", "bacon")] }, at("19:00"))).toMatchObject({ ok: false, code: "no_price" });
    expect(good(quoteItem(m, { itemId: "burger", sizeId: "M", choices: [pick("g", "bacon")] }, at("19:00"))).unitPrice).toBe(2500);
  });

  it("ajuste B: 2x bacon conta 2 no grupo e respeita o limite da opção, mesmo dividido em linhas", () => {
    const burger = item("burger", { groups: [group("adicionais", [opt("bacon", { "": 500 }, { maxQty: 2 }), opt("queijo", { "": 300 })], { min: 0, max: 3 }), group("ponto", [opt("mal", { "": 0 }), opt("bem", { "": 0 })], { min: 1, max: 1 })] });
    const m = menuOf([burger]);
    const q = (choices: Choice[], qty = 1) => quoteItem(m, { itemId: "burger", choices: [pick("ponto", "mal"), ...choices], qty }, at("19:00"));
    expect(good(q([pick("adicionais", "bacon", 2), pick("adicionais", "queijo")], 3))).toMatchObject({ unitPrice: 3300, total: 9900 });
    expect(q([pick("adicionais", "bacon", 3)])).toMatchObject({ ok: false, code: "option_limit" });
    expect(q([pick("adicionais", "bacon"), pick("adicionais", "bacon"), pick("adicionais", "bacon")])).toMatchObject({ ok: false, code: "option_limit" });
    const tight = menuOf([item("burger", { groups: [group("adicionais", [opt("bacon", { "": 500 }, { maxQty: 2 }), opt("queijo", { "": 300 })], { min: 2, max: 2 })] })]);
    const t = (c: Choice[]) => quoteItem(tight, { itemId: "burger", choices: c }, at("19:00"));
    expect(good(t([pick("adicionais", "bacon", 2)])).unitPrice).toBe(3000); // 2x cumpre o mínimo de 2
    expect(t([pick("adicionais", "bacon")])).toMatchObject({ ok: false, code: "group_min" });
    expect(t([pick("adicionais", "bacon", 2), pick("adicionais", "queijo")])).toMatchObject({ ok: false, code: "group_max" });
  });

  it("entrada estranha do navegador é recusada: quantidade negativa, fração, opção de outro item, item inexistente", () => {
    const m = menuOf([item("a", { groups: [group("g", [opt("o", { "": 100 })])] }), item("b")]);
    const now = at("19:00");
    for (const qty of [-1, 0, 1.5, Number.NaN]) expect(quoteItem(m, { itemId: "a", choices: [pick("g", "o", qty)] }, now)).toMatchObject({ ok: false, code: "qty" });
    for (const qty of [-1, 0, 100]) expect(quoteItem(m, { itemId: "a", choices: [], qty }, now)).toMatchObject({ ok: false, code: "qty" });
    expect(quoteItem(m, { itemId: "b", choices: [pick("g", "o")] }, now)).toMatchObject({ ok: false, code: "option_not_found" });
    expect(quoteItem(m, { itemId: "z", choices: [] }, now)).toMatchObject({ ok: false, code: "item_not_found" });
    expect(quoteItem(m, { itemId: "a", choices: [], sizeId: "P" }, now)).toMatchObject({ ok: false, code: "size" });
  });

  it("pausar opção não pausa o item; grupo obrigatório sem opções tira o item; item pausado aparece apagado", () => {
    const g = (paused: boolean, min: number) => menuOf([item("a", { groups: [group("g", [opt("o", { "": 100 }, { paused })], { min })] })]);
    const now = at("19:00");
    expect(menuView(g(true, 0), now).categories[0].items[0].available).toBe(true);
    expect(quoteItem(g(true, 0), { itemId: "a", choices: [pick("g", "o")] }, now)).toMatchObject({ ok: false, code: "option_paused" });
    expect(menuView(g(true, 1), now)).toMatchObject({ categories: [], hidden: [{ id: "a", reason: "no_options" }] });
    const p = menuOf([item("a", { paused: true, pausedUntil: at("20:30").toISOString() })]);
    expect(menuView(p, now).categories[0].items[0]).toMatchObject({ available: false, note: expect.stringContaining("20:30") });
    expect(good(quoteItem(p, { itemId: "a", choices: [] }, now)).reason).toBe("paused");
    for (const [patch, reason] of [[{ soldHere: false }, "not_sold"], [{ active: false }, "inactive"], [{ productOk: false }, "product_off"], [{ base: 0 }, "no_price"]] as const)
      expect(menuView(menuOf([item("a", patch)]), now).hidden[0].reason).toBe(reason);
  });
});

describe("horários no fuso da filial", () => {
  it("turno que passa da meia-noite, feriado e filial em outro fuso", () => {
    expect(isOpen(at("17:59"), SP, WEEK)).toBe(false);
    expect(isOpen(at("18:00"), SP, WEEK)).toBe(true);
    expect(isOpen(at("01:59", "06"), SP, WEEK)).toBe(true);
    expect(isOpen(at("02:00", "06"), SP, WEEK)).toBe(false);
    // 18:30 em São Paulo = 17:30 em Manaus
    expect(isOpen(at("18:30"), MANAUS, WEEK)).toBe(false);
    expect(isOpen(at("19:30"), MANAUS, WEEK)).toBe(true);
    // sexta fechada: a madrugada que começou na quinta continua até as 2h; a de sexta para sábado não existe
    const closed = [{ date: "2027-03-05", closed: true, shifts: [] }];
    expect(isOpen(at("01:00"), SP, WEEK, closed)).toBe(true);
    expect(isOpen(at("20:00"), SP, WEEK, closed)).toBe(false);
    expect(isOpen(at("01:00", "06"), SP, WEEK, closed)).toBe(false);
    const changed = [{ date: "2027-03-05", closed: false, shifts: [{ from: "11:00", to: "15:00" }] }];
    expect(isOpen(at("12:00"), SP, WEEK, changed)).toBe(true);
    expect(isOpen(at("20:00"), SP, WEEK, changed)).toBe(false);
    expect(nextOpening(at("20:00"), SP, WEEK, closed)?.toISOString()).toBe(at("18:00", "06").toISOString());
    expect(isOpen(at("05:00"), SP, [{ day: 5, from: "00:00", to: "00:00" }])).toBe(true); // 24 horas
  });

  it("pausa 'só hoje' vale até o fim do expediente, não até a meia-noite", () => {
    expect(endOfToday(at("23:00"), SP, WEEK).toISOString()).toBe(at("02:00", "06").toISOString());
    expect(endOfToday(at("01:00", "06"), SP, WEEK).toISOString()).toBe(at("02:00", "06").toISOString());
    expect(endOfToday(at("10:00"), SP, [{ day: 5, from: "09:00", to: "18:00" }]).toISOString()).toBe(at("00:00", "06").toISOString());
    expect(endOfToday(at("10:00"), MANAUS, []).toISOString()).toBe(at("01:00", "06").toISOString());
  });

  it("horários misturados ou inválidos são recusados, inclusive de um dia para o outro", () => {
    expect(() => cleanWeek([{ day: 1, from: "10:00", to: "15:00" }, { day: 1, from: "14:00", to: "18:00" }])).toThrow(/se misturam/);
    expect(() => cleanWeek([{ day: 6, from: "18:00", to: "03:00" }, { day: 0, from: "02:00", to: "10:00" }])).toThrow(/Sábado/);
    expect(() => cleanWeek([{ day: 1, from: "25:00", to: "15:00" }])).toThrow(/Segunda/);
    expect(cleanWeek([{ day: 1, from: "18:00", to: "02:00" }, { day: 1, from: "11:00", to: "15:00" }])).toHaveLength(2);
  });
});

describe("cadastro, permissões e filiais", () => {
  let store: Store;
  let refs: DemoRefs;
  let admin: Ctx;
  let matriz: string;
  let shopping: string;
  const skuOf = async (productId: string) => (await listAll(store, "skus", { filters: [["eq", "productId", productId]] }))[0].id as string;
  const audits = async (action: string) => (await listAll(store, "audit_logs", { filters: [["eq", "action", action]] })).map((a) => a.summary as string);
  const view = async (branchId = matriz, now = at("19:00")) => menuView((await loadEngineMenu(store, admin.companyId, branchId, now))!, now);

  beforeEach(async () => {
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
    matriz = refs.branches.matriz.id;
    shopping = refs.branches.shopping.id;
  }, 120_000);

  /** pizza em P/M/G com 2 sabores e borda, e um lanche com bacon */
  async function build() {
    await ensureMenu(admin);
    const cat = await saveCategory(admin, { name: "Pizzas" });
    const [p, m, g] = [await saveSize(admin, { name: "P", sortOrder: 1 }), await saveSize(admin, { name: "M", sortOrder: 2 }), await saveSize(admin, { name: "G", sortOrder: 3 })];
    const flavors = await saveGroup(admin, { name: "Sabores", kind: "flavor", maxSelect: 2, options: [{ name: "Calabresa", prices: { [p.id]: 3000, [m.id]: 4000, [g.id]: 5000 } }, { name: "Camarão", prices: { [p.id]: 5000, [m.id]: 7000, [g.id]: 9000 } }] });
    const extras = await saveGroup(admin, { name: "Adicionais", kind: "choice", minSelect: 0, maxSelect: 3, options: [{ name: "Bacon", maxQty: 2, prices: { "": 500, [g.id]: 800 }, skuId: await skuOf(refs.products.caderno.id) }] });
    const sku = await skuOf(refs.products.caderno.id);
    const pizza = await saveItem(admin, { categoryId: cat.id, skuId: sku, name: "Pizza", sizes: [{ sizeId: p.id, price: null, maxFlavors: 1 }, { sizeId: m.id, price: null, maxFlavors: 2 }, { sizeId: g.id, price: null, maxFlavors: 2 }], groupIds: [flavors.id, extras.id] });
    const lanche = await saveItem(admin, { categoryId: cat.id, skuId: sku, name: "Lanche", price: 2500, groupIds: [extras.id] });
    const options = await listAll(store, "food_options");
    return { cat, p, m, g, flavors, extras, pizza, lanche, sku, opt: (n: string) => options.find((o) => o.name === n)!.id as string };
  }

  it("monta a pizza, calcula com o dado do banco e prepara o preço por filial sem mudar tabela", async () => {
    const x = await build();
    const now = at("19:00");
    const q = async (branchId: string) => good(quoteItem((await loadEngineMenu(store, admin.companyId, branchId, now))!, { itemId: x.pizza.id, sizeId: x.g.id, choices: [pick(x.flavors.id, x.opt("Calabresa")), pick(x.flavors.id, x.opt("Camarão")), pick(x.extras.id, x.opt("Bacon"), 2)] }, now));
    expect((await q(matriz)).unitPrice).toBe(9000 + 1600);
    await saveMenuSettings(admin, { name: "Cardápio", halfRule: "average" });
    expect((await q(matriz)).unitPrice).toBe(7000 + 1600);
    // a Fase 1 nunca grava preço por filial; a tabela e a leitura já aceitam
    const rows = await listAll(store, "food_prices");
    expect(rows.every((r) => !r.branchId)).toBe(true);
    await store.create("food_prices", { companyId: admin.companyId, branchId: shopping, scopeKey: "futuro", ownerType: "option", ownerId: x.opt("Bacon"), sizeId: x.g.id, price: 1000, active: true });
    expect((await q(shopping)).unitPrice).toBe(7000 + 2000);
    expect((await q(matriz)).unitPrice).toBe(7000 + 1600);
    // ajuste C: opção ligada a um produto do ERP
    expect((await store.get("food_options", x.opt("Bacon")))!.productId).toBe(refs.products.caderno.id);
  });

  it("item sem preço próprio usa o preço do ERP; nada do produto nem do preço do ERP muda", async () => {
    const snapshot = async () => JSON.stringify([await listAll(store, "products"), await listAll(store, "skus"), await listAll(store, "prices"), await listAll(store, "store_products")]);
    const before = await snapshot();
    const x = await build();
    await saveItem(admin, { id: x.lanche.id, categoryId: x.cat.id, skuId: x.sku, name: "Lanche", price: null, groupIds: [] });
    const now = at("19:00");
    const q = good(quoteItem((await loadEngineMenu(store, admin.companyId, matriz, now))!, { itemId: x.lanche.id, choices: [] }, now));
    const erp = (await listAll(store, "prices", { filters: [["eq", "skuId", x.sku]] }))[0];
    expect(q.unitPrice).toBe(erp.price);
    expect(await snapshot()).toBe(before);
    expect((await audits("food.price_change")).some((s) => /Lanche.*25,00 → sem preço/.test(s))).toBe(true);
  });

  it("editar não duplica: tirar tamanho, grupo e opção desliga; voltar religa; nada é apagado", async () => {
    const x = await build();
    const counts = async () => Promise.all(["food_item_sizes", "food_item_groups", "food_options", "food_prices"].map(async (t) => (await listAll(store, t)).length));
    const before = await counts();
    await saveItem(admin, { id: x.pizza.id, categoryId: x.cat.id, skuId: x.sku, name: "Pizza", sizes: [{ sizeId: x.g.id, price: null, maxFlavors: 2 }], groupIds: [x.flavors.id] });
    let i = (await view()).categories[0].items.find((v) => v.name === "Pizza")!;
    expect(i.sizes.map((s) => s.name)).toEqual(["G"]);
    expect(i.groups).toHaveLength(1);
    await saveItem(admin, { id: x.pizza.id, categoryId: x.cat.id, skuId: x.sku, name: "Pizza", sizes: [x.p, x.m, x.g].map((s) => ({ sizeId: s.id, price: null, maxFlavors: 2 })), groupIds: [x.flavors.id, x.extras.id] });
    i = (await view()).categories[0].items.find((v) => v.name === "Pizza")!;
    expect(i.sizes.map((s) => s.name)).toEqual(["P", "M", "G"]);
    await saveGroup(admin, { id: x.flavors.id, name: "Sabores", kind: "flavor", maxSelect: 2, options: [{ id: x.opt("Calabresa"), name: "Calabresa", prices: {} }] });
    i = (await view()).categories[0].items.find((v) => v.name === "Pizza")!;
    expect(i.groups[0].options.map((o) => o.name)).toEqual(["Calabresa"]);
    expect(i.from).toBe(3000);
    expect(await counts()).toEqual(before);
  });

  it("tamanho desligado continua ligado ao item na tela de edição; ligar de novo traz o item de volta", async () => {
    const x = await build();
    await saveSize(admin, { id: x.g.id, name: "G", sortOrder: 3, active: false });
    const d = await itemFormData({ ctx: admin } as any, x.pizza.id);
    expect(d.sizes.map((s) => s.name)).toEqual(["P", "M", "G (desligado)"]);
    await saveItem(admin, { id: d.value.id, version: d.value.version, categoryId: d.value.categoryId, skuId: d.value.sku!.id, name: "Pizza nova", groupIds: d.value.groupIds, sizes: d.value.sizes.map((s) => ({ sizeId: s.sizeId, price: s.price, maxFlavors: s.maxFlavors })) });
    const names = async () => (await view()).categories[0].items.find((v) => v.name === "Pizza nova")!.sizes.map((s) => s.name);
    expect(await names()).toEqual(["P", "M"]);
    await saveSize(admin, { id: x.g.id, name: "G", sortOrder: 3, active: true });
    expect(await names()).toEqual(["P", "M", "G"]);
  });

  it("tela antiga não desfaz a mudança do colega; repetir o mesmo envio não duplica", async () => {
    const x = await build();
    const v1 = (await store.get("food_groups", x.extras.id))!.updatedAt as string;
    await new Promise((r) => setTimeout(r, 5));
    const bacon = { id: x.opt("Bacon"), name: "Bacon", maxQty: 2, prices: {} };
    await saveGroup(admin, { id: x.extras.id, version: v1, name: "Adicionais", kind: "choice", maxSelect: 3, options: [bacon, { name: "Cheddar", prices: { "": 400 } }] });
    await expect(saveGroup(admin, { id: x.extras.id, version: v1, name: "Adicionais", kind: "choice", maxSelect: 3, options: [bacon] })).rejects.toMatchObject({ code: "conflict" });
    expect((await listAll(store, "food_options")).find((o) => o.name === "Cheddar")!.active).toBe(true);
    // opção retirada fica com nome na auditoria
    await saveGroup(admin, { id: x.extras.id, name: "Adicionais", kind: "choice", maxSelect: 3, options: [bacon] });
    expect((await audits("food.group_update")).some((s) => s.includes("retiradas: Cheddar"))).toBe(true);
    const twice = () => saveItem(admin, { idemKey: "abc", categoryId: x.cat.id, skuId: x.sku, name: "Suco", price: 900 });
    expect((await twice()).id).toBe((await twice()).id);
    expect((await listAll(store, "food_items")).filter((i) => i.name === "Suco")).toHaveLength(1);
  });

  it("produto ligado ao tamanho não soma o preço do ERP ao do sabor; sem sabores, serve de preço", async () => {
    const x = await build();
    const now = at("19:00");
    await saveItem(admin, { id: x.pizza.id, categoryId: x.cat.id, skuId: x.sku, name: "Pizza", sizes: [{ sizeId: x.g.id, price: null, maxFlavors: 2, skuId: x.sku }], groupIds: [x.flavors.id] });
    await saveItem(admin, { id: x.lanche.id, categoryId: x.cat.id, skuId: x.sku, name: "Lanche", sizes: [{ sizeId: x.g.id, price: null, skuId: x.sku }], groupIds: [] });
    const menu = (await loadEngineMenu(store, admin.companyId, matriz, now))!;
    expect(good(quoteItem(menu, { itemId: x.pizza.id, sizeId: x.g.id, choices: [pick(x.flavors.id, x.opt("Calabresa"))] }, now)).unitPrice).toBe(5000);
    const erp = (await listAll(store, "prices", { filters: [["eq", "skuId", x.sku]] }))[0].price;
    expect(good(quoteItem(menu, { itemId: x.lanche.id, sizeId: x.g.id, choices: [] }, now)).unitPrice).toBe(erp);
  });

  it("auditoria guarda todos os preços trocados, mesmo em lista longa", async () => {
    const x = await build();
    await saveGroup(admin, { name: "Muitos", kind: "choice", options: Array.from({ length: 120 }, (_, i) => ({ name: `Opção ${i}`, prices: { "": 100 + i, [x.g.id]: 200 + i } })) });
    const logs = (await listAll(store, "audit_logs", { filters: [["eq", "action", "food.price_change"]] })).filter((a) => String(a.summary).includes("Muitos"));
    expect(logs.flatMap((l) => l.after.changes)).toHaveLength(240);
  });

  it("grupo grande vai em partes: falha no meio não deixa grupo ligado, e repetir o envio conclui sem duplicar", async () => {
    await build();
    const input = { idemKey: "grande", name: "Grande", kind: "choice", options: Array.from({ length: 120 }, (_, i) => ({ name: `Opção ${i}`, prices: { "": 100 + i } })) };
    const real = store.transaction.bind(store);
    let calls = 0;
    const flaky = Object.assign(Object.create(store), { transaction: (fn: any) => (++calls === 2 ? Promise.reject(new Error("caiu")) : real(fn)) }) as Store;
    await expect(saveGroup({ ...admin, store: flaky }, input)).rejects.toThrow("caiu");
    const mine = async () => (await listAll(store, "food_groups")).filter((g) => g.name === "Grande");
    expect((await mine()).map((g) => g.active)).toEqual([false]);
    await saveGroup(admin, input);
    const [g, ...others] = await mine();
    expect(others).toHaveLength(0);
    expect(g.active).toBe(true);
    expect((await listAll(store, "food_options")).filter((o) => o.groupId === g.id && o.active !== false)).toHaveLength(120);
  });

  it("limites do grupo: opção acima do máximo, mínimo impossível e dois grupos de sabores são recusados", async () => {
    const x = await build();
    await expect(saveGroup(admin, { name: "A", kind: "choice", minSelect: 0, maxSelect: 1, options: [{ name: "Bacon", maxQty: 2, prices: {} }] })).rejects.toThrow(/Cada repetição conta/);
    await expect(saveGroup(admin, { name: "A", kind: "choice", minSelect: 3, maxSelect: 3, options: [{ name: "Bacon", maxQty: 2, prices: {} }] })).rejects.toThrow(/só permitem 2/);
    await expect(saveGroup(admin, { name: "A", kind: "choice", minSelect: 2, maxSelect: 1, options: [] })).rejects.toThrow(/máximo/);
    const other = await saveGroup(admin, { name: "Outros sabores", kind: "flavor", options: [{ name: "Doce", prices: { "": 100 } }] });
    await expect(saveItem(admin, { categoryId: x.cat.id, skuId: x.sku, sizes: [], groupIds: [x.flavors.id, other.id] })).rejects.toThrow(/um grupo de sabores/);
    await expect(saveGroup(admin, { id: x.flavors.id, name: "S", kind: "choice", options: [] })).rejects.toThrow(/não muda/);
    await expect(saveItem(admin, { categoryId: x.cat.id, skuId: x.sku, price: -5 })).rejects.toThrow(/preço inválido/);
  });

  it("ajustes D e E: filial não vende, pausa por filial volta sozinha, e cada filial no próprio fuso", async () => {
    const x = await build();
    await setBranchItem(admin, { itemId: x.lanche.id, branchId: shopping, sold: false });
    expect((await view(shopping)).hidden).toMatchObject([{ name: "Lanche", reason: "not_sold" }]);
    expect((await view(matriz)).hidden).toEqual([]);
    await setBranchItem(admin, { itemId: x.lanche.id, branchId: shopping, sold: true });
    expect((await view(shopping)).hidden).toEqual([]);

    await store.update("branches", shopping, { timezone: MANAUS });
    for (const b of [matriz, shopping]) await saveSchedule(admin, { ownerType: "store", branchId: b, week: WEEK });
    expect((await view(matriz, at("18:30"))).store).toBe("open");
    expect((await view(shopping, at("18:30"))).store).toBe("closed");

    await pauseTarget(admin, { branchId: matriz, targetType: "item", targetId: x.lanche.id, mode: "hours", hours: 2 }, at("19:00"));
    const find = async (b: string, now: Date) => (await view(b, now)).categories[0].items.find((i) => i.name === "Lanche")!;
    expect((await find(matriz, at("20:59"))).available).toBe(false);
    expect((await find(shopping, at("20:59"))).available).toBe(true);
    expect((await find(matriz, at("21:00"))).available).toBe(true); // volta sozinho, sem rotina
    await pauseTarget(admin, { branchId: matriz, targetType: "item", targetId: x.lanche.id, mode: "indefinite" }, at("22:00"));
    expect((await find(matriz, at("22:00", "20"))).available).toBe(false);
    await resumeTarget(admin, { branchId: matriz, targetType: "item", targetId: x.lanche.id });
    expect((await find(matriz, at("22:00", "20"))).available).toBe(true);
    await pauseTarget(admin, { branchId: shopping, targetType: "item", targetId: x.lanche.id, mode: "today" }, at("23:30"));
    expect((await listAll(store, "food_pauses", { filters: [["eq", "branchId", shopping]] }))[0].endsAt).toBe(at("03:00", "06").toISOString()); // 2h de Manaus
    expect(await listAll(store, "food_pauses")).toHaveLength(2);
    expect(await audits("food.pause")).toHaveLength(3);
    expect(await audits("food.resume")).toHaveLength(1);
  });

  it("horário de categoria e de item, e dia especial da filial antes do geral", async () => {
    const x = await build();
    await saveSchedule(admin, { ownerType: "store", branchId: matriz, week: WEEK });
    await saveSchedule(admin, { ownerType: "item", ownerId: x.lanche.id, week: [{ day: 5, from: "18:00", to: "20:00" }] });
    const note = async (now: Date) => (await view(matriz, now)).categories[0].items.find((i) => i.name === "Lanche")!.note;
    expect(await note(at("19:00"))).toBeNull();
    expect(await note(at("20:30"))).toBe("Fora do horário");
    await saveSchedule(admin, { ownerType: "item", ownerId: x.lanche.id, week: [] });
    expect(await note(at("20:30"))).toBeNull();
    await saveSpecialDay(admin, { date: "2027-03-05", closed: true, reason: "Feriado" });
    expect((await view()).store).toBe("closed");
    const d = await saveSpecialDay(admin, { date: "2027-03-05", branchId: matriz, closed: false, shifts: [{ from: "18:00", to: "22:00" }] });
    expect((await view()).store).toBe("open");
    await removeSpecialDay(admin, d.id);
    expect((await view()).store).toBe("closed");
    await expect(saveSpecialDay(admin, { date: "2027-02-31", closed: true })).rejects.toThrow(/data/);
    expect((await view(shopping)).store).toBe("no_hours"); // filial sem horário: a prévia avisa
  });

  it("permissão: cozinha pausa sem montar cardápio e sem ver preço; sem a operação, nada; filial de outro usuário, não", async () => {
    const x = await build();
    const base = await refs.ctxFor("cashier", "matriz");
    const as = (actions: string[], branchIds: string[] = []): Ctx => ({ ...base, user: { ...base.user, isAdmin: false, actions, branchIds } });
    const kitchen = as(["food.pause"], [matriz]);
    await pauseTarget(kitchen, { branchId: matriz, targetType: "option", targetId: x.opt("Bacon"), mode: "today" });
    await expect(pauseTarget(kitchen, { branchId: shopping, targetType: "item", targetId: x.lanche.id, mode: "today" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(saveItem(kitchen, { categoryId: x.cat.id, skuId: x.sku, price: 1 })).rejects.toMatchObject({ code: "forbidden" });
    await expect(pauseTarget(as([]), { branchId: matriz, targetType: "item", targetId: x.lanche.id, mode: "today" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(pauseTarget(as(["food.menu"]), { branchId: matriz, targetType: "item", targetId: x.lanche.id, mode: "today" })).rejects.toMatchObject({ code: "forbidden" });
    const board = await pauseBoard(kitchen.store, kitchen.companyId, matriz);
    expect(board.find((r) => r.name === "Bacon")).toMatchObject({ paused: true, type: "option" });
    expect(JSON.stringify(board)).not.toMatch(/price|preco|preço/i);
  });

  it("outra empresa não alcança o cardápio; escritório contábil não usa", async () => {
    const x = await build();
    const { createCompanyWithDefaults } = await import("@/domain/setup");
    const { scopeStore } = await import("@/lib/db/scoped-store");
    const other = (await createCompanyWithDefaults(store, { name: "Outra", key: "food-outra" })).company;
    const o: Ctx = { ...admin, companyId: other.id, branchId: null, store: scopeStore(store, other.id) };
    await ensureMenu(o);
    await expect(saveItem(o, { id: x.lanche.id, categoryId: x.cat.id, skuId: x.sku })).rejects.toMatchObject({ code: "not_found" });
    await expect(setBranchItem(o, { itemId: x.lanche.id, branchId: matriz, sold: false })).rejects.toMatchObject({ code: "not_found" });
    await expect(loadEngineMenu(o.store, o.companyId, matriz)).rejects.toThrow(/Filial/);
    const firm = (await createCompanyWithDefaults(store, { name: "Escritório", key: "food-firma", kind: "accounting" })).company;
    await expect(ensureMenu({ ...admin, companyId: firm.id, branchId: null, store: scopeStore(store, firm.id) })).rejects.toMatchObject({ code: "food_kind" });
  });

  it("foto: confere o conteúdo do arquivo", async () => {
    const x = await build();
    await expect(setItemImage(admin, x.lanche.id, { name: "a.png", data: Buffer.from("<svg/>") })).rejects.toMatchObject({ code: "image_format" });
    await setItemImage(admin, x.lanche.id, { name: "a.png", data: Buffer.concat([Buffer.from([0x89]), Buffer.from("PNG\r\n\x1a\n0000", "latin1")]) });
    expect((await store.get("food_items", x.lanche.id))!.imageFileId).toBeTruthy();
  });
});

describe("nasce desligado e fora da venda", () => {
  let doc: ReturnType<typeof catalogV2Document>;
  beforeAll(() => {
    doc = catalogV2Document();
  });

  it("recurso desligado, permissões fora dos perfis existentes, só tabelas novas", () => {
    expect((FEATURE_DEFAULTS as Record<string, boolean>).cardapioFood).toBe(false);
    for (const a of ["food.menu", "food.pause"]) {
      expect(SPECIAL_ACTIONS.map((x) => x.key as string)).toContain(a);
      expect(ACTIONS_NOT_SYNCED).toContain(a);
      for (const t of ROLE_TEMPLATES) {
        const old = (t.actions as string[]).filter((x) => !ACTIONS_NOT_SYNCED.includes(x));
        expect(templateSyncPlan({ id: "r", system: true, key: t.key, actions: old, templateActions: old })?.missing ?? []).not.toContain(a);
      }
    }
    for (const c of ["food_menus", "food_items", "food_prices", "food_pauses"]) expect(COLLECTION_MAP[c]).toBeTruthy();
    expect(COLLECTION_MAP.food_prices.fields).toHaveProperty("branchId");
    const food = NAV.flatMap((g) => g.items).filter((i) => i.href.startsWith("/cardapio"));
    expect(food.length).toBeGreaterThan(0);
    for (const i of food) expect(i).toMatchObject({ feature: "cardapioFood", action: expect.stringMatching(/^food\./) });
  });

  it("toda tela confere o recurso e a permissão no servidor", () => {
    const root = path.join(__dirname, "../src/app/(app)/cardapio");
    const pages = (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith("page.tsx"));
    expect(pages.length).toBeGreaterThanOrEqual(6);
    for (const f of pages) expect(fs.readFileSync(path.join(root, f), "utf8"), f).toMatch(/await foodPage\("food\.(menu|pause)"\)/);
  });

  it("catálogo: unidades do Food previstas, só varejo, não vendáveis; pacote Varejo e contagem iguais", () => {
    expect(MODULE_MAP.get("food.cardapio")).toMatchObject({ availability: "planned", kinds: ["retail"], requires: ["cadastros.produtos"] });
    expect(CONTRACTABLE.some((m) => m.key.startsWith("food."))).toBe(false);
    expect(UNITS_V2.some((u) => u.code.startsWith("14.0") && u.v1Key?.startsWith("food."))).toBe(false);
    const planned = doc.plannedUnits;
    expect(planned.map((p) => p.code)).toContain("14.01");
    const codes = new Set(doc.items.map((n) => n.code));
    for (const p of planned) {
      expect(p).toMatchObject({ sellable: false, companyKinds: ["retail"] });
      for (const c of [p.code, ...p.requires, ...p.includes]) expect(codes.has(c), c).toBe(true);
      expect(doc.items.find((n) => n.code === p.code)?.commercialUnit ?? null, p.code).toBeNull();
    }
    expect(doc.items.find((n) => n.code === "14.01")).toMatchObject({ devStatus: "DEV", commercialClass: "RECURSO_FUTURO", availability: "indisponivel" });
  });
});
