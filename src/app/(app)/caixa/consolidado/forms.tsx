"use client";

import { Printer } from "lucide-react";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { registerDayClosingAction, revokeDayClosingAction } from "./actions";

export function PrintButton() {
  return (
    <Button type="button" onClick={() => window.print()} className="print:hidden">
      <Printer className="size-4" /> Imprimir
    </Button>
  );
}

export function RegisterClosingForm({ from, to, branchId }: { from: string; to: string; branchId: string }) {
  return (
    <ActionForm action={registerDayClosingAction} confirm="Registrar o fechamento consolidado deste período? Ele fica gravado e auditado; para trocar, será preciso revogar com motivo." className="flex flex-wrap items-end gap-2 print:hidden">
      <input type="hidden" name="from" value={from} />
      <input type="hidden" name="to" value={to} />
      <input type="hidden" name="branchId" value={branchId} />
      <Input name="notes" placeholder="Observação (opcional)" maxLength={500} className="w-64" />
      <Button type="submit" variant="primary">Registrar fechamento consolidado</Button>
    </ActionForm>
  );
}

export function RevokeClosingForm({ id }: { id: string }) {
  return (
    <ActionForm action={revokeDayClosingAction.bind(null, id)} confirm="Revogar este fechamento consolidado? O registro fica no histórico." className="flex items-end gap-2 print:hidden">
      <Input name="reason" placeholder="Motivo da revogação" maxLength={300} required minLength={5} className="w-52" />
      <Button type="submit" size="sm" variant="danger">Revogar</Button>
    </ActionForm>
  );
}
