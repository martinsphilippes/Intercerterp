import { listAll } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import { unscoped } from "@/lib/db/scoped-store";

/**
 * Conferência SÓ DE LEITURA (22/12/2026, fase 0 do Food): alguma empresa real tem loja publicada, ou pedido marcado como
 * pago, com pagamento simulado? Não grava nada e escreve no registro do servidor uma linha só com números.
 */
export interface SimulatedPaymentCensus {
  lojasReais: { total: number; publicadas: number };
  pedidosSimuladosEmLojaReal: { total: number; aguardando: number; pagos: number; pagosComNota: number; empresas: number };
}

export async function simulatedPaymentCensus(store: Store): Promise<SimulatedPaymentCensus> {
  const base = unscoped(store);
  const demo = new Set((await listAll(base, "companies")).filter((c) => c.isDemo).map((c) => c.id));
  const stores = (await listAll(base, "stores")).filter((s) => !demo.has(s.companyId));
  const orders = (await listAll(base, "online_orders")).filter((o) => !demo.has(o.companyId) && o.payment?.simulated !== false);
  const paid = orders.filter((o) => o.paymentStatus === "paid");
  return {
    lojasReais: { total: stores.length, publicadas: stores.filter((s) => s.status === "published").length },
    pedidosSimuladosEmLojaReal: {
      total: orders.length,
      aguardando: orders.filter((o) => o.status === "pending_payment").length,
      pagos: paid.length,
      pagosComNota: paid.filter((o) => o.fiscalDocumentId).length,
      empresas: new Set(orders.map((o) => o.companyId)).size,
    },
  };
}

export async function logSimulatedPaymentCensus(store: Store): Promise<SimulatedPaymentCensus> {
  const r = await simulatedPaymentCensus(store);
  console.info(`[pagamento_simulado] ${JSON.stringify(r)}`);
  return r;
}
