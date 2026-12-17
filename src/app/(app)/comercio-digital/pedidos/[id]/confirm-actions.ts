"use server";

import { runAction } from "@/lib/server/action";
import { requireFeature } from "@/lib/server/features";
import { onlineOrderConfirmation } from "@/domain/order-confirmation";

/** Confirmação do pedido on-line pelo WhatsApp (13.07): devolve o link wa.me e registra na linha do tempo. */
export async function confirmOrderWhatsappAction(id: string, phone: string | null, paymentLabel: string | null) {
  return runAction({ entitlement: "ecommerce.loja", action: "confirmOrderWhatsappAction", module: "sales", revalidate: [`/comercio-digital/pedidos/${id}`] }, async (s) => {
    await requireFeature(s, "comercioDigital");
    await requireFeature(s, "confirmacaoPedido");
    const r = await onlineOrderConfirmation(s.ctx, id, phone, paymentLabel);
    return { ok: true as const, data: r, message: "Conversa aberta no WhatsApp." };
  });
}
