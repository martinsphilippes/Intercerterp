"use server";

import { runAction, fopt, fstr } from "@/lib/server/action";
import { requireFeature } from "@/lib/server/features";
import { ensurePixEndpoint, removePixSecret, revokePixEndpoint, savePixSecret, type PixSecretKind } from "@/domain/payments/pix-integrated";
import { recheckPending } from "@/domain/payments/pix-reconcile";
import { confirmOfflinePix, recheckOfflinePixNow } from "@/domain/payments/pix-offline";
import { cancelPixCharge, checkPixCharge, createInstallmentPixCharge } from "@/domain/payments/pix-charges";

const KINDS: PixSecretKind[] = ["pix_access_token", "pix_webhook_secret"];

/** Credencial da loja: o valor só entra por aqui e nunca volta à tela. */
export async function savePixSecretAction(fd: FormData) {
  return runAction({ entitlement: "tec.pagamentos", action: "savePixSecretAction", module: "finance", op: "edit", revalidate: ["/financeiro/pix"] }, async (s) => {
    await requireFeature(s, "pixIntegrado");
    const kind = fstr(fd, "kind") as PixSecretKind;
    if (!KINDS.includes(kind)) return { ok: false as const, error: "Tipo de credencial inválido." };
    await savePixSecret(s.ctx, fopt(fd, "scope") === "branch" ? s.ctx.branchId : null, kind, fstr(fd, "value"));
    return { ok: true as const, message: "Gravado cifrado no cofre. O valor não aparece mais na tela." };
  });
}

export async function removePixSecretAction(kind: PixSecretKind, scope: "branch" | "company", _fd?: FormData) {
  return runAction({ entitlement: "tec.pagamentos", action: "removePixSecretAction", module: "finance", op: "edit", revalidate: ["/financeiro/pix"] }, async (s) => {
    await requireFeature(s, "pixIntegrado");
    if (!KINDS.includes(kind)) return { ok: false as const, error: "Tipo de credencial inválido." };
    const removed = await removePixSecret(s.ctx, scope === "branch" ? s.ctx.branchId : null, kind);
    return { ok: true as const, message: removed ? "Removida do cofre." : "Não havia valor gravado." };
  });
}

export async function createPixEndpointAction(_fd?: FormData) {
  return runAction({ entitlement: "tec.pagamentos", action: "createPixEndpointAction", module: "finance", op: "edit", revalidate: ["/financeiro/pix"] }, async (s) => {
    await requireFeature(s, "pixIntegrado");
    await ensurePixEndpoint(s.ctx);
    return { ok: true as const, message: "Endereço de avisos pronto: cadastre-o nas notificações do Mercado Pago da loja." };
  });
}

export async function revokePixEndpointAction(id: string, _fd?: FormData) {
  return runAction({ entitlement: "tec.pagamentos", action: "revokePixEndpointAction", module: "finance", op: "edit", revalidate: ["/financeiro/pix"] }, async (s) => {
    await requireFeature(s, "pixIntegrado");
    await revokePixEndpoint(s.ctx, id);
    return { ok: true as const, message: "Endereço revogado." };
  });
}

export async function recheckPendingAction(from: string, to: string, _fd?: FormData) {
  return runAction({ entitlement: "tec.pagamentos", action: "recheckPendingAction", module: "finance", op: "view", revalidate: ["/financeiro/pix"] }, async (s) => {
    await requireFeature(s, "conciliacaoPix");
    const r = await recheckPending(s.ctx, { from, to });
    return { ok: true as const, message: `${r.checked} pendente(s) consultada(s) no provedor.` };
  });
}

/** Pix de venda feita sem internet: quem confere viu o dinheiro no extrato — observação obrigatória, auditoria. */
export async function confirmOfflinePixAction(id: string, fd: FormData) {
  return runAction({ entitlement: "tec.pagamentos", action: "confirmOfflinePixAction", module: "finance", op: "edit", revalidate: ["/financeiro/pix", "/dashboard", "/celular"] }, async (s) => {
    await requireFeature(s, "pixIntegrado");
    await confirmOfflinePix(s.ctx, id, fopt(fd, "reason"));
    return { ok: true as const, message: "Pix marcado como conferido. O aviso foi encerrado." };
  });
}

/** Pix de venda feita sem internet: procura já no Mercado Pago da loja e no extrato (antes das 24 h não avisa ninguém). */
export async function recheckOfflinePixNowAction(_fd?: FormData) {
  return runAction({ entitlement: "tec.pagamentos", action: "recheckOfflinePixNowAction", module: "finance", op: "edit", revalidate: ["/financeiro/pix", "/dashboard", "/celular"] }, async (s) => {
    await requireFeature(s, "pixIntegrado");
    const r = await recheckOfflinePixNow(s.ctx);
    return { ok: true as const, message: r.checked ? `${r.checked} Pix em aberto procurado(s): ${r.matched} casou(aram).` : "Nenhum Pix em aberto." };
  });
}

// ── Cobrança Pix de títulos (18.06)

const titlePath = (titleId: string) => [`/financeiro/receber/${titleId}`, "/financeiro/pix"];

export async function createPixChargeAction(titleId: string, installmentId: string, _fd?: FormData) {
  return runAction({ entitlement: "financeiro.contas_receber", action: "createPixChargeAction", module: "finance", op: "edit", revalidate: titlePath(titleId) }, async (s) => {
    await requireFeature(s, "cobrancaPix");
    const c = await createInstallmentPixCharge(s.ctx, installmentId);
    return { ok: true as const, message: `Cobrança Pix ${c.reference} pronta.` };
  });
}

export async function checkPixChargeAction(titleId: string, chargeId: string, _fd?: FormData) {
  return runAction({ entitlement: "financeiro.contas_receber", action: "checkPixChargeAction", module: "finance", op: "edit", revalidate: titlePath(titleId) }, async (s) => {
    await requireFeature(s, "cobrancaPix");
    const c = await checkPixCharge(s.ctx, chargeId);
    return { ok: true as const, message: c.settlementId ? "Pago: parcela baixada." : "Ainda não pago no provedor." };
  });
}

export async function cancelPixChargeAction(titleId: string, chargeId: string, _fd?: FormData) {
  return runAction({ entitlement: "financeiro.contas_receber", action: "cancelPixChargeAction", module: "finance", op: "edit", revalidate: titlePath(titleId) }, async (s) => {
    await requireFeature(s, "cobrancaPix");
    await cancelPixCharge(s.ctx, chargeId);
    return { ok: true as const, message: "Cobrança cancelada no provedor." };
  });
}
