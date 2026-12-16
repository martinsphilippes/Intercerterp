"use server";

import { runAction, fstr } from "@/lib/server/action";
import { endPilot, startPilot } from "@/domain/release/pilot";

/** Modo piloto (fase 7) — só o administrador da plataforma; a regra fica no domínio (release/pilot). */
const BASE = "/administracao/piloto";
const REVALIDATE = [BASE, "/administracao/modulos", "/administracao/teste-real"];

export async function startPilotAction(fd: FormData) {
  return runAction({ entitlement: "plataforma.administracao", action: "startPilotAction", module: "admin", op: "edit", revalidate: REVALIDATE }, async (s) => {
    const r = await startPilot(s.ctx, { codes: fd.getAll("unit").map(String), reason: fstr(fd, "reason") });
    return { ok: true as const, message: r.enabled.length ? `Modo piloto ligado: ${r.enabled.length} unidade(s) ligada(s) só para homologação.` : "As unidades escolhidas já estavam ligadas; o piloto foi registrado." };
  });
}

export async function endPilotAction(fd: FormData) {
  return runAction({ entitlement: "plataforma.administracao", action: "endPilotAction", module: "admin", op: "edit", revalidate: REVALIDATE }, async (s) => {
    const r = await endPilot(s.ctx, { reason: fstr(fd, "reason") });
    return { ok: true as const, message: r.disabled.length ? `Modo piloto encerrado: ${r.disabled.length} unidade(s) desligada(s).` : "Modo piloto encerrado." };
  });
}
