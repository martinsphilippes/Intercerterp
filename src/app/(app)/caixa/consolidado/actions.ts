"use server";

import { runAction, fstr, fopt } from "@/lib/server/action";
import { registerDayClosing, revokeDayClosing } from "@/domain/cash-consolidated";

const PATH = "/caixa/consolidado";

/** Registra o fechamento consolidado do período (07.19). */
export async function registerDayClosingAction(fd: FormData) {
  return runAction({ entitlement: "caixa.operacao", action: "registerDayClosingAction", module: "cash", op: "edit", revalidate: [PATH] }, async (s) => {
    const r = await registerDayClosing(s.ctx, { from: fstr(fd, "from"), to: fstr(fd, "to"), branchId: fopt(fd, "branchId"), notes: fopt(fd, "notes") });
    return { ok: true as const, message: `Fechamento consolidado registrado (${r.sessionCount} caixa(s)).` };
  });
}

/** Revoga um fechamento consolidado registrado, com motivo. */
export async function revokeDayClosingAction(id: string, fd: FormData) {
  return runAction({ entitlement: "caixa.operacao", action: "revokeDayClosingAction", module: "cash", op: "edit", revalidate: [PATH] }, async (s) => {
    await revokeDayClosing(s.ctx, id, fstr(fd, "reason"));
    return { ok: true as const, message: "Fechamento consolidado revogado." };
  });
}
