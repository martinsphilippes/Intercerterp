import { describe, it, expect, beforeEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrap: async () => undefined }));
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import type { Store } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import { listAll } from "@/lib/db";
import { setSetting, FEATURE_DEFAULTS } from "@/lib/core/settings";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { createTitle } from "@/domain/finance";
import { listContacts, saveContact, removeContact, billingEmail, normalizeContact } from "@/domain/contacts";
import { recordConsent, consentHistory, consentAllows, consentState } from "@/domain/consents";
import { walletCustomers, walletSummary, transferCustomers } from "@/domain/customer-wallet";
import { saveCarrier, normalizePlate, listCarriers } from "@/domain/carriers";
import { postponePlan, postponeTitle, dueChangeHistory } from "@/domain/due-change";
import { saveCollectionRule, runCollectionRule, dueSteps, fillTemplate, normalizeRule, getCollectionRule } from "@/domain/collection-rule";
import { PARAM_MAP } from "@/app/(app)/administracao/parametros/catalog";
import { SPECIAL_ACTIONS } from "@/lib/permissions";
import { ACTIONS_NOT_SYNCED, templateSyncPlan } from "@/lib/auth/role-sync";
import { ROLE_TEMPLATES } from "@/lib/permissions";
import { MODULES_CATALOG } from "@/lib/modules/catalog";
import { NAV } from "@/components/shell/nav";
import { COLLECTION_MAP } from "@/lib/db/schema";

/**
 * Etapa 7, grupo 3 (clientes, fornecedores e contas a receber): contatos (01.17), CEP (01.18), carteira (06.22),
 * consentimentos (24.22), transportadoras (01.10), alteração de vencimento (19.15) e régua de cobrança (38.01).
 * Tudo atrás de recurso desligado; nenhuma mensagem sai sem a empresa ligar.
 */

const ROOT = path.resolve(__dirname, "..");
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/MODULE_CATALOG/catalogo-modulos-erp-v2.json"), "utf8"));
const node = (code: string) => catalog.items.find((n: any) => n.code === code);
const NEW_FEATURES = ["cadastroContatos", "buscaCep", "carteiraClientes", "consentimentos", "cadastroTransportadoras", "alteracaoVencimento", "reguaCobranca"];
const NEW_ACTIONS = ["contacts.manage", "customers.wallet", "customers.consent", "carriers.manage", "finance.due_change", "finance.collection_rule"];

describe("puros", () => {
  it("contato: normaliza, valida e-mail e telefone; e-mail de cobrança prefere o contato marcado", () => {
    expect(normalizeContact({ name: " Ana ", email: "ANA@X.COM", phone: "(11) 98888-7777", billing: true })).toMatchObject({ name: "Ana", email: "ana@x.com", phone: "11988887777", billing: true });
    expect(() => normalizeContact({ name: "" })).toThrow(/nome/);
    expect(() => normalizeContact({ name: "a", email: "x" })).toThrow(/E-mail/);
    expect(billingEmail({ email: "geral@x.com", contacts: [{ name: "B", email: "fin@x.com", billing: true }] } as any)).toBe("fin@x.com");
    expect(billingEmail({ email: "geral@x.com", contacts: [{ name: "B", email: "b@x.com" }] } as any)).toBe("geral@x.com");
  });

  it("consentimento: vale o mais recente; modo explícito exige aceite", () => {
    const h = [{ purpose: "cobranca", channel: "email", granted: false, at: "2026-12-18" }, { purpose: "cobranca", channel: "email", granted: true, at: "2026-12-10" }] as any[];
    expect(consentAllows(h, "cobranca", "email")).toBe(false);
    expect(consentAllows([], "cobranca", "email")).toBe(false);
    expect(consentAllows([], "cobranca", "email", "unless_refused")).toBe(true);
    expect(consentAllows(h, "cobranca", "email", "unless_refused")).toBe(false);
    expect(consentState(h).find((s) => s.purpose === "cobranca" && s.channel === "email")?.granted).toBe(false);
  });

  it("placa, prorrogação, passos da régua e modelo", () => {
    expect(normalizePlate("abc-1d23")).toBe("ABC1D23");
    expect(normalizePlate("ABC1234")).toBe("ABC1234");
    expect(() => normalizePlate("AB12345")).toThrow(/Placa/);
    const insts = [{ id: "a", number: 1, dueDate: "2026-12-10", status: "paid" }, { id: "b", number: 2, dueDate: "2027-01-10", status: "open" }, { id: "c", number: 3, dueDate: "2027-02-10", status: "partial" }] as any[];
    expect(postponePlan(insts, { mode: "days", days: 10, reason: "x" }).map((p) => p.to)).toEqual(["2027-01-20", "2027-02-20"]);
    expect(postponePlan(insts, { mode: "date", firstDate: "2027-01-15", reason: "x" }).map((p) => p.to)).toEqual(["2027-01-15", "2027-02-15"]);
    expect(() => postponePlan(insts, { mode: "days", days: 0, reason: "x" })).toThrow();
    const steps = [{ days: -3, channels: ["email" as const] }, { days: 1, channels: ["screen" as const] }];
    expect(dueSteps(steps, "2026-12-20", "2026-12-17").map((s) => s.days)).toEqual([-3]);
    expect(dueSteps(steps, "2026-12-20", "2026-12-21").map((s) => s.days)).toEqual([1]);
    expect(dueSteps(steps, "2026-12-20", "2026-12-24").map((s) => s.days)).toEqual([1]); // atraso da rotina: até 3 dias
    expect(dueSteps(steps, "2026-12-20", "2026-12-25").map((s) => s.days)).toEqual([]);
    expect(fillTemplate("{cliente} {situacao} {vencimento}", { cliente: "Ana", situacao: "vence", vencimento: "20/12/2026" })).toBe("Ana vence 20/12/2026");
    expect(() => normalizeRule({ active: true, steps: [{ days: 1, channels: ["whatsapp"] }], consentMode: "explicit" }, false)).toThrow(/WhatsApp/);
    expect(() => normalizeRule({ active: true, steps: [], consentMode: "explicit" }, false)).toThrow(/passo/);
  });
});

describe("integração", () => {
  let store: Store;
  let refs: DemoRefs;
  let admin: Ctx;
  let cashier: Ctx;
  let cid: string;

  beforeEach(async () => {
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
    cashier = await refs.ctxFor("cashier", "matriz");
    cid = admin.companyId;
  });

  it("recursos começam desligados; permissões novas não chegam sozinhas a perfis gravados", () => {
    for (const k of NEW_FEATURES) {
      expect((FEATURE_DEFAULTS as Record<string, boolean>)[k]).toBe(false);
      expect(PARAM_MAP[`feature.${k}`]?.default).toBe(false);
    }
    const keys = SPECIAL_ACTIONS.map((a) => a.key as string);
    for (const a of NEW_ACTIONS) {
      expect(keys).toContain(a);
      expect(ACTIONS_NOT_SYNCED).toContain(a);
    }
    for (const t of ROLE_TEMPLATES) {
      const old = (t.actions as string[]).filter((a) => !ACTIONS_NOT_SYNCED.includes(a));
      for (const applied of [old, []]) {
        const plan = templateSyncPlan({ id: "r", system: true, key: t.key, actions: old, templateActions: applied });
        for (const a of NEW_ACTIONS) expect(plan?.missing ?? []).not.toContain(a);
      }
    }
    for (const c of ["customer_consents", "collection_rules", "collection_events"]) expect(COLLECTION_MAP[c]).toBeTruthy();
    const navHrefs = NAV.flatMap((g) => g.items.map((i) => `${i.href}|${i.feature ?? ""}`));
    for (const h of ["/clientes/contatos|cadastroContatos", "/clientes/carteira|carteiraClientes", "/fornecedores/transportadoras|cadastroTransportadoras", "/financeiro/receber/regua|reguaCobranca"]) expect(navHrefs).toContain(h);
    expect(MODULES_CATALOG.find((m) => m.key === "financeiro.contas_receber")?.surfaces.routines).toContain("finance.collection_rule");
    expect(fs.readFileSync(path.join(ROOT, "src/domain/routines/finance.ts"), "utf8")).toContain('registerRoutine("finance.collection_rule"');
  });

  it("contatos: inclui, altera e remove na lista do cadastro, com auditoria; sem a permissão é recusado", async () => {
    const cust = Object.values(refs.customers)[0];
    const before = (cust.contacts ?? []).length;
    await saveContact(admin, "customer", cust.id, null, { name: "Joana Cobrança", email: "joana@cliente.com.br", billing: true });
    let rows = await listContacts(admin, { q: "joana" });
    expect(rows).toHaveLength(1);
    expect(rows[0].billing).toBe(true);
    await saveContact(admin, "customer", cust.id, rows[0].index, { name: "Joana Silva", email: "joana@cliente.com.br", billing: true, role: "Financeiro" });
    rows = await listContacts(admin, { billingOnly: true });
    expect(rows.map((r) => r.name)).toContain("Joana Silva");
    expect(billingEmail(await store.get("customers", cust.id))).toBe("joana@cliente.com.br");
    await expect(saveContact(cashier, "customer", cust.id, null, { name: "X" })).rejects.toThrow();
    await expect(removeContact(admin, "customer", cust.id, rows[0].index, "Outro nome")).rejects.toThrow(/mudou/);
    await removeContact(admin, "customer", cust.id, rows.find((r) => r.name === "Joana Silva")!.index, "Joana Silva");
    expect(((await store.get("customers", cust.id))!.contacts ?? []).length).toBe(before);
    const audits = await listAll(store, "audit_logs", { filters: [["eq", "entityId", cust.id]] });
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["contact.create", "contact.update", "contact.delete"]));
  });

  it("consentimento: registra aceite e recusa com histórico; promoções acompanham os campos antigos", async () => {
    const cust = Object.values(refs.customers)[0];
    await recordConsent(admin, cust.id, { purpose: "promocoes", channel: "whatsapp", granted: false, source: "atendimento" });
    await recordConsent(admin, cust.id, { purpose: "cobranca", channel: "email", granted: true, source: "formulario" });
    const h = await consentHistory(store, cid, cust.id);
    expect(h).toHaveLength(2);
    expect(consentAllows(h, "cobranca", "email")).toBe(true);
    const c = (await store.get("customers", cust.id))!;
    expect(c.promoChannels ?? []).not.toContain("whatsapp");
    await expect(recordConsent(cashier, cust.id, { purpose: "cobranca", channel: "email", granted: false, source: "outro" })).rejects.toThrow();
    const audits = await listAll(store, "audit_logs", { filters: [["eq", "entityId", cust.id]] });
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["consent.grant", "consent.revoke"]));
  });

  it("carteira: resumo por vendedor e transferência com motivo e auditoria", async () => {
    const custs = Object.values(refs.customers).slice(0, 2);
    const seller = Object.values(refs.users).find((u) => u.id !== custs[0].sellerId && (u.companyIds ?? []).includes(cid) && u.status !== "inactive")!;
    const rows = await walletCustomers(admin);
    expect(walletSummary(rows).reduce((a, w) => a + w.customers, 0)).toBe(rows.length);
    await expect(transferCustomers(admin, custs.map((c) => c.id), seller.id, "")).rejects.toThrow(/motivo/);
    await expect(transferCustomers(cashier, custs.map((c) => c.id), seller.id, "redistribuição")).rejects.toThrow();
    const r = await transferCustomers(admin, custs.map((c) => c.id), seller.id, "redistribuição");
    expect(r.moved).toBeGreaterThan(0);
    for (const c of custs) expect((await store.get("customers", c.id))!.sellerId).toBe(seller.id);
    const again = await transferCustomers(admin, custs.map((c) => c.id), seller.id, "redistribuição");
    expect(again.moved).toBe(0);
    const audits = await listAll(store, "audit_logs", { filters: [["eq", "action", "customer.wallet_transfer"]] });
    expect(audits.length).toBe(r.moved);
  });

  it("transportadora: marca, RNTRC e veículos; valida; desmarca sem apagar", async () => {
    const sup = Object.values(refs.suppliers)[0];
    await expect(saveCarrier(admin, sup.id, { isCarrier: true, rntrc: "123" })).rejects.toThrow(/RNTRC/);
    await expect(saveCarrier(admin, sup.id, { isCarrier: true, vehicles: [{ plate: "ABC1D23", uf: "SP", kind: "truck" }, { plate: "abc-1d23", uf: "SP", kind: "van" }] })).rejects.toThrow(/repetida/);
    await saveCarrier(admin, sup.id, { isCarrier: true, rntrc: "12345678", vehicles: [{ plate: "abc-1d23", uf: "sp", kind: "truck" }] });
    let s = (await store.get("suppliers", sup.id))!;
    expect(s.isCarrier).toBe(true);
    expect(s.carrierVehicles).toEqual([{ plate: "ABC1D23", uf: "SP", kind: "truck" }]);
    expect((await listCarriers(admin)).carriers.map((c) => c.id)).toContain(sup.id);
    await expect(saveCarrier(cashier, sup.id, { isCarrier: false })).rejects.toThrow();
    await saveCarrier(admin, sup.id, { isCarrier: false, rntrc: "12345678", vehicles: s.carrierVehicles });
    s = (await store.get("suppliers", sup.id))!;
    expect(s.isCarrier).toBe(false);
    expect(s.status).not.toBe("deleted");
  });

  async function receivable(customerId: string, dues: string[]) {
    return createTitle(admin, { kind: "receivable", partyType: "customer", partyId: customerId, partyName: "Cliente", description: "Venda a prazo", originType: "manual", installments: dues.map((d) => ({ dueDate: d, amount: 10000 })), idemKey: `t-${customerId}-${dues.join(",")}` });
  }

  it("prorrogação: todas as parcelas em aberto, motivo obrigatório, histórico; aviso só com consentimento", async () => {
    const cust = Object.values(refs.customers)[0];
    const t = await receivable(cust.id, ["2027-01-10", "2027-02-10"]);
    await expect(postponeTitle(admin, t.id, { mode: "days", days: 15, reason: "" })).rejects.toThrow(/motivo/);
    await expect(postponeTitle(cashier, t.id, { mode: "days", days: 15, reason: "acordo" })).rejects.toThrow();
    const r = await postponeTitle(admin, t.id, { mode: "days", days: 15, reason: "acordo", notifyCustomer: true });
    expect(r.changed).toBe(2);
    expect(r.notice).toBe("no_consent");
    const insts = (await listAll(store, "installments", { filters: [["eq", "titleId", t.id]] })).sort((a, b) => a.number - b.number);
    expect(insts.map((i) => i.dueDate)).toEqual(["2027-01-25", "2027-02-25"]);
    const h = await dueChangeHistory(admin, t.id);
    expect(h.map((x) => x.action)).toEqual(expect.arrayContaining(["title.postpone", "installment.update"]));
  });

  it("régua: nada sai com o recurso ou a régua desligados; cada passo uma vez; e-mail só com consentimento", async () => {
    const [c1, c2] = Object.values(refs.customers);
    await store.update("customers", c1.id, { email: "c1@cliente.com.br" });
    await store.update("customers", c2.id, { email: "c2@cliente.com.br" });
    await recordConsent(admin, c1.id, { purpose: "cobranca", channel: "email", granted: true, source: "formulario" });
    await receivable(c1.id, ["2026-12-20"]);
    await receivable(c2.id, ["2026-12-20"]);
    const ref = "2026-12-21";
    expect((await runCollectionRule(store, cid, ref)).skipped).toBe("feature_off");
    await setSetting(store, cid, null, "feature.reguaCobranca", true);
    expect((await runCollectionRule(store, cid, ref)).skipped).toBe("inactive");
    await expect(saveCollectionRule(cashier, { active: true, steps: [{ days: 1, channels: ["email", "screen"] }], consentMode: "explicit" }, false)).rejects.toThrow();
    await saveCollectionRule(admin, { active: true, steps: [{ days: 1, channels: ["email", "screen"] }], consentMode: "explicit" }, false);
    expect((await getCollectionRule(store, cid))?.active).toBe(true);
    const r1 = await runCollectionRule(store, cid, ref);
    // c1 tem consentimento mas o canal de e-mail não está configurado (falha registrada, nunca presumida); c2 sem consentimento
    expect(r1.noConsent).toBeGreaterThanOrEqual(1);
    expect(r1.failed + r1.email).toBeGreaterThanOrEqual(1);
    expect(r1.screen).toBeGreaterThanOrEqual(2);
    const ev1 = await listAll(store, "collection_events", { filters: [["eq", "companyId", cid]] });
    const r2 = await runCollectionRule(store, cid, ref);
    expect(r2.email + r2.screen + r2.noConsent + r2.failed + r2.noEmail).toBe(0);
    expect((await listAll(store, "collection_events", { filters: [["eq", "companyId", cid]] })).length).toBe(ev1.length);
    expect(ev1.filter((e) => e.customerId === c2.id && e.channel === "email").every((e) => e.status === "no_consent")).toBe(true);
    const audits = await listAll(store, "audit_logs", { filters: [["eq", "action", ["collection_rule.activate", "collection_rule.update"]]] });
    expect(audits.length).toBeGreaterThan(0);
  });

  it("catálogo 2.8.5: os 7 itens viram OP; nenhuma unidade muda", () => {
    expect(String(catalog.catalogVersion).split("-")[0].split(".").map(Number).reduce((a: number, n: number) => a * 1000 + n, 0)).toBeGreaterThanOrEqual(2008005);
    for (const c of ["01.17", "01.18", "06.22", "24.22", "01.10", "19.15", "38.01"]) expect(node(c).devStatus).toBe("OP");
    expect(node("38.01").notes).toMatch(/e-mail \(com consentimento\) e aviso na tela/);
    expect(catalog.items.filter((n: any) => n.commercialUnit).length).toBe(73);
  });
});
