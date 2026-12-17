"use server";

import { runAction, fopt, fstr } from "@/lib/server/action";
import { requireFeature } from "@/lib/server/features";
import { parseBps, parseMoney } from "@/lib/money";
import { saveCommercialPolicy, setCustomerPolicy } from "@/domain/commercial-policies";

/** Cadastro/edição de política comercial (06.23). */
export async function savePolicyAction(fd: FormData) {
  const id = fopt(fd, "id");
  return runAction({ entitlement: "vendas.pdv", action: "savePolicyAction", module: "sales", op: "edit", revalidate: ["/vendas/politicas"] }, async (s) => {
    await requireFeature(s, "politicasComerciais");
    const disc = fopt(fd, "maxDiscountPct");
    const min = fopt(fd, "minTotal");
    const doc = await saveCommercialPolicy(s.ctx, id, {
      name: fstr(fd, "name"),
      maxDiscountBps: disc == null || disc.trim() === "" ? null : parseBps(disc),
      allowedMethodKinds: fd.getAll("methods").map(String).filter(Boolean),
      minTotal: min == null || min.trim() === "" ? null : parseMoney(min),
      notes: fopt(fd, "notes"),
      active: fopt(fd, "active") !== "0",
    });
    return { ok: true as const, data: { id: doc.id }, message: id ? "Política atualizada." : "Política cadastrada.", redirect: "/vendas/politicas" };
  });
}

/** Vincula ou retira a política de um cliente (06.23). */
export async function setCustomerPolicyAction(customerId: string, fd: FormData) {
  return runAction({ entitlement: "vendas.pdv", action: "setCustomerPolicyAction", module: "customers", op: "edit", revalidate: [`/clientes/${customerId}`] }, async (s) => {
    await requireFeature(s, "politicasComerciais");
    const policyId = fopt(fd, "policyId");
    await setCustomerPolicy(s.ctx, customerId, policyId || null);
    return { ok: true as const, message: policyId ? "Política vinculada ao cliente." : "Política retirada do cliente." };
  });
}
