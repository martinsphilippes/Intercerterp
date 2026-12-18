"use client";

import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { shipmentReturnAction } from "./actions";

/** Registro do retorno da remessa: data, chave da nota de retorno (opcional) e observação. */
export function ReturnForm({ documentId, today }: { documentId: string; today: string }) {
  return (
    <ActionForm action={shipmentReturnAction} className="flex flex-wrap items-center justify-end gap-2">
      {({ pending }) => (
        <>
          <input type="hidden" name="documentId" value={documentId} />
          <Input type="date" name="returnedAt" defaultValue={today} max={today} required aria-label="Data do retorno" />
          <Input name="returnKey" inputMode="numeric" maxLength={54} placeholder="Chave da nota de retorno (opcional)" aria-label="Chave da nota de retorno" />
          <Input name="note" maxLength={300} placeholder="Observação" aria-label="Observação" />
          <Button type="submit" size="sm" disabled={pending}>Registrar retorno</Button>
        </>
      )}
    </ActionForm>
  );
}
