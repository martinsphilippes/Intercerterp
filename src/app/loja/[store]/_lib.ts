import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import { getStore } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { ensureBootstrap } from "@/lib/server/bootstrap";
import { featureDefaultFor, isFeatureOn } from "@/lib/core/settings";
import { cartCookieName, previewCookieName, resolveStore, storeAccess, type StoreAccess } from "@/domain/ecommerce/storefront";
import { themeOf } from "@/domain/ecommerce/store";
import { onAccent } from "@/domain/ecommerce/templates";
import { decide, loadCompanyModules } from "@/lib/modules/access";
import { storefrontMode, type StorefrontMode } from "@/domain/ecommerce/catalog-mode";

export interface StoreRequest {
  store: Store;
  st: Doc;
  basePath: string;
  viaDomain: boolean;
  /** "store": loja com carrinho e checkout; "catalog": só catálogo, pedido pelo WhatsApp (11.01 sem a 12.01) */
  mode: StorefrontMode;
  access: StoreAccess;
  cartToken: string | null;
  accent: string;
  onAccent: string;
}

/** Loja da requisição (endereço /loja/<endereço> ou domínio próprio), com acesso e carrinho — uma leitura por requisição. */
export const loadStore = cache(async (ref: string): Promise<StoreRequest | null> => {
  await ensureBootstrap();
  const store = getStore();
  const r = await resolveStore(store, ref);
  if (!r) return null;
  const company = await store.get("companies", r.st.companyId);
  // empresa inativa ou suspensa pelo contrato: a vitrine sai do ar (pedidos e histórico preservados)
  if (!company || company.status === "inactive" || company.status === "suspended") return null;
  // comércio digital desligado na empresa: a vitrine sai do ar junto
  if (!(await isFeatureOn(store, r.st.companyId, null, "comercioDigital", featureDefaultFor("comercioDigital", company.kind)))) return null;
  // habilitação (docs/modulos): sem o módulo a vitrine sai do ar; em desligamento ou consulta histórica ela fica em pausa —
  // nenhum carrinho ou pedido novo, mas o cliente continua acompanhando o pedido já feito
  const { applyDueTransitions } = await import("@/domain/licensing/due");
  await applyDueTransitions(store, r.st.companyId);
  // Catálogo público (11.01): sem a Loja virtual, a vitrine funciona só como catálogo (sem carrinho, pedido pelo
  // WhatsApp). Com a Loja virtual, tudo como sempre foi — a Loja já inclui o catálogo.
  const doc = await loadCompanyModules(store, r.st.companyId);
  const sm = storefrontMode(decide(doc, "ecommerce.loja", company.kind ?? "retail").level, decide(doc, "ecommerce.catalogo", company.kind ?? "retail").level);
  if (!sm) return null;
  const { mode, level } = sm;
  const jar = await cookies();
  const baseAccess = storeAccess(r.st, jar.get(previewCookieName(r.st.id))?.value);
  const access: StoreAccess = level === "full" || baseAccess === "closed" ? baseAccess : "paused";
  const raw = jar.get(cartCookieName(r.st.id))?.value ?? null;
  const theme = themeOf(r.st);
  return { store, st: r.st, basePath: r.basePath, viaDomain: r.viaDomain, mode, access, cartToken: raw && /^[0-9a-f]{32}$/.test(raw) ? raw : null, accent: theme.accentColor, onAccent: onAccent(theme.accentColor) };
});

/** Exige loja visível (publicada, ou em prévia pelo ERP). Pausada só mostra o aviso da pausa (no layout). */
export async function requireStore(ref: string): Promise<StoreRequest> {
  const s = await loadStore(ref);
  if (!s || s.access === "closed") notFound();
  return s;
}

/** Carrinho e checkout só existem no modo loja: no modo catálogo o pedido vai pelo WhatsApp. */
export async function requireCheckoutStore(ref: string): Promise<StoreRequest> {
  const s = await requireStore(ref);
  if (s.mode === "catalog") notFound();
  return s;
}

/** IP do cliente (limite de pedidos não pagos por acesso). */
export async function clientIp(): Promise<string | null> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || null;
}

export async function userAgent(): Promise<string | null> {
  return (await headers()).get("user-agent");
}

export const money = (c: number | null | undefined) => ((c ?? 0) / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
