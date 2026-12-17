import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { freshStore } from "./helpers";
import { listAll } from "@/lib/db";
import { seedBase } from "@/domain/seed/base";
import { FINANCE_P1, permissionAuditReport, rolesWithoutEquivalence } from "@/domain/permission-audit";
import { DEFAULT_ROLES, FIRM_ROLES, PARTNER_ROLES, PLATFORM_ACTIONS, SPECIAL_ACTIONS } from "@/lib/permissions";
import { MODULES_CATALOG } from "@/lib/modules/catalog";
import { modulesForPath } from "@/lib/modules/surfaces";

/** Conferência das 5 permissões do Financeiro sem "Autorizar contas a pagar" (só leitura, plataforma). */
describe("conferência de permissões", () => {
  it("puro: aponta só quem tem a permissão sem a equivalente", () => {
    const r = rolesWithoutEquivalence([
      { id: "a", name: "Financeiro", system: true, companyId: "c1", actions: ["finance.approve_payable", "finance.loans"] },
      { id: "b", name: "Gerente", system: true, companyId: "c1", actions: ["finance.settle", "finance.loans", "finance.budget"] },
      { id: "c", name: "Caixa", companyId: "c2", actions: ["finance.settle"] },
      { id: "d", name: "Vazio", companyId: "c2" },
    ]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ roleId: "b", missingEquivalent: "finance.approve_payable", actions: ["finance.loans", "finance.budget"] });
    expect(FINANCE_P1).toHaveLength(5);
  });

  it("relatório lê todas as empresas e não altera nada", async () => {
    const store = freshStore();
    const refs = await seedBase(store);
    const roles = await listAll(store, "roles");
    const target = roles.find((x) => x.companyId === refs.company.id && x.key === "manager")!;
    await store.update("roles", target.id, { actions: [...(target.actions ?? []).filter((a: string) => a !== "finance.approve_payable"), "finance.treasury"] });
    const before = JSON.stringify(await listAll(store, "roles"));
    const rep = await permissionAuditReport(store);
    expect(rep.checkedRoles).toBe(roles.length);
    expect(rep.rows.map((x) => x.roleId)).toContain(target.id);
    expect(rep.rows.find((x) => x.roleId === target.id)?.companyName).toBeTruthy();
    expect(JSON.stringify(await listAll(store, "roles"))).toBe(before);
  });

  it("permissão própria, só da plataforma e fora de todos os modelos de perfil; rota mapeada", () => {
    expect(SPECIAL_ACTIONS.map((a) => a.key)).toContain("platform.permission_audit");
    expect(PLATFORM_ACTIONS).toContain("platform.permission_audit");
    for (const t of [...DEFAULT_ROLES, ...FIRM_ROLES, ...PARTNER_ROLES]) expect(t.actions).not.toContain("platform.permission_audit");
    expect(MODULES_CATALOG.some((m) => m.surfaces.permissions?.includes("platform.permission_audit"))).toBe(true);
    expect(modulesForPath("/administracao/conferencia-permissoes")?.modules.length).toBeGreaterThan(0);
  });
});
