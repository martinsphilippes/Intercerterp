import { NextResponse } from "next/server";
import { getStore } from "@/lib/db";
import { handlePixNotification } from "@/domain/payments/pix-integrated";

export const dynamic = "force-dynamic";

/**
 * Aviso de pagamento do provedor Pix da loja (36.04): POST /api/pix/notificacao/<chave>. O corpo nunca é prova de
 * pagamento: o pagamento é consultado no provedor com a credencial da loja (e a assinatura conferida quando a loja
 * cadastrou o segredo). Cada pagamento é aplicado uma vez; repetição responde 200 sem novo efeito. O corpo não é
 * registrado (pode ter dados do pagador).
 */
export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const raw = await req.text();
  const r = await handlePixNotification(getStore(), key, req.headers, raw, new URL(req.url));
  return NextResponse.json(r.body, { status: r.status });
}
