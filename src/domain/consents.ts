import { listAll, newId } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { assert } from "@/lib/core/errors";
import { requireAction, requirePerm, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";

/**
 * Gestão de consentimentos (24.22, LGPD): cada registro diz se o cliente aceitou ou recusou receber mensagens de uma
 * finalidade por um canal, com a origem e quem registrou. Vale o registro mais recente de cada finalidade × canal;
 * nada é apagado (histórico). Só aparece com `feature.consentimentos` ligado.
 * - "promocoes": mantém em dia os campos antigos `acceptsPromotions`/`promoChannels` (o resto do sistema continua lendo
 *   esses campos).
 * - "cobranca": lido pela régua de cobrança (38.01) antes de mandar qualquer e-mail.
 */

export const CONSENT_PURPOSES = [
  { value: "cobranca", label: "Lembretes de cobrança" },
  { value: "promocoes", label: "Promoções e novidades" },
] as const;
export const CONSENT_CHANNELS = [
  { value: "email", label: "E-mail" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "sms", label: "SMS" },
] as const;
export const CONSENT_SOURCES = [
  { value: "atendimento", label: "Atendimento (loja/telefone)" },
  { value: "formulario", label: "Formulário assinado" },
  { value: "loja_virtual", label: "Loja virtual" },
  { value: "email", label: "Pedido por e-mail" },
  { value: "outro", label: "Outro" },
] as const;

export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number]["value"];
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number]["value"];

export interface ConsentInput {
  purpose: string;
  channel: string;
  granted: boolean;
  source: string;
  note?: string | null;
}

export interface ConsentState {
  purpose: ConsentPurpose;
  channel: ConsentChannel;
  granted: boolean | null;
  at: string | null;
  source: string | null;
}

/** Histórico de consentimentos do cliente (mais recente primeiro). */
export async function consentHistory(store: Store, companyId: string, customerId: string): Promise<Doc[]> {
  const rows = await listAll(store, "customer_consents", { filters: [["eq", "companyId", companyId], ["eq", "customerId", customerId]] });
  return rows.sort((a, b) => String(b.at).localeCompare(String(a.at)) || String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
}

/** Situação atual por finalidade × canal (null = nunca registrado). */
export function consentState(history: Doc[]): ConsentState[] {
  const out: ConsentState[] = [];
  for (const p of CONSENT_PURPOSES)
    for (const ch of CONSENT_CHANNELS) {
      const last = history.find((h) => h.purpose === p.value && h.channel === ch.value);
      out.push({ purpose: p.value, channel: ch.value, granted: last ? last.granted === true : null, at: last?.at ?? null, source: last?.source ?? null });
    }
  return out;
}

/**
 * O cliente pode receber a mensagem? `explicit`: só com aceite registrado; `unless_refused`: todos, menos quem recusou
 * (registro mais recente = recusa).
 */
export function consentAllows(history: Doc[], purpose: ConsentPurpose, channel: ConsentChannel, mode: "explicit" | "unless_refused" = "explicit"): boolean {
  const last = history.find((h) => h.purpose === purpose && h.channel === channel);
  if (last) return last.granted === true;
  return mode === "unless_refused";
}

export async function recordConsent(ctx: Ctx, customerId: string, input: ConsentInput) {
  requirePerm(ctx, "customers", "edit");
  requireAction(ctx, "customers.consent");
  const c = await ctx.store.getOrThrow("customers", customerId);
  assert(c.companyId === ctx.companyId, "Cliente de outra empresa.");
  assert(CONSENT_PURPOSES.some((p) => p.value === input.purpose), "Finalidade inválida.");
  assert(CONSENT_CHANNELS.some((p) => p.value === input.channel), "Canal inválido.");
  assert(CONSENT_SOURCES.some((p) => p.value === input.source), "Informe a origem do consentimento.");
  const prev = (await consentHistory(ctx.store, ctx.companyId, customerId)).find((h) => h.purpose === input.purpose && h.channel === input.channel);
  const at = new Date().toISOString();
  const data = { purpose: input.purpose, channel: input.channel, granted: Boolean(input.granted), source: input.source, note: input.note ? String(input.note).trim().slice(0, 300) || null : null };
  const doc = await ctx.store.create("customer_consents", { companyId: ctx.companyId, customerId, ...data, at, userId: ctx.user.id }, newId());
  // finalidade "promocoes": campos antigos do cadastro acompanham o registro
  if (input.purpose === "promocoes") {
    const channels = new Set<string>(c.promoChannels ?? []);
    if (data.granted) channels.add(input.channel);
    else channels.delete(input.channel);
    await ctx.store.update("customers", customerId, { promoChannels: [...channels], acceptsPromotions: channels.size > 0 });
  }
  const label = `${CONSENT_PURPOSES.find((p) => p.value === input.purpose)!.label} por ${CONSENT_CHANNELS.find((p) => p.value === input.channel)!.label}`;
  await audit(ctx, {
    module: "customers", action: data.granted ? "consent.grant" : "consent.revoke", entityType: "customer", entityId: customerId,
    summary: `${data.granted ? "Aceite" : "Recusa"} registrado: ${label}`, before: prev ? { granted: prev.granted === true, source: prev.source, at: prev.at } : undefined, after: data,
  });
  return doc;
}
