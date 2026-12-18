"use server";

import { cookies, headers } from "next/headers";
import { runAction, fstr, fopt } from "@/lib/server/action";
import { requireFeature } from "@/lib/server/features";
import { SESSION_COOKIE } from "@/lib/server/session";
import { BusinessError } from "@/lib/core/errors";
import type { SessionInfo } from "@/lib/server/session";
import {
  DEVICE_COOKIE, deviceForKey, ensureVapidPublicKey, newDeviceKey, registerDevice, removePushSubscription, revokeDevice, savePushSubscription, savePushTypes, setDevicePin,
} from "@/domain/mobile/devices";
import { decideFromPhone, type ApprovalKind } from "@/domain/mobile/approvals";
import { markNotifications } from "@/domain/notifications";

/** App do gestor no celular (37.05) — ações. Todas exigem o recurso ligado e a permissão `mobile.use`. */

const PATHS = ["/celular", "/celular/aparelho"];

async function origin() {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
}

async function currentDevice(s: SessionInfo) {
  const key = (await cookies()).get(DEVICE_COOKIE)?.value ?? null;
  return deviceForKey(s.ctx.store, s.ctx.companyId, s.user.id, key);
}

/** Cadastra este celular (cookie httpOnly com a chave do aparelho; o banco guarda só o hash). */
export async function registerDeviceAction(fd: FormData) {
  return runAction({ entitlement: "plataforma.painel", action: "registerDeviceAction", revalidate: PATHS }, async (s) => {
    await requireFeature(s, "appGestor");
    const jar = await cookies();
    const h = await headers();
    const current = await currentDevice(s);
    const key = current ? jar.get(DEVICE_COOKIE)!.value : newDeviceKey();
    const d = await registerDevice(s.ctx, { deviceKey: key, sessionSecret: jar.get(SESSION_COOKIE)?.value ?? null, label: fopt(fd, "label"), userAgent: h.get("user-agent") });
    if (!current) jar.set(DEVICE_COOKIE, key, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 400 * 86400 });
    return { ok: true as const, message: `Celular “${d.label}” cadastrado.` };
  });
}

/** Chave pública dos avisos (a parte secreta fica no cofre) — gerada pelo sistema na primeira vez. */
export async function pushKeyAction() {
  return runAction({ entitlement: "plataforma.painel", action: "pushKeyAction" }, async (s) => {
    await requireFeature(s, "appGestor");
    await requireFeature(s, "avisosCelular");
    if (!(await currentDevice(s))) throw new BusinessError("Cadastre este celular antes de ativar os avisos.", "device_required");
    const publicKey = await ensureVapidPublicKey(s.ctx, await origin());
    return { ok: true as const, data: { publicKey } };
  });
}

export async function savePushAction(subscriptionJson: string) {
  return runAction({ entitlement: "plataforma.painel", action: "savePushAction", revalidate: PATHS }, async (s) => {
    await requireFeature(s, "avisosCelular");
    const d = await currentDevice(s);
    if (!d) throw new BusinessError("Cadastre este celular antes de ativar os avisos.", "device_required");
    let sub: unknown = null;
    try {
      sub = JSON.parse(subscriptionJson);
    } catch {
      sub = null;
    }
    await savePushSubscription(s.ctx, d, sub);
    return { ok: true as const, message: "Avisos ativados neste celular." };
  });
}

export async function disablePushAction(_fd: FormData) {
  return runAction({ entitlement: "plataforma.painel", action: "disablePushAction", revalidate: PATHS }, async (s) => {
    const d = await currentDevice(s);
    if (d) await removePushSubscription(s.ctx, d);
    return { ok: true as const, message: "Avisos desativados neste celular." };
  });
}

export async function savePushTypesAction(fd: FormData) {
  return runAction({ entitlement: "plataforma.painel", action: "savePushTypesAction", revalidate: PATHS }, async (s) => {
    await savePushTypes(s.ctx, fd.getAll("types").map(String));
    return { ok: true as const, message: "Escolha dos avisos salva." };
  });
}

export async function setPinAction(fd: FormData) {
  return runAction({ entitlement: "plataforma.painel", action: "setPinAction", revalidate: PATHS }, async (s) => {
    const d = await currentDevice(s);
    if (!d) throw new BusinessError("Cadastre este celular antes de criar o PIN.", "device_required");
    if (fstr(fd, "pin") !== fstr(fd, "pinConfirm")) return { ok: false as const, error: "A confirmação do PIN não confere." };
    await setDevicePin(s.ctx, d, fstr(fd, "pin"), String(fd.get("password") ?? ""));
    return { ok: true as const, message: "PIN salvo. Ele só vale neste celular." };
  });
}

/** Desconecta um aparelho: o próprio (Este celular) ou, com `mobile.devices`, o de outra pessoa (Administração). */
export async function revokeDeviceAction(id: string, fd: FormData) {
  return runAction({ entitlement: "plataforma.painel", action: "revokeDeviceAction", revalidate: [...PATHS, "/administracao/celulares"] }, async (s) => {
    const r = await revokeDevice(s.ctx, id, fopt(fd, "reason"));
    if (r.already) return { ok: true as const, message: "Este aparelho já estava desconectado." };
    return { ok: true as const, message: `Celular desconectado${r.ended ? " e sessão encerrada" : ""}.` };
  });
}

/** Aviso aberto no celular: marca como lido (o mesmo que "marcar como lida" na Central de notificações). */
export async function markNoticeReadAction(id: string) {
  return runAction({ entitlement: "plataforma.painel", action: "markNoticeReadAction", module: "dashboard", revalidate: ["/celular", "/celular/avisos", "/notificacoes"] }, async (s) => {
    await requireFeature(s, "appGestor");
    await markNotifications(s.ctx, [String(id)], true);
    return { ok: true as const };
  });
}

/** Decisão pelo celular: senha ou PIN de novo; auditoria com o aparelho. */
export async function decideFromPhoneAction(fd: FormData) {
  const kind = fstr(fd, "kind") as ApprovalKind;
  return runAction({ entitlement: kind === "payable" ? "financeiro.contas_pagar" : "compras.aprovacoes", action: "decideFromPhoneAction", revalidate: ["/celular", "/celular/aprovacoes", "/compras/aprovacoes", "/financeiro/pagar"] }, async (s) => {
    await requireFeature(s, "appGestor");
    const d = await currentDevice(s);
    const step = fstr(fd, "step");
    const revision = fstr(fd, "revision");
    const r = await decideFromPhone(s.ctx, d, {
      kind, id: fstr(fd, "id"), decision: (fstr(fd, "decision") || "approve") as "approve" | "adjust" | "reject", note: fopt(fd, "note"),
      password: String(fd.get("password") ?? "") || null, pin: fstr(fd, "pin") || null,
      step: step === "" ? null : Number(step), revision: revision === "" ? null : Number(revision),
    });
    const msg = r.kind === "payable" ? "Conta a pagar autorizada." : r.status === "approved" ? "Solicitação aprovada." : r.status === "in_review" ? "Etapa aprovada — seguiu para a próxima etapa." : r.status === "adjust" ? "Devolvida para ajuste." : "Solicitação rejeitada.";
    return { ok: true as const, message: msg, redirect: "/celular/aprovacoes" };
  });
}

