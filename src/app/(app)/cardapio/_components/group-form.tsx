"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, FormGrid, FormSection, Input, Select } from "@/components/ui/form";
import { Notice } from "@/components/ui/empty";
import { saveFoodGroupAction } from "../actions";
import { move, PriceInput, ProductPick, type PickedSku } from "./fields";

export interface OptionValue { id: string | null; k: number; name: string; maxQty: number; sku: PickedSku | null; prices: Record<string, number | null> }
export interface GroupValue { id: string | null; version: string | null; name: string; description: string; kind: "choice" | "flavor"; minSelect: number; maxSelect: number; sortOrder: number; active: boolean; options: OptionValue[]; /** retiradas antes: podem voltar com o mesmo preço */ removed: OptionValue[] }

export function GroupForm({ value, sizes }: { value: GroupValue; sizes: Array<{ id: string; name: string }> }) {
  const [v, setV] = useState(value);
  const set = (patch: Partial<GroupValue>) => setV((x) => ({ ...x, ...patch }));
  const setOpt = (k: number, patch: Partial<OptionValue>) => set({ options: v.options.map((o) => (o.k === k ? { ...o, ...patch } : o)) });
  const flavor = v.kind === "flavor";
  const add = () => set({ options: [...v.options, { id: null, k: Math.max(0, ...v.options.map((o) => o.k)) + 1, name: "", maxQty: 1, sku: null, prices: {} }] });
  const data = JSON.stringify({ ...v, removed: undefined, options: v.options.map((o) => ({ id: o.id, name: o.name, maxQty: o.maxQty, skuId: o.sku?.id ?? null, prices: o.prices })) });
  const n = (raw: string, min: number) => Math.max(min, Math.trunc(Number(raw)) || min);
  return (
    <ActionForm action={saveFoodGroupAction} className="space-y-4">
      <input type="hidden" name="data" value={data} />
      <FormSection title="Grupo">
        <FormGrid cols={2}>
          <Field label="Nome" required hint="Como o cliente vai ver. Ex.: Adicionais, Ponto da carne, Sabores."><Input value={v.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} aria-label="Nome do grupo" /></Field>
          <Field label="Tipo" hint={v.id ? "O tipo não muda depois de criado." : undefined}>
            <Select aria-label="Tipo" disabled={Boolean(v.id)} value={v.kind} onChange={(e) => set({ kind: e.target.value as GroupValue["kind"] })} options={[{ value: "choice", label: "Escolhas e adicionais" }, { value: "flavor", label: "Sabores (inteira ou meio a meio)" }]} />
          </Field>
          {!flavor && <Field label="Mínimo de escolhas" hint="0 = opcional. 1 ou mais = obrigatório."><Input type="number" min={0} max={50} value={v.minSelect} onChange={(e) => set({ minSelect: n(e.target.value, 0) })} aria-label="Mínimo" /></Field>}
          <Field label={flavor ? "Sabores em item sem tamanho" : "Máximo de escolhas"} hint={flavor ? "Em item com tamanhos, quem define é o tamanho." : undefined}><Input type="number" min={1} max={flavor ? 4 : 50} value={v.maxSelect} onChange={(e) => set({ maxSelect: n(e.target.value, 1) })} aria-label="Máximo" /></Field>
          <Checkbox checked={v.active} onChange={(e) => set({ active: e.target.checked })} label="Grupo ligado" />
        </FormGrid>
        {!flavor && <div className="mt-4"><Notice>Cada repetição conta: 2x bacon são 2 escolhas no mínimo e no máximo do grupo.</Notice></div>}
      </FormSection>
      <FormSection title={flavor ? "Sabores" : "Opções"} description={sizes.length ? "O preço geral vale para todos os tamanhos. Preencha o do tamanho só quando for diferente." : "Deixe o preço vazio quando a opção for grátis."}>
        <ul className="space-y-3">
          {v.options.map((o, i) => (
            <li key={o.k} className="rounded-md border border-line p-3">
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Nome" className="min-w-48 flex-1"><Input value={o.name} maxLength={200} onChange={(e) => setOpt(o.k, { name: e.target.value })} aria-label={`Nome da opção ${i + 1}`} /></Field>
                {!flavor && <Field label="Limite por opção" className="w-28"><Input type="number" min={1} max={50} value={o.maxQty} onChange={(e) => setOpt(o.k, { maxQty: n(e.target.value, 1) })} aria-label={`Limite da opção ${i + 1}`} /></Field>}
                <Field label="Preço geral" className="w-28"><PriceInput label={`Preço geral da opção ${i + 1}`} value={o.prices[""] ?? null} onChange={(p) => setOpt(o.k, { prices: { ...o.prices, "": p } })} /></Field>
                {sizes.map((z) => <Field key={z.id} label={`Preço ${z.name}`} className="w-28"><PriceInput label={`Preço ${z.name} da opção ${i + 1}`} value={o.prices[z.id] ?? null} onChange={(p) => setOpt(o.k, { prices: { ...o.prices, [z.id]: p } })} /></Field>)}
                <span className="flex h-9 items-center">
                  <button type="button" aria-label="Subir" className="focus-ring rounded p-2 hover:bg-slate-100" onClick={() => set({ options: move(v.options, i, -1) })}><ArrowUp className="size-4" /></button>
                  <button type="button" aria-label="Descer" className="focus-ring rounded p-2 hover:bg-slate-100" onClick={() => set({ options: move(v.options, i, 1) })}><ArrowDown className="size-4" /></button>
                  <button type="button" aria-label="Tirar opção" className="focus-ring rounded p-2 text-red-600 hover:bg-red-50" onClick={() => set({ options: v.options.filter((x) => x.k !== o.k) })}><Trash2 className="size-4" /></button>
                </span>
              </div>
              <Field label="Produto do ERP (opcional: servirá para nota e estoque)" className="mt-2 max-w-md"><ProductPick value={o.sku} placeholder="Ligar a um produto" onChange={(h) => setOpt(o.k, { sku: h ? { id: h.id, name: h.name } : null, name: o.name || h?.name || "" })} /></Field>
            </li>
          ))}
        </ul>
        <Button type="button" className="mt-3" onClick={add}><Plus className="size-4" /> {flavor ? "Sabor" : "Opção"}</Button>
        {v.removed.length > 0 && (
          <div className="mt-4 text-sm">
            <p className="mb-2 text-slate-500">Retiradas antes (toque para voltar com o mesmo preço):</p>
            <div className="flex flex-wrap gap-2">{v.removed.map((o) => <Button key={o.k} type="button" size="sm" onClick={() => set({ options: [...v.options, o], removed: v.removed.filter((x) => x.k !== o.k) })}><Plus className="size-4" /> {o.name}</Button>)}</div>
          </div>
        )}
      </FormSection>
      <Button type="submit" variant="primary">Salvar grupo</Button>
    </ActionForm>
  );
}
