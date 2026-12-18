"use client";

import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Field, FormGrid, Input, Select } from "@/components/ui/form";
import { recordConsentAction } from "../grupo3-actions";

type Opt = { value: string; label: string };

/** Registro de aceite/recusa (24.22). */
export function ConsentForm({ customerId, purposes, channels, sources }: { customerId: string; purposes: Opt[]; channels: Opt[]; sources: Opt[] }) {
  return (
    <ActionForm action={recordConsentAction.bind(null, customerId)} className="space-y-3" resetOnSuccess>
      {({ pending, error }) => (
        <>
          <FormGrid cols={2}>
            <Field label="Finalidade" htmlFor="cs-purpose"><Select id="cs-purpose" name="purpose" required options={purposes} /></Field>
            <Field label="Canal" htmlFor="cs-channel"><Select id="cs-channel" name="channel" required options={channels} /></Field>
            <Field label="Decisão do cliente" htmlFor="cs-granted"><Select id="cs-granted" name="granted" required options={[{ value: "1", label: "Aceitou" }, { value: "0", label: "Recusou / revogou" }]} /></Field>
            <Field label="Origem" htmlFor="cs-source"><Select id="cs-source" name="source" required options={sources} /></Field>
            <Field label="Observação" htmlFor="cs-note" className="sm:col-span-2"><Input id="cs-note" name="note" maxLength={300} placeholder="Ex.: pediu no balcão em 18/12" /></Field>
          </FormGrid>
          {error && <p role="alert" className="text-sm text-danger-700">{error}</p>}
          <SubmitButton pending={pending} size="sm">Registrar</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
