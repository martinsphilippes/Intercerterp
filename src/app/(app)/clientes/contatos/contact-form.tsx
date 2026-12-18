"use client";

import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Checkbox, Field, FormGrid, Input } from "@/components/ui/form";
import { saveContactAction } from "../grupo3-actions";

export interface ContactFormValue {
  ownerType: "customer" | "supplier";
  ownerId: string;
  ownerName: string;
  index: number | null;
  name?: string;
  role?: string | null;
  email?: string | null;
  phone?: string | null;
  billing?: boolean;
  notes?: string | null;
}

/** Inclusão/alteração de contato (01.17) — grava na lista de contatos do cliente ou do fornecedor. */
export function ContactForm({ value }: { value: ContactFormValue }) {
  return (
    <ActionForm action={saveContactAction} className="space-y-4" resetOnSuccess={value.index == null}>
      {({ pending, error }) => (
        <>
          <input type="hidden" name="ownerType" value={value.ownerType} />
          <input type="hidden" name="ownerId" value={value.ownerId} />
          {value.index != null && <input type="hidden" name="index" value={String(value.index)} />}
          <p className="text-sm text-slate-600">
            {value.ownerType === "customer" ? "Cliente" : "Fornecedor"}: <b>{value.ownerName}</b>
          </p>
          <FormGrid cols={2}>
            <Field label="Nome" required htmlFor="ct-name">
              <Input id="ct-name" name="name" required maxLength={120} defaultValue={value.name ?? ""} />
            </Field>
            <Field label="Cargo" htmlFor="ct-role">
              <Input id="ct-role" name="role" maxLength={60} defaultValue={value.role ?? ""} placeholder="Ex.: Compras, Financeiro" />
            </Field>
            <Field label="E-mail" htmlFor="ct-email">
              <Input id="ct-email" name="email" type="email" maxLength={200} defaultValue={value.email ?? ""} />
            </Field>
            <Field label="Telefone" htmlFor="ct-phone" hint="DDD + número.">
              <Input id="ct-phone" name="phone" inputMode="tel" maxLength={20} defaultValue={value.phone ?? ""} />
            </Field>
            <Field label="Observação" htmlFor="ct-notes" className="sm:col-span-2">
              <Input id="ct-notes" name="notes" maxLength={300} defaultValue={value.notes ?? ""} />
            </Field>
          </FormGrid>
          {value.ownerType === "customer" && (
            <Checkbox name="billing" value="1" defaultChecked={Boolean(value.billing)} label="Contato de cobrança (a régua de cobrança usa este e-mail)" />
          )}
          {error && <p role="alert" className="text-sm text-danger-700">{error}</p>}
          <SubmitButton pending={pending}>{value.index == null ? "Incluir contato" : "Salvar contato"}</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
