"use client";

import { useState } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Select, Input } from "@/components/ui/form";
import { manifestDfeAction } from "./actions";

const OPTIONS = [
  { value: "ciencia", label: "Ciência da operação" },
  { value: "confirmacao", label: "Confirmação da operação" },
  { value: "desconhecimento", label: "Desconhecimento da operação" },
  { value: "nao_realizada", label: "Operação não realizada" },
];

/** Manifestação do destinatário (03.04): escolhe o evento; "não realizada" pede justificativa. */
export function ManifestForm({ id }: { id: string }) {
  const [kind, setKind] = useState("ciencia");
  return (
    <ActionForm action={manifestDfeAction} className="flex flex-wrap items-center justify-end gap-2" confirm="Registrar esta manifestação na SEFAZ em nome da loja? É um evento fiscal e não pode ser desfeito.">
      {({ pending }) => (
        <>
          <input type="hidden" name="id" value={id} />
          <Select name="kind" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Manifestação" options={OPTIONS} />
          {kind === "nao_realizada" && <Input name="justification" minLength={15} maxLength={255} required placeholder="Justificativa (15 a 255 caracteres)" aria-label="Justificativa" />}
          <Button type="submit" size="sm" variant="secondary" disabled={pending}>Manifestar</Button>
        </>
      )}
    </ActionForm>
  );
}
