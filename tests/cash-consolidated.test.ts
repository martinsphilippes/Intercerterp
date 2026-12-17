import { describe, it, expect, beforeEach } from "vitest";
import { freshStore } from "./helpers";
import { seedBase, type DemoRefs } from "@/domain/seed/base";
import { listAll } from "@/lib/db";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { today } from "@/lib/dates";
import { openSession, closeSession, sessionSummary, expectedOf, reopenSession } from "@/domain/cash";
import { finalizeSale } from "@/domain/sales";
import { consolidateSessions, periodsOverlap, type ConsolidationSession } from "@/domain/cash-consolidated-calc";
import { listDayClosings, loadConsolidation, registerDayClosing, revokeDayClosing, staleSessions } from "@/domain/cash-consolidated";
import { DEFAULT_ROLES, SPECIAL_ACTIONS } from "@/lib/permissions";
import { MODULES_CATALOG } from "@/lib/modules/catalog";
import { NAV } from "@/components/shell/nav";
import { COLLECTION_MAP } from "@/lib/db/schema";
import { looksLikePriceCode } from "@/app/(app)/pdv/price-check-dialog";

const row = (o: Partial<ConsolidationSession>): ConsolidationSession => ({
  id: "s", number: 1, branchId: "b1", branchName: "Matriz", terminalName: "CX1", operatorName: "Ana", status: "closed", openedAt: "2026-12-01T10:00:00Z", closedAt: "2026-12-01T20:00:00Z",
  expected: {}, counted: {}, differences: {}, totals: {}, receivables: 0, ...o,
});

describe("fechamento consolidado — cálculo puro (07.19)", () => {
  it("soma por forma usando a diferença gravada; caixas abertos ficam fora; agrupa por filial", () => {
    const c = consolidateSessions([
      row({ id: "a", expected: { cash: 10000, debit: 5000 }, counted: { cash: 9500, debit: 5000 }, differences: { cash: -500 }, totals: { sales: 12000, salesCount: 3, opening: 2000 } }),
      // conferência cega: a diferença vinculante (−300) vale, mesmo que informado − esperado dê outra conta
      row({ id: "b", number: 2, branchId: "b2", branchName: "Shopping", expected: { cash: 4000, pix: 1000 }, counted: { cash: 4000, pix: 1000 }, differences: { cash: -300 }, totals: { sales: 5000, salesCount: 1 }, receivables: 700 }),
      row({ id: "c", number: 3, status: "open", expected: null, counted: null, differences: null, totals: null }),
    ]);
    expect(c.closedCount).toBe(2);
    expect(c.open.map((s) => s.id)).toEqual(["c"]);
    expect(c.byMethod.map((m) => m.key)).toEqual(["cash", "debit", "pix"]);
    expect(c.byMethod[0]).toMatchObject({ label: "Dinheiro", expected: 14000, counted: 13500, difference: -800 });
    expect(c.difference).toBe(-800);
    expect(c.sessionsWithDiff).toBe(2);
    expect(c.totals).toMatchObject({ sales: 17000, salesCount: 4, opening: 2000, receivables: 700 });
    expect(c.byBranch).toEqual([
      expect.objectContaining({ branchName: "Matriz", sessions: 1, sales: 12000, difference: -500 }),
      expect.objectContaining({ branchName: "Shopping", sessions: 1, sales: 5000, difference: -300 }),
    ]);
  });

  it("vazio e períodos sobrepostos", () => {
    expect(consolidateSessions([])).toMatchObject({ closedCount: 0, byMethod: [], difference: 0 });
    expect(periodsOverlap({ from: "2026-12-01", to: "2026-12-05" }, { from: "2026-12-05", to: "2026-12-06" })).toBe(true);
    expect(periodsOverlap({ from: "2026-12-01", to: "2026-12-04" }, { from: "2026-12-05", to: "2026-12-06" })).toBe(false);
  });
});

describe("fechamento consolidado — serviço (07.19)", () => {
  let store: MemoryStore;
  let refs: DemoRefs;
  let cashier: Ctx;
  let manager: Ctx;
  let admin: Ctx;
  const t = today();

  beforeEach(async () => {
    store = freshStore();
    refs = await seedBase(store);
    cashier = await refs.ctxFor("cashier", "matriz");
    manager = await refs.ctxFor("manager", "matriz");
    admin = await refs.ctxFor("admin", "matriz");
  });

  const sellAndClose = async (terminalKey: "cx1" | "cx2", ctx: Ctx, idem: string, cashShort = 0) => {
    const terminalId = refs.terminals[terminalKey].id;
    const s = await openSession(ctx, { terminalId, openingFund: 10000 });
    await finalizeSale(ctx, { idemKey: `${idem}-1`, terminalId, items: [{ skuId: refs.skus["bone-u"].id, qty: 1000 }], payments: [{ methodId: refs.methods.dinheiro.id, amount: 4490, received: 5000 }] });
    await finalizeSale(ctx, { idemKey: `${idem}-2`, terminalId, items: [{ skuId: refs.skus["meia-u"].id, qty: 1000 }], payments: [{ methodId: refs.methods.debito.id, amount: 2990, nsu: idem }] });
    const exp = expectedOf(await sessionSummary(ctx, s.id));
    await closeSession(ctx, { sessionId: s.id, counted: { ...exp, cash: exp.cash - cashShort }, justification: cashShort ? "Faltou dinheiro" : null, idemKey: `close-${idem}` });
    return s;
  };

  it("permissão própria: sem cash.consolidated não consulta nem registra (o caixa comum não tem)", async () => {
    await expect(loadConsolidation(cashier, { from: t, to: t, branchId: null })).rejects.toThrow();
    await expect(registerDayClosing(cashier, { from: t, to: t })).rejects.toThrow();
    expect(DEFAULT_ROLES.find((r) => r.key === "admin")!.actions).toContain("cash.consolidated");
    expect(DEFAULT_ROLES.find((r) => r.key === "manager")!.actions).toContain("cash.consolidated");
    expect(DEFAULT_ROLES.find((r) => r.key === "cashier")!.actions).not.toContain("cash.consolidated");
    expect(SPECIAL_ACTIONS.some((a) => a.key === "cash.consolidated")).toBe(true);
    expect(MODULES_CATALOG.find((m) => m.key === "caixa.operacao")!.surfaces.permissions).toContain("cash.consolidated");
    expect(NAV.flatMap((g) => g.items).find((i) => i.href === "/caixa/consolidado")).toMatchObject({ module: "cash", action: "cash.consolidated" });
    expect(COLLECTION_MAP.cash_day_closings).toBeTruthy();
  });

  it("junta os caixas da filial por forma; caixa aberto bloqueia o registro; registra, impede duplicado, revoga e audita", async () => {
    await sellAndClose("cx1", manager, "m1", 500);
    const open = await openSession(manager, { terminalId: refs.terminals.cx2.id, openingFund: 0 });
    let c = await loadConsolidation(manager, { from: t, to: t, branchId: null });
    expect(c.scope.branchId).toBe(refs.branches.matriz.id); // com filial ativa, o recorte é a filial
    expect(c.closedCount).toBe(1);
    expect(c.open.map((s) => s.id)).toEqual([open.id]);
    expect(c.byMethod.find((m) => m.key === "cash")).toMatchObject({ difference: -500 });
    expect(c.byMethod.find((m) => m.key === "debit")).toMatchObject({ expected: 2990, counted: 2990, difference: 0 });
    expect(c.totals).toMatchObject({ sales: 4490 + 2990, salesCount: 2, opening: 10000 });
    await expect(registerDayClosing(manager, { from: t, to: t })).rejects.toThrow(/aberto/);

    await closeSession(manager, { sessionId: open.id, counted: { cash: 0 }, idemKey: "close-open" });
    c = await loadConsolidation(manager, { from: t, to: t, branchId: null });
    expect(c.closedCount).toBe(2);
    const doc = await registerDayClosing(manager, { from: t, to: t, notes: "Dia conferido" });
    expect(doc).toMatchObject({ status: "active", sessionCount: 2, difference: -500, periodFrom: t, periodTo: t, branchId: refs.branches.matriz.id });
    await expect(registerDayClosing(manager, { from: t, to: t })).rejects.toThrow(/Já existe/);
    expect(await staleSessions(manager, doc)).toEqual([]);

    await expect(revokeDayClosing(manager, doc.id, "x")).rejects.toThrow(/motivo/);
    const rv = await revokeDayClosing(manager, doc.id, "Caixa recontado");
    expect(rv).toMatchObject({ status: "revoked", revokeReason: "Caixa recontado" });
    await expect(revokeDayClosing(manager, doc.id, "de novo")).rejects.toThrow(/já foi revogado/);
    // revogado: pode registrar outro
    const second = await registerDayClosing(manager, { from: t, to: t });
    // caixa aberto no mesmo dia depois do registro: o retrato fica desatualizado
    const late = await openSession(manager, { terminalId: refs.terminals.cx2.id, openingFund: 0 });
    expect(await staleSessions(manager, second)).toEqual([late.id]);
    expect((await listDayClosings(manager, { branchId: null, from: t, to: t })).map((r) => r.status).sort()).toEqual(["active", "revoked"]);

    const logs = await listAll(store, "audit_logs", { filters: [["eq", "entityType", "cash_day_closing"]] });
    expect(logs.map((l) => l.action).sort()).toEqual(["day_closing.create", "day_closing.create", "day_closing.revoke"]);
  });

  it("caixa reaberto depois do registro deixa o retrato desatualizado; outra filial e dia futuro não passam", async () => {
    const s = await sellAndClose("cx1", manager, "m2");
    const doc = await registerDayClosing(manager, { from: t, to: t });
    await reopenSession(manager, s.id, "Recontagem do cartão");
    expect(await staleSessions(manager, doc)).toEqual([s.id]);
    // sem filial ativa, a consulta junta todas; o registro exige filial
    const all = await refs.ctxFor("admin", null);
    expect((await loadConsolidation(all, { from: t, to: t, branchId: null })).scope.branchId).toBeNull();
    await expect(registerDayClosing(all, { from: t, to: t })).rejects.toThrow(/filial/);
    // registro de outra filial não é visível/revogável a partir da matriz
    const other = await refs.ctxFor("admin", "shopping");
    await expect(revokeDayClosing(other, doc.id, "tentativa indevida")).rejects.toThrow(/não encontrado/);
    // período inválido e futuro
    await expect(loadConsolidation(admin, { from: "2026-12-10", to: "2026-12-01", branchId: null })).rejects.toThrow(/anterior/);
    await expect(registerDayClosing(admin, { from: t, to: "2999-01-01" })).rejects.toThrow(/ainda não chegou/);
  });
});

describe("consulta rápida de preço no PDV (07.20)", () => {
  it("reconhece código de barras/SKU e trata o resto como descrição", () => {
    expect(looksLikePriceCode("7891000100103")).toBe(true);
    expect(looksLikePriceCode("BONE-U")).toBe(true);
    expect(looksLikePriceCode("BONÉ AZUL")).toBe(false);
    expect(looksLikePriceCode("12")).toBe(false);
  });
});
