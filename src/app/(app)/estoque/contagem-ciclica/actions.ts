"use server";

import { runAction, fstr, fopt, fint } from "@/lib/server/action";
import { createInventory } from "@/domain/inventory";
import { cycleCountPlan, saveCycleConfig } from "@/domain/stock-analysis";

const PATH = "/estoque/contagem-ciclica";

/** Regra da contagem cíclica (dias entre contagens por classe ABC). */
export async function saveCycleConfigAction(fd: FormData) {
  return runAction({ entitlement: "estoque.inventario", action: "saveCycleConfigAction", module: "stock", op: "edit", requireBranch: true, revalidate: [PATH] }, async (s) => {
    const c = await saveCycleConfig(s.ctx, { daysA: fint(fd, "daysA"), daysB: fint(fd, "daysB"), daysC: fint(fd, "daysC") });
    return { ok: true as const, message: `Regra salva: A a cada ${c.daysA} dias, B ${c.daysB}, C ${c.daysC}.` };
  });
}

/** Abre um inventário só com os itens vencidos da contagem cíclica (usa o inventário existente, escopo "itens"). */
export async function createCycleInventoryAction(fd: FormData) {
  return runAction({ entitlement: "estoque.inventario", action: "createCycleInventoryAction", module: "stock", op: "create", requireBranch: true, revalidate: [PATH, "/estoque/inventarios"] }, async (s) => {
    const warehouseId = fstr(fd, "warehouseId");
    const max = Math.min(500, Math.max(1, fint(fd, "max") || 50));
    // os itens vêm do plano calculado no servidor (não da tela): exige a mesma permissão de análise
    const plan = await cycleCountPlan(s.ctx, { warehouseId });
    const skuIds = plan.rows.filter((r) => r.due).slice(0, max).map((r) => r.skuId);
    if (!skuIds.length) return { ok: false as const, error: "Nenhum item com contagem vencida neste depósito." };
    const inv = await createInventory(s.ctx, { warehouseId, scope: "skus", skuIds, notes: fopt(fd, "notes") ?? `Contagem cíclica (${skuIds.length} itens vencidos)` }, { idemKey: fopt(fd, "_idem") });
    return { ok: true as const, message: `Inventário ${inv.code ?? inv.number} aberto com ${skuIds.length} item(ns) da contagem cíclica.`, redirect: `/estoque/inventarios/${inv.id}` };
  });
}
