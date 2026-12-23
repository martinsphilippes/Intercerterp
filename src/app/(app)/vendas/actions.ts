"use server";

import { cookies } from "next/headers";
import { featureOn } from "@/lib/server/features";
import { moduleDecision } from "@/lib/server/modules";
import { canDo } from "@/lib/permissions";
import { runAction, fstr, fopt, fjson } from "@/lib/server/action";
import { cancelSale, confirmCardReversal, lateSaleNote, openCancelPending, processReturn, refreshSaleFiscal, saleHasActiveNfce, sendSaleReceiptEmail, type ReturnInput } from "@/domain/sales";
import { formatMoney } from "@/lib/money";
import { assert, BusinessError } from "@/lib/core/errors";
import { heldWithoutNote, LATE_CANCEL_CODE, NO_RETURNS_UNIT_TEXT, offlineIssued } from "@/domain/fiscal/nfce-rules";
import { TERMINAL_COOKIE } from "../pdv/terminal";

async function browserTerminal(branchId: string | null) {
  const v = (await cookies()).get(TERMINAL_COOKIE)?.value ?? "";
  const [b, t] = v.split(":");
  return b && b === branchId ? t : null;
}

export async function cancelSaleAction(saleId: string, fd: FormData) {
  return runAction({ entitlement: "vendas.pdv", action: "cancelSaleAction", module: "sales", requireBranch: true, revalidate: [`/vendas/${saleId}`, "/vendas"] }, async (s) => {
    const answer = fstr(fd, "goodsLeft");
    const cur = await s.ctx.store.get("sales", saleId);
    // venda com NFC-e: se a mercadoria já saiu, a nota não pode ser cancelada
    if (cur && cur.companyId === s.ctx.companyId && cur.status === "completed" && (await saleHasActiveNfce(s.ctx.store, cur))) assert(["sim", "nao"].includes(answer), "Responda se a mercadoria já saiu da loja.");
    // sem a unidade de devoluções a venda também não é cancelada (§91): a nota continuaria valendo na SEFAZ
    const returnsOn = ["full", "drain"].includes((await moduleDecision(s.ctx, s.company, "vendas.devolucoes")).level);
    // prazo vencido enquanto a tela estava aberta: leva direto para a devolução
    if (cur && cur.companyId === s.ctx.companyId && cur.branchId === s.ctx.branchId && cur.status === "completed" && (cur.returnedTotal ?? 0) === 0 && canDo(s.user, "sale.cancel") && (!returnsOn || canDo(s.user, "sale.return"))) {
      const late = await lateSaleNote(s.ctx.store, cur);
      if (late && !returnsOn) throw new BusinessError(`O prazo para cancelar a ${late.label} acabou: a venda não pode mais ser cancelada. ${NO_RETURNS_UNIT_TEXT}`, LATE_CANCEL_CODE);
      if (late) return { ok: true as const, message: `Venda não cancelada: o prazo da ${late.label} acabou. Registre a devolução.`, redirect: `/vendas/${saleId}/devolucoes?prazo=1` };
    }
    const sale = await cancelSale(s.ctx, saleId, fstr(fd, "reason"), { terminalId: await browserTerminal(s.ctx.branchId), ...(answer ? { goodsLeft: answer !== "nao" } : {}) });
    const pays = await s.ctx.store.list("sale_payments", { filters: [["eq", "saleId", saleId]], limit: 50 });
    const pending = pays.items.filter((p) => p.status === "refund_pending");
    const manual = pays.items.filter((p) => p.status === "refund_manual");
    // pendências pela situação atual dos títulos (repetir o cancelamento depois que o Financeiro resolveu não as repete)
    const kept = await openCancelPending(s.ctx.store, sale);
    const parts = [
      sale.cancelEffectsStatus !== "done"
        ? "Efeitos do cancelamento em processamento (a tarefa durável conclui o que faltar)."
        : kept.length
          ? `Estoque, caixa e fiscal estornados; título(s) ${kept.map((k) => `nº ${k.number}`).join(", ")} com recebimento mantido(s) — o Financeiro foi notificado para estornar.`
          : "Efeitos de estoque, caixa, títulos e fiscal estornados.",
      pending.length ? `Estorno Pix de ${formatMoney(pending.reduce((a, p) => a + p.amount, 0))} pendente no provedor.` : "",
      manual.length ? `Pix manual: devolva ${formatMoney(manual.reduce((a, p) => a + p.amount, 0))} ao cliente.` : "",
    ].filter(Boolean);
    return { ok: true as const, message: `Venda nº ${sale.number} cancelada. ${parts.join(" ")}` };
  });
}

export async function refreshFiscalAction(saleId: string) {
  return runAction({ entitlement: "tec.fiscal", action: "refreshFiscalAction", module: "sales" }, async (s) => {
    const r = await refreshSaleFiscal(s.ctx, saleId);
    const d = r.document;
    return {
      status: d?.status ?? r.sale.fiscalStatus, message: d?.statusMessage ?? null, documentId: d?.id ?? null, number: d?.number ?? null, simulated: Boolean(d?.isSimulated),
      series: d?.series ?? null, protocol: d?.protocol ?? null, authorizedAt: d?.authorizedAt ?? null, accessKey: d?.accessKey ?? null, xmlFileId: d?.xmlFileId ?? null,
      offline: offlineIssued(d), held: heldWithoutNote(d),
    };
  });
}

export async function sendReceiptAction(saleId: string, fd: FormData) {
  return runAction({ entitlement: "vendas.pdv", action: "sendReceiptAction", module: "sales" }, async (s) => {
    // envio da nota por link (13.09): com o recurso ligado e nota autorizada, o e-mail leva o link do DANFE/XML
    let docLink: string | null = null;
    if (await featureOn(s, "envioDocumentos")) {
      try {
        const { createDocLink } = await import("@/domain/fiscal-doc-links");
        const { headers } = await import("next/headers");
        const h = await headers();
        const base = process.env.APP_URL ? process.env.APP_URL.replace(/\/$/, "") : `${h.get("x-forwarded-proto") ?? "http"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
        docLink = `${base}/nota/${(await createDocLink(s.ctx, saleId)).token}`;
      } catch {
        docLink = null; // sem nota autorizada: segue o comprovante como antes
      }
    }
    const r = await sendSaleReceiptEmail(s.ctx, saleId, fstr(fd, "email"), docLink);
    if (!r.delivered) return { ok: false as const, error: r.channel === "not_configured" ? "Canal de e-mail não configurado (Administração → Integrações → E-mail). Nada foi enviado." : `E-mail não enviado: ${r.message ?? r.channel}` };
    return { ok: true as const, message: `Comprovante entregue ao provedor de e-mail (${r.channel}) para ${fstr(fd, "email")}.` };
  });
}

export async function processReturnAction(saleId: string, fd: FormData) {
  return runAction({ entitlement: "vendas.devolucoes", action: "processReturnAction", module: "sales", requireBranch: true, revalidate: [`/vendas/${saleId}`, "/vendas/devolucoes"] }, async (s) => {
    const items = fjson<ReturnInput["items"]>(fd, "items", []).filter((i) => i.qty > 0);
    const compensation = (fstr(fd, "compensation") || "store_credit") as ReturnInput["compensation"];
    const ret = await processReturn(s.ctx, {
      saleId,
      idemKey: `ret:${saleId}:${fstr(fd, "_idem")}`,
      reason: fstr(fd, "reason"),
      items,
      compensation,
      refundMethod: compensation === "refund" ? ((fopt(fd, "refundMethod") ?? undefined) as any) : undefined,
      refundAccountId: fopt(fd, "refundAccountId"),
      notes: fopt(fd, "notes") ?? undefined,
      terminalId: await browserTerminal(s.ctx.branchId),
      // §44: autorização do gerente para devolução acima do valor máximo
      approval: fstr(fd, "approvalLogin") ? { login: fstr(fd, "approvalLogin"), password: String(fd.get("approvalPassword") ?? "") } : null,
    });
    const abated = ret.abatedAmount ?? 0;
    const absorbed = Math.max(0, ret.itemsTotal - abated - (ret.compensatedAmount ?? ret.itemsTotal));
    return {
      ok: true as const,
      message: `Devolução nº ${ret.number} registrada — ${formatMoney(ret.itemsTotal)}${abated > 0 || absorbed > 0 ? ` (${abated > 0 ? `${formatMoney(abated)} abatidos do título a prazo; ` : ""}${formatMoney(ret.compensatedAmount ?? 0)} compensados ao cliente${absorbed > 0 ? `; ${formatMoney(absorbed)} cobertos por desconto concedido no recebimento, sem reembolso` : ""})` : ""}.`,
      redirect: `/vendas/devolucoes/${ret.id}`,
      data: { id: ret.id },
    };
  });
}

/** Confirma o estorno no cartão (retorno da adquirente): a devolução deixa de ficar "em processamento". */
export async function confirmCardReversalAction(returnId: string, fd: FormData) {
  return runAction({ entitlement: "vendas.devolucoes", action: "confirmCardReversalAction", module: "sales", requireBranch: true, revalidate: [`/vendas/devolucoes/${returnId}`, "/vendas/devolucoes"] }, async (s) => {
    const r = await confirmCardReversal(s.ctx, returnId, { reference: fstr(fd, "reason") });
    return { ok: true as const, message: `Estorno da devolução nº ${r.number} confirmado (ref. ${r.confirmationRef}).` };
  });
}
