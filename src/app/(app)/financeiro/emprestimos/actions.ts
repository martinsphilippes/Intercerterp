"use server";

import { runAction, fint, fopt, fstr } from "@/lib/server/action";
import { BusinessError } from "@/lib/core/errors";
import { parseBps, parseMoney } from "@/lib/money";
import { registerLoan } from "@/domain/finance-plus";

/** Registra um empréstimo ou financiamento (18.32): tabela Price/SAC e títulos a pagar. */
export async function registerLoanAction(fd: FormData) {
  return runAction({ entitlement: "financeiro.fluxo_caixa", action: "registerLoanAction", module: "finance", op: "edit", requireBranch: true, revalidate: ["/financeiro/emprestimos", "/financeiro/pagar", "/financeiro/fluxo-caixa"] }, async (s) => {
    let principal: number, rate: number;
    try {
      principal = parseMoney(fstr(fd, "principal"));
      rate = parseBps(fstr(fd, "rate"));
    } catch {
      throw new BusinessError("Valor ou taxa inválidos.");
    }
    await registerLoan(s.ctx, {
      lender: fstr(fd, "lender"),
      description: fopt(fd, "description"),
      principal,
      monthlyRateBps: rate,
      months: fint(fd, "months"),
      system: fstr(fd, "system") as "price" | "sac",
      firstDue: fstr(fd, "firstDue"),
      contractDate: fopt(fd, "contractDate"),
      accountId: fopt(fd, "accountId"),
      principalCategoryId: fstr(fd, "principalCategoryId"),
      interestCategoryId: fopt(fd, "interestCategoryId"),
      idemKey: `loan:${fstr(fd, "_idem") || crypto.randomUUID()}`,
    });
    return { ok: true as const, message: "Empréstimo registrado: as parcelas já estão em contas a pagar." };
  });
}
