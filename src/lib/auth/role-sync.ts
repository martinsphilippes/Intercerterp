import { detId, isConflict, listAll } from "../db";
import type { Doc, Store } from "../db/types";
import { unscoped } from "../db/scoped-store";
import { ROLE_TEMPLATES, SPECIAL_ACTIONS } from "../permissions";
import { sanitize } from "../core/audit";
import { nowIso } from "../dates";

/**
 * Sincronização dos perfis de SISTEMA com os modelos padrão (DEFAULT_ROLES).
 *
 * Quando o modelo de um perfil de sistema passa a ter uma operação nova, os perfis já gravados (demonstração e
 * instalações existentes) a recebem — sem remover nada do que o administrador configurou. Cada perfil guarda as
 * operações do modelo já aplicadas (`templateActions`): só o que é novo no modelo desde a última sincronização é
 * acrescentado, então uma operação que o administrador retirou depois não volta. Idempotente e auditada.
 */

/**
 * Operações acrescentadas aos modelos depois da primeira versão. Perfis ainda sem registro do modelo aplicado
 * recebem só estas (as demais operações do modelo já existiam quando o perfil foi criado; se faltam, foi o
 * administrador quem as retirou).
 */
export const ACTIONS_ADDED_TO_TEMPLATES: string[] = [
  "customer.credit_limit",
  // evolução por fases (Fases 3 a 5): compras/precificação, crediário no PDV, inadimplência, comissões e documento comercial
  "purchase.pricing", "products.bulk_edit", "pdv.receive_installments", "pdv.reverse_receipt", "sale.overdue_override", "sales.commissions",
  "sales_doc.quote", "sales_doc.order", "sales_doc.cancel",
  // Fase 7: fechamento e reabertura de período financeiro (FIN-21)
  "finance.close_period",
  // cadastro de depósitos por filial (§39)
  "stock.warehouses",
  // entrada com nota a confirmar (§40): lançar (Gerente e Estoquista) e confirmar com a nota (Gerente)
  "purchase.receive_pending_invoice", "purchase.confirm_invoice",
  // arquivos fiscais (§41 SPED Fiscal e EFD Contribuições, §42 Sintegra): Fiscal, Administrador e Sócio/Administrador do escritório
  "fiscal.files",
  // rede de certificação (§43): cadastro de filhos e preços dos filhos (Administrador do parceiro e Gestor); network.manage
  // não entra em nenhum modelo (plataforma: administradores ou perfil dedicado), listado para a regra valer se um dia entrar
  "network.children", "network.prices", "network.manage",
  // ajustes das telas 01–48 (§44): remover item e cancelar atendimento no PDV, devolução acima do limite (Gerente e Administrador)
  "pdv.remove_item", "pdv.cancel_cart", "sale.return_over_limit",
  // rede de certificação — etapa 2 (§45): vender (Vendedor, Gestor, Administrador do parceiro), ver tudo do nó (Gestor,
  // Administrador, Financeiro — consulta), vouchers e cupons (Gestor e Administrador), renovações (Vendedor, Gestor, Administrador)
  "network.sell", "network.sales_all", "network.vouchers", "network.coupons", "network.renewals",
  // rede de certificação — etapa 3 (§46): financeiro em camadas — modalidade/recarga/ajuste/fechamento (Administrador e
  // Financeiro do parceiro) e consulta do financeiro da rede (Administrador, Gestor e Financeiro)
  "network.billing", "network.finance_view",
  // comércio digital (§49): loja própria — gestão completa (Gerente e Administrador), atendimento dos pedidos (Caixa e
  // Estoquista) e conciliação/repasses do Banco Intercert (Financeiro)
  "ecommerce.manage", "ecommerce.catalog", "ecommerce.orders", "ecommerce.cancel", "ecommerce.marketing", "ecommerce.finance",
];

/**
 * Operações novas que chegam aos perfis JÁ EXISTENTES por equivalência (regra do titular, 17/12/2026): cada uma vai só
 * para o perfil que já tinha a operação equivalente — nunca para todos, nem pelo tipo do perfil. Vale para perfis de
 * sistema e para os criados pela empresa. A regra é avaliada uma única vez por perfil (`equivalenceApplied`): se o
 * administrador retirar a operação depois, ela não volta; e quem ganhar a equivalente mais tarde não a recebe sozinho.
 *
 * - Fechamento consolidado do caixa ← reabrir caixa (quem já supervisiona os caixas; o operador de caixa não recebe).
 * - Análises de estoque e endereço de armazenagem ← ajustar estoque.
 * - Financeiro parte 1 (recorrentes, empréstimos, orçamento, tesouraria, rateio) ← autorizar contas a pagar (um perfil
 *   de caixa ou de gerente que só baixa títulos não passa a ver empréstimos).
 */
export const ACTIONS_BY_EQUIVALENCE: Record<string, string> = {
  "cash.consolidated": "cash.reopen",
  "stock.analysis": "stock.adjust",
  "stock.locations": "stock.adjust",
  "finance.recurring": "finance.approve_payable",
  "finance.loans": "finance.approve_payable",
  "finance.budget": "finance.approve_payable",
  "finance.treasury": "finance.approve_payable",
  "finance.allocation": "finance.approve_payable",
};
const EQUIVALENT = Object.keys(ACTIONS_BY_EQUIVALENCE);
/**
 * Operações novas que NÃO chegam sozinhas a perfis já gravados (regra do titular: nunca pelo tipo do perfil). Perfis
 * criados depois as recebem do modelo; nos existentes, o administrador marca na tela de perfis. O administrador da
 * empresa (isAdmin) já pode tudo, então nada deixa de funcionar.
 * - Etapa 7, grupo 2: balcão e políticas comerciais (o modelo "Administrador" inclui todas as operações).
 * - Etapa 7, grupo 3: contatos, carteira, consentimentos, transportadoras, prorrogação de vencimento e régua de cobrança.
 */
export const ACTIONS_NOT_SYNCED: string[] = ["pdv.counter", "sales.policies", "contacts.manage", "customers.wallet", "customers.consent", "carriers.manage", "finance.due_change", "finance.collection_rule", "fiscal.derived_nfe", "fiscal.shipments", "fiscal.dfe", "fiscal.dfe_manifest", "fiscal.dfe_configure", "fiscal.contingency_monitor", "products.combo_fiscal", "products.tech_sheet", "products.structure", "products.cost_simulation", "products.variable_composition", "pix.configure", "pix.manual_confirm", "pix.charge", "pix.reconcile", "mobile.use", "mobile.devices", "food.menu", "food.pause", "sale.no_note"];
/** Para perfis criados de agora em diante: a regra vale só para os que já existiam (o perfil novo nasce com ela avaliada). */
export const EQUIVALENCE_DONE: string[] = [...EQUIVALENT];

/** Operações por equivalência ainda não avaliadas no perfil (null = nada a fazer). */
export function equivalencePlan(role: Record<string, any> | null | undefined): { missing: string[]; equivalenceApplied: string[] } | null {
  if (!role?.id) return null;
  const done = new Set<string>(Array.isArray(role.equivalenceApplied) ? role.equivalenceApplied : []);
  const pending = EQUIVALENT.filter((a) => !done.has(a));
  if (!pending.length) return null;
  const have = new Set<string>(role.actions ?? []);
  return { missing: pending.filter((a) => !have.has(a) && have.has(ACTIONS_BY_EQUIVALENCE[a])), equivalenceApplied: [...done, ...pending] };
}

/** Há algo a aplicar ao perfil (modelo padrão ou equivalência)? */
export function roleSyncNeeded(role: Record<string, any> | null | undefined): boolean {
  return Boolean(templateSyncPlan(role) || equivalencePlan(role));
}

const ORDER = SPECIAL_ACTIONS.map((a) => a.key as string);
const rank = (a: string) => (ORDER.indexOf(a) === -1 ? ORDER.length : ORDER.indexOf(a));

/** O que falta aplicar ao perfil (null = nada a fazer). */
export function templateSyncPlan(role: Record<string, any> | null | undefined): { missing: string[]; templateActions: string[] } | null {
  if (!role?.system || !role.key) return null;
  const tpl = ROLE_TEMPLATES.find((t) => t.key === role.key);
  if (!tpl) return null;
  const tplActions = [...tpl.actions] as string[];
  // sem registro (campo ausente, nulo ou lista vazia — colunas de lista podem voltar vazias): perfil anterior à sincronização
  const applied: string[] | null = Array.isArray(role.templateActions) && role.templateActions.length ? role.templateActions : null;
  if (applied && applied.length === tplActions.length && tplActions.every((a) => applied.includes(a))) return null;
  // operações por equivalência não vêm pelo modelo: seguem a regra própria (equivalencePlan)
  const candidates = (applied ? tplActions.filter((a) => !applied.includes(a)) : tplActions.filter((a) => ACTIONS_ADDED_TO_TEMPLATES.includes(a))).filter((a) => !EQUIVALENT.includes(a) && !ACTIONS_NOT_SYNCED.includes(a));
  const have = new Set<string>(role.actions ?? []);
  return { missing: candidates.filter((a) => !have.has(a)), templateActions: tplActions };
}

/** Aplica ao perfil as operações novas do modelo (se houver) e registra o modelo aplicado. */
export async function syncRoleTemplate(store: Store, role: Doc): Promise<Doc> {
  role = await applyEquivalence(store, role);
  const plan = templateSyncPlan(role);
  if (!plan) return role;
  const base = unscoped(store);
  const actions = [...new Set<string>([...(role.actions ?? []), ...plan.missing])].sort((a, b) => rank(a) - rank(b));
  const after = await base.update("roles", role.id, { actions, templateActions: plan.templateActions });
  if (plan.missing.length) {
    const labels = plan.missing.map((a) => SPECIAL_ACTIONS.find((x) => x.key === a)?.label ?? a);
    // id determinístico (perfil + operações acrescentadas + modelo aplicado): sincronizações concorrentes do mesmo perfil
    // (várias requisições lendo o perfil ao mesmo tempo) gravam um único registro de auditoria
    const auditId = detId("audit", "role.template_sync", role.id, [...plan.missing].sort().join(","), [...plan.templateActions].sort().join(","));
    try {
      await base.create(
        "audit_logs",
        {
          companyId: role.companyId ?? null, branchId: null, userId: "system", userName: "Sistema", userRole: "Administrador",
          module: "admin", action: "role.template_sync", entityType: "role", entityId: role.id,
          summary: `Perfil de sistema "${role.name}" recebeu operação(ões) nova(s) do modelo padrão: ${labels.join(", ")} (nada do que foi configurado foi removido)`,
          before: sanitize({ actions: role.actions ?? [] }), after: sanitize({ actions }), reason: null, result: "success", ip: null,
          occurredAt: nowIso(), operationId: null, related: [`role:${role.id}`],
        },
        auditId,
      );
    } catch (e) {
      // já registrado por outra sincronização concorrente; outras falhas de auditoria não derrubam o acesso
      if (!isConflict(e)) console.error("[audit] falha ao registrar sincronização de perfil", e);
    }
  }
  return after;
}

/** Aplica a regra de equivalência ao perfil (uma vez por operação), auditando o que foi acrescentado. */
async function applyEquivalence(store: Store, role: Doc): Promise<Doc> {
  const plan = equivalencePlan(role);
  if (!plan) return role;
  const base = unscoped(store);
  const actions = [...new Set<string>([...(role.actions ?? []), ...plan.missing])].sort((a, b) => rank(a) - rank(b));
  const after = await base.update("roles", role.id, plan.missing.length ? { actions, equivalenceApplied: plan.equivalenceApplied } : { equivalenceApplied: plan.equivalenceApplied });
  if (plan.missing.length) {
    const labels = plan.missing.map((a) => SPECIAL_ACTIONS.find((x) => x.key === a)?.label ?? a);
    const auditId = detId("audit", "role.equivalence_grant", role.id, [...plan.missing].sort().join(","));
    try {
      await base.create(
        "audit_logs",
        {
          companyId: role.companyId ?? null, branchId: null, userId: "system", userName: "Sistema", userRole: "Administrador",
          module: "admin", action: "role.equivalence_grant", entityType: "role", entityId: role.id,
          summary: `Perfil "${role.name}" recebeu operação(ões) nova(s) por já ter a equivalente: ${labels.join(", ")} (nada do que foi configurado foi removido)`,
          before: sanitize({ actions: role.actions ?? [] }), after: sanitize({ actions }), reason: null, result: "success", ip: null,
          occurredAt: nowIso(), operationId: null, related: [`role:${role.id}`],
        },
        auditId,
      );
    } catch (e) {
      if (!isConflict(e)) console.error("[audit] falha ao registrar operação por equivalência", e);
    }
  }
  return after;
}

/**
 * Sincroniza os perfis (de uma empresa ou da instalação): os de sistema com o modelo padrão e todos com a regra de
 * equivalência. Devolve quantos perfis ganharam operações.
 */
export async function syncSystemRoles(store: Store, companyId?: string | null): Promise<number> {
  const base = unscoped(store);
  const roles = await listAll(base, "roles", { filters: companyId ? [["eq", "companyId", companyId]] : [] });
  let changed = 0;
  for (const r of roles) {
    if (!roleSyncNeeded(r)) continue;
    const before = new Set<string>(r.actions ?? []);
    const after = await syncRoleTemplate(base, r);
    if ((after.actions ?? []).some((a: string) => !before.has(a))) changed++;
  }
  return changed;
}
