/** Venda sem nota: regras puras, usadas na tela, no servidor e no relatório (regras-assumidas §93). */
export const NO_NOTE_MIN_REASON = 5;

export type NoNoteKind = "unchecked" | "no_document" | "pending";

export const NO_NOTE_KIND_LABEL: Record<NoNoteKind, string> = {
  unchecked: "Desmarcada no caixa",
  no_document: "Sem emissão de nota",
  pending: "Nota não autorizada",
};

/** Por que a venda concluída está sem nota; null = tem nota autorizada (ou a venda foi cancelada). */
export function noNoteKind(sale: { status: string; fiscalStatus: string; noNoteReason?: string | null; otherNote?: boolean }): NoNoteKind | null {
  if (sale.status !== "completed" || sale.fiscalStatus === "authorized" || sale.otherNote) return null;
  // nota emitida depois e recusada: já não é "desmarcada", é nota que falta resolver
  if (sale.fiscalStatus !== "not_required") return "pending";
  return sale.noNoteReason ? "unchecked" : "no_document";
}

export interface NoNoteGroup {
  key: string;
  branchName: string;
  operatorName: string;
  sales: number;
  salesTotal: number;
  unchecked: number;
  uncheckedTotal: number;
  noDocument: number;
  noDocumentTotal: number;
  pending: number;
  pendingTotal: number;
}

interface Row { branchId: string; branchName: string; operatorId: string; operatorName: string; status: string; fiscalStatus: string; total: number | null; noNoteReason?: string | null; otherNote?: boolean }

/** Totais por loja e operador, só de quem tem venda sem nota; maior valor desmarcado primeiro. */
export function groupNoNote(rows: Row[]): NoNoteGroup[] {
  const map = new Map<string, NoNoteGroup>();
  for (const r of rows) {
    if (r.status !== "completed") continue;
    const key = `${r.branchId}|${r.operatorId}`;
    let g = map.get(key);
    if (!g) map.set(key, (g = { key, branchName: r.branchName, operatorName: r.operatorName, sales: 0, salesTotal: 0, unchecked: 0, uncheckedTotal: 0, noDocument: 0, noDocumentTotal: 0, pending: 0, pendingTotal: 0 }));
    const total = r.total ?? 0;
    g.sales += 1;
    g.salesTotal += total;
    const kind = noNoteKind(r);
    if (kind === "unchecked") { g.unchecked += 1; g.uncheckedTotal += total; }
    else if (kind === "no_document") { g.noDocument += 1; g.noDocumentTotal += total; }
    else if (kind === "pending") { g.pending += 1; g.pendingTotal += total; }
  }
  return [...map.values()]
    .filter((g) => g.unchecked + g.noDocument + g.pending > 0)
    .sort((a, b) => b.uncheckedTotal - a.uncheckedTotal || b.unchecked - a.unchecked || a.branchName.localeCompare(b.branchName, "pt-BR") || a.operatorName.localeCompare(b.operatorName, "pt-BR"));
}
