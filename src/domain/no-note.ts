import { BusinessError } from "@/lib/core/errors";
import { canDo } from "@/lib/permissions";
import type { Ctx, CtxUser } from "@/lib/core/ctx";
import type { Store } from "@/lib/db/types";
import { auditRow } from "@/lib/core/audit";
import type { SupervisorCredentials } from "./supervisor";
import { NO_NOTE_MIN_REASON } from "./no-note-rules";

/**
 * Venda sem nota (regras-assumidas §93): na filial que emite NFC-e, desmarcar "Emitir NFC-e" exige a permissão
 * `sale.no_note` (de quem está no caixa ou de um responsável, com login e senha) e o motivo. Quem, quando, qual venda
 * e por quê ficam na venda e na auditoria. Filial que não emite NFC-e: nada muda.
 */
export interface NoNoteRequest {
  reason?: string | null;
  approval?: SupervisorCredentials | null;
}

/** A filial emite NFC-e? (configuração fiscal gravada e NFC-e não desligada — a mesma regra da emissão) */
export async function branchEmitsNfce(store: Store, companyId: string, branchId: string): Promise<boolean> {
  const { getFiscalConfig } = await import("./fiscal/service");
  const cfg = await getFiscalConfig(store, companyId, branchId);
  return Boolean(cfg && cfg.nfceEnabled !== false);
}

export async function noNoteGuard(ctx: Ctx, branchId: string, input: NoNoteRequest) {
  if (!(await branchEmitsNfce(ctx.store, ctx.companyId, branchId))) return null;
  const reason = (input.reason ?? "").trim().slice(0, 300);
  if (reason.length < NO_NOTE_MIN_REASON) throw new BusinessError("Venda sem NFC-e: escreva o motivo.", "no_note_reason");
  let by: CtxUser = ctx.user;
  if (!canDo(ctx.user, "sale.no_note")) {
    if (!input.approval?.login?.trim()) throw new BusinessError("Venda sem NFC-e: chame um responsável para autorizar com login e senha.", "no_note_approval");
    const { verifySupervisor } = await import("./supervisor");
    by = await verifySupervisor(ctx, input.approval, "sale.no_note", "venda sem emitir NFC-e");
  }
  return {
    fields: { noNoteReason: reason, noNoteById: by.id, noNoteByName: String(by.name ?? "").slice(0, 200) },
    /** gravada na transação da venda: sem a linha no histórico, não há venda sem nota */
    auditRow: (saleId: string, number: number | string) =>
      auditRow(ctx, {
        module: "pdv", action: "sale.no_note", entityType: "sale", entityId: saleId, reason,
        summary: `Venda nº ${number} concluída sem emitir NFC-e por ${ctx.user.name}${by.id === ctx.user.id ? "" : ` — autorizado por ${by.name}`}`,
        after: { reason, operatorId: ctx.user.id, authorizedById: by.id, authorizedByName: by.name },
        related: [`sale:${saleId}`, `user:${by.id}`],
      }),
  };
}
