"use client";

import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Textarea } from "@/components/ui/form";
import { endPilotAction, startPilotAction } from "./actions";

export function StartPilotForm({ units }: { units: { code: string; name: string; on: boolean; inPilot: boolean }[] }) {
  return (
    <ActionForm action={startPilotAction} className="space-y-4" confirm="Ligar estas unidades nesta empresa só para o teste real (homologação)?">
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium">Unidades ainda não vendáveis</legend>
        {units.map((u) => (
          <div key={u.code}>
            <Checkbox name="unit" value={u.code} defaultChecked={u.inPilot} disabled={u.inPilot || u.on} label={<span>{u.code} · {u.name}{u.inPilot ? " (já no piloto)" : u.on ? " (a empresa já tem; fica fora do piloto)" : ""}</span>} />
          </div>
        ))}
        <p className="text-xs text-slate-500">O que a unidade precisa e também está em teste entra junto (ex.: CT-e leva o MDF-e e a NF-e).</p>
      </fieldset>
      <Field label="Motivo" required hint="Fica na auditoria. Ex.: teste real do MDF-e e do CT-e na matriz.">
        <Textarea name="reason" rows={2} maxLength={500} required />
      </Field>
      <Button type="submit" variant="primary">Ligar no modo piloto</Button>
    </ActionForm>
  );
}

export function EndPilotForm() {
  return (
    <ActionForm action={endPilotAction} className="space-y-3" confirm="Encerrar o modo piloto? O que continuar em teste será desligado (o histórico fica para consulta).">
      <Field label="Motivo do encerramento" required>
        <Textarea name="reason" rows={2} maxLength={500} required />
      </Field>
      <Button type="submit" variant="danger">Encerrar modo piloto</Button>
    </ActionForm>
  );
}
