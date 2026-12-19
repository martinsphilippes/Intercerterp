import { describe, it, expect, beforeEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrap: async () => undefined }));
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import "@/domain/jobs-registry";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { listAll } from "@/lib/db";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { setSetting } from "@/lib/core/settings";
import { PIX_TO_VERIFY_KEY, expectedOf, openSession, sessionSummary } from "@/domain/cash";
import {
  OFFLINE_PIX_NO_RECEIPT, buildOfflinePackage, isOfflinePixMethod, offlinePixLimit, pdvOfflineSettings, savePdvOfflinePix, savePdvOfflineSettings, syncOfflineSale,
} from "@/domain/pdv-offline";
import { findInPackage, newOfflineIdemKey, offlineTotals, type OfflinePackage, type OfflineSale } from "@/domain/pdv-offline-calc";
import { listOfflinePix } from "@/domain/payments/pix-offline";

/**
 * Etapa 8, item 4 (decisão do titular): Pix no PDV sem internet, com limite. Recurso próprio, desligado em todas as
 * empresas; para ligar, a loja define o valor máximo por venda; o caixa registra como "Pix a conferir"; quando a internet
 * volta, a venda entra na conferência de 24 horas; no fechamento do caixa, "Pix a conferir" fica em linha separada.
 */
const ROOT = path.resolve(__dirname, "..");
const MEIA = "7891000400012"; // R$ 29,90
const withActions = (c: Ctx, ...actions: string[]): Ctx => ({ ...c, user: { ...c.user, actions: [...(c.user.actions ?? []), ...actions] } as Ctx["user"] });

let store: MemoryStore;
let refs: DemoRefs;
let admin: Ctx;
let cashier: Ctx;
let terminalId: string;
let sessionId: string;

const pixFeature = (v = true) => setSetting(store, refs.company.id, null, "feature.pixIntegrado", v);
const pkg = () => buildOfflinePackage(cashier, terminalId);

function sale(p: OfflinePackage, qty: number, methodId: string, extra: Record<string, unknown> = {}): OfflineSale {
  const f = findInPackage(p, MEIA);
  if (!f.ok) throw new Error(f.error);
  const items = [{ skuId: f.item.skuId, qty, scale: null }];
  const at = new Date();
  const total = offlineTotals(p, items, at).total;
  return { idemKey: newOfflineIdemKey(), packageId: p.id, terminalId: p.terminalId, occurredAt: at.toISOString(), items, expectedTotal: total, cpfOnInvoice: null, payments: [{ methodId, amount: total, ...extra }] };
}

beforeEach(async () => {
  store = freshStore();
  refs = await seedBase(store);
  admin = await refs.ctxFor("admin", "matriz");
  cashier = withActions(await refs.ctxFor("cashier", "matriz"), "pdv.offline");
  terminalId = refs.terminals.cx1.id;
  sessionId = (await openSession(cashier, { terminalId, openingFund: 10000 })).id;
  await savePdvOfflineSettings(admin, refs.branches.matriz.id, { enabled: true });
});

describe("Pix no PDV sem internet: recurso próprio, desligado", () => {
  it("desligado por padrão: o pacote não leva Pix e a venda com Pix não entra (como antes)", async () => {
    const st = await pdvOfflineSettings(store, refs.company.id, refs.branches.matriz.id);
    expect(st).toMatchObject({ enabled: true, pixEnabled: false, pixMaxPerSale: 0 });
    await pixFeature(); // nem com o Pix integrado ligado: o Pix sem internet é um recurso à parte
    expect(await offlinePixLimit(store, refs.company.id, refs.branches.matriz.id)).toBe(0);
    const p = await pkg();
    expect(p.pix ?? null).toBeNull();
    expect(p.methods.some((m) => m.kind === "pix")).toBe(false);
    const r = await syncOfflineSale(cashier, sale(p, 1000, refs.methods.pix.id));
    expect(r.status).toBe("pending");
    expect(r.message).toMatch(/só dinheiro e cartão em maquininha avulsa/);
    expect(await listAll(store, "pix_offline_checks", {})).toHaveLength(0);
  });

  it("sem valor máximo não liga; sem o Pix integrado não liga; só quem gerencia o PDV sem internet; fica na auditoria", async () => {
    const branch = refs.branches.matriz.id;
    await pixFeature();
    await expect(savePdvOfflinePix(admin, branch, { enabled: true })).rejects.toMatchObject({ code: "pix_offline_max_required" });
    await expect(savePdvOfflinePix(admin, branch, { enabled: true, maxPerSale: 0 })).rejects.toMatchObject({ code: "pix_offline_max_required" });
    await expect(savePdvOfflinePix(admin, branch, { enabled: true, maxPerSale: -500 })).rejects.toMatchObject({ code: "pix_offline_max_required" });
    await expect(savePdvOfflinePix(await refs.ctxFor("cashier", "matriz"), branch, { enabled: true, maxPerSale: 5000 })).rejects.toThrow();
    await pixFeature(false);
    await expect(savePdvOfflinePix(admin, branch, { enabled: true, maxPerSale: 5000 })).rejects.toMatchObject({ code: "pix_feature_off" });
    expect((await pdvOfflineSettings(store, refs.company.id, branch)).pixEnabled).toBe(false);
    await pixFeature();
    const on = await savePdvOfflinePix(admin, branch, { enabled: true, maxPerSale: 5000 });
    expect(on).toMatchObject({ enabled: true, pixEnabled: true, pixMaxPerSale: 5000 });
    const log = (await listAll(store, "audit_logs", {})).filter((a) => a.action === "pdv_offline.pix_settings");
    expect(log).toHaveLength(1);
    expect(log[0].after).toMatchObject({ pixEnabled: true, pixMaxPerSale: 5000 });
    // ligar e desligar a venda sem internet não mexe no Pix sem internet; outra filial segue desligada
    await savePdvOfflineSettings(admin, branch, { enabled: false });
    await savePdvOfflineSettings(admin, branch, { enabled: true });
    expect(await pdvOfflineSettings(store, refs.company.id, branch)).toMatchObject({ enabled: true, pixEnabled: true, pixMaxPerSale: 5000 });
    expect((await pdvOfflineSettings(store, refs.company.id, refs.branches.shopping.id)).pixEnabled).toBe(false);
    // desligar o Pix integrado desliga o Pix sem internet na prática
    await pixFeature(false);
    expect(await offlinePixLimit(store, refs.company.id, branch)).toBe(0);
    // desligar guarda o valor e audita
    await pixFeature();
    const off = await savePdvOfflinePix(admin, branch, { enabled: false });
    expect(off).toMatchObject({ pixEnabled: false });
    expect((await listAll(store, "audit_logs", {})).filter((a) => a.action === "pdv_offline.pix_settings")).toHaveLength(2);
  });
});

describe("Pix a conferir: do caixa à conferência de 24 horas", () => {
  beforeEach(async () => {
    await pixFeature();
    await savePdvOfflinePix(admin, refs.branches.matriz.id, { enabled: true, maxPerSale: 5000 });
  });

  it("o pacote leva o Pix como “a conferir” e o valor máximo; a venda dentro do limite conclui e entra na conferência", async () => {
    const p = await pkg();
    expect(p.pix).toEqual({ maxPerSale: 5000 });
    const pix = p.methods.find((m) => m.kind === "pix")!;
    expect(pix).toMatchObject({ id: refs.methods.pix.id, toVerify: true });
    expect(isOfflinePixMethod(refs.methods.pix)).toBe(true);
    expect((await store.getOrThrow("pdv_offline_packages", p.id)).pixMaxPerSale).toBe(5000);

    const s = sale(p, 1000, pix.id, { reference: "E2E-DO-CLIENTE-123" }); // R$ 29,90 ≤ R$ 50,00
    const r = await syncOfflineSale(cashier, s);
    expect(r.status).toBe("synced");
    const pay = (await listAll(store, "sale_payments", { filters: [["eq", "saleId", r.saleId!]] }))[0];
    expect(pay).toMatchObject({ methodKind: "pix", toVerify: true, providerRef: "E2E-DO-CLIENTE-123", amount: 2990 });
    // conferência de 24 horas criada com a hora da venda no caixa
    const checks = await listAll(store, "pix_offline_checks", { filters: [["eq", "saleId", r.saleId!]] });
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ status: "pending", amount: 2990, occurredAt: s.occurredAt });
    expect((await listOfflinePix(admin)).map((x) => x.saleId)).toContain(r.saleId);
    // auditoria do Pix sem confirmação do provedor, marcada como venda sem internet
    const a = (await listAll(store, "audit_logs", {})).find((l) => l.action === "pix.manual_confirm" && l.entityId === r.saleId);
    expect(a?.after).toMatchObject({ offline: true, amount: 2990 });
    // repetir o envio não duplica
    expect((await syncOfflineSale(cashier, s)).saleId).toBe(r.saleId);
    expect(await listAll(store, "pix_offline_checks", {})).toHaveLength(1);
  });

  it("sem código do comprovante grava “Pix a conferir”; acima do valor máximo o caixa não registra (vira pendência, sem venda)", async () => {
    const p = await pkg();
    const ok = await syncOfflineSale(cashier, sale(p, 1000, refs.methods.pix.id));
    expect(ok.status).toBe("synced");
    expect((await listAll(store, "sale_payments", { filters: [["eq", "saleId", ok.saleId!]] }))[0].providerRef).toBe(OFFLINE_PIX_NO_RECEIPT);

    const over = sale(p, 2000, refs.methods.pix.id); // R$ 59,80 > R$ 50,00
    expect(over.expectedTotal).toBeGreaterThan(5000);
    const r = await syncOfflineSale(cashier, over);
    expect(r).toMatchObject({ status: "pending", saleId: null });
    expect(r.message).toMatch(/acima do valor máximo por venda/);
    const rec = (await listAll(store, "pdv_offline_sales", {})).find((d) => d.idemKey === over.idemKey)!;
    expect(rec.problem).toBe("pix_over_limit");
    expect(await listAll(store, "pix_offline_checks", {})).toHaveLength(1);
  });

  it("vale o que saiu no pacote do caixa: desligar depois não derruba a venda já feita; pacote antigo (sem Pix) não passa a aceitar", async () => {
    const withPix = await pkg();
    await savePdvOfflinePix(admin, refs.branches.matriz.id, { enabled: false });
    const r = await syncOfflineSale(cashier, sale(withPix, 1000, refs.methods.pix.id));
    expect(r.status).toBe("synced");
    const noPix = await pkg();
    expect(noPix.pix ?? null).toBeNull();
    await savePdvOfflinePix(admin, refs.branches.matriz.id, { enabled: true, maxPerSale: 5000 });
    const blocked = await syncOfflineSale(cashier, sale(noPix, 1000, refs.methods.pix.id));
    expect(blocked.status).toBe("pending");
    expect((await listAll(store, "pdv_offline_sales", {})).find((d) => d.idemKey === blocked.idemKey)!.problem).toBe("method_blocked");
  });

  it("fechamento do caixa: “Pix a conferir” em linha separada, sem se misturar com dinheiro nem com Pix confirmado", async () => {
    const p = await pkg();
    await syncOfflineSale(cashier, sale(p, 1000, refs.methods.pix.id));
    await syncOfflineSale(cashier, sale(p, 1000, refs.methods.dinheiro.id, { received: 2990 }));
    const sum = await sessionSummary(cashier, sessionId);
    expect(sum.byMethod[PIX_TO_VERIFY_KEY]).toMatchObject({ label: "Pix a conferir", expected: 2990, count: 1 });
    expect(sum.byMethod.pix).toBeUndefined();
    expect(sum.expected.cash).toBe(10000 + 2990);
    const expected = expectedOf(sum);
    expect(expected[PIX_TO_VERIFY_KEY]).toBe(2990);
    expect(expected.cash).toBe(10000 + 2990);
  });

  it("a tela do caixa sem internet mostra “Pix a conferir”, o limite e a orientação; a tela da filial tem o valor máximo", () => {
    const app = fs.readFileSync(path.join(ROOT, "src/app/pdv-offline/offline-app.tsx"), "utf8");
    expect(app).toContain("Pix a conferir");
    expect(app).toContain("pkg.pix?.maxPerSale");
    expect(app).toMatch(/Pix sem internet só até/);
    expect(app).toMatch(/chave ou no QR Code fixo da loja/);
    const forms = fs.readFileSync(path.join(ROOT, "src/app/(app)/pdv/sem-internet/forms.tsx"), "utf8");
    expect(forms).toContain("Valor máximo por venda");
    expect(fs.readFileSync(path.join(ROOT, "src/app/(app)/pdv/sem-internet/actions.ts"), "utf8")).toContain("savePdvOfflinePixAction");
  });
});
