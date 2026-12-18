import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireSession, SESSION_COOKIE, type SessionInfo } from "@/lib/server/session";
import { requireFeaturePage, featureOn } from "@/lib/server/features";
import { moduleDecision } from "@/lib/server/modules";
import { canDo } from "@/lib/permissions";
import { DEVICE_COOKIE, deviceForKey, touchDevice } from "@/domain/mobile/devices";

/**
 * Sessão das telas do app do gestor (37.05): mesmo login do ERP; recurso `appGestor` ligado (senão a tela não existe)
 * e permissão `mobile.use`. Também identifica ESTE aparelho pelo cookie (chave só no navegador; o banco tem o hash) e
 * mantém ligada a ele a sessão atual — é ela que é encerrada quando o celular é desconectado.
 */
export async function mobileSession() {
  const s = await requireSession("dashboard");
  await requireFeaturePage(s, "appGestor");
  if (!canDo(s.user, "mobile.use")) redirect("/sem-permissao");
  const jar = await cookies();
  const device = await deviceForKey(s.ctx.store, s.ctx.companyId, s.user.id, jar.get(DEVICE_COOKIE)?.value ?? null);
  if (device) await touchDevice(s.ctx.store, device, jar.get(SESSION_COOKIE)?.value ?? null).catch(() => undefined);
  const push = await featureOn(s, "avisosCelular");
  return { s, device, push };
}

/** Módulos que governam as aprovações (o app só mostra as que a empresa tem). */
export async function approvalModules(s: SessionInfo) {
  const [p, f] = await Promise.all([moduleDecision(s.ctx, s.company, "compras.aprovacoes"), moduleDecision(s.ctx, s.company, "financeiro.contas_pagar")]);
  return { purchases: p.level === "full", payables: f.level === "full" };
}
