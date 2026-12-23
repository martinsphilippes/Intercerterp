import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import "@/domain/jobs-registry";
import { listAll } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import type { Ctx } from "@/lib/core/ctx";
import { finalizeSale, type FinalizeSaleInput } from "@/domain/sales";
import { openSession } from "@/domain/cash";
import { getFiscalConfig } from "@/domain/fiscal/service";
import { groupNoNote, noNoteKind } from "@/domain/no-note-rules";
import { ACTIONS_NOT_SYNCED, templateSyncPlan } from "@/lib/auth/role-sync";
import { DEFAULT_ROLES } from "@/lib/permissions";
import { queryNoNoteSales } from "@/app/(app)/vendas/queries";
import { runDueJobs } from "@/lib/core/jobs";

/** §93: desmarcar "Emitir NFC-e" exige permissão e motivo, e a venda aparece no relatório de vendas sem nota. */
let store: Store;
let refs: DemoRefs;
let cashier: Ctx;
let admin: Ctx;
const PWD = "Intercert@2026";
const reason = "Impressora fiscal sem papel";
const sell = (ctx: Ctx, idemKey: string, extra: Partial<FinalizeSaleInput>) =>
  finalizeSale(ctx, { idemKey, terminalId: refs.terminals.cx1.id, items: [{ skuId: refs.skus["bone-u"].id, qty: 1000, unitPrice: 4490 }], payments: [{ methodId: refs.methods.dinheiro.id, amount: 4490, received: 4490 }], ...extra });
const count = async () => (await listAll(store, "sales")).length;
const logs = () => listAll(store, "audit_logs", { filters: [["eq", "action", "sale.no_note"]] });

beforeAll(async () => {
  store = freshStore();
  refs = await seedBase(store);
  cashier = await refs.ctxFor("cashier", "matriz");
  admin = await refs.ctxFor("admin", "matriz");
  await openSession(cashier, { terminalId: refs.terminals.cx1.id, openingFund: 10000 });
});

describe("desmarcar “Emitir NFC-e”", () => {
  it("sem motivo ou sem responsável a venda não é gravada", async () => {
    await expect(sell(cashier, "n-1", { emitFiscal: false, noNote: {} })).rejects.toMatchObject({ code: "no_note_reason" });
    await expect(sell(cashier, "n-1", { emitFiscal: false, noNote: { reason: " abc " } })).rejects.toMatchObject({ code: "no_note_reason" });
    await expect(sell(cashier, "n-1", { emitFiscal: false, noNote: { reason } })).rejects.toMatchObject({ code: "no_note_approval" });
    await expect(sell(cashier, "n-1", { emitFiscal: false, noNote: { reason, approval: { login: "gerente", password: "errada" } } })).rejects.toThrow(/inválidos/);
    await expect(sell(cashier, "n-1", { emitFiscal: false, noNote: { reason, approval: { login: "caixa", password: PWD } } })).rejects.toThrow(/não tem a permissão/);
    expect(await count()).toBe(0);
  });

  it("com o responsável: quem, quando, qual venda e por quê ficam na venda e na auditoria, uma vez só", async () => {
    const input = { emitFiscal: false, noNote: { reason, approval: { login: "gerente", password: PWD } } };
    const s = await sell(cashier, "n-2", input);
    expect(s).toMatchObject({ fiscalStatus: "not_required", operatorId: cashier.user.id, noNoteReason: reason, noNoteById: refs.users.manager.id });
    await sell(cashier, "n-2", input);
    const l = await logs();
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ entityId: s.id, reason });
    expect(l[0].summary).toContain("autorizado por");
    expect(JSON.stringify(await listAll(store, "audit_logs"))).not.toContain(PWD);
  });

  it("quem tem a permissão decide sozinho, mas também dá o motivo", async () => {
    await expect(sell(admin, "n-3", { emitFiscal: false, noNote: {} })).rejects.toMatchObject({ code: "no_note_reason" });
    expect(await sell(admin, "n-3", { emitFiscal: false, noNote: { reason } })).toMatchObject({ noNoteById: admin.user.id });
  });

  it("venda com nota e filial que não emite NFC-e continuam como antes", async () => {
    const s = await sell(cashier, "n-4", { noNote: null });
    expect(s.noNoteReason ?? null).toBeNull();
    const cfg = (await getFiscalConfig(store, cashier.companyId, refs.branches.matriz.id))!;
    await store.update("fiscal_configs", cfg.id, { nfceEnabled: false });
    const off = await sell(cashier, "n-5", { emitFiscal: false, noNote: {} });
    expect(off.noNoteReason ?? null).toBeNull();
    await store.update("fiscal_configs", cfg.id, { nfceEnabled: true });
  });

  it("a permissão nova não entra sozinha em perfil que já existe; perfil novo de gerente nasce com ela e o de caixa não", () => {
    expect(ACTIONS_NOT_SYNCED).toContain("sale.no_note");
    const tpl = DEFAULT_ROLES.find((r) => r.key === "manager")!;
    expect(tpl.actions).toContain("sale.no_note");
    expect(DEFAULT_ROLES.find((r) => r.key === "cashier")!.actions).not.toContain("sale.no_note");
    const old = tpl.actions.filter((a) => a !== "sale.no_note");
    for (const templateActions of [old, null]) expect(templateSyncPlan({ id: "r", system: true, key: "manager", actions: old, templateActions })?.missing ?? []).not.toContain("sale.no_note");
  });
});

describe("relatório de vendas sem nota", () => {
  it("separa desmarcada, nota não autorizada e loja sem emissão", () => {
    const s = (fiscalStatus: string, noNoteReason: string | null = null, status = "completed") => noNoteKind({ status, fiscalStatus, noNoteReason });
    expect([s("authorized"), s("authorized", "x"), s("not_required", "x"), s("not_required"), s("error"), s("rejected", "x"), s("not_required", "x", "cancelled")]).toEqual([null, null, "unchecked", "no_document", "pending", "pending", null]);
  });

  it("soma por loja e por operador e filtra a lista", async () => {
    for (let i = 0; i < 3; i++) await runDueJobs(store, { limit: 50 });
    const { rows, period } = await queryNoNoteSales(admin, { q: "", f: { tipo: "unchecked" } });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.noNoteReason === reason && r.noNoteByName)).toBe(true);
    const groups = groupNoNote(period);
    expect(groups.map((g) => [g.operatorName, g.unchecked, g.uncheckedTotal, g.noDocument])).toEqual(expect.arrayContaining([[cashier.user.name, 1, 4490, 1], [admin.user.name, 1, 4490, 0]]));
    expect(groups.find((g) => g.operatorName === cashier.user.name)!.sales).toBe(3);
    // NF-e autorizada depois a partir da venda: a venda sai da lista e dos totais
    const nfe = await store.create("fiscal_documents", { companyId: admin.companyId, branchId: rows[0].branchId, ref: "nfe-avulsa-teste", model: "nfe", originType: "sale", originId: rows.find((r) => r.operatorId === cashier.user.id)!.id, status: "authorized" });
    const after = await queryNoNoteSales(admin, { q: "", f: { tipo: "unchecked" } });
    expect(after.rows).toHaveLength(1);
    expect(groupNoNote(after.period).find((g) => g.operatorName === cashier.user.name)).toMatchObject({ unchecked: 0, sales: 3 });
    await store.update("fiscal_documents", nfe.id, { status: "cancelled" });
    expect((await queryNoNoteSales(admin, { q: "", f: { tipo: "unchecked" } })).rows).toHaveLength(2);
    expect((await queryNoNoteSales(admin, { q: "", f: { operador: admin.user.id } })).rows).toHaveLength(1);
    expect((await queryNoNoteSales({ ...admin, branchId: refs.branches.shopping?.id ?? "outra" }, { q: "", f: {} })).rows).toHaveLength(0);
  });
});
