import { NextResponse, type NextRequest } from "next/server";
import { offlinePackageStatus } from "@/domain/pdv-offline";
import { errorResponse, json, offlineSession } from "../_lib";

/** Situação do preparo guardado no aparelho: o PDV sem internet confere a cada contato e descarta o preparo revogado. */
export async function GET(req: NextRequest) {
  const s = await offlineSession();
  if (s instanceof NextResponse) return s;
  const terminalId = req.nextUrl.searchParams.get("terminal") ?? "";
  const packageId = req.nextUrl.searchParams.get("pacote") ?? "";
  if (!terminalId || !packageId) return json({ error: "Informe o terminal e o pacote." }, 400);
  try {
    return json(await offlinePackageStatus(s.ctx, terminalId, packageId));
  } catch (e) {
    return errorResponse(e, "situacao");
  }
}
