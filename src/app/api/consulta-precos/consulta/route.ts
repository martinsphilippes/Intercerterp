import { type NextRequest } from "next/server";
import { deviceLookup } from "@/domain/price-check";
import { clientIp, json, requireDevice } from "../_lib";

/** Consulta de um código lido no terminal. Só para o aparelho pareado; só a filial dele. */
export async function GET(req: NextRequest) {
  const d = await requireDevice(req);
  if (d instanceof Response) return d;
  const code = req.nextUrl.searchParams.get("codigo") ?? "";
  try {
    const r = await deviceLookup(d.store, d.device, code, { ip: clientIp(req) });
    return json(r, "code" in r && r.code === "rate_limited" ? 429 : 200);
  } catch (e) {
    // nunca registrar o token; o código consultado não é dado pessoal
    console.error("[consulta-precos] falha na consulta", e instanceof Error ? e.message : "erro");
    return json({ found: false, message: "Não foi possível consultar agora. Tente de novo." }, 500);
  }
}
