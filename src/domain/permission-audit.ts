import { listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { unscoped } from "@/lib/db/scoped-store";
import { ACTIONS_BY_EQUIVALENCE } from "@/lib/auth/role-sync";
import { SPECIAL_ACTIONS } from "@/lib/permissions";

/**
 * Conferência de permissões sem equivalência (somente leitura, administrador da plataforma). Pedido do titular depois
 * da janela de 17/12/2026 (PR #38 no ar, das 11h33 às 14h48): as 5 operações do Financeiro parte 1 podem ter sido
 * gravadas pela sincronização do modelo em perfis de sistema. Aqui só se lista; nada é alterado nem removido.
 */

export const FINANCE_P1 = ["finance.recurring", "finance.loans", "finance.budget", "finance.treasury", "finance.allocation"] as const;

export interface RoleFinding {
  roleId: string;
  roleName: string;
  system: boolean;
  companyId: string | null;
  missingEquivalent: string;
  actions: string[];
}

/** Puro: perfis com alguma operação de equivalência sem a operação equivalente que dá direito a ela. */
export function rolesWithoutEquivalence(roles: Array<Record<string, any>>, keys: readonly string[] = FINANCE_P1): RoleFinding[] {
  const out: RoleFinding[] = [];
  for (const r of roles) {
    const have = new Set<string>(Array.isArray(r.actions) ? r.actions : []);
    const byEq = new Map<string, string[]>();
    for (const k of keys) {
      const eq = ACTIONS_BY_EQUIVALENCE[k];
      if (eq && have.has(k) && !have.has(eq)) byEq.set(eq, [...(byEq.get(eq) ?? []), k]);
    }
    for (const [eq, actions] of byEq) out.push({ roleId: r.id, roleName: String(r.name ?? "—"), system: Boolean(r.system), companyId: r.companyId ?? null, missingEquivalent: eq, actions });
  }
  return out;
}

export const actionLabel = (k: string) => SPECIAL_ACTIONS.find((a) => a.key === k)?.label ?? k;

/** Leitura em todas as empresas (unscoped): perfis, nomes das empresas, quantos usuários usam cada perfil e quando a auditoria registrou a gravação. */
export async function permissionAuditReport(store: Store) {
  const base = unscoped(store);
  const [roles, companies, users] = await Promise.all([listAll(base, "roles"), listAll(base, "companies"), listAll(base, "users")]);
  const findings = rolesWithoutEquivalence(roles);
  const ids = [...new Set(findings.map((f) => f.roleId))];
  const audits = ids.length ? await listAll(base, "audit_logs", { filters: [["eq", "entityId", ids], ["eq", "entityType", "role"]] }) : [];
  const company = new Map(companies.map((c: Doc) => [c.id, c]));
  const usersOf = (roleId: string) => users.filter((u: Doc) => u.roleId === roleId || Object.values(u.roleByCompany ?? {}).includes(roleId)).length;
  const rows = findings.map((f) => {
    const c = f.companyId ? company.get(f.companyId) : null;
    const grant = audits
      .filter((a: Doc) => a.entityId === f.roleId && ["role.template_sync", "role.equivalence_grant"].includes(a.action) && f.actions.some((k) => JSON.stringify(a.after ?? {}).includes(k)))
      .sort((a: Doc, b: Doc) => String(a.occurredAt).localeCompare(String(b.occurredAt)))[0];
    return { ...f, companyName: c ? String(c.tradeName || c.name) : "—", companyIsPlatform: Boolean(c?.isPlatform), users: usersOf(f.roleId), grantedAt: grant?.occurredAt ?? null, grantedBy: grant?.action ?? null };
  });
  return { checkedRoles: roles.length, rows };
}
