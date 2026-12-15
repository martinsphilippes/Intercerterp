import { NextResponse, type NextRequest } from "next/server";
import { syncOfflineBatch } from "@/domain/pdv-offline";
import { errorResponse, json, offlineSession, sameOriginJson } from "../_lib";

/** Envio das vendas feitas sem internet (até 20 por vez, cada uma idempotente pela chave gerada no aparelho). */
export async function POST(req: NextRequest) {
  const bad = sameOriginJson(req);
  if (bad) return bad;
  const s = await offlineSession();
  if (s instanceof NextResponse) return s;
  const body = (await req.json().catch(() => null)) as { sales?: unknown } | null;
  if (!body || !Array.isArray(body.sales)) return json({ error: "Envie a lista de vendas." }, 400);
  try {
    return json({ results: await syncOfflineBatch(s.ctx, body.sales) });
  } catch (e) {
    return errorResponse(e, "sincronizar");
  }
}
