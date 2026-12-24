import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { freshStore } from "./helpers";
import { listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { ctxForCompany, type Ctx } from "@/lib/core/ctx";
import { scopeStore } from "@/lib/db/scoped-store";
import { toCtxUser } from "@/lib/auth/users";
import { MANUAL_RELEASE_ACTIONS, canDo } from "@/lib/permissions";
import { createCompanyWithDefaults } from "@/domain/setup";
import { createRole, duplicateRole, roleChangeImpact, saveRoleChecked, type RoleInput } from "@/domain/roles";
import { updateUser, type UserInput } from "@/domain/users";
import { setCompanyUsers } from "@/domain/companies";
import { inviteTenantAdmin } from "@/domain/tenancy/provisioning";

/** §94: o administrador da empresa libera e retira a venda sem NFC-e, e só ela, na própria empresa e com histórico. */
const NN = "sale.no_note";
let store: Store;
let A: string;
let B: string;
const U: Record<string, Doc> = {};
const role = async (companyId: string, key: string) => (await listAll(store, "roles", { filters: [["eq", "companyId", companyId], ["eq", "key", key]] }))[0];
const ctxOf = async (id: string, companyId: string): Promise<Ctx> => ({ companyId, branchId: null, store: scopeStore(store, companyId), user: await toCtxUser(store, (await store.get("users", id))!, companyId) }) as Ctx;
const input = (r: Doc, actions: string[]): RoleInput => ({ name: r.name, description: r.description ?? null, permissions: r.permissions, actions, discountLimitBps: r.discountLimitBps ?? 0, active: true });
const person = async (name: string, companyIds: string[], roles: Record<string, string>) =>
  store.create("users", { name, email: `${name.toLowerCase()}@lib.local`, status: "active", isAdmin: false, companyIds, branchIds: [], roleId: Object.values(roles)[0], roleByCompany: roles });
const save = async (ctx: Ctx, r: Doc, actions: string[], reason?: string) => saveRoleChecked(ctx, r.id, input(r, actions), { reason, impactToken: (await roleChangeImpact(ctx, r.id, input(r, actions))).token });
const logs = async (action: string, companyId = A) => listAll(store, "audit_logs", { filters: [["eq", "action", action], ["eq", "companyId", companyId]] });
const userInput = (u: Doc, roleId: string): UserInput => ({ name: u.name, email: u.email, login: null, phone: null, roleId, isAdmin: false, companyIds: u.companyIds, branchIds: [], discountLimitBps: null });

beforeAll(async () => {
  store = freshStore();
  A = (await createCompanyWithDefaults(store, { name: "Alfa Liberação Ltda", key: "lib-alfa" })).company.id;
  B = (await createCompanyWithDefaults(store, { name: "Beta Liberação Ltda", key: "lib-beta" })).company.id;
  U.ana = await person("Ana", [A], { [A]: (await role(A, "admin")).id });
  U.gil = await person("Gil", [A], { [A]: (await role(A, "manager")).id });
  U.caio = await person("Caio", [A, B], { [A]: (await role(A, "cashier")).id, [B]: (await role(B, "cashier")).id });
});

describe("liberar a venda sem NFC-e", () => {
  it("empresa nova nasce sem a permissão em todos os perfis, inclusive no do administrador", async () => {
    expect(MANUAL_RELEASE_ACTIONS).toEqual([NN]);
    for (const r of await listAll(store, "roles")) expect(r.actions, r.name).not.toContain(NN);
    expect(canDo((await ctxOf(U.ana.id, A)).user, NN)).toBe(false);
    expect(canDo((await ctxOf(U.ana.id, A)).user, "sale.cancel")).toBe(true);
  });

  it("o administrador libera no perfil Gerente mesmo sem ter a permissão; fica quem, para quem e quando", async () => {
    const ana = await ctxOf(U.ana.id, A);
    const g = await role(A, "manager");
    await save(ana, g, [...g.actions, NN], "Gil responde pela loja");
    expect(canDo((await ctxOf(U.gil.id, A)).user, NN)).toBe(true);
    expect(canDo((await ctxOf(U.ana.id, A)).user, NN)).toBe(false);
    const l = await logs("permission.release");
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ userId: U.ana.id, entityId: g.id, reason: "Gil responde pela loja" });
    expect(l[0].summary).toContain("Gil");
    expect(l[0].related).toContain(`user:${U.gil.id}`);
    expect(l[0].occurredAt).toBeTruthy();
  });

  it("só essa permissão: outra que o administrador não tem continua recusada, junto ou sozinha", async () => {
    const adm = await role(A, "admin");
    await store.update("roles", adm.id, { actions: adm.actions.filter((a: string) => a !== "pix.configure") });
    const ana = await ctxOf(U.ana.id, A);
    const c = await role(A, "cashier");
    await expect(save(ana, c, [...c.actions, "pix.configure"])).rejects.toThrow(/só pode conceder/);
    await expect(save(ana, c, [...c.actions, NN, "pix.configure"])).rejects.toThrow(/só pode conceder/);
    expect((await role(A, "cashier")).actions).not.toContain(NN);
  });

  it("só na própria empresa e só para quem administra usuários nela", async () => {
    const ana = await ctxOf(U.ana.id, A);
    const b = await role(B, "manager");
    await expect(saveRoleChecked(ana, b.id, input(b, [...b.actions, NN]))).rejects.toThrow();
    await expect(ctxForCompany(ana, B)).rejects.toThrow();
    const gil = await ctxOf(U.gil.id, A);
    const c = await role(A, "cashier");
    await expect(saveRoleChecked(gil, c.id, input(c, [...c.actions, NN]))).rejects.toThrow();
    expect((await role(B, "manager")).actions).not.toContain(NN);
  });

  it("dar e tirar de uma pessoa o perfil liberado também fica no histórico, uma vez", async () => {
    const ana = await ctxOf(U.ana.id, A);
    const g = await role(A, "manager");
    const c = await role(A, "cashier");
    await updateUser(ana, U.caio.id, userInput((await store.get("users", U.caio.id))!, g.id));
    expect(canDo((await ctxOf(U.caio.id, A)).user, NN)).toBe(true);
    expect(canDo((await ctxOf(U.caio.id, B)).user, NN)).toBe(false);
    expect((await logs("permission.release")).filter((l) => l.summary.includes("Caio"))).toHaveLength(1);
    await updateUser(ana, U.caio.id, userInput((await store.get("users", U.caio.id))!, c.id));
    expect((await logs("permission.revoke")).filter((l) => l.summary.includes("Caio"))).toHaveLength(1);
    expect(await logs("permission.release", B)).toHaveLength(0);
  });

  it("perfil criado ou duplicado com a permissão registra a liberação", async () => {
    const ana = await ctxOf(U.ana.id, A);
    const before = (await logs("permission.release")).length;
    await createRole(ana, { name: "Fiscal de caixa", permissions: { pdv: { view: true } }, actions: [NN], discountLimitBps: 0 });
    await duplicateRole(ana, (await role(A, "manager")).id);
    expect((await logs("permission.release")).length).toBe(before + 2);
  });

  it("retira a qualquer momento e vale na hora; desvincular da empresa também registra", async () => {
    const ana = await ctxOf(U.ana.id, A);
    const g = await role(A, "manager");
    await save(ana, g, g.actions.filter((a: string) => a !== NN));
    expect(canDo((await ctxOf(U.gil.id, A)).user, NN)).toBe(false);
    expect((await logs("permission.revoke")).some((l) => l.userId === U.ana.id && l.summary.includes("Gil"))).toBe(true);
    const c = await role(A, "cashier");
    await save(ana, c, [...c.actions, NN]);
    await setCompanyUsers(ana, A, [U.ana.id, U.gil.id]);
    const last = (await logs("permission.revoke")).filter((l) => l.summary.includes("Caio"));
    expect(last).toHaveLength(2);
  });

  it("sem conseguir gravar o histórico, a permissão não é liberada", async () => {
    const ana = await ctxOf(U.ana.id, A);
    const s = await role(A, "stockist");
    const real = ana.store.transaction.bind(ana.store);
    const spy = vi.spyOn(ana.store, "transaction").mockImplementation((fn: any) => real(async (t: any) => {
      const create = t.create.bind(t);
      t.create = async (col: string, ...rest: any[]) => { if (col === "audit_logs") throw new Error("histórico fora do ar"); return create(col, ...rest); };
      return fn(t);
    }));
    await expect(save(ana, s, [...s.actions, NN])).rejects.toThrow("histórico fora do ar");
    spy.mockRestore();
    expect((await role(A, "stockist")).actions).not.toContain(NN);
  });

  it("administrador convidado pelo Interos para um perfil já liberado também fica no histórico", async () => {
    const adm = await role(B, "admin");
    await store.update("roles", adm.id, { actions: [...adm.actions, NN] });
    await store.update("companies", B, { interosAccountId: "conta-lib-beta" });
    await inviteTenantAdmin(store, { clientId: "interos", name: "Interos", requestId: "lib-1" }, B, { administrador: { nome: "Nina Nova", email: "nina@lib.local" } }, "https://erp.local");
    expect((await logs("permission.release", B)).filter((l) => l.summary.includes("Nina Nova"))).toHaveLength(1);
  });
});
