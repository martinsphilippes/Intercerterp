"use server";

import { runAction, fstr, fopt, fint } from "@/lib/server/action";
import { formatMoney } from "@/lib/money";
import { PDV_OFFLINE_MODULE, RESOLVE_ACTIONS, resolveOfflineSale, savePdvOfflinePix, savePdvOfflineSettings } from "@/domain/pdv-offline";

const PATH = "/pdv/sem-internet";

export async function savePdvOfflineSettingsAction(fd: FormData) {
  return runAction({ entitlement: PDV_OFFLINE_MODULE, action: "savePdvOfflineSettingsAction", module: "pdv", op: "view", revalidate: [PATH] }, async (s) => {
    const r = await savePdvOfflineSettings(s.ctx, fstr(fd, "branchId"), { enabled: fstr(fd, "enabled") === "1" });
    return { ok: true as const, message: r.enabled ? "Venda sem internet ligada nesta filial." : "Venda sem internet desligada nesta filial." };
  });
}

/** Pix sem internet ("Pix a conferir"): liga com o valor máximo por venda, ou desliga. */
export async function savePdvOfflinePixAction(fd: FormData) {
  return runAction({ entitlement: PDV_OFFLINE_MODULE, action: "savePdvOfflinePixAction", module: "pdv", op: "view", revalidate: [PATH] }, async (s) => {
    const r = await savePdvOfflinePix(s.ctx, fstr(fd, "branchId"), { enabled: fstr(fd, "enabled") === "1", maxPerSale: fint(fd, "maxPerSale", 0) });
    return { ok: true as const, message: r.pixEnabled ? `Pix sem internet ligado nesta filial, até ${formatMoney(r.pixMaxPerSale)} por venda. Prepare o caixa de novo para valer no aparelho.` : "Pix sem internet desligado nesta filial." };
  });
}

export async function resolveOfflineSaleAction(id: string, action: "retry" | "accept_charged" | "discard" | "conclude_nfce", fd: FormData) {
  return runAction({ entitlement: PDV_OFFLINE_MODULE, action: "resolveOfflineSaleAction", module: "pdv", op: "create", revalidate: [PATH] }, async (s) => {
    if (!(RESOLVE_ACTIONS as readonly string[]).includes(action)) return { ok: false as const, error: "Ação inválida para a pendência." };
    const r = await resolveOfflineSale(s.ctx, id, { action, reason: fopt(fd, "reason") });
    const message = r.status === "synced" ? `Venda nº ${r.saleNumber ?? ""} concluída.` : r.status === "discarded" ? "Venda descartada." : `Continua pendente: ${r.message ?? ""}`;
    return r.status === "pending" ? { ok: false as const, error: message } : { ok: true as const, message };
  });
}
