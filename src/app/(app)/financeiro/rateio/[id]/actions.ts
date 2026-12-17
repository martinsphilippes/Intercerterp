"use server";

import { runAction, fopt, fstr } from "@/lib/server/action";
import { BusinessError } from "@/lib/core/errors";
import { parseBps } from "@/lib/money";
import { setTitleAllocation } from "@/domain/finance-plus";

/** Grava o rateio do título entre centros de custo (18.28); tudo vazio remove o rateio. */
export async function setAllocationAction(titleId: string, fd: FormData) {
  return runAction({ entitlement: "financeiro.relatorios", action: "setAllocationAction", module: "finance", op: "edit", revalidate: [`/financeiro/rateio/${titleId}`, "/financeiro/resultado-centros"] }, async (s) => {
    const rows: Array<{ costCenterId: string | null; bps: number }> = [];
    try {
      for (let i = 0; i < 20; i++) {
        const cc = fopt(fd, `cc${i}`);
        const p = fstr(fd, `p${i}`);
        if (cc || p) rows.push({ costCenterId: cc, bps: parseBps(p) });
      }
    } catch {
      throw new BusinessError("Percentual inválido.");
    }
    const t = await setTitleAllocation(s.ctx, titleId, rows, fopt(fd, "reason"));
    return { ok: true as const, message: t.allocations ? "Rateio gravado." : "Rateio removido: vale o centro de custo do título." };
  });
}
