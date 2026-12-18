"use client";

import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { savePixSecretAction } from "./actions";

/** Campo só de escrita: o valor digitado vai cifrado ao cofre e o formulário é limpo. */
export function PixSecretForm({ kind, label, branchAvailable }: { kind: string; label: string; branchAvailable: boolean }) {
  return (
    <ActionForm action={savePixSecretAction} className="flex flex-wrap items-end gap-2" resetOnSuccess>
      {({ pending }) => (
        <>
          <input type="hidden" name="kind" value={kind} />
          <Input name="value" type="password" autoComplete="new-password" placeholder={label} aria-label={label} className="min-w-64 flex-1" required />
          {branchAvailable && <Select name="scope" aria-label="Vale para" options={[{ value: "company", label: "Toda a empresa" }, { value: "branch", label: "Só esta filial" }]} />}
          <Button type="submit" size="sm" disabled={pending}>Gravar cifrado</Button>
        </>
      )}
    </ActionForm>
  );
}
