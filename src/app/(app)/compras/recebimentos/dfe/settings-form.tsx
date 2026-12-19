"use client";

import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Checkbox, Field, Select } from "@/components/ui/form";
import { saveDfeSettingsAction } from "./actions";

/** Configuração das notas recebidas da filial: caminho, ambiente da consulta e busca automática diária (começa desligada). */
export function DfeSettingsForm({ path, environment, daily, focusAvailable }: { path: "auto" | "focus"; environment: "producao" | "homologacao" | null; daily: boolean; focusAvailable: boolean }) {
  return (
    <ActionForm action={saveDfeSettingsAction} className="grid gap-3 md:grid-cols-3">
      {({ pending }) => (
        <>
          <Field label="Caminho da consulta" hint="O padrão é direto na SEFAZ, com o certificado A1 do cofre, sem provedor.">
            <Select
              name="path"
              defaultValue={path}
              options={[
                { value: "auto", label: "Direto na SEFAZ (padrão)" },
                { value: "focus", label: focusAvailable ? "Focus NFe" : "Focus NFe (não configurada nesta filial)", disabled: !focusAvailable && path !== "focus" },
              ]}
            />
          </Field>
          <Field label="Ambiente da consulta" hint="Nota de fornecedor de verdade só existe em produção. Consultar não emite nem altera nada.">
            <Select
              name="environment"
              defaultValue={environment ?? ""}
              options={[
                { value: "", label: "O mesmo da configuração fiscal" },
                { value: "producao", label: "Produção" },
                { value: "homologacao", label: "Homologação (teste)" },
              ]}
            />
          </Field>
          <div className="flex flex-col justify-between gap-2">
            <Checkbox name="daily" defaultChecked={daily} label="Buscar sozinho uma vez por dia (opcional)" />
            <SubmitButton pending={pending} variant="secondary">Salvar</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}
