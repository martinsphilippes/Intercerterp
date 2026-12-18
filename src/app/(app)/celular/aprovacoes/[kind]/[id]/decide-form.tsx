"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Field, Input, Textarea } from "@/components/ui/form";
import { decideFromPhoneAction } from "../../../actions";

/**
 * Decisão pelo celular: a senha (ou o PIN deste aparelho) é pedida de novo a cada decisão. Os campos não ficam salvos.
 */
export function DecideForm({ kind, id, step, revision, hasPin, allowReject }: { kind: "purchase" | "payable"; id: string; step?: number | null; revision?: number | null; hasPin: boolean; allowReject: boolean }) {
  const [decision, setDecision] = useState<"approve" | "adjust" | "reject">("approve");
  const [usePin, setUsePin] = useState(hasPin);
  const needsNote = decision !== "approve";
  return (
    <ActionForm action={decideFromPhoneAction} className="space-y-3" resetOnSuccess>
      {({ pending }) => (
        <>
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="decision" value={decision} />
          {step != null && <input type="hidden" name="step" value={String(step)} />}
          {revision != null && <input type="hidden" name="revision" value={String(revision)} />}
          {allowReject && (
            <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Decisão">
              {(["approve", "adjust", "reject"] as const).map((d) => (
                <button key={d} type="button" role="radio" aria-checked={decision === d} onClick={() => setDecision(d)} className={`rounded-lg border px-2 py-3 text-sm font-medium ${decision === d ? (d === "approve" ? "border-emerald-600 bg-emerald-50 text-emerald-800" : d === "reject" ? "border-red-600 bg-red-50 text-red-800" : "border-amber-500 bg-amber-50 text-amber-800") : "bg-white"}`}>
                  {d === "approve" ? "Aprovar" : d === "adjust" ? "Ajustar" : "Rejeitar"}
                </button>
              ))}
            </div>
          )}
          <Field label={needsNote ? (decision === "reject" ? "Motivo da rejeição" : "O que precisa ser ajustado") : "Observação (opcional)"} required={needsNote}>
            <Textarea name="note" rows={2} maxLength={500} required={needsNote} />
          </Field>
          {usePin ? (
            <Field label="PIN deste celular" hint={<button type="button" className="underline" onClick={() => setUsePin(false)}>Usar a senha</button>}>
              <Input name="pin" type="password" inputMode="numeric" pattern="\d{6}" maxLength={6} autoComplete="off" required />
            </Field>
          ) : (
            <Field label="Sua senha (confirmação)" hint={hasPin ? <button type="button" className="underline" onClick={() => setUsePin(true)}>Usar o PIN</button> : "A senha é pedida de novo em cada decisão pelo celular."}>
              <Input name="password" type="password" autoComplete="current-password" required />
            </Field>
          )}
          <SubmitButton pending={pending} variant={decision === "reject" ? "danger" : "accent"} className="w-full" size="lg">
            {kind === "payable" ? "Autorizar o pagamento" : decision === "approve" ? "Aprovar" : decision === "adjust" ? "Devolver para ajuste" : "Rejeitar"}
          </SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
