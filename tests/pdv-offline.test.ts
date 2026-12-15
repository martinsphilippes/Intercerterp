import { describe, it, expect, beforeEach } from "vitest";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { seed as seedScale, SCALE_DEMO_LABELS } from "@/domain/seed/modules/scale";
import { detId, listAll } from "@/lib/db";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { QTY } from "@/lib/money";
import { closeSession, openSession } from "@/domain/cash";
import { prepareSale } from "@/domain/sales";
import { savePrice } from "@/domain/pricing";
import { savePromotion } from "@/domain/promotions";
import {
  MAX_SYNC_BATCH, buildOfflinePackage, isOfflineMethod, listOfflineSales, offlineBlockReason, offlinePendingCount, resolveOfflineSale, savePdvOfflineSettings,
  syncOfflineBatch, syncOfflineSale,
} from "@/domain/pdv-offline";
import { findInPackage, newOfflineIdemKey, offlineTotals, packageState, searchPackage, type OfflinePackage, type OfflineSale } from "@/domain/pdv-offline-calc";

/**
 * PDV sem internet (07.18): pacote do caixa, venda no aparelho com a mesma conta do PDV, sincronização idempotente e
 * pendências para o gerente. Nada é gravado em silêncio com preço diferente do PDV.
 */
let store: MemoryStore;
let refs: DemoRefs;
let admin: Ctx;
let cashier: Ctx;
let terminalId: string;

const withActions = (c: Ctx, ...actions: string[]): Ctx => ({ ...c, user: { ...c.user, actions: [...(c.user.actions ?? []), ...actions] } as Ctx["user"] });
const MEIA = "7891000400012";
const CADERNO = "7891000600013";

async function pkg(): Promise<OfflinePackage> {
  return buildOfflinePackage(cashier, terminalId);
}

function sale(p: OfflinePackage, lines: Array<{ code: string; qty?: number }>, opts: { methodId?: string; at?: Date; total?: number; cpf?: string } = {}): OfflineSale {
  const items = lines.map((l) => {
    const f = findInPackage(p, l.code);
    if (!f.ok) throw new Error(f.error);
    return { skuId: f.item.skuId, qty: l.qty ?? f.qty, scale: f.scale };
  });
  const at = opts.at ?? new Date();
  const total = opts.total ?? offlineTotals(p, items, at).total;
  return {
    idemKey: newOfflineIdemKey(), packageId: p.id, terminalId: p.terminalId, occurredAt: at.toISOString(), items, expectedTotal: total, cpfOnInvoice: opts.cpf ?? null,
    payments: [{ methodId: opts.methodId ?? refs.methods.dinheiro.id, amount: total, received: total }],
  };
}

beforeEach(async () => {
  store = freshStore();
  refs = await seedBase(store);
  admin = await refs.ctxFor("admin", "matriz");
  cashier = withActions(await refs.ctxFor("cashier", "matriz"), "pdv.offline");
  terminalId = refs.terminals.cx1.id;
  await openSession(cashier, { terminalId, openingFund: 10000 });
  await savePdvOfflineSettings(admin, refs.branches.matriz.id, { enabled: true });
});

describe("pacote do caixa", () => {
  it("desligado por padrão; só com permissão própria e caixa aberto pelo próprio operador", async () => {
    expect(await offlineBlockReason(store, refs.company.id, refs.branches.shopping.id)).toMatch(/não está ligada/);
    const plain = await refs.ctxFor("cashier", "matriz");
    await expect(buildOfflinePackage(plain, terminalId)).rejects.toThrow();
    await expect(savePdvOfflineSettings(plain, refs.branches.matriz.id, { enabled: false })).rejects.toThrow();
    const other = withActions(await refs.ctxFor("manager", "matriz"), "pdv.offline");
    await expect(buildOfflinePackage(other, terminalId)).rejects.toThrow(/outro operador/);
  });

  it("filial com NFC-e real fica bloqueada (só na fase 3)", async () => {
    const cfg = (await listAll(store, "fiscal_configs", {})).find((c) => c.branchId === refs.branches.matriz.id)!;
    await store.update("fiscal_configs", cfg.id, { provider: "sefaz" });
    await expect(pkg()).rejects.toThrow(/NFC-e de verdade/);
  });

  it("leva preço, atacado, promoções, balança e só meios aceitos sem internet; vale 24 h; auditado", async () => {
    await seedScale(refs);
    const p = await pkg();
    expect(Date.parse(p.expiresAt) - Date.parse(p.issuedAt)).toBe(24 * 3600_000);
    expect(packageState(p)).toBe("valid");
    expect(packageState(p, new Date(Date.parse(p.expiresAt) + 1))).toBe("expired");
    const meia = p.items.find((i) => i.barcode === MEIA)!;
    expect(meia).toMatchObject({ listPrice: 2990, wholesalePrice: 2390, wholesaleMinQty: 12000 });
    expect(JSON.stringify(p)).not.toMatch(/"cost"|unitCost|supplier/);
    expect(p.methods.map((m) => m.id).sort()).toEqual([refs.methods.dinheiro.id, refs.methods.debito.id, refs.methods.credito.id].sort());
    for (const k of ["pix", "crediario", "boleto", "vale"]) expect(isOfflineMethod(refs.methods[k])).toBe(false);
    const label = findInPackage(p, SCALE_DEMO_LABELS.mussarela750g);
    expect(label.ok && label.qty).toBe(750);
    expect((await listAll(store, "audit_logs", {})).some((a) => a.action === "pdv_offline.package")).toBe(true);
  });

  it("totais do aparelho = PDV on-line (varejo, atacado, promoção, leve 3 pague 2, balança)", async () => {
    await seedScale(refs);
    await savePromotion(admin, { name: "Volta às aulas", kind: "min_qty", scope: "sku", targetIds: [refs.skus["caderno-u"].id], minQty: 1000, percentBps: 1000 });
    await savePromotion(admin, { name: "L3P2", kind: "buy_x_pay_y", scope: "sku", targetIds: [refs.skus["meia-u"].id], buyQty: 3000, payQty: 2000 });
    const p = await pkg();
    const cases: Array<Array<{ code: string; qty?: number }>> = [
      [{ code: MEIA }], [{ code: MEIA, qty: 12000 }], [{ code: MEIA, qty: 3000 }], [{ code: CADERNO }], [{ code: CADERNO, qty: 25000 }],
      [{ code: SCALE_DEMO_LABELS.mussarela750g }], [{ code: MEIA, qty: 2000 }, { code: CADERNO, qty: 1000 }],
    ];
    for (const c of cases) {
      const s = sale(p, c);
      const prep = await prepareSale(cashier, { idemKey: "x", terminalId, items: s.items.map((i) => ({ skuId: i.skuId, qty: i.qty })), payments: [] });
      expect(s.expectedTotal, JSON.stringify(c)).toBe(prep.calc.total);
    }
  });

  it("busca por nome e códigos desconhecidos", async () => {
    const p = await pkg();
    expect(searchPackage(p, "caderno")[0].barcode).toBe(CADERNO);
    expect(findInPackage(p, "0000000000000").ok).toBe(false);
    expect(findInPackage(p, "").ok).toBe(false);
  });
});

describe("sincronização", () => {
  it("conclui a venda com o instante original, sem duplicar ao repetir", async () => {
    const p = await pkg();
    const at = new Date(Date.now() - 60_000);
    const s = sale(p, [{ code: MEIA, qty: 2000 }], { at, cpf: "123.456.789-09" });
    const r1 = await syncOfflineSale(cashier, s);
    expect(r1.status).toBe("synced");
    const r2 = await syncOfflineSale(cashier, s);
    expect(r2).toEqual(r1);
    const saleDoc = await store.get("sales", r1.saleId!);
    expect(saleDoc!.total).toBe(5980);
    expect(saleDoc!.completedAt).toBe(at.toISOString());
    expect((await listAll(store, "sales", {})).filter((x) => x.id === r1.saleId).length).toBe(1);
    // CPF não fica no registro de sincronização depois de concluída (LGPD)
    const rec = (await listAll(store, "pdv_offline_sales", {}))[0];
    expect(rec.payload.cpfOnInvoice).toBeNull();
    const audits = await listAll(store, "audit_logs", {});
    expect(audits.some((a) => a.action === "pdv_offline.sync")).toBe(true);
    expect(JSON.stringify(audits)).not.toContain("12345678909");
  });

  it("diferença de preço vira pendência; o gerente aceita o valor cobrado (desconto no total) com motivo", async () => {
    const p = await pkg();
    const s = sale(p, [{ code: CADERNO }]);
    // o preço mudou depois do download do pacote
    await savePrice(admin, { priceTableId: refs.priceTables.varejo.id, skuId: refs.skus["caderno-u"].id, price: 2790, wholesalePrice: 1990, wholesaleMinQty: 20000 });
    const r = await syncOfflineSale(cashier, s);
    expect(r.status).toBe("pending");
    expect(r.message).toMatch(/cobrou R\$\s?24,90/);
    expect(await offlinePendingCount(store, refs.company.id, refs.branches.matriz.id)).toBe(1);
    const manager = withActions(await refs.ctxFor("manager", "matriz"), "pdv.offline_manage");
    const [rec] = await listOfflineSales(manager, { status: "pending" });
    expect(rec.serverTotal).toBe(2790);
    await expect(resolveOfflineSale(manager, rec.id, { action: "accept_charged" })).rejects.toThrow(/motivo/);
    const done = await resolveOfflineSale(manager, rec.id, { action: "accept_charged", reason: "preço da etiqueta da gôndola" });
    expect(done.status).toBe("synced");
    expect((await store.get("sales", done.saleId!))!.total).toBe(2490);
    expect((await listAll(store, "audit_logs", {})).some((a) => a.action === "pdv_offline.resolve")).toBe(true);
    // repetir a mesma venda do aparelho não cria outra
    expect((await syncOfflineSale(cashier, s)).saleId).toBe(done.saleId);
  });

  it("caixa fechado vira pendência; nova tentativa conclui depois de reabrir", async () => {
    const p = await pkg();
    const s = sale(p, [{ code: MEIA }]);
    const session = (await listAll(store, "cash_sessions", {})).find((x) => x.status === "open")!;
    await store.update("cash_sessions", session.id, { status: "closed" });
    const r = await syncOfflineSale(cashier, s);
    expect(r.status).toBe("pending");
    await store.update("cash_sessions", session.id, { status: "open" });
    const manager = withActions(await refs.ctxFor("manager", "matriz"), "pdv.offline_manage");
    const rec = (await listOfflineSales(manager, { status: "pending" }))[0];
    const done = await resolveOfflineSale(manager, rec.id, { action: "retry" });
    expect(done.status).toBe("synced");
  });

  it("fora da janela de 24 h ou com Pix: pendência; descarte exige motivo e apaga o CPF", async () => {
    const p = await pkg();
    const late = sale(p, [{ code: MEIA }], { at: new Date(Date.parse(p.issuedAt) - 3600_000) });
    expect((await syncOfflineSale(cashier, late)).message).toMatch(/janela de 24 horas/);
    const pix = sale(p, [{ code: MEIA }], { methodId: refs.methods.pix.id, cpf: "12345678909" });
    expect((await syncOfflineSale(cashier, pix)).message).toMatch(/não aceita sem internet/);
    const manager = withActions(await refs.ctxFor("manager", "matriz"), "pdv.offline_manage");
    const rec = (await listOfflineSales(manager, { status: "pending" })).find((x) => x.idemKey === pix.idemKey)!;
    expect(rec.payload.cpfOnInvoice).toBe("12345678909");
    await expect(resolveOfflineSale(manager, rec.id, { action: "discard" })).rejects.toThrow(/motivo/);
    const d = await resolveOfflineSale(manager, rec.id, { action: "discard", reason: "cliente pagou de novo on-line" });
    expect(d.status).toBe("discarded");
    expect((await store.get("pdv_offline_sales", rec.id))!.payload.cpfOnInvoice).toBeNull();
    expect((await listAll(store, "sales", {})).length).toBe(0);
  });

  it("venda de outro terminal, dados inválidos e lote grande são recusados; cada venda do lote é independente", async () => {
    const p = await pkg();
    await expect(syncOfflineSale(cashier, { ...sale(p, [{ code: MEIA }]), terminalId: refs.terminals.cx2?.id ?? "outro" })).rejects.toThrow();
    await expect(syncOfflineSale(cashier, { idemKey: "curta" })).rejects.toThrow(/chave inválida/);
    await expect(syncOfflineSale(cashier, { ...sale(p, [{ code: MEIA }]), items: [{ skuId: "x", qty: -1 }] })).rejects.toThrow(/inválidos/);
    await expect(syncOfflineBatch(cashier, new Array(MAX_SYNC_BATCH + 1).fill({}))).rejects.toThrow(/no máximo/);
    const out = await syncOfflineBatch(cashier, [sale(p, [{ code: MEIA }]), { idemKey: "x" }, sale(p, [{ code: CADERNO }])]);
    expect(out.map((o) => o.status)).toEqual(["synced", "error", "synced"]);
  });

  it("pagamentos diferentes do total cobrado são recusados", async () => {
    const p = await pkg();
    const s = sale(p, [{ code: MEIA }]);
    await expect(syncOfflineSale(cashier, { ...s, payments: [{ ...s.payments[0], amount: s.expectedTotal - 1 }] })).rejects.toThrow(/pagamentos diferentes/);
  });

  it("caixa trocado no terminal depois da venda vira pendência (não entra calado no caixa novo)", async () => {
    const p = await pkg();
    const s = sale(p, [{ code: MEIA }]);
    const old = (await listAll(store, "cash_sessions", {})).find((x) => x.status === "open")!;
    await closeSession(cashier, { sessionId: old.id, counted: { cash: 10000 } });
    await openSession(cashier, { terminalId, openingFund: 5000 });
    const r = await syncOfflineSale(cashier, s);
    expect(r.status).toBe("pending");
    expect(r.message).toMatch(/outro foi aberto/);
  });

  it("venda já concluída por outro envio: pendência não é criada e o descarte vira sincronizada", async () => {
    const p = await pkg();
    const s = sale(p, [{ code: MEIA }]);
    const first = await syncOfflineSale(cashier, s);
    // simula o registro perdido de uma corrida: some o registro, fica a venda
    await store.delete("pdv_offline_sales", (await listAll(store, "pdv_offline_sales", {}))[0].id);
    const again = await syncOfflineSale(cashier, s);
    expect(again.status).toBe("synced");
    expect(again.saleId).toBe(first.saleId);
    // registro marcado pendente com a venda existente: o descarte não apaga a venda, conclui o registro
    const rec = (await listAll(store, "pdv_offline_sales", {}))[0];
    await store.update("pdv_offline_sales", rec.id, { status: "pending" });
    const manager = withActions(await refs.ctxFor("manager", "matriz"), "pdv.offline_manage");
    expect((await resolveOfflineSale(manager, rec.id, { action: "discard", reason: "x" })).status).toBe("synced");
  });

  it("sem a permissão de vender sem internet não sincroniza; pendências só para quem resolve", async () => {
    const p = await pkg();
    const plain = await refs.ctxFor("cashier", "matriz");
    await expect(syncOfflineSale(plain, sale(p, [{ code: MEIA }]))).rejects.toThrow();
    await expect(listOfflineSales(cashier)).rejects.toThrow();
    expect(detId("x", "y")).toBeTruthy();
  });
});
