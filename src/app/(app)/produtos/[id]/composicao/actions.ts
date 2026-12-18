"use server";

import { runAction, fstr, fopt } from "@/lib/server/action";
import { requireFeature } from "@/lib/server/features";
import { parseBps, parseQty } from "@/lib/money";
import { removeVariantOverride, saveTechSheet, saveVariantOverride, setKitFiscalMode, type KitFiscalMode } from "@/domain/composition-plus";

const paths = (id: string) => [`/produtos/${id}`, `/produtos/${id}/composicao`];

/** 09.09 — combo na nota fiscal: componentes (padrão) ou o kit com NCM próprio. */
export async function kitFiscalModeAction(productId: string, mode: KitFiscalMode, _fd?: FormData) {
  return runAction({ entitlement: "produtos.kits", action: "kitFiscalModeAction", module: "products", op: "edit", revalidate: paths(productId) }, async (s) => {
    await requireFeature(s, "combos");
    await setKitFiscalMode(s.ctx, productId, mode);
    return { ok: true as const, message: "Modo do combo na nota fiscal salvo." };
  });
}

/** 15.03 — ficha técnica: rendimento, tempo, modo de preparo e perda por componente. */
export async function techSheetAction(productId: string, fd: FormData) {
  return runAction({ entitlement: "produtos.kits", action: "techSheetAction", module: "products", op: "edit", revalidate: paths(productId) }, async (s) => {
    await requireFeature(s, "fichaTecnica");
    const losses: Record<string, number> = {};
    for (const [k, v] of fd.entries()) if (k.startsWith("loss_")) losses[k.slice(5)] = parseBps(String(v));
    const y = fopt(fd, "yieldQty");
    const m = fopt(fd, "prepMinutes");
    await saveTechSheet(s.ctx, productId, { yieldQty: y ? parseQty(y) : null, prepMinutes: m ? Number(m) : null, instructions: fopt(fd, "instructions"), losses });
    return { ok: true as const, message: "Ficha técnica salva." };
  });
}

/** 15.19 — composição variável: quantidade própria da variação ou sem o componente nela. */
export async function variantOverrideAction(productId: string, fd: FormData) {
  return runAction({ entitlement: "produtos.kits", action: "variantOverrideAction", module: "products", op: "edit", revalidate: paths(productId) }, async (s) => {
    await requireFeature(s, "composicaoVariavel");
    const excluded = fstr(fd, "mode") === "excluded";
    await saveVariantOverride(s.ctx, { productId, parentSkuId: fstr(fd, "parentSkuId"), componentSkuId: fstr(fd, "componentSkuId"), excluded, qty: excluded ? null : parseQty(fstr(fd, "qty")) });
    return { ok: true as const, message: "Ajuste da variação salvo." };
  });
}

export async function removeVariantOverrideAction(productId: string, rowId: string, _fd?: FormData) {
  return runAction({ entitlement: "produtos.kits", action: "removeVariantOverrideAction", module: "products", op: "edit", revalidate: paths(productId) }, async (s) => {
    await requireFeature(s, "composicaoVariavel");
    await removeVariantOverride(s.ctx, rowId);
    return { ok: true as const, message: "Ajuste removido: volta a valer o componente geral." };
  });
}
