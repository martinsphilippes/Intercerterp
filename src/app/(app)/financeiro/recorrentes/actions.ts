"use server";

import { runAction, fint, fopt, fstr } from "@/lib/server/action";
import { BusinessError } from "@/lib/core/errors";
import { parseMoney } from "@/lib/money";
import { generateRecurring, saveRecurring, setRecurringActive } from "@/domain/finance-plus";

const RV = ["/financeiro/recorrentes", "/financeiro/receber", "/financeiro/pagar", "/financeiro/fluxo-caixa"];
const money = (v: string) => {
  try {
    return parseMoney(v);
  } catch {
    throw new BusinessError("Valor inválido.");
  }
};

/** Cria ou altera um modelo de cobrança recorrente (18.07). */
export async function saveRecurringAction(id: string | null, fd: FormData) {
  return runAction({ entitlement: "financeiro.fluxo_caixa", action: "saveRecurringAction", module: "finance", op: "edit", requireBranch: true, revalidate: RV }, async (s) => {
    const kind = fstr(fd, "kind") as "receivable" | "payable";
    await saveRecurring(s.ctx, id, {
      kind,
      partyName: fstr(fd, "partyName"),
      description: fstr(fd, "description"),
      amount: money(fstr(fd, "amount")),
      dueDay: fint(fd, "dueDay"),
      startMonth: fstr(fd, "startMonth"),
      endMonth: fopt(fd, "endMonth"),
      categoryId: fopt(fd, "categoryId"),
      costCenterId: fopt(fd, "costCenterId"),
    });
    return { ok: true as const, message: id ? "Cobrança recorrente alterada." : "Cobrança recorrente criada." };
  });
}

/** Encerra (motivo obrigatório) ou reativa um modelo. */
export async function setRecurringActiveAction(id: string, active: boolean, fd: FormData) {
  return runAction({ entitlement: "financeiro.fluxo_caixa", action: "setRecurringActiveAction", module: "finance", op: "edit", revalidate: RV }, async (s) => {
    await setRecurringActive(s.ctx, id, active, fopt(fd, "reason"));
    return { ok: true as const, message: active ? "Cobrança reativada." : "Cobrança encerrada: não gera mais títulos." };
  });
}

/** Gera os títulos do mês (não duplica o que já foi gerado). */
export async function generateRecurringAction(fd: FormData) {
  return runAction({ entitlement: "financeiro.fluxo_caixa", action: "generateRecurringAction", module: "finance", op: "edit", requireBranch: true, revalidate: RV }, async (s) => {
    const r = await generateRecurring(s.ctx, fstr(fd, "month"));
    const parts = [`${r.created.length} título(s) gerado(s)`];
    if (r.skipped.length) parts.push(`${r.skipped.length} já existiam`);
    if (r.errors.length) parts.push(`${r.errors.length} com erro: ${r.errors.map((e) => `${e.description} (${e.error})`).join("; ")}`);
    return { ok: true as const, message: parts.join(" · ") + "." };
  });
}
