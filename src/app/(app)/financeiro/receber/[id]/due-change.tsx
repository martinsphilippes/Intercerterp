"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Checkbox, Field, FormGrid, Input, Select } from "@/components/ui/form";
import { postponeTitleAction } from "../grupo3-actions";

/** Prorrogação de vencimento de todas as parcelas em aberto (19.15). */
export function PostponeForm({ titleId, openCount }: { titleId: string; openCount: number }) {
  const [mode, setMode] = useState<"days" | "date">("days");
  return (
    <ActionForm action={postponeTitleAction.bind(null, titleId)} className="space-y-3" resetOnSuccess confirm={`Alterar o vencimento de ${openCount} parcela(s) em aberto?`}>
      {({ pending, error }) => (
        <>
          <FormGrid cols={3}>
            <Field label="Como" htmlFor="pp-mode"><Select id="pp-mode" name="mode" value={mode} onChange={(e) => setMode(e.target.value === "date" ? "date" : "days")} options={[{ value: "days", label: "Somar dias" }, { value: "date", label: "Nova data da 1ª parcela" }]} /></Field>
            {mode === "days" ? (
              <Field label="Dias" htmlFor="pp-days"><Input id="pp-days" name="days" type="number" min={1} max={365} required defaultValue="30" /></Field>
            ) : (
              <Field label="Nova data" htmlFor="pp-date" hint="As demais mantêm o intervalo."><Input id="pp-date" name="firstDate" type="date" required /></Field>
            )}
            <Field label="Motivo" htmlFor="pp-reason"><Input id="pp-reason" name="reason" required minLength={3} maxLength={300} placeholder="Ex.: acordo com o cliente" /></Field>
          </FormGrid>
          <Checkbox name="notifyCustomer" value="1" label="Avisar o cliente por e-mail (só se ele aceitou lembretes de cobrança por e-mail)" />
          {error && <p role="alert" className="text-sm text-danger-700">{error}</p>}
          <SubmitButton pending={pending} size="sm">Prorrogar vencimento</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
