"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, FormGrid, FormSection, Input, Select, Textarea } from "@/components/ui/form";
import { formatMoney } from "@/lib/money";
import { saveFoodItemAction } from "../actions";
import { move, PriceInput, ProductPick, type PickedSku } from "./fields";

export interface ItemFormValue {
  id: string | null; version: string | null; categoryId: string; sku: PickedSku | null; erpPrice: number; name: string; description: string; sortOrder: number; active: boolean; price: number | null; imageFileId: string | null;
  sizes: Array<{ sizeId: string; price: number | null; maxFlavors: number; sku: PickedSku | null }>; groupIds: string[];
}

export function ItemForm({ value, categories, sizes, groups }: { value: ItemFormValue; categories: Array<{ id: string; name: string }>; sizes: Array<{ id: string; name: string }>; groups: Array<{ id: string; name: string; kind: string; summary: string }> }) {
  const [v, setV] = useState(value);
  const set = (patch: Partial<ItemFormValue>) => setV((x) => ({ ...x, ...patch }));
  const setSize = (id: string, patch: Partial<ItemFormValue["sizes"][number]>) => set({ sizes: v.sizes.map((s) => (s.sizeId === id ? { ...s, ...patch } : s)) });
  const hasFlavor = v.groupIds.some((g) => groups.find((x) => x.id === g)?.kind === "flavor");
  const data = JSON.stringify({
    id: v.id, version: v.version, categoryId: v.categoryId, skuId: v.sku?.id ?? "", name: v.name, description: v.description, sortOrder: v.sortOrder, active: v.active, price: v.price, groupIds: v.groupIds,
    sizes: v.sizes.map((s) => ({ sizeId: s.sizeId, price: s.price, maxFlavors: s.maxFlavors, skuId: s.sku?.id ?? null })),
  });
  const chosen = v.groupIds.map((id) => groups.find((g) => g.id === id)).filter((g) => g !== undefined);
  return (
    <ActionForm action={saveFoodItemAction} className="space-y-4">
      <input type="hidden" name="data" value={data} />
      <FormSection title="Item" description="O item usa um produto que já existe no ERP: não há cadastro em dobro.">
        <FormGrid cols={2}>
          <Field label="Produto do ERP" required>
            <ProductPick value={v.sku} clearable={false} placeholder="Pesquisar produto por nome ou código" onChange={(h) => set(h ? { sku: { id: h.id, name: h.name }, erpPrice: h.price, name: v.name || h.name } : { sku: null })} />
          </Field>
          <Field label="Categoria" required>
            <Select value={v.categoryId} onChange={(e) => set({ categoryId: e.target.value })} placeholder="Escolha" options={categories.map((c) => ({ value: c.id, label: c.name }))} aria-label="Categoria" />
          </Field>
          <Field label="Nome no cardápio" hint="Em branco, usa o nome do produto."><Input value={v.name} maxLength={200} onChange={(e) => set({ name: e.target.value })} aria-label="Nome no cardápio" /></Field>
          <Field label="Ordem na categoria" hint="Menor aparece primeiro."><Input type="number" min={0} value={v.sortOrder} onChange={(e) => set({ sortOrder: Number(e.target.value) || 0 })} aria-label="Ordem" /></Field>
          <Field label="Descrição" className="sm:col-span-2"><Textarea value={v.description} maxLength={1000} onChange={(e) => set({ description: e.target.value })} aria-label="Descrição" /></Field>
          <Field label="Foto" hint="PNG, JPEG ou WebP, até 2 MB. Sem foto própria, usa a do produto."><input type="file" name="image" accept="image/png,image/jpeg,image/webp" className="text-sm" aria-label="Foto" /></Field>
          <div className="flex flex-col justify-end gap-2">
            {v.imageFileId && <Checkbox name="removeImage" label="Tirar a foto própria" />}
            <Checkbox checked={v.active} onChange={(e) => set({ active: e.target.checked })} label="Mostrar no cardápio" />
          </div>
        </FormGrid>
      </FormSection>

      <FormSection title="Preço e tamanhos" description="Marque os tamanhos se o item é vendido em mais de um (P, M e G). Em cada tamanho, o preço pode ficar vazio quando quem manda é o sabor.">
        {sizes.length > 0 && (
          <div className="mb-4 space-y-2">
            {sizes.map((z) => {
              const on = v.sizes.find((s) => s.sizeId === z.id);
              return (
                <div key={z.id} className="flex flex-wrap items-end gap-3 rounded-md border border-line px-3 py-2">
                  <Checkbox className="h-9 w-24" checked={Boolean(on)} label={z.name} onChange={(e) => set({ sizes: e.target.checked ? [...v.sizes, { sizeId: z.id, price: null, maxFlavors: 1, sku: null }] : v.sizes.filter((s) => s.sizeId !== z.id) })} />
                  {on && (
                    <>
                      <Field label="Preço" className="w-28"><PriceInput label={`Preço ${z.name}`} value={on.price} placeholder={!hasFlavor && on.sku ? "Do ERP" : "—"} onChange={(price) => setSize(z.id, { price })} /></Field>
                      <Field label="Sabores que cabem" className="w-36"><Select aria-label={`Sabores em ${z.name}`} disabled={!hasFlavor} value={String(on.maxFlavors)} onChange={(e) => setSize(z.id, { maxFlavors: Number(e.target.value) })} options={[1, 2, 3, 4].map((n) => ({ value: String(n), label: n === 1 ? "1 (inteira)" : n === 2 ? "2 (meio a meio)" : String(n) }))} /></Field>
                      <Field label="Produto do ERP (opcional)" className="min-w-56 flex-1"><ProductPick value={on.sku} placeholder="Ligar a um produto" onChange={(h) => setSize(z.id, { sku: h ? { id: h.id, name: h.name } : null })} /></Field>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {v.sizes.length === 0 && (
          <Field label="Preço no cardápio" className="max-w-xs" hint={hasFlavor ? "Vazio: vale só o preço do sabor." : v.sku ? `Vazio: usa o preço do ERP (${formatMoney(v.erpPrice)}).` : "Vazio: usa o preço do ERP."}><PriceInput label="Preço no cardápio" value={v.price} onChange={(price) => set({ price })} placeholder={hasFlavor ? "Só o do sabor" : "Preço do ERP"} /></Field>
        )}
      </FormSection>

      <FormSection title="Adicionais e sabores" description="Escolha os grupos deste item e a ordem em que o cliente vai ver.">
        {!groups.length && <p className="text-sm text-slate-500">Nenhum grupo criado ainda. Crie em Adicionais e sabores.</p>}
        <ul className="space-y-2">
          {chosen.map((g, i) => (
            <li key={g.id} className="flex items-center justify-between gap-2 rounded-md border border-brand-300 bg-brand-50 px-3 py-2 text-sm">
              <Checkbox checked label={<span><b>{g.name}</b> <span className="text-xs text-slate-500">{g.summary}</span></span>} onChange={() => set({ groupIds: v.groupIds.filter((x) => x !== g.id) })} />
              <span className="flex shrink-0">
                <button type="button" aria-label={`Subir ${g.name}`} className="focus-ring rounded p-2 hover:bg-white" onClick={() => set({ groupIds: move(v.groupIds, i, -1) })}><ArrowUp className="size-4" /></button>
                <button type="button" aria-label={`Descer ${g.name}`} className="focus-ring rounded p-2 hover:bg-white" onClick={() => set({ groupIds: move(v.groupIds, i, 1) })}><ArrowDown className="size-4" /></button>
              </span>
            </li>
          ))}
          {groups.filter((g) => !v.groupIds.includes(g.id)).map((g) => (
            <li key={g.id} className="rounded-md border border-line px-3 py-2 text-sm">
              <Checkbox checked={false} label={<span>{g.name} <span className="text-xs text-slate-500">{g.summary}</span></span>} onChange={() => set({ groupIds: [...v.groupIds, g.id] })} />
            </li>
          ))}
        </ul>
      </FormSection>
      <Button type="submit" variant="primary">Salvar item</Button>
    </ActionForm>
  );
}
