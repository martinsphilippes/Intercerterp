"use server";

import { runAction, fstr, fopt } from "@/lib/server/action";
import { setSkuLocation } from "@/domain/stock-analysis";

/** Grava o endereço de armazenagem de um item no depósito (10.19). */
export async function setSkuLocationAction(warehouseId: string, skuId: string, fd: FormData) {
  return runAction({ entitlement: "estoque.gestao", action: "setSkuLocationAction", module: "stock", op: "edit", requireBranch: true, revalidate: ["/estoque/enderecos"] }, async (s) => {
    const b = await setSkuLocation(s.ctx, { warehouseId, skuId, location: fopt(fd, "location") ?? (fstr(fd, "location") || null) });
    return { ok: true as const, message: b.location ? `Endereço ${b.location} gravado.` : "Endereço removido." };
  });
}
