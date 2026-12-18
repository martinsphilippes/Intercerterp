import { detId, isConflict, listAll } from "@/lib/db";
import { nowIso } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { BusinessError, assert } from "@/lib/core/errors";
import { requireAction, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { logIntegration } from "../integrations";
import { PIX_CHARGE_FEATURE, applyProviderCharge, pixOn, storePixProvider } from "./pix-integrated";

/**
 * 18.06 Cobrança Pix (dentro do 36.04): cobrança Pix dinâmica (19.10) de uma parcela a receber, criada no provedor com
 * a credencial da loja (o dinheiro cai na conta da loja). A parcela só é baixada quando o provedor confirma (aviso
 * conferido ou consulta), uma única vez. Recurso `cobrancaPix` desligado por padrão; permissão `pix.charge`.
 */

const VALID_MINUTES = 7 * 24 * 60;

async function assertOn(ctx: Ctx) {
  if (!(await pixOn(ctx.store, ctx.companyId, ctx.branchId, PIX_CHARGE_FEATURE))) throw new BusinessError("Cobrança Pix desligada em Administração › Parâmetros › Recursos.", "feature_off");
}

export async function chargesOfInstallment(ctx: Ctx, installmentId: string) {
  const rows = await listAll(ctx.store, "pix_charges", { filters: [["eq", "companyId", ctx.companyId], ["eq", "installmentId", installmentId]] });
  return rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/** Cria (ou reaproveita a pendente de mesmo valor) a cobrança Pix da parcela. */
export async function createInstallmentPixCharge(ctx: Ctx, installmentId: string) {
  requireAction(ctx, "pix.charge");
  await assertOn(ctx);
  const inst = await ctx.store.getOrThrow("installments", installmentId);
  assert(inst.companyId === ctx.companyId, "Parcela de outra empresa.");
  assert(inst.kind === "receivable", "Cobrança Pix só para contas a receber.");
  assert(["open", "partial"].includes(inst.status) && inst.balance > 0, "Parcela sem saldo em aberto.");
  const title = await ctx.store.getOrThrow("titles", inst.titleId);
  assert(title.status !== "cancelled", "Título cancelado.");
  const method = (await listAll(ctx.store, "payment_methods", { filters: [["eq", "companyId", ctx.companyId], ["eq", "kind", "pix"]] })).find((m) => m.active !== false && m.accountId);
  assert(method, "Cadastre um meio de pagamento Pix com a conta da loja que recebe (Financeiro › Meios de pagamento).");
  const prev = await chargesOfInstallment(ctx, inst.id);
  const open = prev.find((c) => c.status === "pending" && c.amount === inst.balance && (!c.expiresAt || c.expiresAt > nowIso()));
  if (open) return open;
  const provider = await storePixProvider(ctx.store, ctx.companyId, ctx.branchId);
  if (!provider) throw new BusinessError("Pix sem credencial da loja: grave a credencial em Financeiro › Pix.", "pix_not_configured");
  const reference = `pixt-${inst.id.slice(0, 12)}-${prev.length + 1}`;
  const id = detId("pixcharge", ctx.companyId, reference);
  let doc;
  try {
    doc = await ctx.store.create("pix_charges", { companyId: ctx.companyId, branchId: ctx.branchId ?? title.branchId ?? null, createdBy: ctx.user.id, titleId: title.id, installmentId: inst.id, reference, amount: inst.balance, status: "unknown", provider: provider.id, isSimulated: provider.simulated, methodId: method!.id, accountId: method!.accountId }, id);
  } catch (e) {
    if (!isConflict(e)) throw e;
    doc = await ctx.store.getOrThrow("pix_charges", id);
  }
  try {
    const ch = await provider.createPix({ reference, amount: inst.balance, description: `Título nº ${title.number} — parcela ${inst.number}`, expiresMinutes: VALID_MINUTES });
    doc = await ctx.store.update("pix_charges", id, { status: ch.status === "confirmed" ? "pending" : ch.status, providerId: ch.providerId, qrCode: ch.qrCode ?? null, expiresAt: ch.expiresAt ?? null, lastCheckedAt: nowIso(), errorMessage: null });
  } catch (e: any) {
    await ctx.store.update("pix_charges", id, { errorMessage: String(e?.message ?? e).slice(0, 300) });
    await logIntegration(ctx.store, { companyId: ctx.companyId, branchId: ctx.branchId, kind: "pix", action: "create_charge", status: "failure", message: `Cobrança ${reference}: ${String(e?.message ?? e).slice(0, 200)}` });
    throw new BusinessError(`Falha ao criar a cobrança Pix no provedor. A referência ${reference} será consultada antes de nova tentativa.`, "pix_failure");
  }
  await audit(ctx, { module: "finance", action: "pix.charge_create", entityType: "pix_charge", entityId: id, summary: `Cobrança Pix ${reference} de ${formatMoney(inst.balance)} — título nº ${title.number}, parcela ${inst.number}${provider.simulated ? " (SIMULAÇÃO)" : ""}`, related: [`title:${title.id}`, `installment:${inst.id}`] });
  return doc;
}

/** Consulta a cobrança no provedor e aplica (baixa uma vez se paga). */
export async function checkPixCharge(ctx: Ctx, chargeId: string) {
  requireAction(ctx, "pix.charge");
  const pc = await ctx.store.getOrThrow("pix_charges", chargeId);
  assert(pc.companyId === ctx.companyId, "Cobrança de outra empresa.");
  if (pc.settlementId || ["cancelled", "expired"].includes(pc.status)) return pc;
  const provider = await storePixProvider(ctx.store, ctx.companyId, ctx.branchId);
  if (!provider) throw new BusinessError("Pix sem credencial da loja para consultar o provedor.", "pix_not_configured");
  const ch = await provider.findByReference(pc.reference).catch(() => {
    throw new BusinessError("Não foi possível consultar o provedor agora. Nada foi baixado; tente de novo.", "pix_failure");
  });
  if (!ch) {
    await ctx.store.update("pix_charges", pc.id, { lastCheckedAt: nowIso() });
    return ctx.store.getOrThrow("pix_charges", pc.id);
  }
  await applyProviderCharge(ctx, { ...ch, reference: ch.reference ?? pc.reference }, "query");
  return ctx.store.getOrThrow("pix_charges", pc.id);
}

/** Cancela no provedor a cobrança ainda não paga (só grava "cancelada" com a confirmação do provedor). */
export async function cancelPixCharge(ctx: Ctx, chargeId: string) {
  requireAction(ctx, "pix.charge");
  const pc = await ctx.store.getOrThrow("pix_charges", chargeId);
  assert(pc.companyId === ctx.companyId, "Cobrança de outra empresa.");
  assert(!pc.settlementId, "Cobrança já paga e baixada.");
  if (pc.status === "cancelled") return pc;
  const provider = await storePixProvider(ctx.store, ctx.companyId, ctx.branchId);
  if (!provider || !pc.providerId) throw new BusinessError("Sem conexão com o provedor para cancelar a cobrança.", "pix_cancel_failed");
  const after = await provider.cancel(pc.providerId).catch(() => null);
  if (!after) throw new BusinessError("O provedor não respondeu: a cobrança não foi cancelada e pode continuar pagável.", "pix_cancel_failed");
  if (after.status === "confirmed") {
    await applyProviderCharge(ctx, { ...after, reference: after.reference ?? pc.reference }, "query");
    throw new BusinessError("A cobrança já estava paga: a parcela foi baixada.", "pix_already_paid");
  }
  if (after.status !== "cancelled") throw new BusinessError(`O provedor não confirmou o cancelamento (situação: ${after.status}).`, "pix_cancel_pending");
  const doc = await ctx.store.update("pix_charges", pc.id, { status: "cancelled", cancelledAt: nowIso(), lastCheckedAt: nowIso() });
  await audit(ctx, { module: "finance", action: "pix.charge_cancel", entityType: "pix_charge", entityId: pc.id, summary: `Cobrança Pix ${pc.reference} cancelada no provedor`, related: [`title:${pc.titleId}`] });
  return doc;
}
