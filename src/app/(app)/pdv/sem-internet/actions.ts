"use server";

import { runAction, fstr, fopt } from "@/lib/server/action";
import { PDV_OFFLINE_MODULE, resolveOfflineSale, savePdvOfflineSettings } from "@/domain/pdv-offline";

const PATH = "/pdv/sem-internet";

export async function savePdvOfflineSettingsAction(fd: FormData) {
  return runAction({ entitlement: PDV_OFFLINE_MODULE, action: "savePdvOfflineSettingsAction", module: "pdv", op: "view", revalidate: [PATH] }, async (s) => {
    const r = await savePdvOfflineSettings(s.ctx, fstr(fd, "branchId"), { enabled: fstr(fd, "enabled") === "1" });
    return { ok: true as const, message: r.enabled ? "Venda sem internet ligada nesta filial." : "Venda sem internet desligada nesta filial." };
  });
}

export async function resolveOfflineSaleAction(id: string, action: "retry" | "accept_charged" | "discard", fd: FormData) {
  return runAction({ entitlement: PDV_OFFLINE_MODULE, action: "resolveOfflineSaleAction", module: "pdv", op: "create", revalidate: [PATH] }, async (s) => {
    const r = await resolveOfflineSale(s.ctx, id, { action, reason: fopt(fd, "reason") });
    const message = r.status === "synced" ? `Venda nº ${r.saleNumber ?? ""} concluída.` : r.status === "discarded" ? "Venda descartada." : `Continua pendente: ${r.message ?? ""}`;
    return r.status === "pending" ? { ok: false as const, error: message } : { ok: true as const, message };
  });
}
