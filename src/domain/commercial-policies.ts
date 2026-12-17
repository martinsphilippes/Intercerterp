import { listAll, newId } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { assert } from "@/lib/core/errors";
import { requireAction, requirePerm, type Ctx } from "@/lib/core/ctx";
import { audit, diff } from "@/lib/core/audit";
import { isFeatureOn } from "@/lib/core/settings";
import { formatBps, formatMoney } from "@/lib/money";
import { METHOD_KINDS } from "./finance";

/**
 * Políticas comerciais (06.23): regra de venda por cliente — desconto manual máximo, formas de pagamento aceitas e
 * valor mínimo da venda. Uma política é cadastrada uma vez e vinculada a vários clientes. Só vale com o recurso
 * `feature.politicasComerciais` ligado e cliente vinculado; sem isso a venda segue exatamente como antes.
 * Promoções automáticas não contam como desconto manual.
 */

export interface PolicyInput {
  name: string;
  maxDiscountBps?: number | null;
  allowedMethodKinds?: string[] | null;
  minTotal?: number | null;
  notes?: string | null;
  active?: boolean;
}

function normalize(input: PolicyInput) {
  const name = String(input.name ?? "").trim().slice(0, 120);
  assert(name, "Informe o nome da política.");
  const max = input.maxDiscountBps == null ? null : Math.round(input.maxDiscountBps);
  assert(max == null || (max >= 0 && max <= 10000), "Desconto máximo entre 0% e 100%.");
  const kinds = [...new Set((input.allowedMethodKinds ?? []).map(String))];
  for (const k of kinds) assert(METHOD_KINDS.some((m) => m.value === k), `Forma de pagamento inválida: ${k}.`);
  const min = input.minTotal == null ? null : Math.round(input.minTotal);
  assert(min == null || min >= 0, "Pedido mínimo não pode ser negativo.");
  return { name, maxDiscountBps: max, allowedMethodKinds: kinds, minTotal: min, notes: input.notes ? String(input.notes).slice(0, 500) : null, active: input.active !== false };
}

export async function saveCommercialPolicy(ctx: Ctx, id: string | null, input: PolicyInput) {
  requirePerm(ctx, "sales", "edit");
  requireAction(ctx, "sales.policies");
  const data = normalize(input);
  if (id) {
    const before = await ctx.store.getOrThrow("commercial_policies", id);
    assert(before.companyId === ctx.companyId, "Política de outra empresa.");
    const doc = await ctx.store.update("commercial_policies", id, data);
    const d = diff(before, data);
    await audit(ctx, { module: "sales", action: "policy.update", entityType: "commercial_policy", entityId: id, summary: `Política comercial "${data.name}" alterada`, before: d.before, after: d.after });
    return doc;
  }
  const doc = await ctx.store.create("commercial_policies", { companyId: ctx.companyId, createdBy: ctx.user.id, ...data }, newId());
  await audit(ctx, { module: "sales", action: "policy.create", entityType: "commercial_policy", entityId: doc.id, summary: `Política comercial "${data.name}" criada (${describePolicy(data)})`, after: data });
  return doc;
}

/** Vincula (ou desvincula, com null) a política a um cliente. */
export async function setCustomerPolicy(ctx: Ctx, customerId: string, policyId: string | null) {
  requirePerm(ctx, "customers", "edit");
  requireAction(ctx, "sales.policies");
  const c = await ctx.store.getOrThrow("customers", customerId);
  assert(c.companyId === ctx.companyId, "Cliente de outra empresa.");
  let policy: Doc | null = null;
  if (policyId) {
    policy = await ctx.store.getOrThrow("commercial_policies", policyId);
    assert(policy.companyId === ctx.companyId && policy.active !== false, "Política inválida ou inativa.");
  }
  if ((c.policyId ?? null) === policyId) return c;
  const before = c.policyId ? await ctx.store.get("commercial_policies", c.policyId) : null;
  const doc = await ctx.store.update("customers", customerId, { policyId });
  await audit(ctx, {
    module: "customers", action: policyId ? "customer.policy_set" : "customer.policy_revoke", entityType: "customer", entityId: customerId,
    summary: policyId ? `Cliente ${c.name}: política comercial "${policy!.name}"${before ? ` (antes "${before.name}")` : ""}` : `Cliente ${c.name}: política comercial "${before?.name ?? "—"}" retirada`,
    before: { policyId: c.policyId ?? null }, after: { policyId },
  });
  return doc;
}

export function describePolicy(p: { maxDiscountBps?: number | null; allowedMethodKinds?: string[] | null; minTotal?: number | null }) {
  const parts: string[] = [];
  if (p.maxDiscountBps != null) parts.push(`desconto até ${formatBps(p.maxDiscountBps)}`);
  if (p.allowedMethodKinds?.length) parts.push(`pagamento: ${p.allowedMethodKinds.map((k) => METHOD_KINDS.find((m) => m.value === k)?.label ?? k).join(", ")}`);
  if (p.minTotal) parts.push(`mínimo ${formatMoney(p.minTotal)}`);
  return parts.join(" · ") || "sem restrições";
}

/** Conferência pura da venda contra a política. `discountOverride` = quem pode (ou foi autorizado) passar do limite de desconto. */
export function policyViolations(
  policy: { name: string; maxDiscountBps?: number | null; allowedMethodKinds?: string[] | null; minTotal?: number | null },
  sale: { subtotal: number; manualDiscount: number; total: number; methodKinds: string[] },
  opts: { discountOverride?: boolean } = {},
): string[] {
  const out: string[] = [];
  if (policy.maxDiscountBps != null && !opts.discountOverride && sale.subtotal > 0) {
    const bps = Math.round((sale.manualDiscount * 10000) / sale.subtotal);
    if (bps > policy.maxDiscountBps) out.push(`desconto de ${formatBps(bps)} acima do máximo de ${formatBps(policy.maxDiscountBps)}`);
  }
  if (policy.allowedMethodKinds?.length) {
    const bad = [...new Set(sale.methodKinds.filter((k) => !policy.allowedMethodKinds!.includes(k)))];
    if (bad.length) out.push(`forma de pagamento não aceita (${bad.map((k) => METHOD_KINDS.find((m) => m.value === k)?.label ?? k).join(", ")})`);
  }
  if (policy.minTotal && sale.total < policy.minTotal) out.push(`total ${formatMoney(sale.total)} abaixo do mínimo de ${formatMoney(policy.minTotal)}`);
  return out;
}

/** Política em vigor para o cliente (recurso ligado, cliente vinculado e política ativa); senão null. */
export async function policyForCustomer(store: Store, companyId: string, customer: Doc | null | undefined): Promise<Doc | null> {
  if (!customer?.policyId) return null;
  if (!(await isFeatureOn(store, companyId, null, "politicasComerciais", false))) return null;
  const p = await store.get("commercial_policies", customer.policyId);
  return p && p.companyId === companyId && p.active !== false ? p : null;
}

export async function listPolicies(ctx: Ctx) {
  requirePerm(ctx, "sales", "view");
  return listAll(ctx.store, "commercial_policies", { filters: [["eq", "companyId", ctx.companyId]], orderBy: [{ field: "name" }] });
}
