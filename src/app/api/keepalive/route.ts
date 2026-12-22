import { NextResponse, type NextRequest } from "next/server";
import { getStore } from "@/lib/db";
import { dbOutageOf, outageLogLine } from "@/lib/db/outage";
import { unscoped } from "@/lib/db/scoped-store";
import { getSetting, setSetting } from "@/lib/core/settings";
import { runProductionEmittersOnce } from "@/domain/maintenance/production-emitters-census";
import { runModuleContractCensusOnce } from "@/domain/maintenance/module-contract-census";

/**
 * Sinal diário do banco (Vercel Cron, vercel.json): uma leitura e uma gravação mínimas, com o horário do último sinal em
 * parâmetros da plataforma ("keepalive"). Protegida por CRON_SECRET como o executor de tarefas.
 *
 * É um MONITOR: banco fora do ar, sem acesso ou limitado pelo plano responde 503 e fica registrado nos logs da Vercel
 * no mesmo dia. No Postgres não há pausa por inatividade a evitar (o banco adormece ocioso e acorda na consulta
 * seguinte).
 */
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret && process.env.NODE_ENV === "production") return new NextResponse("Defina CRON_SECRET no servidor.", { status: 503 });
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) return new NextResponse("Não autorizado", { status: 401 });
  const store = unscoped(getStore());
  const at = new Date().toISOString();
  try {
    const before = await getSetting<{ at?: string; count?: number } | null>(store, "platform", null, "keepalive", null);
    await setSetting(store, "platform", null, "keepalive", { at, count: (before?.count ?? 0) + 1 });
    // contagens únicas, só de leitura, autorizadas para a madrugada de 23/12/2026 (retiradas depois)
    await runProductionEmittersOnce(store);
    await runModuleContractCensusOnce(store);
    return NextResponse.json({ ok: true, at, previous: before?.at ?? null });
  } catch (e) {
    // banco fora do ar, sem acesso ou limitado pelo plano: fica nos logs da Vercel, dizendo onde olhar
    const outage = dbOutageOf(e);
    console.error(`[keepalive] ${outageLogLine(outage)}`, e);
    return NextResponse.json({ ok: false, at, outage: outage?.kind ?? null, error: String((e as Error)?.message ?? e) }, { status: 503 });
  }
}
