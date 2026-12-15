import { NextResponse, type NextRequest } from "next/server";
import { buildOfflinePackage } from "@/domain/pdv-offline";
import { errorResponse, json, offlineSession } from "../_lib";

/** Pacote do terminal para vender sem internet (itens com preço da filial, promoções, balança e meios aceitos). */
export async function GET(req: NextRequest) {
  const s = await offlineSession();
  if (s instanceof NextResponse) return s;
  const terminalId = req.nextUrl.searchParams.get("terminal") ?? "";
  if (!terminalId) return json({ error: "Informe o terminal." }, 400);
  try {
    return json(await buildOfflinePackage(s.ctx, terminalId));
  } catch (e) {
    return errorResponse(e, "pacote");
  }
}
