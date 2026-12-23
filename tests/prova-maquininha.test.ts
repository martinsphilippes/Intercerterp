import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { listAll } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import { DEFAULT_ROLES, FIRM_ROLES, PARTNER_ROLES, PLATFORM_ACTIONS } from "@/lib/permissions";
import { INTEGRATION_CATALOG } from "@/domain/integrations";
import {
  cancelProofCharge, checkProofCharge, closeProofCharge, extractProof, POINT_PROOF_ACTION, POINT_PROOF_ENV, pointProofOn, pointProofState, proofVerdict, refreshProofTerminals, refundProofCharge, resendProofCharge, sendProofCharge, setProofTerminalMode,
} from "@/domain/payments/point-proof";

/** §90 — prova temporária da maquininha: só plataforma, uma cobrança por vez, sem dado de pessoa. */
let store: Store;
let adm: Awaited<ReturnType<DemoRefs["ctxFor"]>>;
let platformId: string;
const TERM = "NEWLAND_N950__N950NCB000000001";
const E2E = "E1823612020261223143005cf5a1234X";
const calls: Array<{ method: string; path: string; body: any; idem: string | null }> = [];
let reply: (method: string, path: string) => { status?: number; body?: unknown } | "timeout";

const order = (kind: string, status = "processed") => ({
  id: "ORD1", status, config: { point: { terminal_id: TERM } },
  transactions: { payments: [{ id: "PAY1", reference_id: status === "at_terminal" ? undefined : "998877", paid_amount: "5.00", payment_method: { id: kind === "qr" ? "pix" : "master", installments: 1 }, ...(kind === "qr" ? {} : { card: { first_digits: "555555", last_digits: "4321" } }) }] },
});
const cardPayment = { id: 998877, status: "approved", authorization_code: "123456", acquirer: "adq", payment_method_id: "master", installments: 1, card: { last_four_digits: "4321", cardholder: { name: "FULANO DE TAL", identification: { number: "11122233344" } } }, payer: { email: "fulano@example.com" }, transaction_details: { net_received_amount: 4.86 } };

beforeAll(async () => {
  store = freshStore();
  const refs = await seedBase(store);
  adm = await refs.ctxFor("admin", "matriz");
  adm = { ...adm, user: { ...adm.user, isAdmin: true } };
  platformId = (await store.create("companies", { name: "Plataforma teste", tradeName: "Plataforma teste", isPlatform: true, status: "active", kind: "certification" })).id;
}, 120000);

beforeEach(async () => {
  vi.stubEnv(POINT_PROOF_ENV, "APP_USR-segredo-da-prova");
  calls.length = 0;
  for (const s of await listAll(store, "settings", { filters: [["eq", "key", "payments.pointProof"]] })) await store.delete("settings", s.id);
  for (const c of await listAll(store, "counters", { filters: [["eq", "key", "payments.pointProof"]] })) await store.delete("counters", c.id);
  reply = (m, p) => p.startsWith("/terminals/v1/list") ? { body: { data: { terminals: [{ id: TERM, operating_mode: "STANDALONE" }] } } } : { body: { id: "ORD1", status: "created" } };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const path = url.replace("https://api.mercadopago.com", "");
    const h = init.headers as Record<string, string>;
    expect(h.Authorization).toBe("Bearer APP_USR-segredo-da-prova");
    calls.push({ method: String(init.method), path, body: init.body ? JSON.parse(String(init.body)) : null, idem: h["X-Idempotency-Key"] ?? null });
    const r = reply(String(init.method), path);
    if (r === "timeout") throw new Error("timeout");
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  }));
  await refreshProofTerminals(adm);
  calls.length = 0;
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const send = (kind = "credit_card", amount = 500) => sendProofCharge(adm, { kind, amount, terminalId: TERM });

describe("acesso", () => {
  it("só o administrador da plataforma; a permissão não entra em perfil nenhum", async () => {
    const manager = { ...adm, user: { ...adm.user, isAdmin: false } };
    await expect(pointProofState(manager)).rejects.toThrow(/administrador da plataforma/);
    await expect(sendProofCharge(manager, { kind: "qr", amount: 500, terminalId: TERM })).rejects.toThrow(/administrador da plataforma/);
    expect(PLATFORM_ACTIONS).toContain(POINT_PROOF_ACTION);
    for (const t of [...DEFAULT_ROLES, ...FIRM_ROLES, ...PARTNER_ROLES]) expect(t.actions).not.toContain(POINT_PROOF_ACTION);
  });
  it("desligada sem a credencial, e nenhuma empresa consegue vincular essa variável", async () => {
    vi.stubEnv(POINT_PROOF_ENV, "");
    expect(pointProofOn()).toBe(false);
    await expect(send()).rejects.toThrow(/desligada/);
    expect(calls).toHaveLength(0);
    for (const c of Object.values(INTEGRATION_CATALOG)) for (const p of c.providers) for (const x of p.refPrefixes ?? []) expect(POINT_PROOF_ENV.startsWith(x)).toBe(false);
  });
});

describe("cobrança", () => {
  it("envia o valor certo, uma de cada vez, com limite de R$ 1 a R$ 10", async () => {
    await expect(send("credit_card", 1001)).rejects.toThrow(/valor da prova/);
    await expect(send("credit_card", 99)).rejects.toThrow(/valor da prova/);
    await expect(send("voucher_card")).rejects.toThrow(/crédito, débito ou Pix/);
    await expect(sendProofCharge(adm, { kind: "qr", amount: 500, terminalId: "OUTRA" })).rejects.toThrow(/maquininha/);
    const a = await send("qr");
    expect(calls[0]).toMatchObject({ method: "POST", path: "/v1/orders", idem: a.ref, body: { type: "point", external_reference: a.ref, transactions: { payments: [{ amount: "5.00" }] }, config: { point: { terminal_id: TERM }, payment_method: { default_type: "qr" } } } });
    expect(a.ref).toMatch(/^[\w-]{1,64}$/);
    await expect(send()).rejects.toThrow(/em aberto/);
  });
  it("sem resposta: repete com a mesma referência; recusa definitiva encerra", async () => {
    reply = () => "timeout";
    await expect(send()).rejects.toThrow(/não respondeu/);
    const [a] = (await pointProofState(adm)).attempts;
    expect(a.status).toBe("sending");
    reply = () => ({ body: { id: "ORD1", status: "created" } });
    expect(await resendProofCharge(adm, a.ref)).toMatchObject({ orderId: "ORD1", status: "created" });
    expect(new Set(calls.map((c) => c.idem))).toEqual(new Set([a.ref]));
    await expect(resendProofCharge(adm, a.ref)).rejects.toThrow(/já foi recebida/);
    reply = () => ({ body: { status: "canceled" } });
    expect((await cancelProofCharge(adm, a.ref)).status).toBe("canceled");
    reply = () => ({ status: 409, body: { errors: [{ code: "already_queued_order_on_terminal" }] } });
    await expect(send()).rejects.toThrow(/cobrança aberta/);
    expect((await pointProofState(adm)).attempts[0].status).toBe("refused");
  });
  it("dois envios ao mesmo tempo: só um sai, e nenhuma gravação simultânea se perde", async () => {
    const r = await Promise.allSettled([send(), send("qr"), refreshProofTerminals(adm), send("debit_card")]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(2);
    expect(calls.filter((c) => c.path === "/v1/orders")).toHaveLength(1);
    const s = await pointProofState(adm);
    expect(s.attempts).toHaveLength(1);
    expect(s.attempts[0].orderId).toBe("ORD1");
    expect(s.terminals).toHaveLength(1);
  });
  it("reenvio recusado não encerra; só a pessoa encerra, e depois de 12 h não repete", async () => {
    reply = () => "timeout";
    await expect(send()).rejects.toThrow(/não respondeu/);
    const { ref } = (await pointProofState(adm)).attempts[0];
    reply = () => ({ status: 401 });
    await expect(resendProofCharge(adm, ref)).rejects.toThrow(/credencial/);
    expect((await pointProofState(adm)).attempts[0].status).toBe("sending");
    await expect(send()).rejects.toThrow(/em aberto/);
    const n = calls.length;
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 13 * 3600_000);
    try { await expect(resendProofCharge(adm, ref)).rejects.toThrow(/muito tempo/); } finally { vi.restoreAllMocks(); }
    expect(calls).toHaveLength(n);
    expect((await closeProofCharge(adm, ref)).status).toBe("closed");
    await expect(closeProofCharge(adm, ref)).rejects.toThrow(/já terminou/);
  });
  it("pagamento sem detalhes: a cobrança fica paga e ainda pode ser devolvida", async () => {
    const a = await send();
    reply = (_m, p) => (p.startsWith("/v1/payments/") ? { status: 403 } : { body: order("credit_card") });
    const b = await checkProofCharge(adm, a.ref);
    expect(b.status).toBe("processed");
    expect(b.error).toMatch(/detalhes do pagamento/);
    expect(proofVerdict(b)).toBeNull();
    reply = () => ({ body: { status: "refunded" } });
    expect((await refundProofCharge(adm, a.ref)).status).toBe("refunded");
  });
  it("modo PDV liga e desliga", async () => {
    reply = () => ({ body: {} });
    await setProofTerminalMode(adm, TERM, "PDV");
    expect(calls[0]).toMatchObject({ method: "PATCH", path: "/terminals/v1/setup", body: { terminals: [{ id: TERM, operating_mode: "PDV" }] } });
    expect((await pointProofState(adm)).terminals[0].mode).toBe("PDV");
  });
});

describe("o que volta", () => {
  it("cartão: autorização, terminal, bandeira e valor líquido; nada de pessoa fica guardado", async () => {
    const a = await send();
    reply = () => ({ body: order("credit_card", "at_terminal") });
    const waiting = await checkProofCharge(adm, a.ref);
    expect(waiting.found).toBeNull();
    expect(proofVerdict(waiting)).toBeNull();
    reply = (_m, p) => ({ body: p.startsWith("/v1/payments/998877") ? cardPayment : order("credit_card") });
    const b = await checkProofCharge(adm, a.ref);
    expect(b.found).toMatchObject({ authorizationCode: "123456", terminalId: TERM, brand: "master", lastDigits: "4321", acquirer: "adq", paid: 500, net: 486 });
    expect(proofVerdict(b)).toEqual({ ok: true, missing: [], inconclusive: false });
    const saved = JSON.stringify([await listAll(store, "settings", { filters: [["eq", "key", "payments.pointProof"]] }), await listAll(store, "audit_logs")]);
    for (const x of ["FULANO", "11122233344", "fulano@", "555555", "segredo-da-prova"]) expect(saved).not.toContain(x);
    reply = () => ({ body: { status: "refunded" } });
    expect((await refundProofCharge(adm, a.ref)).status).toBe("refunded");
    await expect(refundProofCharge(adm, a.ref)).rejects.toThrow(/cobrança paga/);
  });
  it("Pix: acha o código único em qualquer campo e reprova quando não vem", () => {
    const pay = { id: 998877, status: "approved", payment_method_id: "pix", point_of_interaction: { transaction_data: { transaction_id: `PIX${E2E}`, bank_info: { payer: { long_name: "FULANO", ref: E2E } } } } };
    const found = extractProof(order("qr"), pay);
    expect(E2E).toHaveLength(32);
    expect(found).toMatchObject({ endToEndId: E2E, endToEndPath: "payment.point_of_interaction.transaction_data.transaction_id", authorizationCode: null });
    const base = { ref: "x", kind: "qr" as const, amount: 500, terminalId: TERM, status: "processed", orderId: "ORD1", createdAt: "", createdBy: "", checkedAt: null, error: null };
    expect(proofVerdict({ ...base, found })).toEqual({ ok: true, missing: [], inconclusive: false });
    const without = extractProof(order("qr"), { ...pay, point_of_interaction: { transaction_data: { bank_info: { payer: { ref: E2E } } } } });
    expect(without.endToEndId).toBeNull();
    expect(proofVerdict({ ...base, found: without })).toEqual({ ok: false, missing: ["código único do Pix (endToEndId)"], inconclusive: false });
    expect(proofVerdict({ ...base, found: { ...without, provider: "mercadopago" } })!.inconclusive).toBe(true);
    expect(proofVerdict({ ...base, found: { ...without, provider: "external", brand: "outro" } })!.inconclusive).toBe(false);
  });
  it("não cria venda, cobrança, título nem nota; o histórico fica na empresa da plataforma", async () => {
    const count = async () => Promise.all(["sales", "payment_intents", "titles", "fiscal_documents", "sale_payments"].map(async (c) => (await listAll(store, c)).length));
    const before = await count();
    const a = await send("debit_card");
    reply = (_m, p) => ({ body: p.startsWith("/v1/payments/") ? cardPayment : order("debit_card") });
    await checkProofCharge(adm, a.ref);
    expect(await count()).toEqual(before);
    const logs = (await listAll(store, "audit_logs")).filter((l) => String(l.action).startsWith("point_proof."));
    expect(logs.length).toBeGreaterThan(0);
    expect(new Set(logs.map((l) => l.companyId))).toEqual(new Set([platformId]));
  });
});
