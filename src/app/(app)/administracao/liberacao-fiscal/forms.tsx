"use client";

import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/form";
import { releaseProductionAction, revokeProductionAction } from "./actions";

export function ReleaseForm({ branchId, model, label, disabled }: { branchId: string; model: "nfe" | "nfce"; label: string; disabled?: boolean }) {
  return (
    <ActionForm action={releaseProductionAction} className="space-y-3" confirm={`Testar a conexão agora e liberar a produção da ${label} nesta filial?`}>
      <input type="hidden" name="branchId" value={branchId} />
      <input type="hidden" name="model" value={model} />
      {model === "nfce" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Contador que deu o OK" required hint="Nome de quem confirmou que a loja pode emitir NFC-e de produção.">
            <Input name="accountantName" maxLength={200} required />
          </Field>
          <Field label="Data do OK" required>
            <Input name="accountantOkDate" type="date" required />
          </Field>
        </div>
      )}
      <Field label="Observação" hint="Opcional. Fica no registro da liberação.">
        <Input name="note" maxLength={500} />
      </Field>
      <Button type="submit" variant="primary" disabled={disabled}>Testar conexão e liberar a {label}</Button>
    </ActionForm>
  );
}

export function RevokeForm({ branchId, model, label }: { branchId: string; model: "nfe" | "nfce"; label: string }) {
  return (
    <ActionForm action={revokeProductionAction} className="space-y-3" confirm={`Revogar a liberação da ${label}? A emissão em produção volta a ser recusada nesta filial.`}>
      <input type="hidden" name="branchId" value={branchId} />
      <input type="hidden" name="model" value={model} />
      <Field label="Motivo da revogação" required>
        <Textarea name="reason" rows={2} maxLength={500} required minLength={5} />
      </Field>
      <Button type="submit" variant="danger">Revogar a {label}</Button>
    </ActionForm>
  );
}
