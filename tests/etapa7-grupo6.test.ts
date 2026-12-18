import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrap: async () => undefined }));
import crypto from "node:crypto";
import { freshStore } from "./helpers";
import "@/domain/jobs-registry";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { listAll } from "@/lib/db";
import { setSetting } from "@/lib/core/settings";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { openSession } from "@/domain/cash";
import { finalizeSale } from "@/domain/sales";
import { createTitle } from "@/domain/finance";
import { createPixIntent } from "@/domain/payments/intents";
import { ensurePixEndpoint, handlePixNotification, pixSecretStatus, savePixSecret, vaultPixProvider } from "@/domain/payments/pix-integrated";
import { createInstallmentPixCharge, checkPixCharge } from "@/domain/payments/pix-charges";
import { pixReconciliation, recheckPending } from "@/domain/payments/pix-reconcile";

/**
 * Etapa 7, grupo 6 — Pix integrado: 36.04 (cofre da credencial da loja), 19.10 (Pix dinâmico com aviso conferido),
 * 07.13 (Pix no PDV: manual só com gerente), 18.06 (cobrança Pix de títulos) e 18.12 (conciliação).
 * O provedor é um Mercado Pago falso (fetch) que só responde à credencial da loja.
 */

const TOKEN = "APP_USR-TOKEN-DA-LOJA-0123456789";
const HOOK_SECRET = "segredo-assinatura-loja-abc123";
const BASE = "https://mp.falso.test";

type Pay = { id: string; external_reference: string; transaction_amount: number; status: string };
let payments: Map<string, Pay>;
let calls: Array<{ url: string; method: string; auth: string | null }>;
let seq = 1000;

function fakeFetch(url: string | URL, init: RequestInit = {}) {
  const u = new URL(String(url));
  const method = (init.method ?? "GET").toUpperCase();
  const auth = new Headers(init.headers as any).get("Authorization");
  calls.push({ url: u.pathname + u.search, method, auth });
  const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  if (auth !== `Bearer ${TOKEN}`) return json(401, { message: "invalid token" });
  if (method === "POST" && u.pathname === "/v1/payments") {
    const b = JSON.parse(String(init.body));
    const existing = [...payments.values()].find((p) => p.external_reference === b.external_reference);
    if (existing) return json(201, existing);
    const p = { id: String(++seq), external_reference: b.external_reference, transaction_amount: b.transaction_amount, status: "pending", point_of_interaction: { transaction_data: { qr_code: `00020126PIX-${seq}` } } } as any;
    payments.set(p.id, p);
    return json(201, p);
  }
  if (method === "GET" && u.pathname === "/v1/payments/search") {
    const ref = u.searchParams.get("external_reference");
    return json(200, { results: [...payments.values()].filter((p) => p.external_reference === ref) });
  }
  const m = /^\/v1\/payments\/(\w+)$/.exec(u.pathname);
  if (m) {
    const p = payments.get(m[1]);
    if (!p) return json(404, { message: "not found" });
    if (method === "PUT") p.status = "cancelled";
    return json(200, p);
  }
  return json(404, { message: "?" });
}

const payByRef = (ref: string) => [...payments.values()].find((p) => p.external_reference === ref)!;

describe("etapa 7, grupo 6 — Pix integrado", () => {
  let store: MemoryStore;
  let refs: DemoRefs;
  let admin: Ctx;
  let cashier: Ctx;
  const on = (key: string, v = true) => setSetting(store, refs.company.id, null, `feature.${key}`, v);

  async function notify(key: string, id: string, headers: Record<string, string> = {}, body?: unknown) {
    const raw = JSON.stringify(body ?? { type: "payment", action: "payment.updated", data: { id } });
    return handlePixNotification(store, key, new Headers(headers), raw, new URL(`https://erp.test/api/pix/notificacao/${key}`));
  }

  beforeEach(async () => {
    process.env.MERCADOPAGO_BASE_URL = BASE;
    payments = new Map();
    calls = [];
    vi.stubGlobal("fetch", vi.fn(fakeFetch));
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
    cashier = await refs.ctxFor("cashier", "matriz");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.MERCADOPAGO_BASE_URL;
  });

  it("36.04 — credencial da loja só no cofre, cifrada; nunca no banco em claro, na auditoria ou nos registros; só com o recurso ligado", async () => {
    await expect(savePixSecret(cashier, null, "pix_access_token", TOKEN)).rejects.toThrow();
    await savePixSecret(admin, null, "pix_access_token", TOKEN);
    const everything = JSON.stringify(await listAll(store, "fiscal_secrets", {})) + JSON.stringify(await listAll(store, "audit_logs", {})) + JSON.stringify(await listAll(store, "integration_logs", {}));
    expect(everything).not.toContain(TOKEN);
    const st = await pixSecretStatus(store, refs.company.id, null, "pix_access_token");
    expect(st).toMatchObject({ defined: true, scope: "company", readable: true });
    expect(JSON.stringify(st)).not.toContain(TOKEN);
    // desligado: o cofre não é usado (o Pix segue como hoje)
    expect(await vaultPixProvider(store, refs.company.id, null)).toBeNull();
    await on("pixIntegrado");
    const intent = await createPixIntent(admin, { cartId: "cart-pix-1", amount: 2590, description: "Venda" });
    expect(intent.status).toBe("pending");
    expect(intent.isSimulated).toBe(false);
    // a cobrança foi criada com a credencial DA LOJA (dinheiro na conta da loja)
    expect(calls.find((c) => c.method === "POST")?.auth).toBe(`Bearer ${TOKEN}`);
    expect(JSON.stringify(await listAll(store, "integration_logs", {}))).not.toContain(TOKEN);
  });

  it("19.10 — só o aviso conferido no provedor dá o Pix como recebido, sem aplicar duas vezes", async () => {
    await on("pixIntegrado");
    await savePixSecret(admin, null, "pix_access_token", TOKEN);
    const ep = await ensurePixEndpoint(admin);
    const intent = await createPixIntent(admin, { cartId: "cart-pix-2", amount: 5000, description: "Venda" });
    const pay = payByRef(intent.reference);
    expect((await notify("f".repeat(48), pay.id)).status).toBe(404);
    // o corpo diz "aprovado", mas o provedor diz "pendente": vale o provedor
    const r1 = await notify(ep.key, pay.id, {}, { type: "payment", data: { id: pay.id }, status: "approved" });
    expect(r1.body.outcome).toBe("not_paid");
    expect((await store.get("payment_intents", intent.id))!.status).toBe("pending");
    pay.status = "approved";
    const r2 = await notify(ep.key, pay.id);
    expect(r2).toMatchObject({ status: 200, body: { outcome: "confirmed" } });
    expect((await store.get("payment_intents", intent.id))!.status).toBe("confirmed");
    const r3 = await notify(ep.key, pay.id);
    expect(r3.body.outcome).toBe("duplicate");
    expect((await listAll(store, "audit_logs", { filters: [["eq", "action", "pix.confirm"]] })).length).toBe(1);
    // provedor fora do ar: nada é dado como pago e o provedor reenvia
    const intent2 = await createPixIntent(admin, { cartId: "cart-pix-3", amount: 700, description: "Venda" });
    const pay2 = payByRef(intent2.reference);
    pay2.status = "approved";
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("ECONNRESET"); }));
    expect((await notify(ep.key, pay2.id)).status).toBe(503);
    expect((await store.get("payment_intents", intent2.id))!.status).toBe("pending");
  });

  it("19.10 — com o segredo cadastrado, aviso sem assinatura válida é recusado; recurso desligado não tem efeito", async () => {
    await on("pixIntegrado");
    await savePixSecret(admin, null, "pix_access_token", TOKEN);
    await savePixSecret(admin, null, "pix_webhook_secret", HOOK_SECRET);
    const ep = await ensurePixEndpoint(admin);
    const intent = await createPixIntent(admin, { cartId: "cart-pix-4", amount: 1200, description: "Venda" });
    const pay = payByRef(intent.reference);
    pay.status = "approved";
    expect((await notify(ep.key, pay.id)).status).toBe(401);
    expect((await notify(ep.key, pay.id, { "x-signature": `ts=${Date.now()},v1=${"0".repeat(64)}`, "x-request-id": "r1" })).status).toBe(401);
    const ts = String(Date.now());
    const v1 = crypto.createHmac("sha256", HOOK_SECRET).update(`id:${pay.id};request-id:r2;ts:${ts};`).digest("hex");
    await on("pixIntegrado", false);
    expect((await notify(ep.key, pay.id, { "x-signature": `ts=${ts},v1=${v1}`, "x-request-id": "r2" })).body.outcome).toBe("ignored");
    expect((await store.get("payment_intents", intent.id))!.status).toBe("pending");
    await on("pixIntegrado");
    expect((await notify(ep.key, pay.id, { "x-signature": `ts=${ts},v1=${v1}`, "x-request-id": "r2" })).body.outcome).toBe("confirmed");
  });

  it("07.13 — Pix sem confirmação do provedor no caixa: como hoje com o recurso desligado; ligado, só com gerente e na auditoria", async () => {
    const terminalId = refs.terminals.cx1.id;
    await openSession(cashier, { terminalId, openingFund: 10000 });
    const item = [{ skuId: refs.skus["caneca-u"].id, qty: 1000 }];
    const pix = (amount: number) => [{ methodId: refs.methods.pix.id, amount, reference: "E2E-COMPROVANTE-1" }];
    const price = (await finalizeSale(cashier, { terminalId, idemKey: "pix-off", items: item, payments: pix(0 + (await priceOf())) })).total;
    async function priceOf() {
      const { prepareSale } = await import("@/domain/sales");
      return (await prepareSale(cashier, { terminalId, idemKey: "x", items: item, payments: [{ methodId: refs.methods.pix.id, amount: 1 }] } as any)).calc.total;
    }
    expect(price).toBeGreaterThan(0);
    await on("pixIntegrado");
    await expect(finalizeSale(cashier, { terminalId, idemKey: "pix-on-1", items: item, payments: pix(price) })).rejects.toMatchObject({ code: "pix_manual_approval" });
    await expect(finalizeSale(cashier, { terminalId, idemKey: "pix-on-2", items: item, payments: pix(price), pixApproval: { login: "estoque", password: "Intercert@2026" } })).rejects.toThrow(/permissão/);
    const s = await finalizeSale(cashier, { terminalId, idemKey: "pix-on-3", items: item, payments: pix(price), pixApproval: { login: "admin", password: "Intercert@2026" } });
    const logs = await listAll(store, "audit_logs", { filters: [["eq", "action", "pix.manual_confirm"]] });
    expect(logs).toHaveLength(1);
    expect(logs[0].entityId).toBe(s.id);
    expect(JSON.stringify(logs[0])).toContain("Ana Administradora");
    // Pix confirmado pelo provedor não precisa de autorização
    await savePixSecret(admin, null, "pix_access_token", TOKEN);
    const intent = await createPixIntent(cashier, { cartId: "cart-ok", amount: price, description: "Venda" });
    payByRef(intent.reference).status = "approved";
    const ep = await ensurePixEndpoint(admin);
    await notify(ep.key, payByRef(intent.reference).id);
    await expect(finalizeSale(cashier, { terminalId, idemKey: "pix-on-4", items: item, payments: [{ methodId: refs.methods.pix.id, amount: price, intentId: intent.id }] })).resolves.toBeTruthy();
    expect((await listAll(store, "audit_logs", { filters: [["eq", "action", "pix.manual_confirm"]] })).length).toBe(1);
  });

  async function receivable(amount: number) {
    const t = await createTitle(admin, { kind: "receivable", partyType: "customer", partyId: refs.customers.mercado.id, partyName: refs.customers.mercado.name, description: "Venda a prazo", branchId: refs.branches.matriz.id, installments: [{ dueDate: "2027-01-10", amount }], idemKey: `t-${amount}` } as any);
    const [inst] = await listAll(store, "installments", { filters: [["eq", "titleId", t.id]] });
    return { t, inst };
  }

  it("18.06 — cobrança Pix do título: baixa só com o provedor confirmando, uma única vez", async () => {
    await savePixSecret(admin, null, "pix_access_token", TOKEN);
    const { inst } = await receivable(15000);
    await expect(createInstallmentPixCharge(admin, inst.id)).rejects.toThrow(/desligada/);
    await on("pixIntegrado");
    await on("cobrancaPix");
    await expect(createInstallmentPixCharge(cashier, inst.id)).rejects.toThrow();
    const pc = await createInstallmentPixCharge(admin, inst.id);
    expect(pc).toMatchObject({ status: "pending", amount: 15000 });
    expect(pc.qrCode).toBeTruthy();
    expect((await createInstallmentPixCharge(admin, inst.id)).id).toBe(pc.id); // reaproveita a pendente
    expect((await checkPixCharge(admin, pc.id)).settlementId ?? null).toBeNull();
    const pay = payByRef(pc.reference);
    pay.status = "approved";
    const ep = await ensurePixEndpoint(admin);
    expect((await notify(ep.key, pay.id)).body.outcome).toBe("settled");
    expect((await notify(ep.key, pay.id)).body.outcome).toBe("duplicate");
    await checkPixCharge(admin, pc.id);
    const sets = await listAll(store, "settlements", { filters: [["eq", "installmentId", inst.id]] });
    expect(sets).toHaveLength(1);
    expect(sets[0].principal).toBe(15000);
    expect((await store.get("installments", inst.id))!.status).toBe("paid");
  });

  it("18.06 — valor pago diferente da cobrança não baixa", async () => {
    await on("pixIntegrado");
    await on("cobrancaPix");
    await savePixSecret(admin, null, "pix_access_token", TOKEN);
    const { inst } = await receivable(9900);
    const pc = await createInstallmentPixCharge(admin, inst.id);
    const pay = payByRef(pc.reference);
    pay.status = "approved";
    pay.transaction_amount = 10;
    const ep = await ensurePixEndpoint(admin);
    expect((await notify(ep.key, pay.id)).body.outcome).toBe("amount_mismatch");
    expect(await listAll(store, "settlements", { filters: [["eq", "installmentId", inst.id]] })).toHaveLength(0);
  });

  it("18.12 — conciliação mostra cada Pix com a situação e consulta as pendentes sem baixar em dobro", async () => {
    await on("pixIntegrado");
    await on("cobrancaPix");
    await savePixSecret(admin, null, "pix_access_token", TOKEN);
    const { inst } = await receivable(4000);
    const pc = await createInstallmentPixCharge(admin, inst.id);
    const intent = await createPixIntent(admin, { cartId: "cart-rec", amount: 300, description: "Venda" });
    const range = { from: "2000-01-01", to: "2999-12-31" };
    await expect(pixReconciliation(admin, range)).rejects.toThrow(/desligada/);
    await on("conciliacaoPix");
    await expect(pixReconciliation(cashier, range)).rejects.toThrow();
    let rep = await pixReconciliation(admin, range);
    expect(rep.totals.pending.count).toBe(2);
    payByRef(pc.reference).status = "approved";
    payByRef(intent.reference).status = "approved";
    const r = await recheckPending(admin, range);
    expect(r.checked).toBe(2);
    await recheckPending(admin, range);
    rep = await pixReconciliation(admin, range);
    expect(rep.totals.ok.count).toBe(1);
    expect(rep.totals.confirmed_unused.count).toBe(1);
    expect(await listAll(store, "settlements", { filters: [["eq", "installmentId", inst.id]] })).toHaveLength(1);
    expect((await listAll(store, "audit_logs", { filters: [["eq", "action", "pix.reconcile_check"]] })).length).toBe(2);
  });
});
