"use server";

import { runAction, fbool, fint, fjson, fopt, fstr } from "@/lib/server/action";
import { requireFeature } from "@/lib/server/features";
import type { SessionInfo } from "@/lib/server/session";
import { requireAction } from "@/lib/core/ctx";
import { BusinessError } from "@/lib/core/errors";
import { searchable } from "@/lib/core/text";
import { quoteItem, type Quote, type QuoteInput } from "@/domain/food/engine";
import { loadEngineMenu } from "@/domain/food/load";
import { branchFor, checkItemImage, removeSpecialDay, saveCategory, saveGroup, saveItem, saveMenuSettings, saveSchedule, saveSize, saveSpecialDay, setBranchItem, setItemImage, type GroupInput, type ItemInput } from "@/domain/food/menu";
import { safeTz } from "@/domain/food/schedule";
import { pauseTarget, resumeTarget, type PauseMode, type PauseTarget } from "@/domain/food/pause";
import { resolvePrices } from "@/domain/pricing";
import { whenOf } from "./_lib";

const BASE = "/cardapio";
const opts = (...paths: string[]) => ({ module: "products" as const, revalidate: [BASE, ...paths.map((p) => `${BASE}${p}`)] });
const guard = (s: SessionInfo) => requireFeature(s, "cardapioFood");
const done = (message: string, redirect?: string) => ({ ok: true as const, message, redirect });

export async function saveFoodSettingsAction(fd: FormData) {
  return runAction({ entitlement: "food.cardapio", action: "saveFoodSettingsAction", ...opts("/estrutura") }, async (s) => {
    await guard(s);
    await saveMenuSettings(s.ctx, { name: fstr(fd, "name"), halfRule: fstr(fd, "halfRule") });
    return done("Cardápio salvo.");
  });
}

export async function saveFoodCategoryAction(fd: FormData) {
  return runAction({ entitlement: "food.cardapio", action: "saveFoodCategoryAction", ...opts("/estrutura") }, async (s) => {
    await guard(s);
    await saveCategory(s.ctx, { id: fopt(fd, "id"), name: fstr(fd, "name"), description: fopt(fd, "description"), sortOrder: fint(fd, "sortOrder"), active: fbool(fd, "active") });
    return done("Categoria salva.");
  });
}

export async function saveFoodSizeAction(fd: FormData) {
  return runAction({ entitlement: "food.cardapio", action: "saveFoodSizeAction", ...opts("/estrutura") }, async (s) => {
    await guard(s);
    await saveSize(s.ctx, { id: fopt(fd, "id"), name: fstr(fd, "name"), sortOrder: fint(fd, "sortOrder"), active: fbool(fd, "active") });
    return done("Tamanho salvo.");
  });
}

export async function saveFoodItemAction(fd: FormData) {
  return runAction({ entitlement: "food.cardapio", action: "saveFoodItemAction", ...opts() }, async (s) => {
    await guard(s);
    const input = fjson<ItemInput | null>(fd, "data", null);
    if (!input?.skuId) throw new BusinessError("Escolha o produto do ERP.");
    if (!input.categoryId) throw new BusinessError("Escolha a categoria.");
    const file = fd.get("image");
    const photo = file instanceof File && file.size > 0 ? { name: file.name, data: Buffer.from(await file.arrayBuffer()) } : null;
    if (photo) checkItemImage(photo.data);
    const item = await saveItem(s.ctx, { ...input, idemKey: fopt(fd, "_idem") });
    if (photo) await setItemImage(s.ctx, item.id, photo);
    else if (fbool(fd, "removeImage")) await setItemImage(s.ctx, item.id, null);
    return done("Item salvo.", input.id ? undefined : `${BASE}/itens/${item.id}`);
  });
}

export async function saveFoodGroupAction(fd: FormData) {
  return runAction({ entitlement: "food.cardapio", action: "saveFoodGroupAction", ...opts("/grupos") }, async (s) => {
    await guard(s);
    const input = fjson<GroupInput | null>(fd, "data", null);
    if (!input || !Array.isArray(input.options)) throw new BusinessError("Preencha o grupo.");
    await saveGroup(s.ctx, { ...input, idemKey: fopt(fd, "_idem") });
    return done("Grupo salvo.", `${BASE}/grupos`);
  });
}

export async function saveFoodScheduleAction(fd: FormData) {
  return runAction({ entitlement: "food.cardapio", action: "saveFoodScheduleAction", ...opts("/horarios") }, async (s) => {
    await guard(s);
    await saveSchedule(s.ctx, { ownerType: fstr(fd, "ownerType"), ownerId: fopt(fd, "ownerId"), branchId: fopt(fd, "branchId"), week: fjson(fd, "week", []) });
    return done("Horário salvo.");
  });
}

export async function saveFoodSpecialDayAction(fd: FormData) {
  return runAction({ entitlement: "food.cardapio", action: "saveFoodSpecialDayAction", ...opts("/horarios") }, async (s) => {
    await guard(s);
    const closed = fstr(fd, "kind") !== "open";
    await saveSpecialDay(s.ctx, { date: fstr(fd, "date"), branchId: fopt(fd, "branchId"), closed, shifts: closed ? [] : [{ from: fstr(fd, "from"), to: fstr(fd, "to") }, { from: fstr(fd, "from2"), to: fstr(fd, "to2") }], reason: fopt(fd, "reason") });
    return done("Dia especial salvo.");
  });
}

export async function removeFoodSpecialDayAction(id: string, _fd: FormData) {
  return runAction({ entitlement: "food.cardapio", action: "removeFoodSpecialDayAction", ...opts("/horarios") }, async (s) => {
    await guard(s);
    await removeSpecialDay(s.ctx, id);
    return done("Voltou o horário normal.");
  });
}

export async function setFoodBranchItemAction(itemId: string, branchId: string, sold: boolean, _fd: FormData) {
  return runAction({ entitlement: "food.cardapio", action: "setFoodBranchItemAction", ...opts() }, async (s) => {
    await guard(s);
    await setBranchItem(s.ctx, { itemId, branchId, sold });
    return done(sold ? "A filial voltou a vender o item." : "A filial não vende mais este item.");
  });
}

/** Pausar: não exige o módulo Produtos (a cozinha pausa sem ver preço); a operação "Pausar item" é conferida no domínio. */
export async function pauseFoodAction(branchId: string, targetType: PauseTarget, targetId: string, mode: PauseMode, hours: number | null, _fd: FormData) {
  return runAction({ entitlement: "food.cardapio", action: "pauseFoodAction", revalidate: [`${BASE}/pausas`, BASE] }, async (s) => {
    await guard(s);
    await pauseTarget(s.ctx, { branchId, targetType, targetId, mode, hours: hours ?? undefined });
    return done("Pausado.");
  });
}

export async function resumeFoodAction(branchId: string, targetType: PauseTarget, targetId: string, _fd: FormData) {
  return runAction({ entitlement: "food.cardapio", action: "resumeFoodAction", revalidate: [`${BASE}/pausas`, BASE] }, async (s) => {
    await guard(s);
    await resumeTarget(s.ctx, { branchId, targetType, targetId });
    return done("Voltou ao cardápio.");
  });
}

/** Preço da prévia: o MESMO cálculo do servidor que a loja vai usar (o navegador só manda as escolhas). */
export async function quoteFoodAction(branchId: string, when: string, input: QuoteInput) {
  return runAction<Quote>({ entitlement: "food.cardapio", action: "quoteFoodAction", module: "products" }, async (s) => {
    await guard(s);
    requireAction(s.ctx, "food.menu");
    const branch = await branchFor(s.ctx, branchId);
    const now = whenOf(when, safeTz(branch.timezone));
    const menu = await loadEngineMenu(s.ctx.store, s.ctx.companyId, branch.id, now);
    if (!menu) throw new BusinessError("Monte o cardápio primeiro.");
    // dentro de `data`: o próprio Quote tem `ok`, que não pode ser confundido com o resultado da ação
    return { ok: true as const, data: quoteItem(menu, { itemId: String(input?.itemId ?? ""), sizeId: input?.sizeId ?? null, qty: input?.qty, choices: Array.isArray(input?.choices) ? input.choices : [] }, now) };
  });
}

export interface FoodSkuHit { id: string; sku: string; name: string; price: number }

/** Busca de produto do ERP para ligar ao item, ao tamanho ou à opção. */
export async function searchFoodSkusAction(q: string) {
  return runAction<FoodSkuHit[]>({ entitlement: "food.cardapio", action: "searchFoodSkusAction", module: "products" }, async (s) => {
    await guard(s);
    requireAction(s.ctx, "food.menu");
    const term = String(q ?? "").trim();
    if (term.length < 2) return [];
    const res = await s.ctx.store.list("skus", { filters: [["eq", "companyId", s.ctx.companyId], ["or", [["contains", "searchText", searchable(term)], ["eq", "barcode", term], ["eq", "sku", term.toUpperCase()]]]], limit: 15 });
    const items = res.items.filter((i) => i.active !== false);
    const prices = await resolvePrices(s.ctx.store, { companyId: s.ctx.companyId, branchId: s.ctx.branchId, items: items.map((i) => ({ skuId: i.id, qty: 1000 })) });
    return items.map((i, n) => ({ id: i.id, sku: i.sku, name: i.name ?? i.sku, price: prices[n]?.listPrice ?? 0 }));
  });
}
