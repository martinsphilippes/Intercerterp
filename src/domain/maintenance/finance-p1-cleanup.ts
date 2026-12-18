import { listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { unscoped } from "@/lib/db/scoped-store";
import { systemCtx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { getSetting, setSetting } from "@/lib/core/settings";
import { nowIso } from "@/lib/dates";

/**
 * Limpeza autorizada pelo titular (18/12/2026): retira as 5 permissões do Financeiro parte 1 SÓ dos perfis que as
 * receberam pela sincronização automática do modelo (`role.template_sync`) enquanto o PR #38 esteve no ar
 * (17/12/2026, 11h33–14h48 de Brasília) e que hoje não têm "Autorizar contas a pagar".
 *
 * - Retira só o que a sincronização acrescentou (o "depois" menos o "antes" da auditoria), nunca o que foi dado à mão.
 * - Perfil editado por uma pessoa depois da sincronização fica como está.
 * - Cada retirada vai para a auditoria com antes e depois. Rodar de novo não retira nada duas vezes.
 * - O registro do servidor recebe só contagens (sem nomes, e-mails ou identificadores).
 */

export const FINANCE_P1_ACTIONS = ["finance.recurring", "finance.loans", "finance.budget", "finance.treasury", "finance.allocation"] as const;
export const CLEANUP_WINDOW = { from: "2026-12-17T14:33:00.000Z", to: "2026-12-17T17:49:00.000Z" } as const;
const EQUIVALENT = "finance.approve_payable";
const DONE_KEY = "maintenance.financeP1Cleanup";
/** Ações registradas pelas 5 funções (a tesouraria é só consulta e não deixa registro). */
export const FINANCE_P1_AUDIT_ACTIONS = ["recurring.create", "recurring.update", "recurring.generate", "recurring.activate", "recurring.revoke", "loan.create", "budget.create", "budget.update", "budget.revoke", "title.allocation", "title.allocation_revoke"];

const inWindow = (at: unknown) => typeof at === "string" && at >= CLEANUP_WINDOW.from && at < CLEANUP_WINDOW.to;
const listOf = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

/**
 * Puro: o que retirar do perfil (vazio = nada). `audits` = registros de auditoria do perfil (qualquer ação).
 */
export function cleanupPlan(role: { actions?: string[] | null }, audits: Array<{ action: string; userId?: string | null; occurredAt?: string | null; before?: any; after?: any }>): string[] {
  const have = new Set(listOf(role.actions));
  if (have.has(EQUIVALENT)) return [];
  const syncs = audits.filter((a) => a.action === "role.template_sync" && inWindow(a.occurredAt));
  if (!syncs.length) return [];
  const added = new Set<string>();
  for (const s of syncs) {
    const before = new Set(listOf(s.before?.actions));
    for (const a of listOf(s.after?.actions)) if (!before.has(a) && (FINANCE_P1_ACTIONS as readonly string[]).includes(a)) added.add(a);
  }
  if (!added.size) return [];
  const firstSync = syncs.map((s) => String(s.occurredAt)).sort()[0];
  // editado por uma pessoa depois da sincronização: não mexe
  const humanEdit = audits.some((a) => a.userId && a.userId !== "system" && String(a.occurredAt ?? "") > firstSync && /^role\./.test(a.action));
  if (humanEdit) return [];
  return [...added].filter((a) => have.has(a));
}

export async function runFinanceP1Cleanup(store: Store, companyId: string) {
  if (await getSetting<string | null>(store, companyId, null, DONE_KEY, null)) return { skipped: "já executada" };
  const base = unscoped(store);
  const roles = await listAll(base, "roles", { filters: [["eq", "companyId", companyId]] });
  const candidates = roles.filter((r) => listOf(r.actions).some((a) => (FINANCE_P1_ACTIONS as readonly string[]).includes(a)) && !listOf(r.actions).includes(EQUIVALENT));
  const ctx = systemCtx(store, companyId);
  const fixed: Doc[] = [];
  for (const r of candidates) {
    const audits = await listAll(base, "audit_logs", { filters: [["eq", "entityType", "role"], ["eq", "entityId", r.id]] });
    const remove = cleanupPlan(r, audits as any);
    if (!remove.length) continue;
    const before = listOf(r.actions);
    const after = before.filter((a) => !remove.includes(a));
    await base.update("roles", r.id, { actions: after });
    await audit(ctx, {
      module: "admin", action: "role.finance_p1_cleanup", entityType: "role", entityId: r.id,
      summary: `Perfil "${r.name}": retiradas ${remove.length} permissão(ões) do Financeiro gravadas pela sincronização automática de 17/12 (sem "Autorizar contas a pagar"), conforme autorização do titular`,
      before: { actions: before }, after: { actions: after },
    });
    fixed.push(r);
  }
  // contagens: usuários nesses perfis e uso das 5 funções por eles desde 11h33 de 17/12
  const ids = new Set(fixed.map((r) => r.id));
  const users = ids.size ? (await listAll(base, "users")).filter((u) => ids.has(u.roleId) || Object.entries(u.roleByCompany ?? {}).some(([c, rid]) => c === companyId && ids.has(rid as string))) : [];
  const userIds = new Set(users.map((u) => u.id));
  const usage: Record<string, number> = {};
  if (userIds.size) {
    const logs = await listAll(base, "audit_logs", { filters: [["eq", "companyId", companyId], ["eq", "module", "finance"], ["gte", "occurredAt", CLEANUP_WINDOW.from]] });
    for (const l of logs) if (userIds.has(l.userId) && FINANCE_P1_AUDIT_ACTIONS.includes(l.action)) usage[l.action] = (usage[l.action] ?? 0) + 1;
  }
  const result = { profiles: fixed.length, users: users.length, usage };
  await setSetting(store, companyId, null, DONE_KEY, nowIso());
  // registro do servidor: só números
  console.info(`[finance_p1_cleanup] ${JSON.stringify(result)}`);
  return result;
}
