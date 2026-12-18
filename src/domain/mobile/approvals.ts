import { listAll } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import { BusinessError, assert } from "@/lib/core/errors";
import { requireAction, requirePerm, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { can, canDo } from "@/lib/permissions";
import { formatMoney } from "@/lib/money";
import { mobileOn, reauthenticate } from "./devices";

/**
 * Aprovações pelo celular (37.05): as MESMAS aprovações e permissões do computador — compras (alçadas da política,
 * `purchase.approve`) e autorização de contas a pagar (`finance.approve_payable`). O celular só acrescenta duas
 * exigências: o aparelho cadastrado (ativo, da própria pessoa) e a senha ou o PIN pedidos de novo. A decisão continua
 * auditada pelo fluxo de sempre e ganha uma linha `mobile.approval` com o aparelho e o meio de confirmação.
 */

export type ApprovalKind = "purchase" | "payable";

export interface MobileApproval {
  kind: ApprovalKind;
  id: string;
  number: string;
  title: string;
  amount: number;
  branchId: string | null;
  createdAt: string | null;
  /** pode decidir agora, neste contexto (filial da sessão) */
  ready: boolean;
  reason: string | null;
}

export interface ApprovalModules {
  /** compras.aprovacoes contratado e habilitado */
  purchases: boolean;
  /** financeiro.contas_pagar contratado e habilitado */
  payables: boolean;
}

/** Pendências que ESTA pessoa decide (mesmas regras das telas do computador). */
export async function pendingApprovals(ctx: Ctx, modules: ApprovalModules): Promise<MobileApproval[]> {
  const out: MobileApproval[] = [];
  const u = ctx.user;
  if (modules.purchases && (u.isAdmin || canDo(u, "purchase.approve"))) {
    const { canDecide } = await import("../approvals");
    const reqs = await listAll(ctx.store, "purchase_requests", { filters: [["eq", "companyId", ctx.companyId], ["eq", "status", "in_review"]] });
    for (const r of reqs) {
      const step = r.steps?.[r.currentStep ?? 0];
      if (!step || !(u.isAdmin || (step.responsibleIds ?? []).includes(u.id))) continue;
      const check = await canDecide(ctx, r);
      // fora da própria alçada (política, autoaprovação, aprovadores distintos): não é pendência desta pessoa
      if (!check.ok && !/filial/i.test(check.reason ?? "")) continue;
      out.push({
        kind: "purchase", id: r.id, number: String(r.number ?? ""), title: `Solicitação de compra nº ${r.number} — etapa “${step.name}”`, amount: r.total ?? 0,
        branchId: r.branchId ?? null, createdAt: (r.submittedAt ?? r.createdAt ?? null) as string | null, ready: check.ok, reason: check.ok ? null : (check.reason ?? null),
      });
    }
  }
  if (modules.payables && canDo(u, "finance.approve_payable") && can(u, "finance", "edit")) {
    // só as que aguardam autorização (as autorizadas e as antigas, sem exigência, não são pendência)
    const titles = await listAll(ctx.store, "titles", { filters: [["eq", "companyId", ctx.companyId], ["eq", "kind", "payable"], ["eq", "status", ["open", "partial"]], ["eq", "approvalStatus", "pending"]] });
    for (const t of titles) {
      out.push({
        kind: "payable", id: t.id, number: String(t.number ?? ""), title: `Conta a pagar nº ${t.number}${t.description ? ` — ${String(t.description).slice(0, 80)}` : ""}`, amount: t.amount ?? t.openAmount ?? 0,
        branchId: t.branchId ?? null, createdAt: (t.createdAt ?? null) as string | null, ready: true, reason: null,
      });
    }
  }
  return out.sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
}

export interface MobileDecisionInput {
  kind: ApprovalKind;
  id: string;
  decision: "approve" | "adjust" | "reject";
  note?: string | null;
  password?: string | null;
  pin?: string | null;
  /** compras: etapa e revisão vistas na tela (decidir sobre página desatualizada é recusado) */
  step?: number | null;
  revision?: number | null;
}

/**
 * Decide pelo celular: confere permissão e alçada ANTES de pedir a senha/PIN; depois decide pelo fluxo de sempre e
 * registra o aparelho na auditoria.
 */
export async function decideFromPhone(ctx: Ctx, device: Doc | null, input: MobileDecisionInput) {
  requireAction(ctx, "mobile.use");
  if (!(await mobileOn(ctx.store, ctx.companyId, ctx.branchId))) throw new BusinessError("O app do gestor no celular está desligado nesta empresa.", "feature_off");
  if (!device || device.status !== "active" || device.userId !== ctx.user.id || device.companyId !== ctx.companyId) {
    throw new BusinessError("Para aprovar pelo celular, cadastre este aparelho em App do gestor › Este celular.", "device_required");
  }
  assert(["approve", "adjust", "reject"].includes(input.decision), "Escolha uma decisão.");
  let label = "";
  let entity = "";
  if (input.kind === "purchase") {
    const { canDecide, decideRequest } = await import("../approvals");
    requireAction(ctx, "purchase.approve");
    const req = await ctx.store.getOrThrow("purchase_requests", input.id);
    assert(req.companyId === ctx.companyId, "Solicitação de outra empresa.");
    const check = await canDecide(ctx, req);
    if (!check.ok) throw new BusinessError(check.reason ?? "Você não pode decidir esta solicitação.", "forbidden");
    if (input.decision !== "approve") assert(input.note?.trim(), input.decision === "reject" ? "Informe o motivo da rejeição." : "Informe o que precisa ser ajustado.");
    const method = await reauthenticate(ctx, device, input, `decisão da solicitação de compra nº ${req.number}`);
    const r = await decideRequest(ctx, input.id, input.decision, input.note?.trim() || null, { step: input.step ?? null, revision: input.revision ?? null });
    label = `${input.decision === "approve" ? "aprovou" : input.decision === "adjust" ? "devolveu para ajuste" : "rejeitou"} a solicitação de compra nº ${req.number} (${formatMoney(req.total ?? 0)})`;
    entity = `purchase_request:${input.id}`;
    await logPhoneDecision(ctx, device, method, label, entity, input);
    return { kind: input.kind, status: r.request.status as string };
  }
  if (input.kind === "payable") {
    requireAction(ctx, "finance.approve_payable");
    requirePerm(ctx, "finance", "edit");
    assert(input.decision === "approve", "Conta a pagar: pelo celular só é possível autorizar.");
    const t = await ctx.store.getOrThrow("titles", input.id);
    assert(t.companyId === ctx.companyId && t.kind === "payable", "Conta a pagar inválida.");
    if (t.approvalStatus !== "pending") throw new BusinessError(t.approvalStatus === "approved" ? "Esta conta já foi autorizada." : "Esta conta não aguarda autorização.", "already");
    const method = await reauthenticate(ctx, device, input, `autorização da conta a pagar nº ${t.number}`);
    const { approvePayable } = await import("../finance");
    await approvePayable(ctx, input.id, input.note?.trim() || undefined);
    label = `autorizou a conta a pagar nº ${t.number} (${formatMoney(t.amount ?? 0)})`;
    entity = `title:${input.id}`;
    await logPhoneDecision(ctx, device, method, label, entity, input);
    return { kind: input.kind, status: "approved" };
  }
  throw new BusinessError("Tipo de aprovação desconhecido.", "invalid");
}

async function logPhoneDecision(ctx: Ctx, device: Doc, method: "pin" | "senha", label: string, entity: string, input: MobileDecisionInput) {
  const [entityType, entityId] = entity.split(":");
  await audit(ctx, {
    module: "admin", action: "mobile.approval", entityType, entityId,
    summary: `${ctx.user.name} ${label} pelo celular “${device.label}” (${device.platform}), confirmando com ${method === "pin" ? "o PIN do aparelho" : "a senha"}`,
    after: { kind: input.kind, decision: input.decision, deviceId: device.id, deviceLabel: device.label, platform: device.platform, confirmedWith: method },
    reason: input.note?.trim() || null,
    related: [`mobile_device:${device.id}`, entity],
  });
}
