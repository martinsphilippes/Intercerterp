import { listAll } from "@/lib/db";
import { detId } from "@/lib/db/ids";
import type { Doc } from "@/lib/db/types";
import { assert } from "@/lib/core/errors";
import { requireAction, requireBranch, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { onlyDigits } from "@/lib/core/text";
import { nowIso } from "@/lib/dates";

/**
 * Remessas (04.08): conserto, demonstração, consignação, bonificação e outras saídas — atrás do recurso
 * `controleRemessas` (desligado por padrão). Aditivo:
 *  - "Nova remessa" só abre o assistente de NF-e de hoje com a natureza escolhida (o CFOP automático vem das
 *    naturezas de operação, quando ligadas); a emissão não muda.
 *  - Controle do retorno: NF-e de remessa AUTORIZADAS e a marcação "retornou" (data, chave da nota de retorno e
 *    observação), com os dias desde a saída. A marcação não emite nada e não mexe em estoque.
 */
export const SHIPMENT_PRESETS = [
  { key: "remessa_conserto", label: "Conserto ou reparo", returns: true },
  { key: "demonstracao", label: "Demonstração", returns: true },
  { key: "consignacao", label: "Consignação mercantil", returns: true },
  { key: "bonificacao", label: "Bonificação, doação ou brinde", returns: false },
  { key: "outras_saidas", label: "Outras saídas", returns: false },
] as const;

export const SHIPMENT_KEYS = SHIPMENT_PRESETS.map((p) => p.key) as string[];
const RETURNING = new Set(SHIPMENT_PRESETS.filter((p) => p.returns).map((p) => p.key) as string[]);
/** CFOP de remessa (estadual/interestadual) — reconhece também notas emitidas sem natureza cadastrada. */
const SHIPMENT_CFOPS: Record<string, string> = { "5915": "remessa_conserto", "6915": "remessa_conserto", "5912": "demonstracao", "6912": "demonstracao", "5917": "consignacao", "6917": "consignacao", "5910": "bonificacao", "6910": "bonificacao", "5949": "outras_saidas", "6949": "outras_saidas" };

export function shipmentKindOf(doc: Doc): string | null {
  if (doc.operationKey && SHIPMENT_KEYS.includes(doc.operationKey)) return doc.operationKey;
  const cfop = String(((doc.items ?? [])[0] as any)?.cfop ?? "");
  return SHIPMENT_CFOPS[cfop] ?? null;
}

export interface ShipmentRow {
  doc: Doc;
  kind: string;
  expectsReturn: boolean;
  days: number;
  ret: Doc | null;
}

export async function listShipments(ctx: Ctx, now = new Date()): Promise<ShipmentRow[]> {
  const branchId = requireBranch(ctx);
  const docs = await listAll(ctx.store, "fiscal_documents", { filters: [["eq", "companyId", ctx.companyId], ["eq", "branchId", branchId], ["eq", "model", "nfe"], ["eq", "status", "authorized"]] });
  const rets = await listAll(ctx.store, "shipment_returns", { filters: [["eq", "companyId", ctx.companyId], ["eq", "branchId", branchId]] });
  const byDoc = new Map(rets.filter((r) => !r.revokedAt).map((r) => [r.documentId, r]));
  const out: ShipmentRow[] = [];
  for (const d of docs) {
    if (d.operationType === "entrada") continue;
    const kind = shipmentKindOf(d);
    if (!kind) continue;
    const at = new Date(d.authorizedAt ?? d.issuedAt ?? d.createdAt).getTime();
    out.push({ doc: d, kind, expectsReturn: RETURNING.has(kind), days: Math.max(0, Math.floor((now.getTime() - at) / 86400000)), ret: byDoc.get(d.id) ?? null });
  }
  return out.sort((a, b) => Number(Boolean(a.ret)) - Number(Boolean(b.ret)) || b.days - a.days);
}

/** Marca o retorno de uma remessa (uma vez por NF-e; refazer exige desfazer antes). */
export async function registerShipmentReturn(ctx: Ctx, documentId: string, input: { returnedAt: string; returnKey?: string | null; note?: string | null }) {
  requireAction(ctx, "fiscal.shipments");
  const branchId = requireBranch(ctx);
  const d = await ctx.store.get("fiscal_documents", documentId);
  assert(d && d.companyId === ctx.companyId && d.branchId === branchId && d.model === "nfe" && d.status === "authorized" && shipmentKindOf(d), "Remessa não encontrada nesta filial.");
  assert(/^\d{4}-\d{2}-\d{2}$/.test(input.returnedAt), "Informe a data do retorno.");
  const key = onlyDigits(input.returnKey ?? "");
  assert(!key || key.length === 44, "A chave da nota de retorno deve ter 44 dígitos.");
  const id = detId("shipret", ctx.companyId, documentId);
  const prev = await ctx.store.get("shipment_returns", id);
  assert(!prev || prev.revokedAt, "O retorno desta remessa já foi registrado.");
  const data = { returnedAt: `${input.returnedAt}T12:00:00.000Z`, returnKey: key || null, note: (input.note ?? "").trim().slice(0, 300) || null, userId: ctx.user.id, at: nowIso(), revokedAt: null, revokedBy: null, revokeReason: null };
  // desfeito antes: o mesmo registro é reaproveitado (nada é apagado; o histórico fica na auditoria)
  const row = prev ? await ctx.store.update("shipment_returns", id, data) : await ctx.store.create("shipment_returns", { companyId: ctx.companyId, branchId, documentId, ...data }, id);
  await audit(ctx, { module: "fiscal", action: "shipment.return", entityType: "fiscal_document", entityId: documentId, summary: `Retorno da remessa NF-e nº ${d!.number ?? "—"} registrado em ${input.returnedAt}`, after: { returnedAt: input.returnedAt, returnKey: key || null }, branchId });
  return row;
}

/** Desfaz a marcação de retorno (erro de digitação): marca como desfeita, sem apagar — auditado com o que havia. */
export async function revokeShipmentReturn(ctx: Ctx, documentId: string, reason: string) {
  requireAction(ctx, "fiscal.shipments");
  const branchId = requireBranch(ctx);
  assert((reason ?? "").trim().length >= 5, "Informe o motivo (mínimo 5 caracteres).");
  const id = detId("shipret", ctx.companyId, documentId);
  const r = await ctx.store.get("shipment_returns", id);
  assert(r && r.companyId === ctx.companyId && r.branchId === branchId && !r.revokedAt, "Retorno não encontrado.");
  await ctx.store.update("shipment_returns", id, { revokedAt: nowIso(), revokedBy: ctx.user.id, revokeReason: reason.trim().slice(0, 300) });
  await audit(ctx, { module: "fiscal", action: "shipment.return_revoke", entityType: "fiscal_document", entityId: documentId, summary: "Marcação de retorno da remessa desfeita", before: { returnedAt: r!.returnedAt, returnKey: r!.returnKey ?? null }, reason: reason.trim(), branchId });
}
