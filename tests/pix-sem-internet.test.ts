import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrap: async () => undefined }));
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import "@/domain/jobs-registry";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { detId, listAll } from "@/lib/db";
import { setSetting } from "@/lib/core/settings";
import { runDueJobs } from "@/lib/core/jobs";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { openSession } from "@/domain/cash";
import { cancelSale, finalizeSale, prepareSale } from "@/domain/sales";
import { importBankFile, reconcile } from "@/domain/reconciliation";
import { NEXT_ACTION, NOTIFICATION_TYPES } from "@/domain/notifications";
import { MODULES_CATALOG } from "@/lib/modules/catalog";
import { OFFLINE_PIX_WINDOW_H, confirmOfflinePix, listOfflinePix, offlinePixOpen, recheckOfflinePix } from "@/domain/payments/pix-offline";
import { mobilePanel } from "@/domain/mobile/panel";
import { ensureVapidPublicKey, newDeviceKey, pushPayloadFor, registerDevice, savePushSubscription } from "@/domain/mobile/devices";

/**
 * Pix de venda feita sem internet (pedido do titular, 18/12/2026): além de aparecer na conciliação Pix, o gerente é
 * avisado — no painel, nas notificações e no celular — quando o Pix não casa com um recebimento em até 24 horas.
 * "Recebimento" = o lançamento da venda conciliado com o extrato do banco. Só com o Pix integrado ligado.
 */

const ROOT = path.resolve(__dirname, "..");
const H = 3600_000;
const FCM = "https://fcm.googleapis.com/fcm/send/celular-do-gerente-1";

function ofx(rows: Array<{ date: string; amount: string; fitid: string }>) {
  const body = rows.map((r) => `<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>${r.date.replace(/-/g, "")}<TRNAMT>${r.amount}<FITID>${r.fitid}<MEMO>PIX RECEBIDO</STMTTRN>`).join("\n");
  return Buffer.from(`OFXHEADER:100\nVERSION:102\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><BANKID>323<ACCTID>998877-1</BANKACCTFROM><BANKTRANLIST>\n${body}\n</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`);
}

describe("Pix de venda feita sem internet — aviso ao gerente em 24 h", () => {
  let store: MemoryStore;
  let refs: DemoRefs;
  let admin: Ctx;
  let manager: Ctx;
  let cashier: Ctx;
  let price: number;
  let sent: Array<{ url: string; body: Buffer }>;
  const terminalId = () => refs.terminals.cx1.id;
  const item = () => [{ skuId: refs.skus["caneca-u"].id, qty: 1000 }];
  const on = (key: string, v = true) => setSetting(store, refs.company.id, null, `feature.${key}`, v);
  const notes = () => listAll(store, "notifications", { filters: [["eq", "type", "pix_offline"]] });
  const checks = () => listAll(store, "pix_offline_checks", {});
  /** venda sincronizada do PDV sem internet (chave "offline:"), com Pix registrado pelo caixa e cliente identificado */
  const offlineSale = (key: string, occurredAt = new Date().toISOString()) =>
    finalizeSale(cashier, { terminalId: terminalId(), idemKey: `offline:${key}`, occurredAt, customerId: refs.customers.mercado.id, items: item(), payments: [{ methodId: refs.methods.pix.id, amount: price, reference: "COMPROVANTE-CLIENTE" }] } as any);
  const later = (hours: number) => vi.setSystemTime(Date.now() + hours * H);

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    sent = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL, init: RequestInit = {}) => {
      sent.push({ url: String(url), body: Buffer.from(init.body as Uint8Array) });
      return new Response(null, { status: 201 });
    }));
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
    cashier = await refs.ctxFor("cashier", "matriz");
    // o titular dá ao perfil Gerente a permissão de gerente do Pix (nada entra sozinho nos perfis)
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
  });

  it("desligado: a venda sem internet com Pix segue como hoje — nada é registrado nem avisado; o aviso tem tipo e destino próprios", async () => {
    const s = await offlineSale("desligado-1");
    expect(s.status).toBe("completed");
    expect(await checks()).toHaveLength(0);
    expect(await listAll(store, "jobs", { filters: [["eq", "type", "pix.offline_check"]] })).toHaveLength(0);
    later(25);
    expect(await recheckOfflinePix(store, refs.company.id)).toMatchObject({ tracked: 0, checked: 0 });
    expect(await notes()).toHaveLength(0);
    // a Central de notificações conhece o tipo novo; a tarefa e a conferência diária são do módulo do Pix
    expect(NOTIFICATION_TYPES.map((t) => t.key)).toContain("pix_offline");
    expect(NEXT_ACTION.pix_offline.cta).toBeTruthy();
    const pag = MODULES_CATALOG.find((m) => m.key === "tec.pagamentos")!;
    expect(pag.surfaces.jobs).toContain("pix.offline_check");
    expect(pag.surfaces.routines).toContain("pix.offline_recheck");
  });

  it("sem recebimento em 24 h: o gerente é avisado no painel, nas notificações e no celular — sem dado do cliente", async () => {
    await on("pixIntegrado");
    // celular do gerente cadastrado, com os avisos ligados (app do gestor, 37.05)
    await on("appGestor");
    await on("avisosCelular");
    const mgrPhone: Ctx = { ...manager, user: { ...manager.user, actions: [...((manager.user.actions as string[]) ?? []), "mobile.use"] as any } };
    const dev = await registerDevice(mgrPhone, { deviceKey: newDeviceKey(), sessionSecret: null, label: "Celular do Gustavo", userAgent: "Mozilla/5.0 (Linux; Android 14) Mobile" });
    await ensureVapidPublicKey(mgrPhone, "https://erp.test");
    const ecdh = crypto.createECDH("prime256v1");
    ecdh.generateKeys();
    await savePushSubscription(mgrPhone, dev, { endpoint: FCM, expirationTime: null, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: crypto.randomBytes(16).toString("base64url") } });

    const sale = await offlineSale("sem-recebimento-1");
    const [c] = await checks();
    expect(c).toMatchObject({ saleId: sale.id, amount: price, status: "pending" });
    expect(Date.parse(c.dueAt) - Date.parse(c.occurredAt)).toBe(OFFLINE_PIX_WINDOW_H * H);
    // antes das 24 h: nada
    later(23);
    await runDueJobs(store, { types: ["pix.offline_check"] });
    expect((await store.get("pix_offline_checks", c.id))!.status).toBe("pending");
    expect(await notes()).toHaveLength(0);
    // passou de 24 h sem casar com um recebimento: aviso de prioridade alta
    later(2);
    await runDueJobs(store, { types: ["pix.offline_check"] });
    expect((await store.get("pix_offline_checks", c.id))!.status).toBe("alerted");
    const ns = await notes();
    const who = new Set(ns.map((n) => n.userId));
    expect(who.has(refs.users.manager.id)).toBe(true);
    expect(who.has(refs.users.admin.id)).toBe(true);
    expect(who.has(refs.users.cashier.id)).toBe(false);
    expect(ns.length).toBe(who.size); // uma notificação por pessoa
    for (const n of ns) {
      expect(n).toMatchObject({ priority: "high", link: "/financeiro/pix", occurrenceStatus: "open" });
      expect(`${n.title} ${n.body}`).not.toContain(refs.customers.mercado.name);
      expect(`${n.title} ${n.body}`).not.toContain(String(refs.customers.mercado.doc ?? "sem-doc"));
    }
    // painel do gestor (computador e celular): só para quem confere o Pix
    expect(await offlinePixOpen(store, refs.company.id, [refs.branches.matriz.id])).toEqual({ count: 1, amount: price });
    const modules = { purchases: false, payables: false };
    expect((await mobilePanel(manager, { branchIds: [refs.branches.matriz.id], consolidated: false, modules } as any)).pixOffline).toEqual({ count: 1, amount: price });
    expect((await mobilePanel(cashier, { branchIds: [refs.branches.matriz.id], consolidated: false, modules } as any)).pixOffline).toBeNull();
    // celular: o aviso vai cifrado ao serviço do celular, com texto fixo (o detalhe só dentro do app, com login)
    await runDueJobs(store, { types: ["mobile.push"] });
    expect(sent.map((r) => r.url)).toEqual([FCM]);
    expect(sent[0].body.toString("latin1")).not.toContain(refs.customers.mercado.name);
    const mine = ns.find((n) => n.userId === refs.users.manager.id)!;
    expect(pushPayloadFor(mine)).toEqual({ title: "Intercert", body: "Pix de venda sem internet não conferido. Abra o app para ver o detalhe.", url: `/celular/avisos/${mine.id}`, tag: "pix_offline" });
    // a conferência diária não repete o aviso
    later(24);
    await recheckOfflinePix(store, refs.company.id);
    expect(await notes()).toHaveLength(ns.length);
    // o painel do gestor e a tela Financeiro › Pix usam o mesmo critério
    const src = fs.readFileSync(path.join(ROOT, "src/app/(app)/dashboard/page.tsx"), "utf8");
    expect(src).toContain("offlinePixOpen(s.ctx.store, s.ctx.companyId, rp.branchIds)");
    expect((await listOfflinePix(manager))[0]).toMatchObject({ saleId: sale.id, status: "alerted" });
    expect(await listOfflinePix(cashier)).toEqual([]);
  });

  it("casou com o extrato do banco: antes das 24 h não avisa; depois do aviso, o aviso se encerra sozinho", async () => {
    await on("pixIntegrado");
    const a = await offlineSale("casa-antes");
    const b = await offlineSale("casa-depois");
    const pixAcc = refs.accounts.pix.id;
    const entryOf = (saleId: string) => detId("entry", `salepay:${saleId}:1`);
    const day = new Date().toISOString().slice(0, 10);
    const imp = await importBankFile(admin, { accountId: pixAcc, fileName: "extrato.ofx", data: ofx([{ date: day, amount: (price / 100).toFixed(2), fitid: "PIX-A" }, { date: day, amount: (price / 100).toFixed(2), fitid: "PIX-B" }]) });
    const [txA, txB] = await listAll(store, "bank_transactions", { filters: [["eq", "importId", imp.import.id]] });
    // venda A conciliada com o extrato antes das 24 h
    await reconcile(admin, { accountId: pixAcc, bankTxIds: [txA.id], entryIds: [entryOf(a.id)], idemKey: "rec-a" });
    later(25);
    await runDueJobs(store, { types: ["pix.offline_check"] });
    const byS = async (saleId: string) => (await checks()).find((c) => c.saleId === saleId)!;
    expect(await byS(a.id)).toMatchObject({ status: "matched", matchedVia: "bank" });
    expect((await byS(b.id)).status).toBe("alerted");
    const ns = await notes();
    expect(ns.length).toBeGreaterThan(0);
    expect(ns.every((n) => n.originId === detId("pixoff", detId("salepay", b.id, 1)))).toBe(true);
    // venda B conciliada depois do aviso: some do painel na hora e o aviso se encerra na conferência
    await reconcile(admin, { accountId: pixAcc, bankTxIds: [txB.id], entryIds: [entryOf(b.id)], idemKey: "rec-b" });
    expect(await offlinePixOpen(store, refs.company.id, null)).toEqual({ count: 0, amount: 0 });
    await recheckOfflinePix(store, refs.company.id);
    expect(await byS(b.id)).toMatchObject({ status: "matched", matchedVia: "bank" });
    expect((await notes()).every((n) => n.occurrenceStatus === "resolved")).toBe(true);
  });

  it("venda cancelada: a conferência se encerra sem aviso", async () => {
    await on("pixIntegrado");
    const s = await offlineSale("cancelada");
    await cancelSale(admin, s.id, "Cliente desistiu");
    later(25);
    await runDueJobs(store, { types: ["pix.offline_check"] });
    expect((await checks())[0].status).toBe("cancelled");
    expect(await notes()).toHaveLength(0);
  });

  it("marcar como conferido: só quem confere o Pix, com observação, na auditoria; o aviso se encerra", async () => {
    await on("pixIntegrado");
    await offlineSale("conferido");
    later(25);
    await runDueJobs(store, { types: ["pix.offline_check"] });
    const [c] = await checks();
    expect(c.status).toBe("alerted");
    await expect(confirmOfflinePix(cashier, c.id, "vi no extrato")).rejects.toMatchObject({ code: "forbidden" });
    await expect(confirmOfflinePix(manager, c.id, "  ")).rejects.toThrow(/observação/);
    await confirmOfflinePix(manager, c.id, "Conferido no extrato de hoje");
    expect((await store.get("pix_offline_checks", c.id))!).toMatchObject({ status: "confirmed", matchedVia: "manual", confirmedByName: manager.user.name });
    await expect(confirmOfflinePix(manager, c.id, "de novo")).rejects.toMatchObject({ code: "already" });
    const logs = await listAll(store, "audit_logs", { filters: [["eq", "action", "pix.offline_confirm"]] });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ userId: refs.users.manager.id, reason: "Conferido no extrato de hoje" });
    expect((await notes()).every((n) => n.occurrenceStatus === "resolved")).toBe(true);
    expect(await offlinePixOpen(store, refs.company.id, null)).toEqual({ count: 0, amount: 0 });
  });

  it("rede de segurança: se o registro falhar na sincronização, a conferência diária registra pela auditoria do Pix manual", async () => {
    await on("pixIntegrado");
    const s = await offlineSale("falhou-registro");
    // simula a falha: nada registrado no momento da sincronização
    for (const c of await checks()) await store.delete("pix_offline_checks", c.id);
    for (const j of await listAll(store, "jobs", { filters: [["eq", "type", "pix.offline_check"]] })) await store.delete("jobs", j.id);
    later(25);
    const r = await recheckOfflinePix(store, refs.company.id);
    expect(r.tracked).toBe(1);
    expect((await checks())[0]).toMatchObject({ saleId: s.id, status: "alerted" });
    expect((await notes()).length).toBeGreaterThan(0);
    // repetir não duplica nada
    expect((await recheckOfflinePix(store, refs.company.id)).tracked).toBe(0);
    expect(await checks()).toHaveLength(1);
  });
});
