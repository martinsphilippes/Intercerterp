import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { getStore } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { ensureBootstrap } from "@/lib/server/bootstrap";
import { PRICE_CHECK_COOKIE, deviceFromToken, moduleOpen } from "@/domain/price-check";

/** Cabeçalhos de toda resposta do terminal: nada em cache, nada embutível em outro site. */
export const NO_STORE = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" };

export function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export function clientIp(req: NextRequest): string | null {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || null;
}

/** Cookie do aparelho: httpOnly, SameSite=Strict, Secure fora do localhost, válido por 1 ano (a revogação é no servidor). */
export function deviceCookie(res: NextResponse, token: string | null, secure: boolean) {
  res.cookies.set(PRICE_CHECK_COOKIE, token ?? "", { httpOnly: true, secure, sameSite: "strict", path: "/", maxAge: token ? 365 * 24 * 3600 : 0 });
  return res;
}

export const isSecure = (req: NextRequest) => req.nextUrl.protocol === "https:" || (req.headers.get("x-forwarded-proto") ?? "") === "https";

/** Aparelho pareado e ativo, com a empresa contratante ativa e o módulo contratado. */
export async function requireDevice(req: NextRequest): Promise<{ store: Store; device: Doc } | NextResponse> {
  await ensureBootstrap();
  const store = getStore();
  const device = await deviceFromToken(store, req.cookies.get(PRICE_CHECK_COOKIE)?.value);
  if (!device) return json({ error: "Aparelho não pareado ou revogado.", code: "unpaired" }, 401);
  if (!(await moduleOpen(store, device.companyId))) return json({ error: "Consulta de preços indisponível para esta loja.", code: "module_disabled" }, 403);
  return { store, device };
}
