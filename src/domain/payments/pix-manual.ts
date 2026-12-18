import { listAll } from "@/lib/db";
import { formatMoney } from "@/lib/money";
import { BusinessError } from "@/lib/core/errors";
import { canDo } from "@/lib/permissions";
import type { Ctx, CtxUser } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { PIX_FEATURE, pixOn } from "./pix-integrated";
import type { SupervisorCredentials } from "../supervisor";

/**
 * 07.13 — Pix no PDV com o Pix integrado ligado: o caixa não dá Pix como pago "na mão" (sem a confirmação do provedor)
 * sem a permissão de gerente `pix.manual_confirm` — dele ou de quem autoriza com login e senha no terminal. Fica na
 * auditoria (`pix.manual_confirm`). Recurso desligado: como antes (Pix manual com o identificador do comprovante).
 * Venda feita sem internet (sincronização do PDV offline) não é barrada — a venda já aconteceu —, mas fica na
 * auditoria e aparece na conciliação como Pix sem confirmação do provedor.
 */
export async function pixManualGuard(ctx: Ctx, input: { idemKey: string; payments: Array<{ methodId: string; amount: number; intentId?: string | null; reference?: string | null }>; pixApproval?: SupervisorCredentials | null }) {
  if (!input.payments.some((p) => !p.intentId)) return null;
  const branchId = ctx.branchId;
  if (!(await pixOn(ctx.store, ctx.companyId, branchId, PIX_FEATURE))) return null;
  const ids = [...new Set(input.payments.filter((p) => !p.intentId).map((p) => p.methodId))];
  const methods = ids.length ? await listAll(ctx.store, "payment_methods", { filters: [["eq", "id", ids]] }) : [];
  const pixIds = new Set(methods.filter((m) => m.kind === "pix" && m.companyId === ctx.companyId).map((m) => m.id));
  const manual = input.payments.filter((p) => !p.intentId && pixIds.has(p.methodId));
  if (!manual.length) return null;
  const amount = manual.reduce((a, p) => a + p.amount, 0);
  const offline = input.idemKey.startsWith("offline:");
  let by: CtxUser | null = null;
  if (offline) by = ctx.user;
  else if (canDo(ctx.user, "pix.manual_confirm")) by = ctx.user;
  else if (input.pixApproval?.login?.trim()) {
    const { verifySupervisor } = await import("../supervisor");
    by = await verifySupervisor(ctx, input.pixApproval, "pix.manual_confirm", `Pix de ${formatMoney(amount)} sem confirmação do provedor`);
  } else {
    throw new BusinessError(`Pix sem confirmação do provedor (${formatMoney(amount)}): use a cobrança Pix do caixa ou peça a autorização de um gerente (login e senha).`, "pix_manual_approval");
  }
  return {
    by,
    amount,
    offline,
    async audit(saleId: string, number: number | string) {
      await audit(ctx, {
        module: "pdv", action: "pix.manual_confirm", entityType: "sale", entityId: saleId,
        summary: `Venda nº ${number}: Pix de ${formatMoney(amount)} registrado sem confirmação do provedor${offline ? " (venda feita sem internet)" : by!.id === ctx.user.id ? ` por ${ctx.user.name} (permissão de gerente)` : ` — autorizado por ${by!.name}`}`,
        after: { amount, references: manual.map((p) => p.reference ?? null), authorizedById: by!.id, authorizedByName: by!.name, offline },
        related: [`sale:${saleId}`, `user:${by!.id}`],
      });
      // venda feita sem internet: conferência de 24 h — o gerente é avisado se o Pix não casar com um recebimento
      // (pix-offline.ts). Nunca derruba a venda: se falhar aqui, a conferência diária registra pela auditoria acima.
      if (offline) {
        try {
          await (await import("./pix-offline")).trackOfflinePix(ctx.store, ctx.companyId, saleId, ctx.user.id);
        } catch (e) {
          console.error(`[pix_offline] conferência não registrada agora: ${e instanceof Error ? e.message : "erro"}`);
        }
      }
    },
  };
}
