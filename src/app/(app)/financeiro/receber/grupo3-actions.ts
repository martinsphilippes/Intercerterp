"use server";

import { runAction, fbool, fopt, fstr } from "@/lib/server/action";
import { featureOn, requireFeature } from "@/lib/server/features";
import { postponeTitle } from "@/domain/due-change";
import { saveCollectionRule, type CollectionChannel, type CollectionStep } from "@/domain/collection-rule";

/** Prorrogação de vencimento (19.15): todas as parcelas em aberto do título. */
export async function postponeTitleAction(titleId: string, fd: FormData) {
  return runAction({ entitlement: "financeiro.contas_receber", action: "postponeTitleAction", module: "finance", op: "edit", revalidate: [`/financeiro/receber/${titleId}`] }, async (s) => {
    await requireFeature(s, "alteracaoVencimento");
    const mode = fstr(fd, "mode") === "date" ? "date" : "days";
    const r = await postponeTitle(s.ctx, titleId, { mode, days: Number(fopt(fd, "days") ?? 0), firstDate: fopt(fd, "firstDate"), reason: fstr(fd, "reason"), notifyCustomer: fbool(fd, "notifyCustomer") });
    const notice = r.notice === "sent" ? " Aviso enviado ao cliente." : r.notice === "no_consent" ? " Aviso não enviado: cliente sem consentimento de cobrança por e-mail." : r.notice === "no_email" ? " Aviso não enviado: cliente sem e-mail." : r.notice === "failed" ? " Aviso não enviado: canal de e-mail indisponível." : "";
    return { ok: true as const, message: `${r.changed} parcela(s) com novo vencimento.${notice}` };
  });
}

/** Régua de cobrança (38.01): salva passos, canais e modo de consentimento; liga ou desliga. */
export async function saveCollectionRuleAction(fd: FormData) {
  return runAction({ entitlement: "financeiro.contas_receber", action: "saveCollectionRuleAction", module: "finance", op: "edit", revalidate: ["/financeiro/receber/regua"] }, async (s) => {
    await requireFeature(s, "reguaCobranca");
    let steps: CollectionStep[] = [];
    try {
      const raw = JSON.parse(fopt(fd, "steps") ?? "[]");
      steps = Array.isArray(raw) ? raw.map((x: any) => ({ days: Number(x?.days), channels: (Array.isArray(x?.channels) ? x.channels : []).map(String) as CollectionChannel[] })) : [];
    } catch {
      steps = [];
    }
    const wa = await featureOn(s, "cobrancaWhatsapp");
    await saveCollectionRule(s.ctx, { active: fstr(fd, "active") === "1", steps, consentMode: fstr(fd, "consentMode") === "unless_refused" ? "unless_refused" : "explicit", emailSubject: fopt(fd, "emailSubject"), emailMessage: fopt(fd, "emailMessage") }, wa);
    return { ok: true as const, message: "Régua de cobrança salva." };
  });
}
