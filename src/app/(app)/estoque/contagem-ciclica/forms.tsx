"use client";

import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { createCycleInventoryAction, saveCycleConfigAction } from "./actions";

export function CycleConfigForm({ daysA, daysB, daysC }: { daysA: number; daysB: number; daysC: number }) {
  return (
    <ActionForm action={saveCycleConfigAction} className="flex flex-wrap items-end gap-3">
      {([["daysA", "Classe A", daysA], ["daysB", "Classe B", daysB], ["daysC", "Classe C e sem venda", daysC]] as const).map(([n, l, v]) => (
        <label key={n} className="text-sm">
          <span className="mb-1 block text-slate-600">{l} (dias)</span>
          <Input name={n} type="number" min={1} max={730} defaultValue={v} className="w-28" required />
        </label>
      ))}
      <Button type="submit">Salvar regra</Button>
    </ActionForm>
  );
}

export function CreateCycleInventoryForm({ warehouseId, due }: { warehouseId: string; due: number }) {
  return (
    <ActionForm action={createCycleInventoryAction} confirm="Abrir um inventário com os itens vencidos? O depósito fica com inventário em andamento até concluir." className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="warehouseId" value={warehouseId} />
      <label className="text-sm">
        <span className="mb-1 block text-slate-600">Quantos itens (máx.)</span>
        <Input name="max" type="number" min={1} max={500} defaultValue={Math.min(due, 50)} className="w-28" />
      </label>
      <Button type="submit" variant="primary" disabled={!due}>Abrir inventário com os vencidos</Button>
    </ActionForm>
  );
}
