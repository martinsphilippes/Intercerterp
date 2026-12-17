import { describe, it, expect, beforeEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrap: async () => undefined }));
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import type { Store } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import { listAll } from "@/lib/db";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { saveUnitConversion, saveProductSheet } from "@/domain/products";
import { normUnit, sameUnit, packQty, packagingByBarcode, xmlUnitFor } from "@/domain/packaging";
import { findSkusByCode } from "@/domain/sku-lookup";
import { lookupPrice } from "@/domain/price-check";
import { findInPackage, type OfflineItem, type OfflinePackage } from "@/domain/pdv-offline-calc";
import { importNfeXml, updateReceipt } from "@/domain/receipts";
import { buildSampleNfeXml } from "@/domain/nfe-xml";
import { fiscalDivergences, applyNoteFiscalToProduct } from "@/domain/receipt-fiscal-check";
import { lifecycleBlocksReplenishment } from "@/domain/product-lifecycle";
import { computeBranchReplenishment } from "@/domain/replenishment";
import { buildLocationMap, locationConflicts } from "@/domain/stock-analysis-calc";
import { modulesForPath } from "@/lib/modules/surfaces";
import { ALIAS_OF } from "@/lib/modules/units-v2.generated";
import { CATALOG_V2_VERSION } from "../scripts/modules/build-catalog-v2";

/**
 * Etapa 7, grupo 1 (catálogo 2.8.1-proposta): embalagem com código de barras (09.21/46.08, 09.07 alias), conversão de
 * unidade na entrada pela nota (15.13), ficha complementar (09.19/09.20/09.23), conferência fiscal da nota (03.15) e
 * mapa de endereços (41.02). Tudo opcional: sem configurar, o comportamento é o de antes.
 */

const ROOT = path.resolve(__dirname, "..");
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/MODULE_CATALOG/catalogo-modulos-erp-v2.json"), "utf8"));
const node = (code: string) => catalog.items.find((n: any) => n.code === code);

const BOX = "17891000500016"; // DUN-14 da caixa do boné (fictício)

describe("puros", () => {
  it("unidade: sinônimos de UN e comparação", () => {
    expect(normUnit("und")).toBe("UN");
    expect(normUnit("Unid.")).toBe("UN");
    expect(normUnit(" cx ")).toBe("CX");
    expect(sameUnit("UNIDADE", "UN")).toBe(true);
    expect(sameUnit("CX", "UN")).toBe(false);
    expect(packQty(3000, 12000)).toBe(36000);
  });

  it("conferência fiscal: NCM/CEST ausentes ou diferentes; origem só quando o produto tem", () => {
    expect(fiscalDivergences({ ncm: "65050090" }, { ncm: "65050090" })).toEqual([]);
    const d = fiscalDivergences({ ncm: "65050010", cest: "2803800", fiscal: { orig: "1" } }, { ncm: "65050090", cest: null, origin: "0" });
    expect(d.map((x) => x.field)).toEqual(["ncm", "cest", "origin"]);
    expect(d[0].message).toContain("65050010");
    expect(fiscalDivergences({ ncm: "65050090", fiscal: { orig: "2" } }, { ncm: "65050090", origin: null })).toEqual([]);
    expect(fiscalDivergences({ ncm: "00000000" }, { ncm: null })).toEqual([]);
    expect(fiscalDivergences({ ncm: "1" }, null)).toEqual([]);
  });

  it("ciclo de vida: só saindo/fora de linha bloqueiam a sugestão", () => {
    expect(lifecycleBlocksReplenishment(undefined)).toBe(false);
    expect(lifecycleBlocksReplenishment("regular")).toBe(false);
    expect(lifecycleBlocksReplenishment("launch")).toBe(false);
    expect(lifecycleBlocksReplenishment("phase_out")).toBe(true);
    expect(lifecycleBlocksReplenishment("discontinued")).toBe(true);
  });

  it("mapa de endereços: rua → módulo → nível → posição, conflito quando a posição tem mais de um produto", () => {
    const rows = [
      { skuId: "a", sku: "A", name: "Alfa", physical: 1000, location: "A-01-01-1" },
      { skuId: "b", sku: "B", name: "Beta", physical: 2000, location: "A-01-01-1" },
      { skuId: "c", sku: "C", name: "Gama", physical: 3000, location: "A-02-01-1" },
      { skuId: "d", sku: "D", name: "Delta", physical: 0, location: "B-10" },
      { skuId: "e", sku: "E", name: "Sem", physical: 5000, location: null },
    ];
    const map = buildLocationMap(rows);
    expect(map.map((n) => n.key)).toEqual(["A", "B"]);
    expect(map[0].label).toBe("Rua A");
    expect(map[0].itemCount).toBe(3);
    expect(map[0].children.map((n) => n.key)).toEqual(["A-01", "A-02"]);
    expect(map[0].children[0].children[0].children[0].items.map((r) => r.skuId)).toEqual(["a", "b"]);
    expect(locationConflicts(map)).toEqual(["A-01-01-1"]);
    // endereço parcial (B-10) com um produto não é conflito
    expect(map[1].children[0].items.map((r) => r.skuId)).toEqual(["d"]);
  });

  it("PDV sem internet: código da caixa lança as unidades; pacote antigo (sem packs) segue igual", () => {
    const item: OfflineItem = { skuId: "s1", productId: "p1", categoryId: null, name: "Boné", sku: "BON", unitCode: "UN", barcode: "789", extraBarcodes: [], gtin: null, listPrice: 4490, wholesalePrice: null, wholesaleMinQty: null, service: false, packs: [{ barcode: BOX, unit: "CX", factor: 12000 }] };
    const pkg = { items: [item], scale: { enabled: false } } as unknown as OfflinePackage;
    const r = findInPackage(pkg, BOX);
    expect(r.ok && r.qty).toBe(12000);
    expect(findInPackage(pkg, "789")).toMatchObject({ ok: true, qty: 1000 });
    const old = { items: [{ ...item, packs: undefined }], scale: { enabled: false } } as unknown as OfflinePackage;
    expect(findInPackage(old, BOX).ok).toBe(false);
  });
});

describe("integração", () => {
  let store: Store;
  let refs: DemoRefs;
  let admin: Ctx;
  let stockist: Ctx;
  const t0 = "2026-12-10";

  beforeEach(async () => {
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
    stockist = await refs.ctxFor("stockist", "matriz");
  });

  const bone = () => refs.skus["bone-u"];
  const boneProduct = () => store.getOrThrow("products", bone().productId);
  const xml = (number: number, item: { cProd: string; cEAN?: string; uCom?: string; qCom: number; vUnCom: number; ncm?: string; cest?: string }) =>
    buildSampleNfeXml({
      number, issueDate: t0,
      emitter: { cnpj: refs.suppliers.textil.doc, name: refs.suppliers.textil.name, ie: "110042490999" },
      recipient: { cnpj: refs.branches.matriz.doc ?? refs.company.doc, name: refs.company.name },
      items: [{ xProd: "Boné", ...item }],
    });

  it("embalagem: validações do código e auditoria", async () => {
    const p = await boneProduct();
    await expect(saveUnitConversion(admin, { productId: p.id, fromUnit: "CX", toUnit: "UN", factor: 12000, barcode: "123" })).rejects.toThrow(/8 a 14 dígitos/);
    await expect(saveUnitConversion(admin, { productId: p.id, fromUnit: "CX", toUnit: "UN", factor: 1000, barcode: BOX })).rejects.toThrow(/mais de 1 unidade/);
    // código já usado por outro item (código de barras do caderno)
    await expect(saveUnitConversion(admin, { productId: p.id, fromUnit: "CX", toUnit: "UN", factor: 12000, barcode: refs.skus["caderno-u"].barcode })).rejects.toThrow(/já é usado/);
    const c = await saveUnitConversion(admin, { productId: p.id, fromUnit: "CX", toUnit: "UN", factor: 12000, barcode: BOX });
    expect((c as any).barcode).toBe(BOX);
    // o mesmo código em outro produto é recusado
    const caderno = await store.getOrThrow("products", refs.skus["caderno-u"].productId);
    await expect(saveUnitConversion(admin, { productId: caderno.id, fromUnit: "CX", toUnit: "UN", factor: 10000, barcode: BOX })).rejects.toThrow(/já é usado/);
    // salvar sem o campo (formulário antigo) mantém o código
    const again = await saveUnitConversion(admin, { productId: p.id, fromUnit: "CX", toUnit: "UN", factor: 12000 });
    expect((again as any).barcode).toBe(BOX);
    const logs = (await listAll(store, "audit_logs")).filter((l) => l.action === "product.unit_conversion");
    expect(logs.some((l) => String(l.summary).includes(`código da embalagem ${BOX}`))).toBe(true);
  });

  it("PDV e consulta de preços: o código da caixa traz o item e 12 unidades; sem embalagem nada muda", async () => {
    const p = await boneProduct();
    const branchId = refs.branches.matriz.id;
    expect(await packagingByBarcode(store, admin.companyId, BOX)).toBeNull();
    const before = await findSkusByCode(store, { companyId: admin.companyId, branchId, priceTableId: null, code: BOX });
    expect(before.hit).toEqual([]);
    await saveUnitConversion(admin, { productId: p.id, fromUnit: "CX", toUnit: "UN", factor: 12000, barcode: BOX });
    const r = await findSkusByCode(store, { companyId: admin.companyId, branchId, priceTableId: null, code: BOX });
    expect(r.hit.map((k) => k.id)).toEqual([bone().id]);
    expect(r.pack).toMatchObject({ unit: "CX", factor: 12000, productUnit: "UN" });
    // o código do próprio item continua sem embalagem
    const plain = await findSkusByCode(store, { companyId: admin.companyId, branchId, priceTableId: null, code: bone().barcode });
    expect(plain.pack ?? null).toBeNull();
    const price = await lookupPrice(admin, BOX);
    expect(price.found).toBe(true);
    if (price.found) {
      expect(price.pack).toMatchObject({ unit: "CX", qty: 12000 });
      expect(price.pack!.total).toBeGreaterThan(price.price);
    }
  });

  it("entrada pela nota: caixa pelo código converte; unidade diferente sem conversão ligada só avisa; ligada converte", async () => {
    const p = await boneProduct();
    // 1) sem nada configurado: nota em CX com o código do item → quantidade como antes + aviso
    const r1 = await importNfeXml(stockist, { xml: xml(97001, { cProd: "B-1", cEAN: bone().barcode, uCom: "CX", qCom: 2000, vUnCom: 18000 }), withoutOrder: true, allowHomologation: true });
    expect(r1.items[0].conversionFactor).toBe(1000);
    expect(r1.items[0].invoicedQty).toBe(2000);
    expect(r1.items[0].unitNotice).toMatch(/sem conversão cadastrada/);
    // 2) conversão cadastrada mas não ligada para a entrada → ainda só avisa, com o fator sugerido
    await saveUnitConversion(admin, { productId: p.id, fromUnit: "CX", toUnit: "UN", factor: 12000 });
    const r2 = await importNfeXml(stockist, { xml: xml(97002, { cProd: "B-2", cEAN: bone().barcode, uCom: "CX", qCom: 2000, vUnCom: 18000 }), withoutOrder: true, allowHomologation: true });
    expect(r2.items[0].invoicedQty).toBe(2000);
    expect(r2.items[0].unitNotice).toMatch(/1 CX = 12 UN/);
    // 3) ligada → converte (2 CX = 24 UN) e diz que converteu
    await saveUnitConversion(admin, { productId: p.id, fromUnit: "CX", toUnit: "UN", factor: 12000, onReceipt: true });
    const r3 = await importNfeXml(stockist, { xml: xml(97003, { cProd: "B-3", cEAN: bone().barcode, uCom: "CX", qCom: 2000, vUnCom: 18000 }), withoutOrder: true, allowHomologation: true });
    expect(r3.items[0].conversionFactor).toBe(12000);
    expect(r3.items[0].invoicedQty).toBe(24000);
    expect(r3.items[0].unitNotice).toMatch(/convertida/);
    // 4) mesma unidade: sem aviso (como antes)
    const r4 = await importNfeXml(stockist, { xml: xml(97004, { cProd: "B-4", cEAN: bone().barcode, uCom: "un", qCom: 3000, vUnCom: 1500 }), withoutOrder: true, allowHomologation: true });
    expect(r4.items[0].unitNotice ?? null).toBeNull();
    expect(r4.items[0].invoicedQty).toBe(3000);
    // 5) código da caixa na nota → associa ao boné com o fator da embalagem
    await saveUnitConversion(admin, { productId: p.id, fromUnit: "CX", toUnit: "UN", factor: 12000, barcode: BOX, onReceipt: false });
    const r5 = await importNfeXml(stockist, { xml: xml(97005, { cProd: "B-5", cEAN: BOX, uCom: "CX", qCom: 1000, vUnCom: 18000 }), withoutOrder: true, allowHomologation: true });
    expect(r5.items[0].skuId).toBe(bone().id);
    expect(r5.items[0].mapping).toBe("barcode");
    expect(r5.items[0].invoicedQty).toBe(12000);
    expect(r5.items[0].unitNotice).toMatch(/Código da embalagem CX/);
  });

  it("associação manual na conferência: aviso de unidade e conversão ligada aplicada", async () => {
    const p = await boneProduct();
    await saveUnitConversion(admin, { productId: p.id, fromUnit: "CX", toUnit: "UN", factor: 6000, onReceipt: true });
    const r = await importNfeXml(stockist, { xml: xml(97101, { cProd: "ZZ-1", uCom: "CX", qCom: 2000, vUnCom: 9000 }), withoutOrder: true, allowHomologation: true });
    expect(r.items[0].skuId).toBeNull();
    const u = await updateReceipt(stockist, r.id, { items: [{ idx: r.items[0].idx, skuId: bone().id, conversionFactor: 1000 }] });
    expect(u.items[0].conversionFactor).toBe(6000);
    expect(u.items[0].invoicedQty).toBe(12000);
    expect(u.items[0].unitNotice).toMatch(/convertida/);
    expect((await xmlUnitFor(store, bone().id, "UN", 1000)).notice).toBeNull();
  });

  it("conferência fiscal: copia NCM/CEST da nota para o produto, com auditoria; sem permissão recusa", async () => {
    const r = await importNfeXml(stockist, { xml: xml(97201, { cProd: "F-1", cEAN: bone().barcode, qCom: 1000, vUnCom: 1500, ncm: "65050010", cest: "2803800" }), withoutOrder: true, allowHomologation: true });
    const p0 = await boneProduct();
    expect(fiscalDivergences(r.items[0], p0).map((d) => d.field)).toEqual(["ncm", "cest"]);
    await expect(applyNoteFiscalToProduct(await refs.ctxFor("cashier", "matriz"), r.id, r.items[0].idx, ["ncm", "cest"])).rejects.toThrow();
    const patch = await applyNoteFiscalToProduct(admin, r.id, r.items[0].idx, ["ncm"]);
    expect(patch).toEqual({ ncm: "65050010" });
    const p1 = await boneProduct();
    expect(p1.ncm).toBe("65050010");
    expect(p1.cest ?? null).toBeNull();
    const log = (await listAll(store, "audit_logs")).find((l) => l.action === "product.fiscal_from_receipt");
    expect(log?.summary).toContain("NCM 65050090 → 65050010");
    await expect(applyNoteFiscalToProduct(admin, r.id, r.items[0].idx, ["ncm"])).rejects.toThrow(/Nada a atualizar/);
  });

  it("ficha complementar: grava, valida, audita e o ciclo tira da sugestão de compra", async () => {
    const p = await boneProduct();
    await expect(saveProductSheet(admin, p.id, { characteristics: [{ name: "Cor", value: "Azul" }, { name: "cor", value: "Verde" }] })).rejects.toThrow(/repetida/);
    await expect(saveProductSheet(admin, p.id, { heightMm: 0 })).rejects.toThrow(/milímetros/);
    await expect(saveProductSheet(admin, p.id, { lifecycle: "xx" })).rejects.toThrow(/inválido/);
    const branchId = refs.branches.matriz.id;
    const before = await computeBranchReplenishment(store, admin.companyId, { branchId });
    expect(before.some((r) => r.skuId === bone().id)).toBe(true);
    await saveProductSheet(admin, p.id, { characteristics: [{ name: "Cor", value: "Azul" }, { name: "", value: "x" }], heightMm: 120, widthMm: 200, lengthMm: 250, lifecycle: "discontinued" });
    const p1 = await boneProduct();
    expect(p1.characteristics).toEqual([{ name: "Cor", value: "Azul" }]);
    expect([p1.heightMm, p1.widthMm, p1.lengthMm, p1.lifecycle]).toEqual([120, 200, 250, "discontinued"]);
    const after = await computeBranchReplenishment(store, admin.companyId, { branchId });
    expect(after.some((r) => r.skuId === bone().id)).toBe(false);
    expect(after.length).toBe(before.length - 1);
    expect((await listAll(store, "audit_logs")).some((l) => l.action === "product.sheet")).toBe(true);
    await expect(saveProductSheet(await refs.ctxFor("cashier", "matriz"), p.id, { lifecycle: "regular" })).rejects.toThrow();
  });
});

describe("catálogo 2.8.1-proposta", () => {
  it("versão nova; itens prontos viram OP; 09.07 é alias do 46.08; nenhuma unidade muda", () => {
    expect(String(CATALOG_V2_VERSION).split("-")[0].split(".").map(Number).reduce((a, n) => a * 1000 + n, 0)).toBeGreaterThanOrEqual(2008001); // 2.8.1-proposta ou maior
    expect(String(catalog.catalogVersion).split("-")[0].split(".").map(Number).reduce((a: number, n: number) => a * 1000 + n, 0)).toBeGreaterThanOrEqual(2008001);
    for (const c of ["09.21", "15.13", "46.08", "09.19", "09.20", "09.23", "03.15", "41.02"]) expect(node(c).devStatus).toBe("OP");
    expect(node("09.07").aliasOf).toBe("46.08");
    expect(ALIAS_OF["09.07"]).toBe("46.08");
    expect(catalog.items.filter((n: any) => n.commercialUnit).length).toBe(73);
    expect(modulesForPath("/estoque/enderecos/mapa")?.modules).toContain("estoque.gestao");
  });
});
