import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { requireApiSession } from "@/lib/server/session";
import { BusinessError, PermissionError } from "@/lib/core/errors";
import { PDV_OFFLINE_MODULE } from "@/domain/pdv-offline";

/** Respostas do PDV sem internet: nada em cache intermediário (o aparelho guarda o que precisa no IndexedDB). */
export const NO_STORE = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

export function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/** Sessão do ERP com o módulo do PDV sem internet habilitado (gravação). */
export async function offlineSession() {
  return requireApiSession("json", { modules: [PDV_OFFLINE_MODULE], level: "full", surface: "api pdv-offline" });
}

/** Só JSON do próprio site (sem formulário de outro site). */
export function sameOriginJson(req: NextRequest): NextResponse | null {
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) return json({ error: "Requisição inválida." }, 415);
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin) return json({ error: "Origem não permitida." }, 403);
  return null;
}

export function errorResponse(e: unknown, what: string) {
  if (e instanceof PermissionError) return json({ error: "Sem permissão para vender sem internet. Peça ao administrador a permissão “PDV sem internet”." }, 403);
  if (e instanceof BusinessError) return json({ error: e.message, code: e.code }, 400);
  console.error(`[pdv-offline] falha: ${what}`, e instanceof Error ? e.message : "erro");
  return json({ error: "Não foi possível concluir agora. Tente de novo." }, 500);
}
