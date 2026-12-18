import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrap: async () => undefined }));
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import "@/domain/jobs-registry";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { listAll } from "@/lib/db";
import { setSetting } from "@/lib/core/settings";
import { runDueJobs } from "@/lib/core/jobs";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { openSession } from "@/domain/cash";
import { finalizeSale, prepareSale } from "@/domain/sales";
import { savePixSecret } from "@/domain/payments/pix-integrated";
import { createPixIntent } from "@/domain/payments/intents";
import { OFFLINE_PIX_MATCH_WINDOW_H, listOfflinePix, offlinePixOpen, recheckOfflinePix, recheckOfflinePixNow } from "@/domain/payments/pix-offline";

/**
 * Pix de venda feita sem internet × Mercado Pago da loja (pedido do titular, 18/12/2026): quem não tem a conciliação
 * bancária (18.10) não pode receber aviso falso. O Pix casa também com um Pix APROVADO do mesmo valor no Mercado Pago da
 * loja perto do horário da venda (credencial da loja, do cofre). Cada Pix do provedor casa com uma venda só; Pix já
 * usado pelo ERP não conta; nada do pagador é gravado. O provedor é um Mercado Pago falso (fetch).
 */

const ROOT = path.resolve(__dirname, "..");
const H = 3600_000;
const MIN = 60_000;
const TOKEN = "APP_USR-TOKEN-DA-LOJA-0123456789";
const BASE = "https://mp.falso.test";
const PAYER = { email: "maria.pagadora@cliente.test", first_name: "Maria Pagadora", identification: { type: "CPF", number: "12345678909" } };

type MpPay = {
  id: number; status: string; payment_method_id: string; payment_type_id: string; transaction_amount: number; date_created: string; date_approved: string | null;
  external_reference: string | null; payer: typeof PAYER; point_of_interaction?: any;
};
let mp: Map<string, MpPay>;
let calls: Array<{ path: string; search: URLSearchParams; method: string; auth: string | null }>;
let mpDown: boolean;
let seq = 5000;

function fakeFetch(url: string | URL, init: RequestInit = {}) {
  const u = new URL(String(url));
  if (u.origin !== BASE) return Promise.resolve(new Response(null, { status: 201 })); // aviso do celular etc.
  if (mpDown) return Promise.reject(new Error("ECONNRESET"));
  const method = (init.method ?? "GET").toUpperCase();
  const auth = new Headers(init.headers as any).get("Authorization");
  calls.push({ path: u.pathname, search: u.searchParams, method, auth });
  const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  if (auth !== `Bearer ${TOKEN}`) return json(401, { message: "invalid token" });
  if (method === "POST" && u.pathname === "/v1/payments") {
    const b = JSON.parse(String(init.body));
    const p: MpPay = { id: ++seq, status: "pending", payment_method_id: "pix", payment_type_id: "bank_transfer", transaction_amount: b.transaction_amount, date_created: new Date().toISOString(), date_approved: null, external_reference: b.external_reference, payer: PAYER };
    mp.set(String(p.id), p);
    return json(201, p);
  }
  if (method === "GET" && u.pathname === "/v1/payments/search") {
    const from = Date.parse(u.searchParams.get("begin_date") ?? "");
    const to = Date.parse(u.searchParams.get("end_date") ?? "");
    const limit = Number(u.searchParams.get("limit") ?? 30);
    const offset = Number(u.searchParams.get("offset") ?? 0);
    const all = [...mp.values()].filter((p) => Date.parse(p.date_created) >= from && Date.parse(p.date_created) <= to).sort((a, b) => a.date_created.localeCompare(b.date_created));
    return json(200, { paging: { total: all.length, limit, offset }, results: all.slice(offset, offset + limit) });
  }
  return json(404, { message: "?" });
}

/** Pix que caiu na conta Mercado Pago da loja (por exemplo, pago na chave da loja pelo celular do cliente). */
function received(at: number, amount: number, extra: Partial<MpPay> = {}) {
  const p: MpPay = { id: ++seq, status: "approved", payment_method_id: "pix", payment_type_id: "bank_transfer", transaction_amount: amount / 100, date_created: new Date(at).toISOString(), date_approved: new Date(at).toISOString(), external_reference: null, payer: PAYER, ...extra };
  mp.set(String(p.id), p);
  return p;
}

describe("Pix de venda feita sem internet — casa também com o Mercado Pago da loja", () => {
  let store: MemoryStore;
  let refs: DemoRefs;
  let admin: Ctx;
  let manager: Ctx;
  let cashier: Ctx;
  let price: number;
  const terminalId = () => refs.terminals.cx1.id;
  const item = () => [{ skuId: refs.skus["caneca-u"].id, qty: 1000 }];
  const on = (key: string, v = true) => setSetting(store, refs.company.id, null, `feature.${key}`, v);
  const notes = () => listAll(store, "notifications", { filters: [["eq", "type", "pix_offline"]] });
  const checkOf = async (saleId: string) => (await listAll(store, "pix_offline_checks", { filters: [["eq", "saleId", saleId]] }))[0];
  const offlineSale = (key: string, at: number, reference = "COMPROVANTE-CLIENTE") =>
    finalizeSale(cashier, { terminalId: terminalId(), idemKey: `offline:${key}`, occurredAt: new Date(at).toISOString(), customerId: refs.customers.mercado.id, items: item(), payments: [{ methodId: refs.methods.pix.id, amount: price, reference }] } as any);
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const storeLeak = async () => JSON.stringify([await listAll(store, "pix_offline_checks", {}), await listAll(store, "operations", {}), await notes(), await listAll(store, "audit_logs", {}), await listAll(store, "jobs", {}), await listAll(store, "integration_logs", {})]);

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    process.env.MERCADOPAGO_BASE_URL = BASE;
    mp = new Map();
    calls = [];
    mpDown = false;
    vi.stubGlobal("fetch", vi.fn(fakeFetch));
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
    cashier = await refs.ctxFor("cashier", "matriz");
    const role = (await store.get("roles", refs.users.manager.roleId))!;
    await store.update("roles", role.id, { actions: [...(role.actions ?? []), "pix.manual_confirm"] });
    manager = await refs.ctxFor("manager", "matriz");
    await openSession(cashier, { terminalId: terminalId(), openingFund: 10000 });
    price = (await prepareSale(cashier, { terminalId: terminalId(), idemKey: "x", items: item(), payments: [{ methodId: refs.methods.pix.id, amount: 1 }] } as any)).calc.total;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.MERCADOPAGO_BASE_URL;
  });

  it("Pix aprovado do mesmo valor perto do horário da venda: casa sem aviso; um Pix casa com uma venda só; Pix do próprio ERP não conta; nada do pagador é gravado", async () => {
    await on("pixIntegrado");
    await savePixSecret(admin, null, "pix_access_token", TOKEN);
    const t0 = Date.now();
    // Pix do caixa com a cobrança do ERP (QR dinâmico), já pago: é de outra venda — não pode casar com a venda sem internet
    const intent = await createPixIntent(admin, { cartId: "cart-erp-1", amount: price, description: "Venda" });
    const erp = mp.get(String(intent.providerId))!;
    Object.assign(erp, { status: "approved", date_created: new Date(t0 + 1 * MIN).toISOString(), date_approved: new Date(t0 + 1 * MIN).toISOString() });
    const a = await offlineSale("mp-a", t0);
    later(10 * MIN);
    const b = await offlineSale("mp-b", t0 + 10 * MIN);
    const p1 = received(t0 + 2 * MIN, price); // o Pix da venda A
    received(t0 + 5 * H, price); // mesmo valor, fora da janela de 2 h das duas vendas
    received(t0 + 1 * MIN, price + 100); // valor diferente
    received(t0 + 3 * MIN, price, { status: "pending" }); // não aprovado
    received(t0 + 4 * MIN, price, { status: "approved", payment_method_id: "credit_card", payment_type_id: "credit_card" }); // não é Pix

    // 24 h da venda A: casa com o Pix aprovado do mesmo valor (o do ERP fica de fora), sem aviso
    vi.setSystemTime(t0 + 24 * H + 5 * MIN);
    await runDueJobs(store, { types: ["pix.offline_check"] });
    expect(await checkOf(a.id)).toMatchObject({ status: "matched", matchedVia: "provider", providerPaymentId: String(p1.id) });
    expect(await notes()).toHaveLength(0);
    // a busca usou a credencial da loja e a janela em torno do horário da venda
    const search = calls.find((c) => c.path === "/v1/payments/search")!;
    expect(search.auth).toBe(`Bearer ${TOKEN}`);
    expect(search.search.get("range")).toBe("date_created");
    expect(Date.parse(search.search.get("begin_date")!)).toBe(t0 - OFFLINE_PIX_MATCH_WINDOW_H * H);
    expect(Date.parse(search.search.get("end_date")!)).toBe(t0 + OFFLINE_PIX_MATCH_WINDOW_H * H);

    // 24 h da venda B: o único Pix do mesmo valor perto dela já casou com a venda A → aviso ao gerente
    vi.setSystemTime(t0 + 10 * MIN + 24 * H + 5 * MIN);
    await runDueJobs(store, { types: ["pix.offline_check"] });
    expect((await checkOf(b.id)).status).toBe("alerted");
    const ns = await notes();
    expect(ns.length).toBeGreaterThan(0);
    for (const n of ns) expect(n.body).toContain("não há Pix aprovado desse valor no Mercado Pago da loja perto do horário da venda");
    expect(await offlinePixOpen(store, refs.company.id, null)).toEqual({ count: 1, amount: price });

    // o Pix da venda B aparece no Mercado Pago depois: a conferência diária casa e encerra o aviso
    const p4 = received(t0 + 11 * MIN, price);
    await recheckOfflinePix(store, refs.company.id);
    expect(await checkOf(b.id)).toMatchObject({ status: "matched", matchedVia: "provider", providerPaymentId: String(p4.id) });
    expect((await notes()).every((n) => n.occurrenceStatus === "resolved")).toBe(true);
    expect(await offlinePixOpen(store, refs.company.id, null)).toEqual({ count: 0, amount: 0 });

    // um Pix do provedor, uma venda: reserva única por pagamento; repetir não muda nada
    const claims = await listAll(store, "operations", { filters: [["eq", "type", "pix_offline_match"]] });
    expect(claims.map((c) => c.entityId).sort()).toEqual([(await checkOf(a.id)).id, (await checkOf(b.id)).id].sort());
    await recheckOfflinePix(store, refs.company.id);
    expect(await listAll(store, "operations", { filters: [["eq", "type", "pix_offline_match"]] })).toHaveLength(2);

    // a tela mostra como casou e o número do pagamento no Mercado Pago (para achar lá); nada do pagador em lugar nenhum
    const rows = await listOfflinePix(manager);
    expect(rows.find((r) => r.saleId === a.id)).toMatchObject({ status: "matched", matchedVia: "provider", providerPaymentId: String(p1.id) });
    const all = await storeLeak();
    for (const secret of [PAYER.email, PAYER.first_name, PAYER.identification.number, TOKEN]) expect(all).not.toContain(secret);
  });

  it("o comprovante informado no caixa desempata; \"Procurar agora\" casa antes das 24 h sem avisar ninguém; só quem confere o Pix; fica na auditoria", async () => {
    await on("pixIntegrado");
    await savePixSecret(admin, null, "pix_access_token", TOKEN);
    const t0 = Date.now();
    const c = await offlineSale("mp-c", t0, "e18236120-20261218-1200s0123456789"); // código da transação do comprovante, digitado do jeito que veio
    received(t0 + 30_000, price); // mais perto no horário, sem o código
    const q2 = received(t0 + 20 * MIN, price, { point_of_interaction: { transaction_data: { e2e_id: "E18236120202612181200S0123456789" } } });
    later(12 * H);
    const d = await offlineSale("mp-d", t0 + 12 * H); // nada no Mercado Pago perto dela
    await expect(recheckOfflinePixNow(cashier)).rejects.toMatchObject({ code: "forbidden" });
    const r = await recheckOfflinePixNow(manager);
    expect(r).toEqual({ checked: 2, matched: 1 });
    expect(await checkOf(c.id)).toMatchObject({ status: "matched", matchedVia: "provider", providerPaymentId: String(q2.id) });
    // antes das 24 h não há aviso, mesmo sem achar
    expect((await checkOf(d.id)).status).toBe("pending");
    expect(await notes()).toHaveLength(0);
    const logs = await listAll(store, "audit_logs", { filters: [["eq", "action", "pix.offline_recheck"]] });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ userId: refs.users.manager.id, module: "finance" });
    // tela: o botão "Procurar agora" chama a ação com a permissão do módulo de pagamentos
    const page = fs.readFileSync(path.join(ROOT, "src/app/(app)/financeiro/pix/page.tsx"), "utf8");
    expect(page).toContain("recheckOfflinePixNowAction");
    const actions = fs.readFileSync(path.join(ROOT, "src/app/(app)/financeiro/pix/actions.ts"), "utf8");
    expect(actions).toMatch(/recheckOfflinePixNowAction[\s\S]*?entitlement: "tec\.pagamentos"[\s\S]*?requireFeature\(s, "pixIntegrado"\)/);
  });

  it("Mercado Pago fora do ar no vencimento: a tarefa tenta de novo, sem aviso falso; se continuar fora, a conferência diária avisa dizendo que a consulta falhou", async () => {
    await on("pixIntegrado");
    await savePixSecret(admin, null, "pix_access_token", TOKEN);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const t0 = Date.now();
    const e = await offlineSale("mp-e", t0);
    vi.setSystemTime(t0 + 24 * H + MIN);
    mpDown = true;
    await runDueJobs(store, { types: ["pix.offline_check"] });
    expect((await checkOf(e.id)).status).toBe("pending");
    expect(await notes()).toHaveLength(0);
    expect((await listAll(store, "jobs", { filters: [["eq", "type", "pix.offline_check"]] }))[0].status).toBe("retry");
    // volta: a nova tentativa acha o Pix e casa, sem aviso
    mpDown = false;
    received(t0 + MIN, price);
    later(H);
    await runDueJobs(store, { types: ["pix.offline_check"] });
    expect(await checkOf(e.id)).toMatchObject({ status: "matched", matchedVia: "provider" });
    expect(await notes()).toHaveLength(0);

    // outra venda, com o Mercado Pago fora do ar também na conferência diária: avisa, dizendo que a consulta falhou
    const t1 = Date.now();
    const f = await offlineSale("mp-f", t1);
    vi.setSystemTime(t1 + 25 * H);
    mpDown = true;
    await recheckOfflinePix(store, refs.company.id);
    expect((await checkOf(f.id)).status).toBe("alerted");
    for (const n of await notes()) expect(n.body).toContain("a consulta ao Mercado Pago da loja falhou");
    // registro de erro sem credencial nem dado do pagador
    expect(errors.mock.calls.flat().join(" ")).toContain("[pix_offline] consulta ao Mercado Pago da loja falhou");
    expect(errors.mock.calls.flat().join(" ")).not.toContain(TOKEN);

    // depois de 7 dias do aviso a conferência diária não consulta mais o Mercado Pago (só o extrato); "Procurar agora" ainda consulta
    mpDown = false;
    received(t1 + 2 * MIN, price);
    vi.setSystemTime(t1 + 9 * 24 * H);
    const before = calls.length;
    await recheckOfflinePix(store, refs.company.id);
    expect(calls.length).toBe(before);
    expect((await checkOf(f.id)).status).toBe("alerted");
    expect(await recheckOfflinePixNow(manager)).toEqual({ checked: 1, matched: 1 });
    expect((await checkOf(f.id)).status).toBe("matched");
    expect((await notes()).every((n) => n.occurrenceStatus === "resolved")).toBe(true);
  });

  it("sem a credencial da loja no cofre: como antes — o aviso fala só do extrato e nada é consultado fora (nem com a credencial de variável do vínculo antigo)", async () => {
    await on("pixIntegrado");
    // vínculo antigo da Central de integrações apontando para uma credencial de variável do servidor (pode não ser da loja)
    process.env.MERCADOPAGO_ACCESS_TOKEN = TOKEN;
    const [integ] = await listAll(store, "integrations", { filters: [["eq", "companyId", refs.company.id], ["eq", "kind", "pix"]] });
    await store.update("integrations", integ.id, { provider: "mercadopago", secretRefs: { accessToken: "MERCADOPAGO_ACCESS_TOKEN" } });
    const t0 = Date.now();
    const g = await offlineSale("mp-g", t0);
    received(t0 + MIN, price); // existe no Mercado Pago, mas a loja não gravou a credencial: não há onde procurar
    vi.setSystemTime(t0 + 25 * H);
    await runDueJobs(store, { types: ["pix.offline_check"] });
    expect((await checkOf(g.id)).status).toBe("alerted");
    for (const n of await notes()) expect(n.body).toContain("ainda não casou com um recebimento (o lançamento da venda não foi conciliado com o extrato do banco). Confira no extrato:");
    expect(calls).toHaveLength(0);
    delete process.env.MERCADOPAGO_ACCESS_TOKEN;
  });
});
