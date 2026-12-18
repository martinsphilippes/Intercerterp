import { describe, it, expect, beforeEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrap: async () => undefined }));
import { freshStore } from "./helpers";
import "@/domain/jobs-registry";
import type { Doc } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { listAll } from "@/lib/db";
import { setSetting } from "@/lib/core/settings";
import { searchable } from "@/lib/core/text";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { priceScopeKey } from "@/domain/pricing";
import { balanceId } from "@/domain/stock";
import { openSession } from "@/domain/cash";
import { finalizeSale } from "@/domain/sales";
import { createNfceForSale, queryDocument } from "@/domain/fiscal/service";
import { saveNfe, type NfeInput } from "@/domain/fiscal/nfe";
import { componentsForSkus, planAssembly, runAssembly, saveComponent, setComposition } from "@/domain/product-components";
import { explodeStructure, leafNeeds, saveTechSheet, saveVariantOverride, removeVariantOverride, setKitFiscalMode, simulateCost, splitComboLine, withLoss } from "@/domain/composition-plus";

/**
 * Etapa 7, grupo 5 — composição: 09.09 combos na nota, 15.03 ficha técnica, 15.04 multinível, 15.16 simulação de
 * custos, 15.19 composição por variação. Pelo menos uma regra principal por item, e "desligado = como antes".
 */

const QTY = 1000;
let store: MemoryStore;
let refs: DemoRefs;
let admin: Ctx;
let cashier: Ctx;
let wh: Doc;
const sku = (k: string) => refs.skus[k].id;
const bal = async (skuId: string) => (await store.get("stock_balances", balanceId(wh.id, skuId)))?.physical ?? 0;
const on = (key: string, v = true) => setSetting(store, refs.company.id, null, `feature.${key}`, v);

async function product(key: string, name: string, price: number, extra: Record<string, unknown> = {}, cost = 0) {
  const base = { companyId: refs.company.id, createdBy: refs.users.admin.id };
  const ref = refs.products["caderno"];
  const p = await refs.seeder.put("products", key, {
    ...base, type: "product", code: key.toUpperCase(), name, unitCode: "UN", categoryId: ref.categoryId, active: true, availablePdv: true, hasVariants: false, variantAxes: [],
    ncm: "95030099", origin: "0", taxGroupId: ref.taxGroupId, searchText: searchable(name, key), status: "active", ...extra,
  });
  const k = await refs.seeder.put("skus", `${key}-u`, { ...base, productId: p.id, sku: key.toUpperCase(), attributes: {}, name, unitCode: "UN", active: true, costAcquisition: cost, costAdditional: 0, costTotal: cost, searchText: searchable(name, key) });
  await refs.seeder.put("prices", `varejo-${key}`, { ...base, priceTableId: refs.priceTables.varejo.id, skuId: k.id, productId: p.id, scopeKey: priceScopeKey(refs.priceTables.varejo.id, k.id, null, null), price, maxDiscountBps: 1000 });
  return { product: p, sku: k };
}

/** Combo: 2 cadernos (24,90) + 1 caixa de canetas (45,90), vendido por 89,90. */
async function makeCombo() {
  const kit = await product("combo", "Combo Volta às Aulas", 8990);
  await setComposition(admin, kit.product.id, "kit");
  await saveComponent(admin, { productId: kit.product.id, componentSkuId: sku("caderno-u"), qty: 2 * QTY });
  await saveComponent(admin, { productId: kit.product.id, componentSkuId: sku("caneta-u"), qty: QTY });
  return kit;
}

function nfeInput(items: NfeInput["items"], stock = false): NfeInput {
  const c = refs.customers.mercado;
  const total = items.reduce((a, i) => a + Math.round((i.unitPrice * i.qty) / QTY) - (i.discount ?? 0), 0);
  return {
    branchId: refs.branches.matriz.id, origin: { type: "manual" }, nature: "Venda de mercadoria", purpose: "normal", operationType: "saida", presence: "1",
    recipient: { partyType: "customer", partyId: c.id, name: c.name, doc: c.doc, ie: c.ie, ieIndicator: "1", email: c.email, address: c.addresses[0] },
    items, freight: 0, insurance: 0, other: 0, transport: { mode: "9" }, payments: [{ kind: "boleto", amount: total }], referencedKeys: [], effects: { stock, financial: false },
  };
}

describe("etapa 7, grupo 5 — composição", () => {
  beforeEach(async () => {
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
    cashier = await refs.ctxFor("cashier", "matriz");
    wh = refs.warehouses["matriz-main"];
  });

  describe("09.09 combos na nota fiscal", () => {
    it("desligado: o combo sai como um item, igual a hoje; ligado, o padrão é sair em componentes", async () => {
      const kit = await makeCombo();
      const d1 = await saveNfe(admin, nfeInput([{ skuId: kit.sku.id, qty: QTY, unitPrice: 8990, discount: 0 }]), { idemKey: "c-off", transmit: false });
      expect(d1.items.map((i: any) => i.skuId)).toEqual([kit.sku.id]);
      await on("combos");
      const d2 = await saveNfe(admin, nfeInput([{ skuId: kit.sku.id, qty: QTY, unitPrice: 8990, discount: 0 }]), { idemKey: "c-default", transmit: false });
      expect(d2.items.map((i: any) => i.skuId)).toEqual([sku("caderno-u"), sku("caneta-u")]);
      expect((await store.get("products", kit.product.id))?.kitFiscalMode ?? null).toBeNull();
    });

    it("componentes: cada um com o próprio NCM, preço rateado com total exato e estoque baixando cada componente", async () => {
      await on("combos");
      const kit = await makeCombo();
      const cad0 = await bal(sku("caderno-u"));
      const can0 = await bal(sku("caneta-u"));
      const d = await saveNfe(admin, nfeInput([{ skuId: kit.sku.id, qty: 2 * QTY, unitPrice: 8990, discount: 1000 }], true), { idemKey: "c-comp", transmit: true });
      expect((await queryDocument(admin, d.id)).status).toBe("authorized");
      expect(d.items.map((i: any) => [i.skuId, i.ncm, i.qty])).toEqual([[sku("caderno-u"), "48202000", 4 * QTY], [sku("caneta-u"), "96081000", 2 * QTY]]);
      expect(d.items.every((i: any) => i.kitOf === kit.sku.id)).toBe(true);
      expect(d.items.reduce((a: number, i: any) => a + i.total, 0)).toBe(2 * 8990 - 1000);
      expect(d.totals.total).toBe(2 * 8990 - 1000);
      expect(await bal(sku("caderno-u"))).toBe(cad0 - 4 * QTY);
      expect(await bal(sku("caneta-u"))).toBe(can0 - 2 * QTY);
      expect(await bal(kit.sku.id)).toBe(0);
    });

    it("NCM próprio só quando a empresa cadastra assim; o rateio puro fecha o total ao centavo", async () => {
      await on("combos");
      const kit = await makeCombo();
      await store.update("products", kit.product.id, { ncm: "" });
      await expect(setKitFiscalMode(admin, kit.product.id, "own")).rejects.toThrow(/NCM/);
      await store.update("products", kit.product.id, { ncm: "95030099" });
      await setKitFiscalMode(admin, kit.product.id, "own");
      const d = await saveNfe(admin, nfeInput([{ skuId: kit.sku.id, qty: QTY, unitPrice: 8990, discount: 0 }]), { idemKey: "c-own", transmit: false });
      expect(d.items.map((i: any) => [i.skuId, i.ncm])).toEqual([[kit.sku.id, "95030099"]]);
      await expect(setKitFiscalMode(cashier, kit.product.id, "components")).rejects.toThrow();
      const audits = await listAll(store, "audit_logs", { filters: [["eq", "action", "product.kit_fiscal_mode"]] });
      expect(audits).toHaveLength(1);
      // rateio: preço 1 centavo a mais por arredondamento vai para o desconto da linha
      const parts = splitComboLine({ skuId: "k", qty: 3 * QTY, unitPrice: 1001, discount: 7 }, [{ skuId: "a", qty: 1500, price: 333, cost: 0, name: "A" }, { skuId: "b", qty: 700, price: 999, cost: 0, name: "B" }], "K");
      const tot = parts.reduce((a, p) => a + Math.round((p.unitPrice * p.qty) / QTY) - p.discount, 0);
      expect(tot).toBe(3003 - 7);
      expect(parts.every((p) => p.discount >= 0)).toBe(true);
    });

    it("NFC-e da venda do PDV também sai em componentes com o recurso ligado", async () => {
      await on("combos");
      const kit = await makeCombo();
      await setKitFiscalMode(admin, kit.product.id, "components");
      const terminalId = refs.terminals.cx1.id;
      await openSession(cashier, { terminalId, openingFund: 10000 });
      const s = await finalizeSale(cashier, { terminalId, idemKey: "c-sale", items: [{ skuId: kit.sku.id, qty: QTY }], payments: [{ methodId: refs.methods.pix.id, amount: 8990, reference: "E2E" }] });
      const doc = await createNfceForSale(admin, s.id);
      expect(doc.items.map((i: any) => i.skuId)).toEqual([sku("caderno-u"), sku("caneta-u")]);
      expect(doc.totals.total).toBe(8990);
      expect(doc.payments.reduce((a: number, p: any) => a + p.amount, 0)).toBe(8990);
    });
  });

  describe("15.03 ficha técnica", () => {
    it("perda só entra na baixa da montagem com o recurso ligado; ficha auditada e com permissão própria", async () => {
      const comp = await product("bolo", "Bolo", 3000);
      await setComposition(admin, comp.product.id, "composite");
      await saveComponent(admin, { productId: comp.product.id, componentSkuId: sku("caderno-u"), qty: QTY });
      const [row] = await listAll(store, "product_components", { filters: [["eq", "productId", comp.product.id]] });
      await expect(saveTechSheet(admin, comp.product.id, { yieldQty: 10 * QTY, losses: { [row.id]: 1000 } })).resolves.toBeTruthy();
      await expect(saveTechSheet(cashier, comp.product.id, { yieldQty: QTY })).rejects.toThrow();
      expect((await store.get("products", comp.product.id))?.techSheet?.yieldQty).toBe(10 * QTY);
      const plan0 = await planAssembly(admin, { skuId: comp.sku.id, warehouseId: wh.id, qty: 2 * QTY, direction: "assemble" });
      expect(plan0.lines[0].moveQty).toBe(2 * QTY); // desligado: como hoje
      await on("fichaTecnica");
      const plan1 = await planAssembly(admin, { skuId: comp.sku.id, warehouseId: wh.id, qty: 2 * QTY, direction: "assemble" });
      expect(plan1.lines[0].moveQty).toBe(2200);
      const cad0 = await bal(sku("caderno-u"));
      await runAssembly(admin, { skuId: comp.sku.id, warehouseId: wh.id, qty: 2 * QTY, direction: "assemble", idemKey: "asm-loss" });
      expect(await bal(sku("caderno-u"))).toBe(cad0 - 2200);
      expect(withLoss(1, 1)).toBe(2);
      expect((await listAll(store, "audit_logs", { filters: [["eq", "action", "product.tech_sheet"]] })).length).toBe(1);
    });
  });

  describe("15.04 composição multinível", () => {
    it("explode até a matéria-prima, soma insumos e recusa ciclo em qualquer nível", async () => {
      const a = await product("nivel-a", "A", 10000);
      const b = await product("nivel-b", "B", 5000);
      const c = await product("nivel-c", "C", 2000);
      for (const x of [a, b, c]) await setComposition(admin, x.product.id, "composite");
      await saveComponent(admin, { productId: c.product.id, componentSkuId: sku("caderno-u"), qty: 2 * QTY });
      await saveComponent(admin, { productId: b.product.id, componentSkuId: c.sku.id, qty: 3 * QTY });
      await saveComponent(admin, { productId: a.product.id, componentSkuId: b.sku.id, qty: 2 * QTY });
      await saveComponent(admin, { productId: a.product.id, componentSkuId: sku("caderno-u"), qty: QTY });
      const tree = await explodeStructure(store, a.sku.id, QTY, { applyLoss: false, costOf: () => 100 });
      expect(tree.children.map((n) => n.level)).toEqual([1, 1]);
      expect(tree.children[0].children[0].children[0].level).toBe(3);
      const needs = leafNeeds(tree);
      expect(needs).toHaveLength(1);
      expect(needs[0].qty).toBe(2 * 3 * 2 * QTY + QTY); // 13 cadernos
      expect(tree.cost).toBe(13 * 100);
      await expect(saveComponent(admin, { productId: c.product.id, componentSkuId: a.sku.id, qty: QTY })).rejects.toThrow(/circular/);
    });
  });

  describe("15.16 simulação de custos", () => {
    it("calcula com valores hipotéticos e preço pela margem, sem gravar nada", async () => {
      const comp = await product("simul", "Simulado", 10000);
      await setComposition(admin, comp.product.id, "composite");
      await saveComponent(admin, { productId: comp.product.id, componentSkuId: sku("caderno-u"), qty: 2 * QTY });
      const before = JSON.stringify(await listAll(store, "product_components", {})) + JSON.stringify(await store.get("skus", sku("caderno-u")));
      const audits0 = (await listAll(store, "audit_logs", {})).length;
      const r = await simulateCost(admin, { skuId: comp.sku.id, cost: { [sku("caderno-u")]: 1500 }, targetMarginBps: 4000 });
      expect(r.unitCost).toBe(3000);
      expect(r.suggestedPrice).toBe(5000);
      expect(r.price).toBe(10000);
      expect(r.marginBps).toBe(7000);
      expect(JSON.stringify(await listAll(store, "product_components", {})) + JSON.stringify(await store.get("skus", sku("caderno-u")))).toBe(before);
      expect((await listAll(store, "audit_logs", {})).length).toBe(audits0);
      await expect(simulateCost(cashier, { skuId: comp.sku.id })).rejects.toThrow();
    });
  });

  describe("15.19 composição variável", () => {
    it("a variação troca a quantidade ou fica sem o componente; as outras seguem o geral", async () => {
      const kit = await makeCombo();
      const base = { companyId: refs.company.id, createdBy: refs.users.admin.id };
      const v2 = await refs.seeder.put("skus", "combo-v2", { ...base, productId: kit.product.id, sku: "COMBO-G", attributes: { tamanho: "G" }, name: "Combo G", unitCode: "UN", active: true, costTotal: 0 });
      const v3 = await refs.seeder.put("skus", "combo-v3", { ...base, productId: kit.product.id, sku: "COMBO-P", attributes: { tamanho: "P" }, name: "Combo P", unitCode: "UN", active: true, costTotal: 0 });
      await saveVariantOverride(admin, { productId: kit.product.id, parentSkuId: v2.id, componentSkuId: sku("caderno-u"), qty: 5 * QTY });
      await saveVariantOverride(admin, { productId: kit.product.id, parentSkuId: v3.id, componentSkuId: sku("caneta-u"), excluded: true });
      const m = await componentsForSkus(store, [kit.sku, v2, v3].map((s) => ({ id: s.id, productId: kit.product.id })));
      const view = (id: string) => (m.get(id) ?? []).map((c) => [c.skuId, c.qty]);
      expect(view(kit.sku.id)).toEqual([[sku("caderno-u"), 2 * QTY], [sku("caneta-u"), QTY]]);
      expect(view(v2.id)).toEqual([[sku("caderno-u"), 5 * QTY], [sku("caneta-u"), QTY]]);
      expect(view(v3.id)).toEqual([[sku("caderno-u"), 2 * QTY]]);
      await expect(saveVariantOverride(cashier, { productId: kit.product.id, parentSkuId: v2.id, componentSkuId: sku("caneta-u"), qty: QTY })).rejects.toThrow();
      const ov = (await listAll(store, "product_components", { filters: [["eq", "productId", kit.product.id]] })).find((r) => r.override && r.parentSkuId === v3.id)!;
      await removeVariantOverride(admin, ov.id);
      const m2 = await componentsForSkus(store, [{ id: v3.id, productId: kit.product.id }]);
      expect((m2.get(v3.id) ?? []).length).toBe(2);
      // o ajuste não conta como componente duplicado: a linha geral continua editável
      await expect(saveComponent(admin, { productId: kit.product.id, componentSkuId: sku("caderno-u"), qty: 3 * QTY })).resolves.toBeTruthy();
    });
  });
});
