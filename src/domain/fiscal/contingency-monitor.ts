import { listAll } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import { requireAction, requireBranch, type Ctx } from "@/lib/core/ctx";

/**
 * Monitor de contingência da NFC-e (04.13, dentro de 04.02) — somente leitura, atrás do recurso
 * `monitorContingencia` (desligado por padrão). Mostra as NFC-e da filial que ainda não chegaram à SEFAZ por causa
 * da contingência (fila retida do sistema ou contingência offline do provedor), a mais antiga e as que passaram do
 * limite de horas configurado. Não transmite, não libera e não altera nenhum documento.
 * Não existe contingência de NF-e (EPEC/SVC) no sistema: o monitor cobre só a NFC-e.
 */
export const CONTINGENCY_ALERT_HOURS = 20;

export interface ContingencyRow {
  doc: Doc;
  hours: number;
  where: "fila" | "provedor";
}

export async function contingencySnapshot(ctx: Ctx, now = new Date(), alertHours = CONTINGENCY_ALERT_HOURS) {
  requireAction(ctx, "fiscal.contingency_monitor");
  const branchId = requireBranch(ctx);
  const docs = await listAll(ctx.store, "fiscal_documents", { filters: [["eq", "companyId", ctx.companyId], ["eq", "branchId", branchId], ["eq", "model", "nfce"], ["eq", "contingency", true]] });
  const rows: ContingencyRow[] = docs
    .filter((d) => ["queued", "processing", "pending", "error"].includes(d.status))
    .map((d) => ({ doc: d, hours: Math.max(0, Math.floor((now.getTime() - new Date(d.issuedAt ?? d.createdAt).getTime()) / 3600000)), where: d.status === "queued" ? ("fila" as const) : ("provedor" as const) }))
    .sort((a, b) => b.hours - a.hours);
  return { rows, total: rows.length, overdue: rows.filter((r) => r.hours >= alertHours).length, oldestHours: rows[0]?.hours ?? 0, alertHours };
}
