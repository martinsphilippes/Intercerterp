import { type NextRequest } from "next/server";
import { getStore, sha256 } from "@/lib/db";
import { ensureBootstrap } from "@/lib/server/bootstrap";
import { BusinessError } from "@/lib/core/errors";
import { pairDevice } from "@/domain/price-check";
import { clientIp, deviceCookie, isSecure, json } from "../_lib";

/**
 * Pareamento do terminal de consulta de preços: o aparelho envia o código de uso único gerado na administração e recebe
 * o cookie do aparelho. Só aceita JSON do próprio site (sem formulário de outro site).
 */
export async function POST(req: NextRequest) {
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) return json({ error: "Requisição inválida." }, 415);
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin) return json({ error: "Origem não permitida." }, 403);
  await ensureBootstrap();
  const body = (await req.json().catch(() => null)) as { code?: unknown } | null;
  const ip = clientIp(req);
  try {
    const store = getStore();
    const { token, device } = await pairDevice(store, { code: String(body?.code ?? ""), origin: sha256(ip ?? "sem-ip"), ip, userAgent: req.headers.get("user-agent") });
    return deviceCookie(json({ ok: true, name: device.name }), token, isSecure(req));
  } catch (e) {
    if (e instanceof BusinessError) return json({ error: e.message, code: e.code }, e.code === "rate_limited" ? 429 : e.code === "module_disabled" ? 403 : 400);
    console.error("[consulta-precos] falha no pareamento", e instanceof Error ? e.message : "erro");
    return json({ error: "Não foi possível parear agora. Tente de novo." }, 500);
  }
}
