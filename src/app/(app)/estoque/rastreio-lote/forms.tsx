"use client";

import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { saveLotPolicyAction } from "./actions";

export function LotPolicyForm({ policy }: { policy: "fefo" | "fifo" }) {
  const next = policy === "fifo" ? "fefo" : "fifo";
  return (
    <ActionForm action={saveLotPolicyAction} confirm={`Mudar a saída automática dos lotes para ${next === "fifo" ? "ordem de chegada (FIFO)" : "vencimento (FEFO)"}? Vale para as próximas saídas da empresa toda.`}>
      <input type="hidden" name="policy" value={next} />
      <Button type="submit" size="sm">{next === "fifo" ? "Usar FIFO (chegou primeiro, sai primeiro)" : "Voltar para FEFO (vence primeiro, sai primeiro)"}</Button>
    </ActionForm>
  );
}
