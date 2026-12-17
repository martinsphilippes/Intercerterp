"use server";

import { runAction, fint, fstr } from "@/lib/server/action";
import { BusinessError } from "@/lib/core/errors";
import { parseMoney } from "@/lib/money";
import { deleteBudget, saveBudget } from "@/domain/finance-plus";

/** Grava o orçamento anual de uma categoria (18.30). */
export async function saveBudgetAction(fd: FormData) {
  return runAction({ entitlement: "financeiro.relatorios", action: "saveBudgetAction", module: "finance", op: "edit", revalidate: ["/financeiro/orcamento"] }, async (s) => {
    const months: number[] = [];
    try {
      const all = fstr(fd, "all");
      for (let m = 1; m <= 12; m++) months.push(parseMoney(fstr(fd, `m${m}`) || all));
    } catch {
      throw new BusinessError("Valor inválido no orçamento.");
    }
    await saveBudget(s.ctx, { year: fint(fd, "year"), categoryId: fstr(fd, "categoryId"), months });
    return { ok: true as const, message: "Orçamento gravado." };
  });
}

export async function deleteBudgetAction(id: string) {
  return runAction({ entitlement: "financeiro.relatorios", action: "deleteBudgetAction", module: "finance", op: "edit", revalidate: ["/financeiro/orcamento"] }, async (s) => {
    await deleteBudget(s.ctx, id);
    return { ok: true as const, message: "Orçamento da categoria removido." };
  });
}
