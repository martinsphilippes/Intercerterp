"use client";

import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import type { ActionResult } from "@/lib/server/action";

type Act = (fd: FormData) => Promise<ActionResult<any>>;

/** 15.03 — ficha técnica (rendimento, tempo, modo de preparo e perda por componente). */
export function TechSheetForm({ action, sheet, rows }: { action: Act; sheet: { yieldQty: string; prepMinutes: string; instructions: string }; rows: Array<{ id: string; label: string; lossPct: string }> }) {
  return (
    <ActionForm action={action} className="space-y-3">
      {({ pending }) => (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Rendimento (unidades)" hint="Quantas unidades uma receita rende.">
              <Input name="yieldQty" inputMode="decimal" defaultValue={sheet.yieldQty} />
            </Field>
            <Field label="Tempo de preparo (minutos)">
              <Input name="prepMinutes" type="number" min={0} max={10080} defaultValue={sheet.prepMinutes} />
            </Field>
          </div>
          <Field label="Modo de preparo">
            <Textarea name="instructions" rows={4} maxLength={4000} defaultValue={sheet.instructions} />
          </Field>
          {rows.length > 0 && (
            <div className="space-y-2">
              <p className="text-sm font-medium">Perda por componente (%)</p>
              {rows.map((r) => (
                <div key={r.id} className="flex items-center justify-between gap-3 text-sm">
                  <span>{r.label}</span>
                  <Input name={`loss_${r.id}`} inputMode="decimal" className="w-24 text-right" defaultValue={r.lossPct} aria-label={`Perda de ${r.label}`} />
                </div>
              ))}
            </div>
          )}
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={pending}>Salvar ficha técnica</Button>
          </div>
        </>
      )}
    </ActionForm>
  );
}

/** 15.19 — ajuste de um componente geral numa variação. */
export function VariantOverrideForm({ action, variants, components }: { action: Act; variants: Array<{ value: string; label: string }>; components: Array<{ value: string; label: string }> }) {
  return (
    <ActionForm action={action} className="flex flex-wrap items-end gap-2" resetOnSuccess>
      {({ pending }) => (
        <>
          <Field label="Variação"><Select name="parentSkuId" options={variants} required /></Field>
          <Field label="Componente"><Select name="componentSkuId" options={components} required /></Field>
          <Field label="Nesta variação">
            <Select name="mode" options={[{ value: "qty", label: "Outra quantidade" }, { value: "excluded", label: "Sem este componente" }]} />
          </Field>
          <Field label="Quantidade por unidade"><Input name="qty" inputMode="decimal" className="w-28" /></Field>
          <Button type="submit" size="sm" disabled={pending}>Salvar ajuste</Button>
        </>
      )}
    </ActionForm>
  );
}
