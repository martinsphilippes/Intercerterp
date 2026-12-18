"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Field, FormGrid, Input, Select, Textarea } from "@/components/ui/form";
import { saveCollectionRuleAction } from "../grupo3-actions";

type Opt = { value: string; label: string };
type Step = { days: number; channels: string[] };

/** Configuração da régua de cobrança (38.01). */
export function RuleForm({ value, channels }: { value: { active: boolean; steps: Step[]; consentMode: string; emailSubject: string; emailMessage: string }; channels: Opt[] }) {
  const [steps, setSteps] = useState<Step[]>(value.steps);
  const set = (i: number, p: Partial<Step>) => setSteps((a) => a.map((s, j) => (j === i ? { ...s, ...p } : s)));
  return (
    <ActionForm action={saveCollectionRuleAction} className="space-y-4">
      {({ pending, error }) => (
        <>
          <input type="hidden" name="steps" value={JSON.stringify(steps)} />
          <FormGrid cols={2}>
            <Field label="Situação" htmlFor="rg-active"><Select id="rg-active" name="active" defaultValue={value.active ? "1" : "0"} options={[{ value: "0", label: "Desligada (nada é enviado)" }, { value: "1", label: "Ligada" }]} /></Field>
            <Field label="Consentimento para e-mail" htmlFor="rg-consent">
              <Select id="rg-consent" name="consentMode" defaultValue={value.consentMode} options={[{ value: "explicit", label: "Só para quem aceitou (recomendado)" }, { value: "unless_refused", label: "Para todos, menos quem recusou" }]} />
            </Field>
          </FormGrid>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-ink">Passos (dias em relação ao vencimento: negativo = antes)</legend>
            {steps.map((s, i) => (
              <div key={i} className="flex flex-wrap items-center gap-3 rounded-md border border-line p-2">
                <Input aria-label="Dias" type="number" min={-30} max={120} className="w-24" value={String(s.days)} onChange={(e) => set(i, { days: Number(e.target.value) })} />
                {channels.map((c) => (
                  <label key={c.value} className="flex items-center gap-1 text-sm">
                    <input type="checkbox" checked={s.channels.includes(c.value)} onChange={(e) => set(i, { channels: e.target.checked ? [...s.channels, c.value] : s.channels.filter((x) => x !== c.value) })} /> {c.label}
                  </label>
                ))}
                <Button type="button" variant="ghost" size="sm" aria-label="Remover passo" onClick={() => setSteps((a) => a.filter((_, j) => j !== i))}><Trash2 className="size-4" /></Button>
              </div>
            ))}
            <Button type="button" variant="ghost" size="sm" onClick={() => setSteps((a) => [...a, { days: 3, channels: ["email"] }])}><Plus className="size-4" /> Passo</Button>
          </fieldset>
          <Field label="Assunto do e-mail" htmlFor="rg-subject"><Input id="rg-subject" name="emailSubject" maxLength={150} defaultValue={value.emailSubject} /></Field>
          <Field label="Mensagem do e-mail" htmlFor="rg-msg" hint="Use {cliente}, {parcela}, {valor}, {vencimento}, {situacao} (vence/venceu) e {empresa}.">
            <Textarea id="rg-msg" name="emailMessage" rows={4} maxLength={1000} defaultValue={value.emailMessage} />
          </Field>
          {error && <p role="alert" className="text-sm text-danger-700">{error}</p>}
          <SubmitButton pending={pending}>Salvar régua</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
