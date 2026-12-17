import { describe, it, expect, beforeEach } from "vitest";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { listAll } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { QTY } from "@/lib/money";
import { openSession } from "@/domain/cash";
import { finalizeSale, type FinalizeSaleInput } from "@/domain/sales";
import { seed as seedLots } from "@/domain/seed/modules/lots";
import { createInventory } from "@/domain/inventory";
import { DEFAULT_ROLES, SPECIAL_ACTIONS } from "@/lib/permissions";
import { MODULES_CATALOG } from "@/lib/modules/catalog";
import { NAV } from "@/components/shell/nav";
import {
  compareLocation, computeTurnover, cycleStatus, lotQtyInMovement, normalizeCycleConfig, normalizeLocation, turnoverBand,
} from "@/domain/stock-analysis-calc";
import { cycleCountPlan, locationList, lotPolicy, lotTrace, saveCycleConfig, saveLotPolicy, setSkuLocation, turnoverReport } from "@/domain/stock-analysis";
import { availableMap, balanceId, postMovements } from "@/domain/stock";
import { createWarehouse } from "@/domain/warehouses";
import { warehouseType, receivesGoods, canBeDefaultWarehouse } from "@/domain/warehouse-rules";
import { allocateExit, sortFifo } from "@/domain/lot-calc";

describe("análises de estoque — regras puras", () => {
  it("giro: estoque médio dia a dia, custo vendido líquido de devolução e dias de estoque", () => {
    // 10 un. o período todo (10 dias), venda de 4 no meio e devolução de 1: média = 10×5 + 6×2 + 7×3 → /10
    const r = computeTurnover({
      currentQty: 7 * QTY, avgCost: 1000, start: "2026-12-01T00:00:00Z", end: "2026-12-11T00:00:00Z",
      movements: [
        { qty: -4 * QTY, type: "sale", totalCost: 4000, occurredAt: "2026-12-06T00:00:00Z" },
        { qty: 1 * QTY, type: "return", totalCost: 1000, occurredAt: "2026-12-08T00:00:00Z" },
        { qty: 5 * QTY, type: "purchase", totalCost: 5000, occurredAt: "2026-11-01T00:00:00Z" }, // fora do período
      ],
    });
    expect(r.startQty).toBe(10 * QTY);
    expect(r.avgQty).toBe(Math.round(((10 * 5 + 6 * 2 + 7 * 3) / 10) * QTY));
    expect(r.cogs).toBe(3000);
    expect(r.soldQty).toBe(3 * QTY);
    expect(r.avgValue).toBe(8300);
    expect(r.turns).toBeCloseTo(0.36, 2);
    expect(r.daysOfStock).toBe(Math.round((8300 * 10) / 3000));
    expect(turnoverBand(r)).toBe("fast"); // 0,36× em 10 dias ≈ 13× ao ano
    expect(turnoverBand({ turnsYear: null, avgQty: 5, cogs: 0 })).toBe("stopped");
    expect(turnoverBand({ turnsYear: 20, avgQty: 5, cogs: 1 })).toBe("fast");
    expect(turnoverBand({ turnsYear: null, avgQty: 0, cogs: 0 })).toBe("none");
  });

  it("contagem cíclica por classe; regra validada", () => {
    expect(cycleStatus({ abc: "A", lastCount: null, today: "2026-12-17" })).toMatchObject({ due: true, overdueDays: null });
    expect(cycleStatus({ abc: "A", lastCount: "2026-11-01T10:00:00Z", today: "2026-12-17" })).toMatchObject({ every: 30, dueDate: "2026-12-01", overdueDays: 16, due: true });
    expect(cycleStatus({ abc: "C", lastCount: "2026-11-01", today: "2026-12-17" })).toMatchObject({ every: 90, due: false });
    expect(normalizeCycleConfig({ daysA: "15", daysB: 0, daysC: 9999 })).toEqual({ daysA: 15, daysB: 60, daysC: 90 });
  });

  it("endereço normalizado e ordem de separação", () => {
    expect(normalizeLocation(" a 3 2 1 ")).toBe("A-03-02-01");
    expect(normalizeLocation("B-12")).toBe("B-12");
    expect(normalizeLocation("")).toBeNull();
    expect(normalizeLocation("A-1-2-3-4")).toBe(false);
    expect(normalizeLocation("RUA@1")).toBe(false);
    expect(["A-10", "A-02", null, "B-01"].sort(compareLocation)).toEqual(["A-02", "A-10", "B-01", null]);
  });

  it("lote no movimento: lote único ou divisão (sentido do movimento)", () => {
    expect(lotQtyInMovement({ qty: -3000, lot: "l-a" }, "L-A")).toBe(-3000);
    expect(lotQtyInMovement({ qty: -5000, lot: "L-A", lots: [{ lot: "L-A", qty: -2000 }, { lot: "L-B", qty: -3000 }] }, "L-B")).toBe(-3000);
    // reenquadramento do inventário (quantidade 0): um lote sai, outro entra
    expect(lotQtyInMovement({ qty: 0, lots: [{ lot: "X", qty: -5000 }, { lot: "Y", qty: 5000 }] }, "X")).toBe(-5000);
    expect(lotQtyInMovement({ qty: 1000, lot: "X" }, "L-A")).toBe(0);
  });
});

describe("análises de estoque — serviço", () => {
  let store: MemoryStore;
  let refs: DemoRefs;
  let admin: Ctx;
  let cashier: Ctx;
  let manager: Ctx;
  let iogurte: Doc;
  const wh = () => refs.warehouses["matriz-main"].id;

  beforeEach(async () => {
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
    cashier = await refs.ctxFor("cashier", "matriz");
    manager = await refs.ctxFor("manager", "matriz");
    await openSession(cashier, { terminalId: refs.terminals.cx1.id, openingFund: 10000 });
    await seedLots(refs);
    iogurte = (await listAll(store, "skus", { filters: [["eq", "sku", "IOGURTE"]] }))[0];
  });

  it("permissões próprias no catálogo, perfis e menu", async () => {
    for (const k of ["stock.analysis", "stock.locations"]) {
      expect(SPECIAL_ACTIONS.some((a) => a.key === k)).toBe(true);
      expect(MODULES_CATALOG.find((m) => m.key === "estoque.gestao")!.surfaces.permissions).toContain(k);
      for (const r of ["admin", "manager", "stockist"]) expect(DEFAULT_ROLES.find((x) => x.key === r)!.actions).toContain(k);
    }
    expect(DEFAULT_ROLES.find((x) => x.key === "cashier")!.actions).not.toContain("stock.analysis");
    const hrefs = NAV.flatMap((g) => g.items).map((i) => i.href);
    for (const h of ["/estoque/giro", "/estoque/enderecos", "/estoque/contagem-ciclica", "/estoque/rastreio-lote"]) expect(hrefs).toContain(h);
    await expect(turnoverReport(cashier, {})).rejects.toThrow();
    await expect(lotTrace(cashier, { lot: "L-A" })).rejects.toThrow();
    await expect(setSkuLocation(cashier, { warehouseId: wh(), skuId: iogurte.id, location: "A-1" })).rejects.toThrow();
  });

  it("rastreio do lote: venda ao cliente identificado aparece com o documento; auditado", async () => {
    const customer = (await listAll(store, "customers", { filters: [["eq", "companyId", refs.company.id]] }))[0];
    await finalizeSale(cashier, {
      idemKey: "lot-sale", terminalId: refs.terminals.cx1.id, customerId: customer.id, items: [{ skuId: iogurte.id, qty: 2 * QTY, lot: "L-B" }],
      payments: [{ methodId: refs.methods.dinheiro.id, amount: 898, received: 898 }],
    } as FinalizeSaleInput);
    const t = await lotTrace(manager, { lot: "l-b" });
    const sale = t.rows.find((r) => r.originType === "sale")!;
    expect(sale).toMatchObject({ qty: -2 * QTY, partyName: customer.name });
    expect(sale.documentLabel).toMatch(/^Venda nº/);
    expect(t.customersReached).toBe(1);
    expect(t.onHand.some((h) => h.qty > 0)).toBe(true);
    expect((await listAll(store, "audit_logs", { filters: [["eq", "action", "lot.trace"]] })).length).toBe(1);
    await expect(lotTrace(manager, { lot: " " })).rejects.toThrow(/lote/);
  });

  it("giro e disponibilidade futura: vendas entram no custo vendido; itens sem movimento não quebram", async () => {
    await finalizeSale(cashier, { idemKey: "g1", terminalId: refs.terminals.cx1.id, items: [{ skuId: refs.skus["bone-u"].id, qty: 3 * QTY }], payments: [{ methodId: refs.methods.dinheiro.id, amount: 3 * 4490, received: 3 * 4490 }] } as FinalizeSaleInput);
    const r = await turnoverReport(manager, { days: 30 });
    const bone = r.rows.find((x) => x.skuId === refs.skus["bone-u"].id)!;
    expect(bone.cogs).toBeGreaterThan(0);
    expect(bone.soldQty).toBe(3 * QTY);
    expect(bone.futureAvailable).toBe(bone.available + bone.incoming);
    expect(r.totals.cogs).toBeGreaterThanOrEqual(bone.cogs);
    await expect(turnoverReport(await refs.ctxFor("admin", null), {})).rejects.toThrow(/filial/);
  });

  it("endereçamento: normaliza, audita, recusa inválido e outro depósito; inventário por localização usa o endereço", async () => {
    const b = await setSkuLocation(manager, { warehouseId: wh(), skuId: iogurte.id, location: "a 3 2" });
    expect(b.location).toBe("A-03-02");
    await expect(setSkuLocation(manager, { warehouseId: wh(), skuId: iogurte.id, location: "A/B/C/D/E" })).rejects.toThrow(/inválido/);
    await expect(setSkuLocation(manager, { warehouseId: refs.warehouses["shopping-main"].id, skuId: iogurte.id, location: "A-1" })).rejects.toThrow(/filial/);
    const list = await locationList(manager, { warehouseId: wh() });
    expect(list.rows[0]).toMatchObject({ skuId: iogurte.id, location: "A-03-02" });
    expect((await listAll(store, "audit_logs", { filters: [["eq", "action", "location.set"]] })).length).toBe(1);
    const inv = await createInventory(admin, { warehouseId: wh(), scope: "location", location: "a-03" });
    expect(inv.itemsCount).toBe(1);
  });

  it("contagem cíclica: todos vencidos sem inventário; regra auditada; inventário só com os itens escolhidos", async () => {
    const plan = await cycleCountPlan(manager, { warehouseId: wh() });
    expect(plan.rows.length).toBeGreaterThan(0);
    expect(plan.dueCount).toBe(plan.rows.length); // nunca contados
    const cfg = await saveCycleConfig(manager, { daysA: 7, daysB: 14, daysC: 21 });
    expect(cfg).toEqual({ daysA: 7, daysB: 14, daysC: 21 });
    expect((await cycleCountPlan(manager, { warehouseId: wh() })).cfg).toEqual(cfg);
    const two = plan.rows.slice(0, 2).map((r) => r.skuId);
    const inv = await createInventory(admin, { warehouseId: wh(), scope: "skus", skuIds: two });
    expect(inv.itemsCount).toBe(2);
    expect(inv.skuIds).toEqual(two); // guardados para a retomada da abertura
    await expect(createInventory(admin, { warehouseId: refs.warehouses["matriz-main"].id, scope: "skus", skuIds: [] }, { id: "x-empty" })).rejects.toThrow(/itens/);
  });

  it("quarentena (10.24): depósito fora do disponível, recebe compra, não vira padrão", async () => {
    const q = await createWarehouse(manager, refs.branches.matriz.id, { name: "Quarentena", code: "QUAR", type: "quarantine" });
    expect(q).toMatchObject({ kind: "blocked", purpose: "quarantine" });
    expect(warehouseType(q)).toBe("quarantine");
    expect(receivesGoods(q)).toBe(true);
    expect(canBeDefaultWarehouse(q)).toBe(false);
    const sku = refs.skus["bone-u"].id;
    const before = (await availableMap(store, refs.branches.matriz.id, [sku])).get(sku)!.available;
    await postMovements(admin, [{ warehouseId: q.id, skuId: sku, qty: 5 * QTY, type: "manual_in", unitCost: 1000, idemKey: "quar-in" }]);
    expect((await store.getOrThrow("stock_balances", balanceId(q.id, sku))).physical).toBe(5 * QTY);
    expect((await availableMap(store, refs.branches.matriz.id, [sku])).get(sku)!.available).toBe(before);
  });

  it("FIFO (10.29): opcional, auditado; com FIFO sai o lote que chegou primeiro, mesmo vencendo depois", async () => {
    expect(sortFifo([{ lot: "B", expiry: "2027-01-01" }, { lot: "A", expiry: "2026-12-30" }, { lot: "Z", expiry: null }], ["B", "A"]).map((l) => l.lot)).toEqual(["B", "A", "Z"]);
    const lots = [{ lot: "NOVO", expiry: "2026-12-20", qty: 1000 }, { lot: "VELHO", expiry: "2027-06-01", qty: 1000 }];
    expect(allocateExit(lots, 2000, 1000, null, "2026-12-17")[0].lot).toBe("NOVO"); // FEFO de sempre
    expect(allocateExit(lots, 2000, 1000, null, "2026-12-17", ["VELHO", "NOVO"])[0].lot).toBe("VELHO");

    // lote que chega por último mas vence antes de todos
    const soon = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    await postMovements(admin, [{ warehouseId: wh(), skuId: iogurte.id, qty: 5 * QTY, type: "manual_in", unitCost: 200, idemKey: "late-lot", lot: "L-NOVO", lotExpiry: soon }]);
    const out = async (k: string) => (await postMovements(admin, [{ warehouseId: wh(), skuId: iogurte.id, qty: -1 * QTY, type: "manual_out", idemKey: k }]))[0];
    expect((await out("fefo-out")).lots[0].lot).toBe("L-NOVO");
    expect(await lotPolicy(manager)).toBe("fefo");
    await expect(saveLotPolicy(cashier, "fifo")).rejects.toThrow();
    await expect(saveLotPolicy(manager, "lifo")).rejects.toThrow(/FEFO ou FIFO/);
    await saveLotPolicy(manager, "fifo");
    expect((await out("fifo-out")).lots[0].lot).not.toBe("L-NOVO");
    expect((await listAll(store, "audit_logs", { filters: [["eq", "action", "lot.policy"]] })).length).toBe(1);
  });
});
