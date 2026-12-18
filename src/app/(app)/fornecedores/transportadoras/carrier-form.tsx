"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Field, FormGrid, Input, Select } from "@/components/ui/form";
import { saveCarrierAction } from "./actions";

type Opt = { value: string; label: string };
type Vehicle = { plate: string; uf: string; kind: string };

/** RNTRC e veículos da transportadora (01.10). */
export function CarrierForm({ supplierId, rntrc, vehicles, kinds, mark }: { supplierId: string; rntrc: string | null; vehicles: Vehicle[]; kinds: Opt[]; mark?: boolean }) {
  const [list, setList] = useState<Vehicle[]>(vehicles);
  const set = (i: number, p: Partial<Vehicle>) => setList((a) => a.map((v, j) => (j === i ? { ...v, ...p } : v)));
  return (
    <ActionForm action={saveCarrierAction} className="space-y-3">
      {({ pending, error }) => (
        <>
          <input type="hidden" name="supplierId" value={supplierId} />
          <input type="hidden" name="isCarrier" value="1" />
          <input type="hidden" name="vehicles" value={JSON.stringify(list)} />
          <Field label="RNTRC (ANTT)" htmlFor={`rntrc-${supplierId}`} hint="8 ou 9 dígitos. Vazio se não tiver.">
            <Input id={`rntrc-${supplierId}`} name="rntrc" inputMode="numeric" maxLength={12} defaultValue={rntrc ?? ""} />
          </Field>
          <div className="space-y-2">
            {list.map((v, i) => (
              <FormGrid key={i} cols={4}>
                <Input aria-label="Placa" placeholder="Placa (ABC1D23)" value={v.plate} onChange={(e) => set(i, { plate: e.target.value.toUpperCase() })} maxLength={8} />
                <Input aria-label="UF da placa" placeholder="UF" value={v.uf} onChange={(e) => set(i, { uf: e.target.value.toUpperCase() })} maxLength={2} />
                <Select aria-label="Tipo de veículo" value={v.kind} onChange={(e) => set(i, { kind: e.target.value })} options={kinds} />
                <Button type="button" variant="ghost" size="sm" aria-label="Remover veículo" onClick={() => setList((a) => a.filter((_, j) => j !== i))}><Trash2 className="size-4" /></Button>
              </FormGrid>
            ))}
            <Button type="button" variant="ghost" size="sm" onClick={() => setList((a) => [...a, { plate: "", uf: "", kind: kinds[0]?.value ?? "outro" }])}><Plus className="size-4" /> Veículo</Button>
          </div>
          {error && <p role="alert" className="text-sm text-danger-700">{error}</p>}
          <SubmitButton pending={pending} size="sm">{mark ? "Marcar como transportadora" : "Salvar"}</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}

/** Desmarca a transportadora (volta a ser só fornecedor; nada é apagado). */
export function UnmarkCarrier({ supplierId }: { supplierId: string }) {
  return (
    <ActionForm action={saveCarrierAction} confirm="Desmarcar como transportadora? O fornecedor continua cadastrado.">
      {({ pending }) => (
        <>
          <input type="hidden" name="supplierId" value={supplierId} />
          <input type="hidden" name="isCarrier" value="0" />
          <SubmitButton pending={pending} size="sm" variant="ghost">Desmarcar</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
