import { detId, isConflict } from "@/lib/db";
import { BusinessError } from "@/lib/core/errors";
import type { Ctx } from "@/lib/core/ctx";
import { nowIso } from "@/lib/dates";

/**
 * Trava de transmissão dos documentos de transporte (MDF-e, CT-e): uma linha em `operations` com id fixo por
 * (documento, tentativa). Dois cliques (ou duas abas) na mesma tentativa → só um transmite; o outro recebe
 * "em andamento". Mesmo padrão do envio de NF-e (fiscal/service.ts, claimSend).
 */
const CLAIM_STALE_MS = 5 * 60 * 1000;

export async function claimOnce(ctx: Ctx, o: { type: string; entityType: string; entityId: string; busy: string }, ...parts: Array<string | number>) {
  const { type, entityType, entityId } = o;
  const id = detId(type, entityId, ...parts);
  const busy = () => new BusinessError(o.busy);
  try {
    await ctx.store.create("operations", { companyId: ctx.companyId, type, status: "running", entityType, entityId, createdBy: ctx.user.id, result: { claimedAt: nowIso() } }, id);
    return id;
  } catch (e) {
    if (!isConflict(e)) throw e;
  }
  // tentativa anterior com a mesma chave terminou sem transmitir (erro antes do envio) ou parou: retomada única
  const claim = await ctx.store.get("operations", id);
  if (!claim) throw busy();
  const claimedAt = new Date(String(claim.result?.claimedAt ?? claim.createdAt ?? "")).getTime();
  if (claim.status === "running" && Number.isFinite(claimedAt) && Date.now() - claimedAt < CLAIM_STALE_MS) throw busy();
  const n = Number(claim.result?.retakes ?? 0) + 1;
  try {
    await ctx.store.create("operations", { companyId: ctx.companyId, type: `${type}_retake`, status: "done", entityType, entityId, createdBy: ctx.user.id, result: { from: claim.status } }, detId(`${type}_retake`, entityId, ...parts, n));
  } catch (e) {
    if (!isConflict(e)) throw e;
    throw busy();
  }
  await ctx.store.update("operations", id, { status: "running", result: { ...(claim.result ?? {}), claimedAt: nowIso(), retakes: n } });
  return id;
}

export async function releaseClaim(ctx: Ctx, claimId: string, status: "done" | "failed") {
  await ctx.store.update("operations", claimId, { status }).catch(() => undefined);
}

/** A transmissão (type, documento, tentativa) ainda está em andamento? Consulta e descarte esperam por ela. */
export async function claimRunning(ctx: Ctx, type: string, entityId: string, ...parts: Array<string | number>): Promise<boolean> {
  const claim = await ctx.store.get("operations", detId(type, entityId, ...parts));
  if (!claim || claim.status !== "running") return false;
  const claimedAt = new Date(String(claim.result?.claimedAt ?? claim.createdAt ?? "")).getTime();
  return Number.isFinite(claimedAt) && Date.now() - claimedAt < CLAIM_STALE_MS;
}
