import { describe, it, expect, beforeEach } from "vitest";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { seed as seedScale, SCALE_DEMO_LABELS } from "@/domain/seed/modules/scale";
import { detId, listAll } from "@/lib/db";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { QTY } from "@/lib/money";
import { prepareSale } from "@/domain/sales";
import { savePrice } from "@/domain/pricing";
import { savePromotion } from "@/domain/promotions";
import { takeBaseline } from "@/domain/modules/baseline";
import { applyChanges } from "@/domain/modules/changes";
import {
  PRICE_CHECK_MODULE, QUERIES_PER_MINUTE, PAIR_ATTEMPTS_PER_MINUTE, createPriceCheckDevice, deviceFromToken, deviceLookup, deviceStatus, deviceCtx,
  listPriceCheckDevices, lookupPrice, moduleOpen, pairDevice, pairingCodeHash, pdvQuote, priceCheckSettings, renewPairingCode, revokePriceCheckDevice,
  savePriceCheckSettings, renamePriceCheckDevice, purgeRateRows, normalizePairingCode,
} from "@/domain/price-check";

/**
 * Consulta de preços (46.11): pareamento seguro do aparelho e a regra de ouro — o preço mostrado é exatamente o que o
 * PDV cobraria de um cliente não identificado naquela filial e naquele momento.
 */
let store: MemoryStore;
let refs: DemoRefs;
let admin: Ctx;
let cashier: Ctx;

const MEIA = "7891000400012"; // R$ 29,90 — atacado R$ 23,90 a partir de 12
const CADERNO = "7891000600013"; // R$ 24,90 — atacado R$ 19,90 a partir de 20

/** Total que o PDV calcula para a venda (cliente não identificado, terminal da matriz). */
async function pdvTotal(skuId: string, qty: number) {
  const p = await prepareSale(cashier, { idemKey: `t-${skuId}-${qty}-${Math.random()}`, terminalId: refs.terminals.cx1.id, items: [{ skuId, qty }], payments: [] } as any);
  return p.calc.total;
}

async function pairedDevice(branchKey = "matriz", name = "Totem corredor 1") {
  const { device, code } = await createPriceCheckDevice(admin, { branchId: refs.branches[branchKey].id, name });
  const r = await pairDevice(store, { code: code!, origin: "https://erp.test", userAgent: "tablet" });
  return { device: r.device, token: r.token, code: code! };
}

async function found(code: string, ctx?: Ctx) {
  const d = (await pairedDevice()).device;
  const r = await lookupPrice(ctx ?? deviceCtx(store, d), code);
  if (!r.found) throw new Error(`não encontrado: ${r.message}`);
  return r;
}

beforeEach(async () => {
  store = freshStore();
  refs = await seedBase(store);
  admin = await refs.ctxFor("admin", "matriz");
  cashier = await refs.ctxFor("cashier", "matriz");
});

describe("pareamento do aparelho", () => {
  it("código de uso único: mostrado uma vez, guardado só como hash, e o token também só como hash", async () => {
    const { device, code } = await createPriceCheckDevice(admin, { branchId: refs.branches.matriz.id, name: "Totem 1" });
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(device.pairingCodeHash).toBe(pairingCodeHash(code!));
    expect(JSON.stringify(device)).not.toContain(normalizePairingCode(code!));
    expect(deviceStatus(device as any)).toBe("pending");

    const { token, device: paired } = await pairDevice(store, { code: code!.toLowerCase(), origin: "o", userAgent: "ua" });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(paired.status).toBe("active");
    expect(paired.pairingCodeHash).toBeNull();
    expect(JSON.stringify(await store.get("price_check_devices", device.id))).not.toContain(token);
    expect((await deviceFromToken(store, token))?.id).toBe(device.id);

    // o mesmo código não serve de novo
    await expect(pairDevice(store, { code: code!, origin: "o" })).rejects.toThrow(/não encontrado/);
    // nenhuma auditoria guarda o token ou o código
    const audits = JSON.stringify(await listAll(store, "audit_logs", {}));
    expect(audits).not.toContain(token);
    expect(audits).not.toContain(normalizePairingCode(code!));
    expect(audits).toContain("pricecheck.create");
    expect(audits).toContain("pricecheck.pair");
  });

  it("criação idempotente pela chave do formulário", async () => {
    const a = await createPriceCheckDevice(admin, { branchId: refs.branches.matriz.id, name: "Totem", idemKey: "k1" });
    const b = await createPriceCheckDevice(admin, { branchId: refs.branches.matriz.id, name: "Totem", idemKey: "k1" });
    expect(b.device.id).toBe(a.device.id);
    expect(b.code).toBeNull();
    expect((await listPriceCheckDevices(admin)).length).toBe(1);
  });

  it("código errado, vencido ou de formato inválido não pareia; novo código invalida o anterior", async () => {
    const { device, code } = await createPriceCheckDevice(admin, { branchId: refs.branches.matriz.id, name: "Totem" });
    await expect(pairDevice(store, { code: "ABCD", origin: "o" })).rejects.toThrow(/inválido/);
    await expect(pairDevice(store, { code: "ZZZZ-ZZZZ", origin: "o" })).rejects.toThrow(/não encontrado/);
    const renewed = await renewPairingCode(admin, device.id);
    expect(renewed.code).not.toBe(code);
    await expect(pairDevice(store, { code: code!, origin: "o" })).rejects.toThrow(/não encontrado/);
    await store.update("price_check_devices", device.id, { pairingExpiresAt: new Date(Date.now() - 1000).toISOString() });
    await expect(pairDevice(store, { code: renewed.code, origin: "o" })).rejects.toThrow(/vencido/);
  });

  it("duas tentativas simultâneas com o mesmo código: só uma pareia", async () => {
    const { code } = await createPriceCheckDevice(admin, { branchId: refs.branches.matriz.id, name: "Totem" });
    const r = await Promise.allSettled([pairDevice(store, { code: code!, origin: "a" }), pairDevice(store, { code: code!, origin: "b" })]);
    expect(r.filter((x) => x.status === "fulfilled").length).toBe(1);
  });

  it("módulo desligado: pareamento recusado sem gastar o código", async () => {
    const { device, code } = await createPriceCheckDevice(admin, { branchId: refs.branches.matriz.id, name: "Totem" });
    await takeBaseline(store, refs.company.id);
    await applyChanges(store, { companyId: refs.company.id, changes: [{ module: PRICE_CHECK_MODULE, action: "disable" }], mode: "enforced" }, { actor: "teste", actorType: "interos" as const, reason: "teste" });
    await expect(pairDevice(store, { code: code!, origin: "o" })).rejects.toThrow(/não está habilitada/);
    const d = await store.get("price_check_devices", device.id);
    expect(d!.status).toBe("pending");
    expect(d!.tokenHash ?? null).toBeNull();
  });

  it("limite de tentativas de pareamento por origem", async () => {
    for (let i = 0; i < PAIR_ATTEMPTS_PER_MINUTE; i++) await expect(pairDevice(store, { code: "ZZZZ-ZZZZ", origin: "x" })).rejects.toThrow(/não encontrado/);
    await expect(pairDevice(store, { code: "ZZZZ-ZZZZ", origin: "x" })).rejects.toThrow(/Muitas tentativas/);
    // outra origem não é afetada
    await expect(pairDevice(store, { code: "ZZZZ-ZZZZ", origin: "y" })).rejects.toThrow(/não encontrado/);
    // a limpeza só apaga janelas vencidas
    expect(await purgeRateRows(store)).toBe(0);
    expect(await purgeRateRows(store, Date.now() + 2 * 3600_000)).toBeGreaterThan(0);
  });

  it("revogar corta o aparelho na hora e fica auditado; renomear também", async () => {
    const { device, token } = await pairedDevice();
    await renamePriceCheckDevice(admin, device.id, "Totem entrada");
    await revokePriceCheckDevice(admin, device.id, "aparelho perdido");
    expect(await deviceFromToken(store, token)).toBeNull();
    const d = await store.get("price_check_devices", device.id);
    expect(d!.status).toBe("revoked");
    expect(d!.tokenHash).toBeNull();
    const actions = (await listAll(store, "audit_logs", {})).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["pricecheck.update", "pricecheck.revoke"]));
    expect(await deviceFromToken(store, "x".repeat(43))).toBeNull();
    expect(await deviceFromToken(store, "curto")).toBeNull();
  });

  it("só quem tem a permissão própria gerencia os aparelhos", async () => {
    await expect(createPriceCheckDevice(cashier, { branchId: refs.branches.matriz.id, name: "x" })).rejects.toThrow();
    await expect(listPriceCheckDevices(cashier)).rejects.toThrow();
    await expect(savePriceCheckSettings(cashier, refs.branches.matriz.id, { availability: "simple" })).rejects.toThrow();
  });
});

describe("regra de ouro: consulta = PDV", () => {
  it("preço de varejo igual ao do PDV", async () => {
    const r = await found(MEIA);
    expect(r.price).toBe(2990);
    expect(r.price).toBe(await pdvTotal(r.skuId, QTY));
    expect(r.regularPrice).toBeNull();
    expect(r.promo).toBeNull();
  });

  it("atacado por quantidade: o preço unitário mostrado é o que o PDV cobra na quantidade mínima", async () => {
    const r = await found(MEIA);
    const w = r.offers.find((o) => o.kind === "wholesale")!;
    expect(w.minQty).toBe(12 * QTY);
    expect(w.total).toBe(await pdvTotal(r.skuId, 12 * QTY));
    expect(w.unitPrice).toBe(2390);
  });

  it("promoção vigente: preço de/por, nome e validade iguais ao PDV", async () => {
    const sku = refs.skus["caderno-u"];
    await savePromotion(admin, { name: "Volta às aulas", kind: "min_qty", scope: "sku", targetIds: [sku.id], minQty: 1000, percentBps: 1000, validTo: "2099-12-31" });
    const r = await found(CADERNO);
    expect(r.price).toBe(await pdvTotal(sku.id, QTY));
    expect(r.price).toBe(2241);
    expect(r.regularPrice).toBe(2490);
    expect(r.promo).toEqual({ name: "Volta às aulas", validTo: "2099-12-31" });
  });

  it("leve 3 pague 2: oferta conferida pelo PDV", async () => {
    const sku = refs.skus["meia-u"];
    await savePromotion(admin, { name: "L3P2", kind: "buy_x_pay_y", scope: "sku", targetIds: [sku.id], buyQty: 3000, payQty: 2000 });
    const r = await found(MEIA);
    expect(r.price).toBe(await pdvTotal(sku.id, QTY));
    const o = r.offers.find((x) => x.kind === "buy_x_pay_y")!;
    expect(o.minQty).toBe(3000);
    expect(o.total).toBe(await pdvTotal(sku.id, 3000));
    expect(o.total).toBe(5980);
  });

  it("promoção vencida ou de outra filial não aparece", async () => {
    const sku = refs.skus["caderno-u"];
    await savePromotion(admin, { name: "Antiga", kind: "min_qty", scope: "sku", targetIds: [sku.id], minQty: 1000, percentBps: 5000, validFrom: "2020-01-01", validTo: "2020-01-31" });
    await savePromotion(admin, { name: "Shopping", kind: "min_qty", scope: "sku", targetIds: [sku.id], minQty: 1000, percentBps: 5000, branchId: refs.branches.shopping.id });
    const r = await found(CADERNO);
    expect(r.price).toBe(2490);
    expect(r.price).toBe(await pdvTotal(sku.id, QTY));
    expect(r.promo).toBeNull();
  });

  it("tabela da filial com preço específico e vigência: segue o PDV", async () => {
    const sku = refs.skus["caderno-u"];
    const table = refs.branches.matriz.defaultPriceTableId ?? refs.priceTables.varejo.id;
    await savePrice(admin, { priceTableId: table, skuId: sku.id, branchId: refs.branches.matriz.id, price: 2290, validFrom: "2020-01-01", validTo: "2099-12-31" });
    await savePrice(admin, { priceTableId: table, skuId: sku.id, branchId: refs.branches.matriz.id, price: 1990, validFrom: "2099-01-01" });
    const r = await found(CADERNO);
    expect(r.price).toBe(await pdvTotal(sku.id, QTY));
    expect(r.price).toBe(2290);
    // outra filial continua com o preço geral
    const shop = (await pairedDevice("shopping", "Totem shopping")).device;
    const s = await lookupPrice(deviceCtx(store, shop), CADERNO);
    expect(s.found && s.price).toBe(2490);
  });

  it("etiqueta de balança: produto, preço por kg e total da etiqueta como no PDV", async () => {
    await seedScale(refs);
    const r = await found(SCALE_DEMO_LABELS.mussarela750g);
    expect(r.unitCode).toBe("KG");
    expect(r.price).toBe(4990);
    expect(r.scale).toEqual({ qty: 750, total: await pdvTotal(r.skuId, 750) });
    expect(r.scale!.total).toBe(3743);
  });
});

describe("o que a consulta mostra e esconde", () => {
  it("nunca expõe quantidade em estoque, custo, margem ou fornecedor", async () => {
    await savePriceCheckSettings(admin, refs.branches.matriz.id, { availability: "simple" });
    const r = await found(MEIA);
    expect(r.availability).toBe("available");
    const keys = Object.keys(r);
    for (const k of ["cost", "unitCost", "margin", "marginBps", "supplierId", "supplier", "qty", "onHand", "available", "stock"]) expect(keys).not.toContain(k);
    expect(JSON.stringify(r)).not.toMatch(/"cost"|supplier|onHand|marginBps/);
  });

  it("disponibilidade desligada por padrão; 'consulte um vendedor' quando não há saldo", async () => {
    expect((await priceCheckSettings(store, refs.company.id, refs.branches.matriz.id)).availability).toBe("off");
    expect((await found(MEIA)).availability).toBeNull();
    await savePriceCheckSettings(admin, refs.branches.matriz.id, { availability: "simple" });
    const vela = (await found("7891000800024")); // sem saldo
    expect(vela.availability).toBe("ask");
  });

  it("código desconhecido, inválido ou de outra empresa: mensagem amigável", async () => {
    const d = (await pairedDevice()).device;
    const ctx = deviceCtx(store, d);
    for (const c of ["0000000000000", "<script>", "", "x".repeat(80)]) {
      const r = await lookupPrice(ctx, c);
      expect(r.found).toBe(false);
    }
    const other = { ...d, companyId: detId("outra", "company") } as typeof d;
    const r = await lookupPrice(deviceCtx(store, other), MEIA).catch(() => ({ found: false }));
    expect(r.found).toBe(false);
  });

  it("limite de consultas por aparelho e contador de consultas", async () => {
    const { device } = await pairedDevice();
    for (let i = 0; i < QUERIES_PER_MINUTE; i++) await deviceLookup(store, device, "0000000000000");
    const r = await deviceLookup(store, device, MEIA);
    expect(r.found).toBe(false);
    expect((r as any).code).toBe("rate_limited");
    expect((await store.get("price_check_devices", device.id))!.queries).toBe(QUERIES_PER_MINUTE);
  });

  it("pdvQuote e prepareSale concordam também em quantidades quebradas", async () => {
    const sku = refs.skus["meia-u"];
    const d = (await pairedDevice()).device;
    for (const q of [1000, 2000, 11000, 12000, 25000]) expect((await pdvQuote(deviceCtx(store, d), sku.id, q)).total).toBe(await pdvTotal(sku.id, q));
  });
});

describe("módulo e acesso", () => {
  it("módulo desligado na empresa fecha a consulta", async () => {
    expect(await moduleOpen(store, refs.company.id)).toBe(true);
    await takeBaseline(store, refs.company.id);
    await applyChanges(store, { companyId: refs.company.id, changes: [{ module: PRICE_CHECK_MODULE, action: "disable" }], mode: "enforced" }, { actor: "teste", actorType: "interos" as const, reason: "teste" });
    expect(await moduleOpen(store, refs.company.id)).toBe(false);
  });

  it("configuração da tela por filial é normalizada e auditada", async () => {
    const s = await savePriceCheckSettings(admin, refs.branches.matriz.id, { title: "Loja Centro", messages: ["a", "b", "c", "d", "e", "f", "g"], idleSeconds: 999, availability: "simple" });
    expect(s.messages.length).toBeLessThanOrEqual(5);
    expect(s.idleSeconds).toBeLessThanOrEqual(60);
    expect((await priceCheckSettings(store, refs.company.id, refs.branches.shopping.id)).availability).toBe("off");
    expect((await listAll(store, "audit_logs", {})).some((a) => a.action === "pricecheck.settings")).toBe(true);
  });
});
