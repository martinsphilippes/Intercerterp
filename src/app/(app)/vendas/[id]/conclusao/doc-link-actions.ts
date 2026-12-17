"use server";

import { headers } from "next/headers";
import { runAction } from "@/lib/server/action";
import { requireFeature } from "@/lib/server/features";
import { whatsappUrl } from "@/lib/whatsapp";
import { createDocLink, revokeDocLink } from "@/domain/fiscal-doc-links";

async function origin() {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "http"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
}

/** Cria o link da nota (13.09) e devolve o wa.me com o texto pronto e o próprio link (para copiar). */
export async function docLinkWhatsappAction(saleId: string, phone: string | null, companyName: string) {
  return runAction({ entitlement: "vendas.pdv", action: "docLinkWhatsappAction", module: "sales", revalidate: [`/vendas/${saleId}/conclusao`] }, async (s) => {
    await requireFeature(s, "envioDocumentos");
    const r = await createDocLink(s.ctx, saleId);
    const link = `${await origin()}/nota/${r.token}`;
    const text = `${companyName}: segue a sua ${r.docLabel}. Veja, imprima ou baixe o XML por ${30} dias: ${link}`;
    const url = whatsappUrl(phone, text) ?? `https://wa.me/?text=${encodeURIComponent(text)}`;
    return { ok: true as const, data: { url, link }, message: "Link da nota criado." };
  });
}

export async function revokeDocLinkAction(saleId: string, linkId: string, _fd: FormData) {
  return runAction({ entitlement: "vendas.pdv", action: "revokeDocLinkAction", module: "sales", revalidate: [`/vendas/${saleId}/conclusao`] }, async (s) => {
    await revokeDocLink(s.ctx, linkId);
    return { ok: true as const, message: "Link revogado: o cliente não consegue mais abrir a nota por ele." };
  });
}
