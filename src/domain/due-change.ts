import { listAll } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import { assert } from "@/lib/core/errors";
import { requireAction, requirePerm, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { sendEmail } from "@/lib/core/email";
import { addDays, formatDate } from "@/lib/dates";

import { formatMoney } from "@/lib/money";
import { updateInstallment } from "./finance";
import { billingEmail } from "./contacts";
import { consentAllows, consentHistory } from "./consents";
import { getCollectionRule } from "./collection-rule";

const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

/**
 * Alteração de vencimento (19.15): além da alteração de uma parcela (que já existia), prorroga de uma vez todas as
 * parcelas em aberto do título — por N dias ou a partir de uma nova data da primeira, mantendo o intervalo entre elas —
 * com motivo obrigatório, histórico na tela e aviso opcional ao cliente por e-mail (só com consentimento de cobrança
 * por e-mail, 24.22). Cada parcela alterada passa pela mesma regra e auditoria de antes (`installment.update`).
 * A instrução ao banco (boleto registrado) é outro item (19.16) e não muda aqui.
 * Só com `feature.alteracaoVencimento` ligado.
 */

export interface PostponeInput {
  mode: "days" | "date";
  days?: number | null;
  firstDate?: string | null;
  reason: string;
  notifyCustomer?: boolean;
}

export function postponePlan(insts: Doc[], input: PostponeInput): Array<{ id: string; number: number; from: string; to: string }> {
  const open = insts.filter((i) => ["open", "partial"].includes(i.status)).sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)) || a.number - b.number);
  assert(open.length > 0, "Nenhuma parcela em aberto para prorrogar.");
  let shift: number;
  if (input.mode === "days") {
    shift = Math.round(Number(input.days));
    assert(Number.isFinite(shift) && shift >= 1 && shift <= 365, "Prorrogação entre 1 e 365 dias.");
  } else {
    assert(input.firstDate && isDate(input.firstDate), "Informe a nova data da primeira parcela em aberto.");
    shift = Math.round((Date.parse(input.firstDate!) - Date.parse(open[0].dueDate)) / 86400000);
    assert(shift !== 0, "A nova data é igual ao vencimento atual.");
    assert(Math.abs(shift) <= 365, "A nova data deve ficar a no máximo 365 dias do vencimento atual.");
  }
  return open.map((i) => ({ id: i.id, number: i.number, from: i.dueDate, to: addDays(i.dueDate, shift) }));
}

export async function postponeTitle(ctx: Ctx, titleId: string, input: PostponeInput) {
  requirePerm(ctx, "finance", "edit");
  requireAction(ctx, "finance.due_change");
  const reason = String(input.reason ?? "").trim();
  assert(reason.length >= 3, "Informe o motivo da alteração do vencimento.");
  const title = await ctx.store.getOrThrow("titles", titleId);
  assert(title.companyId === ctx.companyId, "Título de outra empresa.");
  assert(title.kind === "receivable", "A prorrogação em lote vale para contas a receber.");
  assert(title.status !== "cancelled", "Título cancelado não pode ser alterado.");
  const insts = await listAll(ctx.store, "installments", { filters: [["eq", "titleId", titleId]] });
  const plan = postponePlan(insts, input);
  for (const p of plan) await updateInstallment(ctx, p.id, { dueDate: p.to }, reason);
  let notice: "sent" | "no_consent" | "no_email" | "failed" | null = null;
  if (input.notifyCustomer && title.partyType === "customer" && title.partyId) {
    const customer = await ctx.store.get("customers", title.partyId);
    const rule = await getCollectionRule(ctx.store, ctx.companyId);
    const history = await consentHistory(ctx.store, ctx.companyId, title.partyId);
    const to = billingEmail(customer);
    if (!consentAllows(history, "cobranca", "email", rule?.consentMode ?? "explicit")) notice = "no_consent";
    else if (!to) notice = "no_email";
    else {
      const company = await ctx.store.get("companies", ctx.companyId);
      const lines = plan.map((p) => `<li>Parcela ${title.number}/${p.number}: de ${formatDate(p.from)} para <b>${formatDate(p.to)}</b> — ${formatMoney(insts.find((i) => i.id === p.id)?.balance ?? 0)}</li>`).join("");
      const r = await sendEmail(ctx.companyId, { to, subject: `Novo vencimento — ${company?.tradeName || company?.name || ""}`.trim(), html: `<p>Os vencimentos foram alterados:</p><ul>${lines}</ul>` });
      notice = r.delivered ? "sent" : "failed";
    }
  }
  await audit(ctx, {
    module: "finance", action: "title.postpone", entityType: "title", entityId: titleId,
    summary: `Título nº ${title.number}: ${plan.length} parcela(s) com vencimento alterado${notice ? ` — aviso ao cliente: ${notice === "sent" ? "enviado" : notice === "no_consent" ? "sem consentimento" : notice === "no_email" ? "sem e-mail" : "falhou"}` : ""}`,
    before: { dueDates: plan.map((p) => p.from) }, after: { dueDates: plan.map((p) => p.to), notice }, reason,
  });
  return { changed: plan.length, notice, plan };
}

/** Histórico de vencimentos do título (auditoria das alterações). */
export async function dueChangeHistory(ctx: Ctx, titleId: string): Promise<Doc[]> {
  requirePerm(ctx, "finance", "view");
  const rows = await listAll(ctx.store, "audit_logs", { filters: [["eq", "companyId", ctx.companyId], ["eq", "entityId", titleId], ["eq", "action", ["installment.update", "title.postpone"]]] });
  return rows.filter((r) => r.action === "title.postpone" || r.before?.dueDate !== undefined && r.after?.dueDate).sort((a, b) => String(b.occurredAt ?? b.createdAt).localeCompare(String(a.occurredAt ?? a.createdAt)));
}
