import { type NextRequest } from "next/server";
import { deviceCookie, isSecure, json } from "../_lib";

/** "Esquecer este aparelho" no próprio terminal: apaga o cookie (o registro continua na administração até ser revogado). */
export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin) return json({ error: "Origem não permitida." }, 403);
  return deviceCookie(json({ ok: true }), null, isSecure(req));
}
