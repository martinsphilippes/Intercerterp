import { listAll } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import { nowIso } from "@/lib/dates";
import { BusinessError } from "@/lib/core/errors";
import { requireAction, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { PIX_RECONCILE_FEATURE, pixOn, recheckReference } from "./pix-integrated";

/**
 * 18.12 Conciliação Pix (dentro do 36.04): no período, cada Pix com a situação no provedor e onde foi usado.
 *  - "ok": confirmado pelo provedor e usado (venda ou baixa da parcela);
 *  - "confirmado sem uso": o provedor confirmou, mas nenhuma venda/baixa usou (dinheiro na conta sem lançamento);
 *  - "pendente": ainda não confirmado — "Consultar pendentes" pergunta ao provedor (baixa uma vez, nunca em dobro);
 *  - "manual": venda paga com Pix sem confirmação do provedor (comprovante informado pelo caixa).
 * Só leitura, exceto a consulta. Recurso `conciliacaoPix` desligado por padrão; permissão `pix.reconcile`.
 */

export type ReconcileState = "ok" | "confirmed_unused" | "pending" | "manual" | "closed" | "mismatch";
export const RECONCILE_LABEL: Record<ReconcileState, string> = { ok: "Conferido", confirmed_unused: "Confirmado sem uso", pending: "Pendente no provedor", manual: "Manual (sem confirmação do provedor)", closed: "Encerrado sem pagamento", mismatch: "Divergência de valor" };

export interface ReconcileRow {
  kind: "pdv" | "title" | "manual";
  id: string;
  reference: string | null;
  amount: number;
  at: string;
  state: ReconcileState;
  providerId: string | null;
  link: string | null;
  note: string | null;
}

async function assertOn(ctx: Ctx) {
  requireAction(ctx, "pix.reconcile");
  if (!(await pixOn(ctx.store, ctx.companyId, ctx.branchId, PIX_RECONCILE_FEATURE))) throw new BusinessError("Conciliação Pix desligada em Administração › Parâmetros › Recursos.", "feature_off");
}

const inRange = (d: Doc, from: string, to: string) => String(d.createdAt).slice(0, 10) >= from && String(d.createdAt).slice(0, 10) <= to;

export async function pixReconciliation(ctx: Ctx, range: { from: string; to: string }) {
  await assertOn(ctx);
  const branchOk = (d: Doc) => !ctx.branchId || !d.branchId || d.branchId === ctx.branchId;
  const rows: ReconcileRow[] = [];
  const intents = (await listAll(ctx.store, "payment_intents", { filters: [["eq", "companyId", ctx.companyId], ["eq", "kind", "pix"]] })).filter((d) => inRange(d, range.from, range.to) && branchOk(d));
  for (const i of intents) {
    const state: ReconcileState = i.status === "confirmed" ? (i.saleId ? "ok" : "confirmed_unused") : ["pending", "unknown"].includes(i.status) ? "pending" : "closed";
    rows.push({ kind: "pdv", id: i.id, reference: i.reference, amount: i.amount, at: i.createdAt, state, providerId: i.providerId ?? null, link: i.saleId ? `/vendas/${i.saleId}?tab=pagamentos` : null, note: i.isSimulated ? "Simulação (sem valor financeiro)" : null });
  }
  const charges = (await listAll(ctx.store, "pix_charges", { filters: [["eq", "companyId", ctx.companyId]] })).filter((d) => inRange(d, range.from, range.to) && branchOk(d));
  for (const c of charges) {
    const state: ReconcileState = c.settlementId ? "ok" : c.status === "confirmed" ? "mismatch" : ["pending", "unknown"].includes(c.status) ? "pending" : "closed";
    rows.push({ kind: "title", id: c.id, reference: c.reference, amount: c.amount, at: c.createdAt, state, providerId: c.providerId ?? null, link: `/financeiro/receber/${c.titleId}`, note: c.errorMessage ?? (c.isSimulated ? "Simulação (sem valor financeiro)" : null) });
  }
  const pays = (await listAll(ctx.store, "sale_payments", { filters: [["eq", "companyId", ctx.companyId], ["eq", "methodKind", "pix"]] })).filter((p) => !p.intentId && inRange(p, range.from, range.to) && branchOk(p) && !["cancelled", "refunded"].includes(p.status));
  for (const p of pays) rows.push({ kind: "manual", id: p.id, reference: p.providerRef ?? null, amount: p.amount, at: p.createdAt, state: "manual", providerId: null, link: `/vendas/${p.saleId}?tab=pagamentos`, note: "Comprovante informado no caixa" });
  rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const sum = (s: ReconcileState) => rows.filter((r) => r.state === s).reduce((a, r) => a + r.amount, 0);
  const totals = Object.fromEntries((Object.keys(RECONCILE_LABEL) as ReconcileState[]).map((s) => [s, { count: rows.filter((r) => r.state === s).length, amount: sum(s) }])) as Record<ReconcileState, { count: number; amount: number }>;
  return { rows, totals };
}

/** Consulta no provedor as cobranças pendentes do período (PDV e títulos) e aplica o resultado — sem baixar duas vezes. */
export async function recheckPending(ctx: Ctx, range: { from: string; to: string }) {
  const { rows } = await pixReconciliation(ctx, range);
  const pending = rows.filter((r) => r.state === "pending" && r.reference && r.kind !== "manual").slice(0, 50);
  const outcomes: Record<string, number> = {};
  for (const r of pending) {
    const o = await recheckReference(ctx, r.reference!);
    outcomes[o] = (outcomes[o] ?? 0) + 1;
  }
  await audit(ctx, { module: "finance", action: "pix.reconcile_check", entityType: "pix_reconcile", entityId: `${range.from}_${range.to}`, summary: `Conciliação Pix: ${pending.length} cobrança(s) pendente(s) consultada(s) no provedor`, after: { outcomes, at: nowIso() } });
  return { checked: pending.length, outcomes };
}
