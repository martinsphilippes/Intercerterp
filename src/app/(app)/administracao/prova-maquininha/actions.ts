"use server";

import { runAction, fstr } from "@/lib/server/action";
import { cancelProofCharge, checkProofCharge, closeProofCharge, proofStatusLabel, refreshProofTerminals, refundProofCharge, resendProofCharge, sendProofCharge, setProofTerminalMode } from "@/domain/payments/point-proof";

/** Prova temporária da maquininha (§90) — só o administrador da plataforma; as regras ficam no domínio. */
const REVALIDATE = ["/administracao/prova-maquininha"];

export async function findTerminalsAction() {
  return runAction({ entitlement: "plataforma.administracao", action: "findTerminalsAction", module: "admin", op: "edit", revalidate: REVALIDATE }, async (s) => {
    const n = (await refreshProofTerminals(s.ctx)).length;
    return { ok: true as const, message: n ? `${n} maquininha(s) encontrada(s).` : "Nenhuma maquininha nesta conta." };
  });
}

export async function setTerminalModeAction(id: string, mode: "PDV" | "STANDALONE") {
  return runAction({ entitlement: "plataforma.administracao", action: "setTerminalModeAction", module: "admin", op: "edit", revalidate: REVALIDATE }, async (s) => {
    await setProofTerminalMode(s.ctx, id, mode);
    return { ok: true as const, message: "Modo alterado. Reinicie a maquininha." };
  });
}

export async function sendProofAction(fd: FormData) {
  return runAction({ entitlement: "plataforma.administracao", action: "sendProofAction", module: "admin", op: "edit", revalidate: REVALIDATE }, async (s) => {
    await sendProofCharge(s.ctx, { kind: fstr(fd, "kind"), amount: Number(fstr(fd, "amount")), terminalId: fstr(fd, "terminalId") });
    return { ok: true as const, message: "Cobrança enviada. Pague na maquininha e clique em Consultar." };
  });
}

export async function resendProofAction(ref: string) {
  return runAction({ entitlement: "plataforma.administracao", action: "resendProofAction", module: "admin", op: "edit", revalidate: REVALIDATE }, async (s) => {
    await resendProofCharge(s.ctx, ref);
    return { ok: true as const, message: "Cobrança enviada." };
  });
}

export async function checkProofAction(ref: string) {
  return runAction({ entitlement: "plataforma.administracao", action: "checkProofAction", module: "admin", op: "edit", revalidate: REVALIDATE }, async (s) => {
    return { ok: true as const, message: `Situação: ${proofStatusLabel((await checkProofCharge(s.ctx, ref)).status)}.` };
  });
}

export async function cancelProofAction(ref: string) {
  return runAction({ entitlement: "plataforma.administracao", action: "cancelProofAction", module: "admin", op: "edit", revalidate: REVALIDATE }, async (s) => {
    await cancelProofCharge(s.ctx, ref);
    return { ok: true as const, message: "Cancelamento pedido. Consulte para confirmar." };
  });
}

export async function refundProofAction(ref: string) {
  return runAction({ entitlement: "plataforma.administracao", action: "refundProofAction", module: "admin", op: "edit", revalidate: REVALIDATE }, async (s) => {
    await refundProofCharge(s.ctx, ref);
    return { ok: true as const, message: "Devolução pedida. Consulte para confirmar." };
  });
}

export async function closeProofAction(ref: string) {
  return runAction({ entitlement: "plataforma.administracao", action: "closeProofAction", module: "admin", op: "edit", revalidate: REVALIDATE }, async (s) => {
    await closeProofCharge(s.ctx, ref);
    return { ok: true as const, message: "Cobrança encerrada aqui." };
  });
}
