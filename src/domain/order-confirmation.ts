import type { Doc } from "@/lib/db/types";
import { assert } from "@/lib/core/errors";
import { requireAction, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { formatMoney, formatQty } from "@/lib/money";
import { whatsappUrl } from "@/lib/whatsapp";
import { orderEvent } from "./ecommerce/common";
import { orderOfCompany, trackingUrl } from "./ecommerce/orders";
import { unscoped } from "@/lib/db/scoped-store";

/**
 * Confirmação de pedido pelo WhatsApp (13.07): texto pronto com itens, total, pagamento, entrega e link de
 * acompanhamento; o operador conclui o envio no próprio WhatsApp (wa.me, sem API paga). Só com o recurso
 * `feature.confirmacaoPedido` ligado; o e-mail automático do pedido continua como antes.
 */

export interface ConfirmationOrder {
  code: string;
  customerName?: string | null;
  items: Array<{ title: string; variant?: string | null; qty: number; total: number }>;
  total: number;
  paymentLabel?: string | null;
  paid?: boolean;
  deliveryLabel?: string | null;
  trackUrl?: string | null;
}

/** Texto da confirmação (puro). Lista no máximo 15 itens para caber na mensagem. */
export function orderConfirmationText(o: ConfirmationOrder, storeName: string): string {
  const first = String(o.customerName ?? "").trim().split(/\s+/)[0] || "cliente";
  const lines = [`Olá, ${first}! Aqui é da ${storeName}.`, `Confirmamos o seu pedido *${o.code}*:`];
  for (const i of o.items.slice(0, 15)) lines.push(`• ${formatQty(i.qty, "", 0)} × ${i.title}${i.variant ? ` (${i.variant})` : ""} — ${formatMoney(i.total)}`);
  if (o.items.length > 15) lines.push(`• + ${o.items.length - 15} item(ns)`);
  lines.push(`Total: *${formatMoney(o.total)}*`);
  if (o.paymentLabel) lines.push(`Pagamento: ${o.paymentLabel}${o.paid ? " (aprovado)" : " (aguardando)"}`);
  if (o.deliveryLabel) lines.push(`Entrega: ${o.deliveryLabel}`);
  if (o.trackUrl) lines.push(`Acompanhe: ${o.trackUrl}`);
  lines.push("Qualquer dúvida, é só responder esta mensagem.");
  return lines.join("\n");
}

/** Monta o link do WhatsApp do pedido on-line e registra na linha do tempo e na auditoria (não guarda o telefone completo). */
export async function onlineOrderConfirmation(ctx: Ctx, orderId: string, phone: string | null, paymentLabel: string | null) {
  requireAction(ctx, "ecommerce.orders");
  const o = await orderOfCompany(ctx, orderId);
  const st = await unscoped(ctx.store).getOrThrow("stores", o.storeId);
  const text = orderConfirmationText(
    {
      code: o.code,
      customerName: o.customer?.name,
      items: ((o.items ?? []) as Doc[]).map((i) => ({ title: i.title, variant: i.variant, qty: i.qty, total: i.total })),
      total: o.total,
      paymentLabel,
      paid: o.paymentStatus === "paid",
      deliveryLabel: o.delivery?.label ?? null,
      trackUrl: o.token ? await trackingUrl(ctx.store, st, o) : null,
    },
    st.name,
  );
  const url = whatsappUrl(phone ?? o.customer?.phone, text);
  assert(url, "Telefone do cliente inválido: informe com DDD.");
  const tail = String(phone ?? o.customer?.phone ?? "").replace(/\D/g, "").slice(-4);
  await orderEvent({ ...ctx, branchId: o.branchId ?? ctx.branchId }, o, "whatsapp", `Confirmação do pedido aberta no WhatsApp (final ${tail})`);
  await audit(ctx, { module: "ecommerce", action: "order.confirm_whatsapp", entityType: "online_order", entityId: o.id, summary: `Pedido ${o.code}: confirmação pelo WhatsApp (final ${tail})` });
  return { url };
}
