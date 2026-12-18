import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { freshStore } from "./helpers";
import { listAll, newId } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import { seedBase } from "@/domain/seed/base";
import { cleanupPlan, runFinanceP1Cleanup, FINANCE_P1_ACTIONS } from "@/domain/maintenance/finance-p1-cleanup";
import { MODULES_CATALOG } from "@/lib/modules/catalog";
import { PLATFORM_ROUTINES } from "@/domain/scheduler";

/** Limpeza autorizada (18/12/2026): só o que a sincronização de 17/12 (11h33–14h48) gravou sem a equivalência. */
const P1: string[] = [...FINANCE_P1_ACTIONS];
const IN = "2026-12-17T15:00:00.000Z";

async function syncAudit(store: Store, companyId: string, roleId: string, before: string[], after: string[], at = IN) {
  await store.create("audit_logs", { companyId, branchId: null, userId: "system", userName: "Sistema", module: "admin", action: "role.template_sync", entityType: "role", entityId: roleId, summary: "sync", before: { actions: before }, after: { actions: after }, result: "success", occurredAt: at }, newId());
}

describe("limpeza das permissões do Financeiro", () => {
  it("puro: só o acrescentado pela sincronização na janela, sem equivalência e sem edição humana depois", () => {
    const sync = { action: "role.template_sync", userId: "system", occurredAt: IN, before: { actions: ["finance.settle", "finance.loans"] }, after: { actions: ["finance.settle", ...P1] } };
    const role = { actions: ["finance.settle", ...P1] };
    expect(cleanupPlan(role, [sync]).sort()).toEqual(["finance.allocation", "finance.budget", "finance.recurring", "finance.treasury"]);
    expect(cleanupPlan({ actions: [...role.actions, "finance.approve_payable"] }, [sync])).toEqual([]);
    expect(cleanupPlan(role, [{ ...sync, occurredAt: "2026-12-17T18:00:00.000Z" }])).toEqual([]);
    expect(cleanupPlan(role, [{ ...sync, occurredAt: "2026-12-17T14:00:00.000Z" }])).toEqual([]);
    expect(cleanupPlan(role, [sync, { action: "role.update", userId: "u1", occurredAt: "2026-12-17T19:00:00.000Z" }])).toEqual([]);
    expect(cleanupPlan(role, [])).toEqual([]);
  });

  it("retira com auditoria (antes e depois), preserva o resto e não repete", async () => {
    const store = freshStore();
    const refs = await seedBase(store);
    const cid = refs.company.id;
    const roles = await listAll(store, "roles", { filters: [["eq", "companyId", cid]] });
    const byKey = (k: string) => roles.find((r) => r.key === k)!;
    // A: recebeu pela sincronização, sem equivalência → limpa
    const a = byKey("manager");
    const aBefore = (a.actions ?? []).filter((x: string) => !P1.includes(x) && x !== "finance.approve_payable");
    await store.update("roles", a.id, { actions: [...aBefore, ...P1] });
    await syncAudit(store, cid, a.id, aBefore, [...aBefore, ...P1]);
    // B: mesma coisa, mas uma pessoa editou depois → não mexe
    const b = byKey("cashier");
    const bBefore = (b.actions ?? []).filter((x: string) => !P1.includes(x) && x !== "finance.approve_payable");
    await store.update("roles", b.id, { actions: [...bBefore, ...P1] });
    await syncAudit(store, cid, b.id, bBefore, [...bBefore, ...P1]);
    await store.create("audit_logs", { companyId: cid, userId: refs.users?.admin?.id ?? "u-admin", module: "admin", action: "role.update", entityType: "role", entityId: b.id, summary: "edição", occurredAt: "2026-12-17T20:00:00.000Z" }, newId());
    // C: tem a equivalência → não mexe
    const c = byKey("finance");
    await syncAudit(store, cid, c.id, (c.actions ?? []).filter((x: string) => !P1.includes(x)), c.actions ?? []);
    const cActions = JSON.stringify((await store.getOrThrow("roles", c.id)).actions);

    const r1 = await runFinanceP1Cleanup(store, cid);
    expect(r1).toMatchObject({ profiles: 1 });
    expect((await store.getOrThrow("roles", a.id)).actions).toEqual(aBefore);
    expect((await store.getOrThrow("roles", b.id)).actions).toEqual([...bBefore, ...P1]);
    expect(JSON.stringify((await store.getOrThrow("roles", c.id)).actions)).toBe(cActions);
    const logs = await listAll(store, "audit_logs", { filters: [["eq", "action", "role.finance_p1_cleanup"]] });
    expect(logs).toHaveLength(1);
    expect(logs[0].before.actions).toEqual(expect.arrayContaining(P1));
    expect(logs[0].after.actions).toEqual(aBefore);
    // de novo: nada
    expect(await runFinanceP1Cleanup(store, cid)).toMatchObject({ skipped: "já executada" });
    expect(await listAll(store, "audit_logs", { filters: [["eq", "action", "role.finance_p1_cleanup"]] })).toHaveLength(1);
  });

  it("rotina registrada no catálogo e roda também em empresa suspensa", () => {
    expect(MODULES_CATALOG.some((m) => m.surfaces.routines?.includes("admin.finance_p1_cleanup"))).toBe(true);
    expect(PLATFORM_ROUTINES.has("admin.finance_p1_cleanup")).toBe(true);
  });
});
