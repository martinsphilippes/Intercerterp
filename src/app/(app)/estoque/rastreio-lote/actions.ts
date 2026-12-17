"use server";

import { runAction, fstr } from "@/lib/server/action";
import { saveLotPolicy } from "@/domain/stock-analysis";

/** Regra de saída automática dos lotes (FEFO ou FIFO), 10.29. */
export async function saveLotPolicyAction(fd: FormData) {
  return runAction({ entitlement: "estoque.lotes", action: "saveLotPolicyAction", module: "stock", op: "edit", revalidate: ["/estoque/rastreio-lote"] }, async (s) => {
    const p = await saveLotPolicy(s.ctx, fstr(fd, "policy"));
    return { ok: true as const, message: p === "fifo" ? "Lotes saem por ordem de chegada (FIFO)." : "Lotes saem pelo vencimento (FEFO)." };
  });
}
