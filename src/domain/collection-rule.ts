import { listAll } from "@/lib/db";
import { detId } from "@/lib/db/ids";
import type { Doc, Store } from "@/lib/db/types";
import { assert } from "@/lib/core/errors";
import { requireAction, requirePerm, type Ctx } from "@/lib/core/ctx";
import { audit, diff } from "@/lib/core/audit";
import { isFeatureOn } from "@/lib/core/settings";
import { notify } from "@/lib/core/notify";
import { sendEmail } from "@/lib/core/email";
import { addDays, formatDate, today } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { billingEmail } from "./contacts";
import { consentAllows, consentHistory } from "./consents";

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[ch]!);

/**
 * Régua de cobrança automática (38.01), dentro do contas a receber (18.02).
 * - Canais sem custo por mensagem: e-mail ao cliente e aviso na tela (para a equipe do financeiro).
 * - E-mail só para cliente com consentimento de cobrança por e-mail (24.22): modo "explicit" (padrão) exige aceite
 *   registrado; "unless_refused" manda para todos, menos quem recusou.
 * - WhatsApp: só para quem tem a cobrança pelo WhatsApp (18.41). O envio AUTOMÁTICO depende de provedor e fica EXT até o
 *   teste final: a régua só separa a lista "para enviar pelo WhatsApp" (o envio continua manual, pelo botão de hoje).
 * - Nenhuma mensagem sai sem a empresa ligar: recurso `feature.reguaCobranca` desligado ou régua inativa = nada acontece.
 * - Cada passo × parcela × canal acontece no máximo uma vez (registro `collection_events` com id determinístico).
 *   Se a rotina diária falhar num dia, o passo ainda sai nos 3 dias seguintes.
 */

export const COLLECTION_CHANNELS = [
  { value: "email", label: "E-mail ao cliente" },
  { value: "screen", label: "Aviso na tela (equipe)" },
  { value: "whatsapp", label: "WhatsApp (lista para envio manual)" },
] as const;
export type CollectionChannel = (typeof COLLECTION_CHANNELS)[number]["value"];
export const CATCH_UP_DAYS = 3;

export interface CollectionStep {
  days: number;
  channels: CollectionChannel[];
}

export interface CollectionRuleInput {
  active: boolean;
  steps: CollectionStep[];
  consentMode: "explicit" | "unless_refused";
  emailSubject?: string | null;
  emailMessage?: string | null;
}

export const DEFAULT_STEPS: CollectionStep[] = [
  { days: -3, channels: ["email"] },
  { days: 1, channels: ["email", "screen"] },
  { days: 7, channels: ["email", "screen"] },
];
const DEFAULT_SUBJECT = "Lembrete de pagamento — parcela {parcela}";
const DEFAULT_MESSAGE = "Olá, {cliente}. A parcela {parcela} de {valor} {situacao} em {vencimento}. Se já pagou, desconsidere esta mensagem.";

export async function getCollectionRule(store: Store, companyId: string): Promise<Doc | null> {
  return store.get("collection_rules", detId("collection_rule", companyId));
}

export function normalizeRule(input: CollectionRuleInput, whatsappAvailable: boolean) {
  const steps: CollectionStep[] = [];
  const seen = new Set<number>();
  for (const s of input.steps ?? []) {
    const days = Math.round(Number(s.days));
    assert(Number.isFinite(days) && days >= -30 && days <= 120, "Cada passo deve ficar entre 30 dias antes e 120 dias depois do vencimento.");
    assert(!seen.has(days), `Passo repetido: ${days} dia(s).`);
    const channels = [...new Set((s.channels ?? []).filter((c) => COLLECTION_CHANNELS.some((x) => x.value === c)))] as CollectionChannel[];
    assert(channels.length > 0, `Escolha ao menos um canal no passo de ${days} dia(s).`);
    assert(whatsappAvailable || !channels.includes("whatsapp"), "O WhatsApp só entra na régua para quem tem a cobrança pelo WhatsApp ligada.");
    seen.add(days);
    steps.push({ days, channels });
  }
  assert(steps.length <= 8, "No máximo 8 passos.");
  assert(!input.active || steps.length > 0, "Inclua ao menos um passo para ligar a régua.");
  assert(input.consentMode === "explicit" || input.consentMode === "unless_refused", "Modo de consentimento inválido.");
  steps.sort((a, b) => a.days - b.days);
  return {
    active: Boolean(input.active), steps, consentMode: input.consentMode,
    emailSubject: String(input.emailSubject ?? "").trim().slice(0, 150) || DEFAULT_SUBJECT,
    emailMessage: String(input.emailMessage ?? "").trim().slice(0, 1000) || DEFAULT_MESSAGE,
  };
}

export async function saveCollectionRule(ctx: Ctx, input: CollectionRuleInput, whatsappAvailable: boolean) {
  requirePerm(ctx, "finance", "edit");
  requireAction(ctx, "finance.collection_rule");
  const data = normalizeRule(input, whatsappAvailable);
  const id = detId("collection_rule", ctx.companyId);
  const before = await ctx.store.get("collection_rules", id);
  if (before) {
    const d = diff(before, data);
    if (!Object.keys(d.after).length) return before;
    const doc = await ctx.store.update("collection_rules", id, { ...data, updatedBy: ctx.user.id });
    await audit(ctx, { module: "finance", action: before.active && !data.active ? "collection_rule.deactivate" : !before.active && data.active ? "collection_rule.activate" : "collection_rule.update", entityType: "collection_rule", entityId: id, summary: `Régua de cobrança ${data.active ? "ligada" : "desligada"} (${data.steps.length} passo(s))`, before: d.before, after: d.after });
    return doc;
  }
  const doc = await ctx.store.create("collection_rules", { companyId: ctx.companyId, ...data, updatedBy: ctx.user.id }, id);
  await audit(ctx, { module: "finance", action: data.active ? "collection_rule.activate" : "collection_rule.create", entityType: "collection_rule", entityId: id, summary: `Régua de cobrança criada (${data.active ? "ligada" : "desligada"}, ${data.steps.length} passo(s))`, after: data });
  return doc;
}

export function fillTemplate(tpl: string, v: Record<string, string>) {
  return tpl.replace(/\{(cliente|parcela|valor|vencimento|situacao|empresa)\}/g, (_, k) => v[k] ?? "");
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);

/** Passos que vencem hoje para a parcela (inclui até CATCH_UP_DAYS de atraso da rotina). */
export function dueSteps(steps: CollectionStep[], dueDate: string, ref: string): CollectionStep[] {
  const elapsed = daysBetween(dueDate, ref);
  return steps.filter((s) => elapsed >= s.days && elapsed - s.days <= CATCH_UP_DAYS);
}

export interface CollectionRunResult {
  skipped?: "feature_off" | "inactive";
  email: number;
  screen: number;
  whatsapp: number;
  noConsent: number;
  noEmail: number;
  failed: number;
}

export async function runCollectionRule(store: Store, companyId: string, ref = today()): Promise<CollectionRunResult> {
  const out: CollectionRunResult = { email: 0, screen: 0, whatsapp: 0, noConsent: 0, noEmail: 0, failed: 0 };
  if (!(await isFeatureOn(store, companyId, null, "reguaCobranca", false))) return { ...out, skipped: "feature_off" };
  const rule = await getCollectionRule(store, companyId);
  if (!rule?.active || !(rule.steps ?? []).length) return { ...out, skipped: "inactive" };
  const waOn = await isFeatureOn(store, companyId, null, "cobrancaWhatsapp", true);
  const minDays = Math.min(...rule.steps.map((s: CollectionStep) => s.days));
  const maxDays = Math.max(...rule.steps.map((s: CollectionStep) => s.days));
  const insts = await listAll(store, "installments", {
    filters: [["eq", "companyId", companyId], ["eq", "kind", "receivable"], ["eq", "status", ["open", "partial"]], ["gte", "dueDate", addDays(ref, -(maxDays + CATCH_UP_DAYS))], ["lte", "dueDate", addDays(ref, -minDays)]],
  });
  const company = await store.get("companies", companyId);
  const customers = new Map<string, Doc | null>();
  const consents = new Map<string, Doc[]>();
  for (const i of insts) {
    const steps = dueSteps(rule.steps, i.dueDate, ref);
    if (!steps.length) continue;
    const title = await store.get("titles", i.titleId);
    if (!title || title.status === "cancelled" || title.partyType !== "customer" || !title.partyId) continue;
    if (!customers.has(title.partyId)) customers.set(title.partyId, await store.get("customers", title.partyId));
    const customer = customers.get(title.partyId) ?? null;
    for (const step of steps) {
      for (const channel of step.channels) {
        if (channel === "whatsapp" && !waOn) continue;
        const id = detId("collection_event", companyId, i.id, step.days, channel);
        if (await store.get("collection_events", id)) continue;
        const base = { companyId, installmentId: i.id, titleId: i.titleId, customerId: title.partyId, step: step.days, channel, at: new Date().toISOString(), refDate: ref };
        const overdue = i.dueDate < ref;
        const vars = {
          cliente: String(customer?.tradeName || customer?.name || i.partyName || "cliente"), parcela: `${title.number}/${i.number}`, valor: formatMoney(i.balance ?? 0),
          vencimento: formatDate(i.dueDate), situacao: overdue ? "venceu" : "vence", empresa: String(company?.tradeName || company?.name || ""),
        };
        if (channel === "screen") {
          await notify(store, {
            companyId, branchId: i.branchId ?? null, type: overdue ? "receivable_overdue" : "deadline", priority: overdue ? "high" : "normal",
            title: `Régua de cobrança: ${vars.cliente}`, body: `Parcela ${vars.parcela} de ${vars.valor} ${vars.situacao} em ${vars.vencimento} (passo de ${step.days} dia(s)).`,
            link: `/financeiro/receber/${i.titleId}`, originType: "installment", originId: i.id, occurrenceKey: `collection:${i.id}:${step.days}`, audience: { module: "finance" },
          });
          await store.create("collection_events", { ...base, status: "sent" }, id);
          out.screen += 1;
        } else if (channel === "whatsapp") {
          // envio automático depende do provedor (EXT): fica na lista para envio manual
          await store.create("collection_events", { ...base, status: "pending_manual" }, id);
          out.whatsapp += 1;
        } else {
          if (!customers.get(title.partyId)) continue;
          if (!consents.has(title.partyId)) consents.set(title.partyId, await consentHistory(store, companyId, title.partyId));
          if (!consentAllows(consents.get(title.partyId)!, "cobranca", "email", rule.consentMode)) {
            await store.create("collection_events", { ...base, status: "no_consent" }, id);
            out.noConsent += 1;
            continue;
          }
          const to = billingEmail(customer);
          if (!to) {
            await store.create("collection_events", { ...base, status: "no_email" }, id);
            out.noEmail += 1;
            continue;
          }
          const html = `<p>${escapeHtml(fillTemplate(rule.emailMessage, vars))}</p><p style="color:#64748b;font-size:12px">${escapeHtml(vars.empresa)}</p>`;
          const r = await sendEmail(companyId, { to, subject: fillTemplate(rule.emailSubject, vars), html });
          await store.create("collection_events", { ...base, status: r.delivered ? "sent" : "failed", message: r.delivered ? null : String(r.message ?? r.channel).slice(0, 200) }, id);
          if (r.delivered) out.email += 1;
          else out.failed += 1;
        }
      }
    }
  }
  return out;
}

/** Histórico recente da régua (para a tela). */
export async function collectionEvents(ctx: Ctx, opts: { status?: string | null; limit?: number } = {}): Promise<Doc[]> {
  requirePerm(ctx, "finance", "view");
  const filters: Array<[string, string, unknown]> = [["eq", "companyId", ctx.companyId]];
  if (opts.status) filters.push(["eq", "status", opts.status]);
  const rows = await listAll(ctx.store, "collection_events", { filters: filters as any });
  return rows.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, opts.limit ?? 200);
}
