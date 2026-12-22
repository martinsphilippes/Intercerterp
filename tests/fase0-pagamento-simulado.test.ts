import crypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { listAll } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { addToCart } from "@/domain/ecommerce/cart";
import { addToCatalog, publicCatalog, saveListing } from "@/domain/ecommerce/catalog";
import { whatsappCartUrl } from "@/domain/ecommerce/catalog-mode";
import { placeOrder, simulatePaymentEvent, type CheckoutInput } from "@/domain/ecommerce/checkout";
import { saveIntegration } from "@/domain/integrations";
import { simulateCredits } from "@/domain/ecommerce/bank";
import { storeOfCompany } from "@/domain/ecommerce/common";
import { cancelByCustomer, retryCharge } from "@/domain/ecommerce/orders";
import { onlinePaymentStatus } from "@/domain/ecommerce/providers";
import { createStore, publishStore, readiness, saveLegalContact } from "@/domain/ecommerce/store";
import { logSimulatedPaymentCensus } from "@/domain/maintenance/simulated-payment-census";

/** Fase 0 do Food: pagamento simulado só vale na empresa de demonstração (docs/regras-assumidas.md §84). */

let store: MemoryStore;
let refs: DemoRefs;
let admin: Ctx;
let st: Doc;

const input = (): CheckoutInput => ({
  submissionKey: crypto.randomBytes(16).toString("hex"),
  customer: { name: "Cliente de Teste", email: "cliente@example.com", phone: "11987654321", doc: "39053344705" },
  address: { zip: "01310100", street: "Avenida Paulista", number: "1000", district: "Bela Vista", cityName: "São Paulo", cityCode: "3550308", uf: "SP" },
  deliveryOptionId: `pickup:${refs.branches.matriz.id}`,
  payment: { method: "pix", installments: 1 },
  acceptTerms: true,
  marketingConsent: false,
});
const cart = async () => {
  const t = crypto.randomBytes(16).toString("hex");
  const l = (await listAll(store, "store_products", { filters: [["eq", "productId", refs.products.caderno.id]] }))[0];
  await addToCart(store, st, t, { productSlug: l.slug, skuId: null, qty: 1 });
  return t;
};
const setReal = () => store.update("companies", refs.company.id, { isDemo: false });
const reserved = async () => (await listAll(store, "stock_balances")).reduce((a, b) => a + (b.reserved ?? 0), 0);

beforeEach(async () => {
  store = freshStore();
  refs = await seedBase(store);
  admin = await refs.ctxFor("admin", "matriz");
  await createStore(admin, { name: "Loja Teste" });
  await saveLegalContact(admin, { companyName: "Comércio Teste Ltda", cnpj: "11222333000181", address: "Rua das Flores, 100 — São Paulo/SP", email: "contato@loja-teste.com.br", phone: "1133334444" }, { whatsapp: "11999990000", email: "contato@loja-teste.com.br", phone: "1133334444", hours: "9h às 18h" });
  await addToCatalog(admin, [refs.products.caderno.id]);
  await saveListing(admin, refs.products.caderno.id, { title: "Caderno", description: "Descrição do produto para a vitrine de testes.", images: [], featured: false, published: true, weightGrams: 400 });
  await publishStore(admin);
  st = (await storeOfCompany(store, admin.companyId))!;
}, 120_000);

describe("pagamento simulado em loja real", () => {
  it("empresa real: a vitrine e a publicação seguem, mas o pedido é recusado sem reservar estoque nem gravar pedido", async () => {
    await setReal();
    expect(await onlinePaymentStatus(store, admin.companyId)).toEqual({ available: false, simulated: true });
    await publishStore(admin);
    expect((await publicCatalog(store, st)).cards).toHaveLength(1);
    expect((await readiness(admin, st)).find((r) => r.key === "payments")!.detail).toContain("WhatsApp");
    const before = await reserved();
    await expect(placeOrder(store, st, await cart(), input())).rejects.toMatchObject({ code: "online_payment_off" });
    expect(await listAll(store, "online_orders")).toHaveLength(0);
    expect(await reserved()).toBe(before);
  });

  it("pedido antigo com cobrança simulada: não dá para aprovar nem gerar outra cobrança; o cliente ainda cancela", async () => {
    const start = await reserved();
    const order = await placeOrder(store, st, await cart(), input());
    expect(order.payment.simulated).toBe(true);
    expect(await reserved()).toBeGreaterThan(start);
    await setReal();
    for (const type of ["approved", "pending", "failed", "expired"] as const) await expect(simulatePaymentEvent(store, order, type)).rejects.toMatchObject({ code: "simulation_blocked" });
    await expect(retryCharge(store, order)).rejects.toMatchObject({ code: "online_payment_off" });
    expect((await store.get("online_orders", order.id))!.paymentStatus).toBe("pending");
    expect((await listAll(store, "titles", { filters: [["eq", "originId", order.id]] })).length).toBe(0);
    await cancelByCustomer(store, order);
    expect((await store.get("online_orders", order.id))!.status).toBe("cancelled");
    expect(await reserved()).toBe(start);
  });

  it("gateway real escolhido: o checkout abre, mas os simuladores continuam proibidos em empresa real", async () => {
    const order = await placeOrder(store, st, await cart(), input());
    await setReal();
    await expect(simulateCredits(admin)).rejects.toMatchObject({ code: "simulation_blocked" });
    await saveIntegration(admin, { kind: "store_gateway", branchId: null, provider: "intercert", environment: "homologacao", config: {}, secretRefs: {} });
    expect(await onlinePaymentStatus(store, admin.companyId)).toEqual({ available: true, simulated: false });
    await expect(simulatePaymentEvent(store, order, "approved")).rejects.toMatchObject({ code: "simulation_blocked" });
  });

  it("empresa de demonstração continua igual: pedido, aprovação simulada e crédito", async () => {
    const order = await placeOrder(store, st, await cart(), input());
    expect((await simulatePaymentEvent(store, order, "approved")).order.paymentStatus).toBe("paid");
    await expect(simulateCredits(admin)).resolves.toBeTypeOf("number");
  });

  it("carrinho inteiro pelo WhatsApp: itens, cupom, entrega e total; sem número não há link", () => {
    const i = { storeName: "Loja Teste", lines: [{ title: "Caderno", variant: "Azul", sku: "C1", units: 2, total: 4980 }], discount: 500, couponCode: "OI", delivery: "Entrega própria", shipping: 1000, total: 5480 };
    const url = whatsappCartUrl("(11) 99999-0000", i)!;
    expect(url.startsWith("https://wa.me/5511999990000?text=")).toBe(true);
    const text = decodeURIComponent(url.split("text=")[1]).replace(/\u00a0/g, " ");
    for (const part of ["2 × Caderno (Azul) — cód. C1: R$ 49,80", "cupom OI", "Entrega própria — R$ 10,00", "Total: R$ 54,80"]) expect(text).toContain(part);
    expect(whatsappCartUrl("", i)).toBeNull();
  });

  it("conferência só de leitura: uma linha só com números, demonstração fora da conta", async () => {
    const order = await placeOrder(store, st, await cart(), input());
    await simulatePaymentEvent(store, order, "approved");
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    expect((await logSimulatedPaymentCensus(store)).pedidosSimuladosEmLojaReal.total).toBe(0);
    await setReal();
    const before = JSON.stringify([await listAll(store, "online_orders"), await listAll(store, "stores"), await listAll(store, "audit_logs")]);
    const r = await logSimulatedPaymentCensus(store);
    const line = String(spy.mock.calls.at(-1)![0]);
    spy.mockRestore();
    expect(r).toMatchObject({ lojasReais: { total: 1, publicadas: 1 }, pedidosSimuladosEmLojaReal: { total: 1, aguardando: 0, pagos: 1, empresas: 1 } });
    expect(line).not.toContain(admin.companyId);
    expect(line).not.toContain("Cliente");
    expect(JSON.stringify([await listAll(store, "online_orders"), await listAll(store, "stores"), await listAll(store, "audit_logs")])).toBe(before);
  });
});
