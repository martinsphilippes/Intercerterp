"use client";

import { useState } from "react";
import { Pencil, Plus, Trash2, Upload, X } from "lucide-react";
import { ActionForm, ActionButton, SubmitButton } from "@/components/ui/action-form";
import { Field, Input, Select, FormGrid, Checkbox } from "@/components/ui/form";
import { MoneyInput, QtyInput } from "@/components/ui/money-input";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Notice } from "@/components/ui/empty";
import { formatBps, formatMoney, formatQty, marginBps, markupBps } from "@/lib/money";
import { Badge } from "@/components/ui/badge";
import { SkuPicker, type SkuHit } from "../../estoque/sku-picker";
import {
  setCompositionAction,
  saveComponentAction,
  removeComponentAction,
  searchComponentSkusAction,
  uploadImageAction,
  removeImageAction,
  saveConversionAction,
  deleteConversionAction,
  saveCostsAction,
  savePriceAction,
  deletePriceAction,
  saveStockParamsAction,
  initialBalanceAction,
  saveProductReformAction, saveServiceReformAction,
  saveProductSheetAction,
} from "../actions";
import { IBS_CBS_CST_OPTIONS } from "@/domain/fiscal/reform-codes";

type Opt = { value: string; label: string };

// ───────────────────────────── Imagem

export function ImagePanel({ productId, imageFileId, canEdit }: { productId: string; imageFileId: string | null; canEdit: boolean }) {
  return (
    <div className="space-y-3">
      <div className="flex aspect-square w-full max-w-[220px] items-center justify-center overflow-hidden rounded-md border border-line bg-slate-50">
        {imageFileId ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={`/api/files/${imageFileId}?inline=1`} alt="Imagem do produto" className="size-full object-contain" />
        ) : (
          <span className="text-xs text-slate-400">Sem imagem</span>
        )}
      </div>
      {canEdit && (
        <ActionForm action={uploadImageAction} resetOnSuccess className="space-y-2">
          {({ pending }) => (
            <>
              <input type="hidden" name="id" value={productId} />
              <input type="file" name="image" accept="image/png,image/jpeg,image/webp,image/gif" className="block w-full text-xs file:mr-2 file:rounded file:border file:border-line file:bg-white file:px-2 file:py-1" />
              <div className="flex gap-2">
                <SubmitButton pending={pending} size="sm" variant="secondary">
                  <Upload className="size-4" /> Enviar imagem
                </SubmitButton>
                {imageFileId && <ActionButton size="sm" variant="ghost" action={removeImageAction.bind(null, productId)} label="Remover" icon={<X className="size-4" />} confirm="Remover a imagem do produto?" />}
              </div>
              <p className="text-xs text-slate-500">PNG, JPG, WEBP ou GIF até 5 MB.</p>
            </>
          )}
        </ActionForm>
      )}
    </div>
  );
}

// ───────────────────────────── Conversões de unidade

export function ConversionsPanel({ productId, unitCode, units, conversions, canEdit }: { productId: string; unitCode: string; units: Opt[]; conversions: Array<{ id: string; fromUnit: string; toUnit: string; factor: number; barcode?: string | null; onReceipt?: boolean }>; canEdit: boolean }) {
  return (
    <div className="space-y-3">
      {conversions.length === 0 ? (
        <p className="text-sm text-slate-500">Sem conversões. Ex.: compra em CX com 12 {unitCode}.</p>
      ) : (
        <ul className="divide-y divide-line text-sm">
          {conversions.map((c) => (
            <li key={c.id} className="flex items-center justify-between py-1.5">
              <span className="tabular">
                1 {c.fromUnit} = {(c.factor / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 3 })} {c.toUnit}
                {c.barcode && <span className="ml-2 font-mono text-xs text-slate-500">cód. {c.barcode}</span>}
                {c.onReceipt && <span className="ml-2 text-xs text-slate-500">· usa na entrada de nota</span>}
              </span>
              {canEdit && <ActionButton size="sm" variant="ghost" action={deleteConversionAction.bind(null, productId, c.id)} label="" icon={<Trash2 className="size-4" />} confirm="Remover a conversão?" />}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <ActionForm action={saveConversionAction} resetOnSuccess className="space-y-2">
          {({ pending }) => (
            <>
              <input type="hidden" name="productId" value={productId} />
              <div className="grid grid-cols-2 gap-2">
                <Field label="1 unidade de">
                  <Select name="fromUnit" defaultValue={units.find((u) => u.value !== unitCode)?.value ?? ""} options={units.map((u) => ({ value: u.value, label: u.value }))} />
                </Field>
                <Field label="Equivale a">
                  <QtyInput name="factor" defaultValue={1000} />
                </Field>
                <Field label="Unidade" className="col-span-2">
                  <Select name="toUnit" defaultValue={unitCode} options={units} />
                </Field>
                <Field label="Código de barras da embalagem (opcional)" className="col-span-2">
                  <Input name="barcode" inputMode="numeric" placeholder="EAN/DUN da caixa — o PDV lança as unidades" />
                </Field>
              </div>
              <input type="hidden" name="onReceiptField" value="1" />
              <label className="flex items-center gap-2 text-sm text-slate-600">
                <input type="checkbox" name="onReceipt" /> Usar na entrada de nota (converte a quantidade quando a nota vem nesta unidade)
              </label>
              <div className="flex justify-end">
                <SubmitButton pending={pending} size="sm" variant="secondary">
                  <Plus className="size-4" /> Adicionar conversão
                </SubmitButton>
              </div>
            </>
          )}
        </ActionForm>
      )}
    </div>
  );
}

// ───────────────────────────── Custos

export interface SkuCost {
  id: string;
  sku: string;
  name: string;
  costAcquisition: number;
  additionalCosts: Array<{ name: string; amount: number }>;
  costTotal: number;
}

export function CostDialogButton({ productId, sku, variantsCount }: { productId: string; sku: SkuCost; variantsCount: number }) {
  const [open, setOpen] = useState(false);
  const [acq, setAcq] = useState(sku.costAcquisition ?? 0);
  const [extra, setExtra] = useState(sku.additionalCosts ?? []);
  const total = acq + extra.reduce((a, c) => a + (c.amount || 0), 0);
  return (
    <>
      <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}>
        <Pencil className="size-4" /> Custo
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`Custo — ${sku.sku}`} size="lg">
        <ActionForm action={saveCostsAction} onSuccess={() => setOpen(false)} className="space-y-4">
          {({ pending, error }) => (
            <>
              <input type="hidden" name="productId" value={productId} />
              <input type="hidden" name="skuId" value={sku.id} />
              <input type="hidden" name="additionalCosts" value={JSON.stringify(extra.filter((c) => c.name.trim()))} />
              <FormGrid cols={2}>
                <Field label="Custo de aquisição">
                  <MoneyInput name="costAcquisition" value={acq} onChange={setAcq} />
                </Field>
                <Field label="Custo total (aquisição + adicionais)">
                  <div className="tabular flex h-9 items-center rounded-md border border-line bg-slate-50 px-3 text-sm font-semibold">{formatMoney(total)}</div>
                </Field>
              </FormGrid>
              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-600">Custos adicionais</p>
                {extra.map((c, i) => (
                  <div key={i} className="grid gap-2 sm:grid-cols-[1fr_160px_auto]">
                    <Input aria-label="Nome do custo" placeholder="Ex.: Frete, embalagem" value={c.name} onChange={(e) => setExtra(extra.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                    <MoneyInput ariaLabel="Valor" value={c.amount} onChange={(v) => setExtra(extra.map((x, j) => (j === i ? { ...x, amount: v } : x)))} />
                    <Button type="button" variant="ghost" aria-label="Remover" onClick={() => setExtra(extra.filter((_, j) => j !== i))}>
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                ))}
                <Button type="button" size="sm" variant="ghost" onClick={() => setExtra([...extra, { name: "", amount: 0 }])}>
                  <Plus className="size-4" /> Custo adicional
                </Button>
              </div>
              <Field label="Motivo da alteração" hint="Fica no histórico de custos.">
                <Input name="reason" placeholder="Ex.: reajuste do fornecedor" />
              </Field>
              {variantsCount > 1 && <Checkbox name="applyToAll" label={`Aplicar a todas as ${variantsCount} variações`} />}
              {error && <Notice tone="bad">{error}</Notice>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancelar</Button>
                <SubmitButton pending={pending}>Salvar custo</SubmitButton>
              </div>
            </>
          )}
        </ActionForm>
      </Dialog>
    </>
  );
}

// ───────────────────────────── Preços

export interface PriceRowData {
  id: string;
  priceTableId: string;
  skuId: string;
  branchId: string | null;
  price: number;
  wholesalePrice: number | null;
  wholesaleMinQty: number | null;
  maxDiscountBps: number | null;
  validFrom: string | null;
  validTo: string | null;
}

export function PriceDialogButton({ productId, tables, branches, skus, price, defaultTableId, label }: { productId: string; tables: Opt[]; branches: Opt[]; skus: Array<{ id: string; sku: string; name: string; costTotal: number }>; price?: PriceRowData; defaultTableId: string | null; label?: string }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(price?.price ?? 0);
  const [selected, setSelected] = useState<string[]>(price ? [price.skuId] : skus.map((s) => s.id));
  const cost = skus.find((s) => s.id === (price?.skuId ?? selected[0]))?.costTotal ?? 0;
  return (
    <>
      <Button type="button" size="sm" variant={price ? "ghost" : "primary"} onClick={() => setOpen(true)}>
        {price ? <Pencil className="size-4" /> : <Plus className="size-4" />} {label ?? (price ? "" : "Novo preço")}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={price ? "Alterar preço" : "Novo preço"} size="lg">
        <ActionForm action={savePriceAction} onSuccess={() => setOpen(false)} className="space-y-4">
          {({ pending, error }) => (
            <>
              <input type="hidden" name="productId" value={productId} />
              {price && <input type="hidden" name="id" value={price.id} />}
              {price && <input type="hidden" name="skuId" value={price.skuId} />}
              <FormGrid cols={2}>
                <Field label="Tabela de preço" required>
                  <Select name="priceTableId" defaultValue={price?.priceTableId ?? defaultTableId ?? ""} options={tables} />
                </Field>
                <Field label="Filial" hint="Preço específico da filial tem prioridade sobre o geral.">
                  <Select name="branchId" defaultValue={price?.branchId ?? ""} options={branches} placeholder="Todas as filiais" />
                </Field>
              </FormGrid>
              {!price && skus.length > 1 && (
                <div>
                  <p className="mb-1 text-xs font-medium text-slate-600">Variações</p>
                  <div className="grid max-h-40 gap-1 overflow-y-auto rounded-md border border-line p-2 sm:grid-cols-2">
                    {skus.map((s) => (
                      <label key={s.id} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" name="skuIds" value={s.id} className="size-4 accent-brand-700" checked={selected.includes(s.id)} onChange={(e) => setSelected(e.target.checked ? [...selected, s.id] : selected.filter((x) => x !== s.id))} />
                        <span className="font-mono text-xs">{s.sku}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
              {!price && skus.length === 1 && <input type="hidden" name="skuIds" value={skus[0].id} />}
              <FormGrid cols={4}>
                <Field label="Preço" required>
                  <MoneyInput name="price" value={value} onChange={setValue} />
                </Field>
                <Field label="Preço de atacado">
                  <MoneyInput name="wholesalePrice" defaultValue={price?.wholesalePrice ?? 0} />
                </Field>
                <Field label="Qtd. mínima atacado">
                  <QtyInput name="wholesaleMinQty" defaultValue={price?.wholesaleMinQty ?? 0} />
                </Field>
                <Field label="Desconto máximo (%)">
                  <Input name="maxDiscount" inputMode="decimal" defaultValue={price?.maxDiscountBps != null ? String(price.maxDiscountBps / 100).replace(".", ",") : ""} />
                </Field>
                <Field label="Vigência — início" hint="Vazio = imediato.">
                  <Input type="date" name="validFrom" defaultValue={price?.validFrom ?? ""} />
                </Field>
                <Field label="Vigência — fim" hint="Vazio = sem fim.">
                  <Input type="date" name="validTo" defaultValue={price?.validTo ?? ""} />
                </Field>
                <Field label="Motivo" className="lg:col-span-2">
                  <Input name="reason" placeholder="Ex.: promoção de inverno" />
                </Field>
              </FormGrid>
              <p className="text-xs text-slate-500">
                Custo de referência {formatMoney(cost)} · margem {formatBps(marginBps(value, cost))} · markup {formatBps(markupBps(value, cost))}. Toda alteração fica no histórico de preços.
              </p>
              {error && <Notice tone="bad">{error}</Notice>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancelar</Button>
                <SubmitButton pending={pending}>Salvar preço</SubmitButton>
              </div>
            </>
          )}
        </ActionForm>
      </Dialog>
    </>
  );
}

export function DeletePriceButton({ productId, priceId }: { productId: string; priceId: string }) {
  return <ActionButton size="sm" variant="ghost" action={deletePriceAction.bind(null, productId, priceId)} label="" icon={<Trash2 className="size-4" />} confirm="Remover este preço? A remoção fica registrada no histórico." title="Remover preço" />;
}

// ───────────────────────────── Estoque

export function StockParamsButton({ productId, row }: { productId: string; row: { warehouseId: string; skuId: string; sku: string; warehouseName: string; minQty: number; maxQty: number; safetyQty: number; reorderMultiple: number; location: string | null } }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)} title="Parâmetros de estoque">
        <Pencil className="size-4" />
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`Parâmetros — ${row.sku} · ${row.warehouseName}`}>
        <ActionForm action={saveStockParamsAction} onSuccess={() => setOpen(false)} className="space-y-4">
          {({ pending, error }) => (
            <>
              <input type="hidden" name="productId" value={productId} />
              <input type="hidden" name="warehouseId" value={row.warehouseId} />
              <input type="hidden" name="skuId" value={row.skuId} />
              <FormGrid cols={2}>
                <Field label="Estoque mínimo"><QtyInput name="minQty" defaultValue={row.minQty} /></Field>
                <Field label="Máximo / alvo"><QtyInput name="maxQty" defaultValue={row.maxQty} /></Field>
                <Field label="Estoque de segurança"><QtyInput name="safetyQty" defaultValue={row.safetyQty} /></Field>
                <Field label="Múltiplo de compra"><QtyInput name="reorderMultiple" defaultValue={row.reorderMultiple} /></Field>
                <Field label="Localização" className="sm:col-span-2"><Input name="location" defaultValue={row.location ?? ""} maxLength={60} placeholder="Ex.: A-03-2" /></Field>
              </FormGrid>
              <p className="text-xs text-slate-500">Parâmetros não alteram o saldo. Mínimo e segurança alimentam alertas e a reposição.</p>
              {error && <Notice tone="bad">{error}</Notice>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancelar</Button>
                <SubmitButton pending={pending}>Salvar</SubmitButton>
              </div>
            </>
          )}
        </ActionForm>
      </Dialog>
    </>
  );
}

export function InitialBalanceForm({ productId, skus, warehouses }: { productId: string; skus: Array<{ value: string; label: string; cost: number }>; warehouses: Opt[] }) {
  const [sku, setSku] = useState(skus[0]?.value ?? "");
  const cost = skus.find((s) => s.value === sku)?.cost ?? 0;
  return (
    <ActionForm action={initialBalanceAction} resetOnSuccess className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-5">
      {({ pending }) => (
        <>
          <input type="hidden" name="productId" value={productId} />
          <Field label="Variação">
            <Select name="skuId" value={sku} onChange={(e) => setSku(e.target.value)} options={skus} />
          </Field>
          <Field label="Depósito">
            <Select name="warehouseId" options={warehouses} />
          </Field>
          <Field label="Quantidade">
            <QtyInput name="qty" defaultValue={0} />
          </Field>
          <Field label="Custo unitário" hint={`Padrão: custo total ${formatMoney(cost)}`}>
            <MoneyInput key={sku} name="unitCost" defaultValue={cost} />
          </Field>
          <SubmitButton pending={pending} variant="secondary">Lançar saldo inicial</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}

// ───────────────────────────── Componentes (kits e compostos — CAD-12/13)

export interface ComponentRow {
  id: string;
  skuId: string;
  sku: string;
  name: string;
  unitCode: string;
  qty: number;
  parentSkuId: string | null;
  parentSku: string | null;
  unitCost: number;
  available: number | null;
  notes: string | null;
}

export interface CompositionSummary {
  skuId: string;
  sku: string;
  count: number;
  unitCost: number;
  /** kit: disponível (unidades inteiras); composto: quanto dá para montar com o disponível dos componentes */
  fromComponents: number | null;
  /** composto: disponível do próprio produto (estoque montado) */
  own: number | null;
}

const COMPOSITION_TEXT: Record<"kit" | "composite", { title: string; text: string }> = {
  kit: { title: "Kit", text: "Vendido como um item, com preço próprio da tabela de preços. Não tem estoque: a venda baixa os componentes pelo custo médio, e o cancelamento ou a devolução os devolvem." },
  composite: { title: "Composto (montagem)", text: "Tem estoque próprio. Monte ou desmembre unidades em Estoque › Montagem e desmembramento; a montagem baixa os componentes e o composto entra pelo custo somado." },
};

export function ComponentsPanel({
  productId, unitCode, composition, canEdit, parentSkus, rows, summary, branchSelected,
}: {
  productId: string; unitCode: string; composition: "kit" | "composite" | null; canEdit: boolean; parentSkus: Array<{ id: string; sku: string }>;
  rows: ComponentRow[]; summary: CompositionSummary[]; branchSelected: boolean;
}) {
  const [picked, setPicked] = useState<SkuHit | null>(null);
  const [qty, setQty] = useState(1000);
  const multi = parentSkus.length > 1;
  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-line bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 max-w-2xl">
            <h2 className="text-sm font-semibold">Tipo de composição</h2>
            {composition ? (
              <p className="mt-1 text-sm text-slate-600"><Badge tone="brand" className="mr-1">{COMPOSITION_TEXT[composition].title}</Badge>{COMPOSITION_TEXT[composition].text}</p>
            ) : (
              <p className="mt-1 text-sm text-slate-600">Produto comum: vendido e movimentado pelo próprio estoque. Transforme em <strong>kit</strong> (cesta, combo ou kit promocional vendido sem estoque próprio) ou em <strong>composto</strong> (item montado com estoque próprio) para cadastrar componentes.</p>
            )}
          </div>
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              {composition !== "kit" && <ActionButton size="sm" action={setCompositionAction.bind(null, productId, "kit")} label="Tornar kit" confirm="Transformar o produto em kit? O kit não tem estoque próprio: o saldo dele precisa estar zerado e a venda passa a baixar os componentes." />}
              {composition !== "composite" && <ActionButton size="sm" action={setCompositionAction.bind(null, productId, "composite")} label="Tornar composto" confirm="Transformar o produto em composto? Ele mantém estoque próprio, que passa a ser montado ou desmembrado a partir dos componentes." />}
              {composition && <ActionButton size="sm" variant="ghost" action={setCompositionAction.bind(null, productId, "")} label="Remover composição" confirm="Voltar a ser um produto comum? Vendas e montagens já feitas não mudam; os componentes cadastrados ficam guardados, mas deixam de ser usados." />}
            </div>
          )}
        </div>
      </section>

      {composition && (
        <>
          {summary.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {summary.map((x) => (
                <div key={x.skuId} className="rounded-lg border border-line bg-white p-3">
                  <p className="font-mono text-xs text-slate-500">{x.sku}</p>
                  <p className="mt-1 text-sm">
                    Custo calculado: <span className="tabular font-semibold">{formatMoney(x.unitCost)}</span>{" "}
                    <span className="text-xs text-slate-500">por {unitCode} ({x.count} componente{x.count === 1 ? "" : "s"})</span>
                  </p>
                  {!branchSelected ? (
                    <p className="mt-1 text-xs text-slate-500">Selecione uma filial para ver a disponibilidade.</p>
                  ) : composition === "kit" ? (
                    <p className="mt-1 text-sm">Disponível para venda: <span className={`tabular font-semibold ${x.fromComponents ? "" : "text-red-700"}`}>{formatQty(x.fromComponents ?? 0, unitCode)}</span></p>
                  ) : (
                    <p className="mt-1 text-sm">
                      Estoque montado: <span className="tabular font-semibold">{formatQty(x.own ?? 0, unitCode)}</span> · pode montar <span className="tabular font-semibold">{formatQty(x.fromComponents ?? 0, unitCode)}</span>
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
          <section className="rounded-lg border border-line bg-white">
            <header className="border-b border-line px-4 py-3">
              <h2 className="text-sm font-semibold">Componentes</h2>
              <p className="text-xs text-slate-500">
                Quantidade de cada componente por 1 {unitCode}. Custo pelo custo médio da filial (sem estoque, pelo custo do cadastro).{" "}
                {composition === "kit" ? "Disponível do kit = menor (disponível do componente ÷ quantidade)." : "Montagem e desmembramento em Estoque › Montagem e desmembramento."}
              </p>
            </header>
            {rows.length === 0 ? (
              <p className="p-4 text-sm text-slate-500">Nenhum componente cadastrado. {composition === "kit" ? "Kit sem componentes não pode ser vendido." : "Composto sem componentes não pode ser montado."}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="table-base w-full text-sm">
                  <thead>
                    <tr>
                      <th>Componente</th>
                      {multi && <th>Variação</th>}
                      <th className="text-right">Qtd. por {unitCode}</th>
                      <th className="text-right">Custo médio</th>
                      <th className="text-right">Custo na composição</th>
                      <th className="text-right">Disponível</th>
                      <th className="text-right">Rende</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <span className="block">{r.name}</span>
                          <span className="font-mono text-xs text-slate-500">{r.sku}</span>
                          {r.notes && <span className="block text-xs text-slate-500">{r.notes}</span>}
                        </td>
                        {multi && <td className="text-xs">{r.parentSku ?? "Todas"}</td>}
                        <td className="tabular text-right">{formatQty(r.qty, r.unitCode)}</td>
                        <td className="tabular text-right">{formatMoney(r.unitCost)}</td>
                        <td className="tabular text-right font-semibold">{formatMoney(Math.round((r.qty * r.unitCost) / 1000))}</td>
                        <td className="tabular text-right">{r.available == null ? "—" : formatQty(r.available, r.unitCode)}</td>
                        <td className="tabular text-right">{r.available == null ? "—" : formatQty(Math.floor(Math.max(0, r.available) / r.qty) * 1000, unitCode)}</td>
                        <td className="whitespace-nowrap text-right">
                          {canEdit && (
                            <>
                              <ComponentQtyButton productId={productId} row={r} />
                              <ActionButton size="sm" variant="ghost" action={removeComponentAction.bind(null, productId, r.id)} label="" title="Remover componente" icon={<Trash2 className="size-4" />} confirm={`Remover ${r.sku} da composição? Vendas e montagens já feitas não mudam.`} />
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {canEdit && (
              <ActionForm
                action={saveComponentAction}
                onSuccess={() => {
                  setPicked(null);
                  setQty(1000);
                }}
                className="grid items-end gap-3 border-t border-line p-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_140px_minmax(0,1fr)_auto]"
              >
                {({ pending }) => (
                  <>
                    <input type="hidden" name="productId" value={productId} />
                    <input type="hidden" name="componentSkuId" value={picked?.id ?? ""} />
                    <Field label="Componente">
                      <SkuPicker value={picked} onChange={setPicked} search={searchComponentSkusAction} scope={productId} />
                    </Field>
                    {multi ? (
                      <Field label="Vale para">
                        <Select name="parentSkuId" defaultValue="" options={[{ value: "", label: "Todas as variações" }, ...parentSkus.map((p) => ({ value: p.id, label: p.sku }))]} />
                      </Field>
                    ) : (
                      <input type="hidden" name="parentSkuId" value="" />
                    )}
                    <Field label={`Qtd. por ${unitCode}`}>
                      <QtyInput name="qty" value={qty} onChange={setQty} min={0} />
                    </Field>
                    <Field label="Observação">
                      <Input name="notes" maxLength={300} placeholder="Opcional" />
                    </Field>
                    <SubmitButton pending={pending} variant="secondary">
                      <Plus className="size-4" /> Adicionar
                    </SubmitButton>
                  </>
                )}
              </ActionForm>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function ComponentQtyButton({ productId, row }: { productId: string; row: ComponentRow }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)} title="Alterar quantidade">
        <Pencil className="size-4" />
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`Componente — ${row.sku}`}>
        <ActionForm action={saveComponentAction} onSuccess={() => setOpen(false)} className="space-y-4">
          {({ pending, error }) => (
            <>
              <input type="hidden" name="productId" value={productId} />
              <input type="hidden" name="componentSkuId" value={row.skuId} />
              <input type="hidden" name="parentSkuId" value={row.parentSkuId ?? ""} />
              <FormGrid cols={2}>
                <Field label={`Quantidade (${row.unitCode})`}>
                  <QtyInput name="qty" defaultValue={row.qty} />
                </Field>
                <Field label="Observação">
                  <Input name="notes" defaultValue={row.notes ?? ""} maxLength={300} />
                </Field>
              </FormGrid>
              <p className="text-xs text-slate-500">A alteração vale para as próximas vendas e montagens; o que já foi vendido ou montado mantém os componentes da época.</p>
              {error && <Notice tone="bad">{error}</Notice>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancelar</Button>
                <SubmitButton pending={pending}>Salvar</SubmitButton>
              </div>
            </>
          )}
        </ActionForm>
      </Dialog>
    </>
  );
}

// ───────────────────────────── Reforma tributária (FIS-19)

export interface ReformGroupView {
  name: string;
  ibsCbsCst: string | null;
  cClassTrib: string | null;
  ibsRateBps: number | null;
  cbsRateBps: number | null;
  isRateBps: number | null;
  ibsCbsRedBps: number | null;
  reformValidFrom: string | null;
}

/**
 * Bloco "Reforma tributária" da aba Fiscal do produto: classificação efetiva (produto sobrepõe CST/cClassTrib do grupo;
 * alíquotas e vigência vêm do grupo) e situação da adesão. Exibido só com `feature.reformaTributaria` ligado.
 */
export function ReformProductPanel({ productId, product, group, adhesion, canEdit }: { productId: string; product: { ibsCbsCst: string | null; cClassTrib: string | null }; group: ReformGroupView | null; adhesion: string; canEdit: boolean }) {
  const cst = product.ibsCbsCst || group?.ibsCbsCst || null;
  const cls = product.cClassTrib || group?.cClassTrib || null;
  const src = (own: string | null, fromGroup: string | null | undefined) => (own ? "produto" : fromGroup ? "grupo" : "não definido");
  return (
    <div className="space-y-3 rounded-lg border border-line bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Reforma tributária (IBS, CBS e IS)</h3>
        <Badge tone={cst && cls ? "good" : "warn"}>{cst && cls ? "Classificado" : "Sem classificação"}</Badge>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
        <div><dt className="text-xs text-slate-500">CST IBS/CBS</dt><dd className="font-mono">{cst ?? "—"} <span className="text-xs text-slate-500">({src(product.ibsCbsCst, group?.ibsCbsCst)})</span></dd></div>
        <div><dt className="text-xs text-slate-500">cClassTrib</dt><dd className="font-mono">{cls ?? "—"} <span className="text-xs text-slate-500">({src(product.cClassTrib, group?.cClassTrib)})</span></dd></div>
        <div><dt className="text-xs text-slate-500">Vigência no grupo</dt><dd>{group?.reformValidFrom ? group.reformValidFrom.split("-").reverse().join("/") : "imediata"}</dd></div>
        <div><dt className="text-xs text-slate-500">IBS (UF)</dt><dd>{formatBps(group?.ibsRateBps ?? 0)}</dd></div>
        <div><dt className="text-xs text-slate-500">CBS</dt><dd>{formatBps(group?.cbsRateBps ?? 0)}</dd></div>
        <div><dt className="text-xs text-slate-500">Redução / IS</dt><dd>{formatBps(group?.ibsCbsRedBps ?? 0)} / {group?.isRateBps ? formatBps(group.isRateBps) : "—"}</dd></div>
      </dl>
      <p className="text-xs text-slate-500">{adhesion} Alíquotas e vigência vêm do grupo tributário{group ? ` “${group.name}”` : ""}.</p>
      {canEdit && (
        <ActionForm action={saveProductReformAction} className="space-y-2">
          {({ pending, error }) => (
            <>
              <input type="hidden" name="productId" value={productId} />
              <FormGrid cols={2}>
                <Field label="CST próprio do IBS/CBS" hint="Vazio = usa o do grupo."><Select name="ibsCbsCst" defaultValue={product.ibsCbsCst ?? ""} options={IBS_CBS_CST_OPTIONS} placeholder="— (do grupo)" /></Field>
                <Field label="cClassTrib próprio" hint="6 dígitos começando pelo CST."><Input name="cClassTrib" defaultValue={product.cClassTrib ?? ""} maxLength={6} inputMode="numeric" className="font-mono" /></Field>
              </FormGrid>
              {error && <Notice tone="bad">{error}</Notice>}
              <div className="flex justify-end"><SubmitButton pending={pending}>Salvar classificação</SubmitButton></div>
            </>
          )}
        </ActionForm>
      )}
    </div>
  );
}

/** Reforma tributária do SERVIÇO (§88): os quatro códigos que a nota de serviço leva. Só com o recurso ligado. */
export function ReformServicePanel({ productId, service, canEdit }: { productId: string; service: { nbs: string; indOp: string; ibsCbsCst: string; cClassTrib: string }; canEdit: boolean }) {
  return (
    <div className="space-y-3 rounded-lg border border-line bg-white p-4">
      <h3 className="text-sm font-semibold">Reforma tributária na nota de serviço (IBS e CBS)</h3>
      <p className="text-xs text-slate-500">Peça os quatro códigos ao contador. Eles preenchem sozinhos a nota deste serviço. A alíquota não é informada aqui: vem da lei, pela data.</p>
      <ActionForm action={saveServiceReformAction} className="space-y-2">
        {({ pending, error }) => (
          <>
            <input type="hidden" name="productId" value={productId} />
            <FormGrid cols={2}>
              <Field label="NBS" hint="9 dígitos (código do serviço)."><Input name="nbs" defaultValue={service.nbs} maxLength={12} disabled={!canEdit} className="font-mono" /></Field>
              <Field label="Indicador da operação" hint="6 dígitos (onde o serviço é tributado)."><Input name="indOp" defaultValue={service.indOp} maxLength={6} inputMode="numeric" disabled={!canEdit} className="font-mono" /></Field>
              <Field label="CST do IBS/CBS"><Select name="ibsCbsCst" defaultValue={service.ibsCbsCst} options={IBS_CBS_CST_OPTIONS} placeholder="—" disabled={!canEdit} /></Field>
              <Field label="cClassTrib" hint="6 dígitos, começa pelo CST."><Input name="cClassTrib" defaultValue={service.cClassTrib} maxLength={6} inputMode="numeric" disabled={!canEdit} className="font-mono" /></Field>
            </FormGrid>
            {error && <Notice tone="bad">{error}</Notice>}
            {canEdit && <div className="flex justify-end"><SubmitButton pending={pending}>Salvar classificação</SubmitButton></div>}
          </>
        )}
      </ActionForm>
    </div>
  );
}

// ───────────────────────────── Ficha complementar (09.19 características, 09.20 dimensões, 09.23 ciclo de vida)

const LIFECYCLE_OPTS = [
  { value: "launch", label: "Lançamento" },
  { value: "regular", label: "Linha" },
  { value: "phase_out", label: "Saindo de linha (não entra em sugestão de compra)" },
  { value: "discontinued", label: "Fora de linha (não entra em sugestão de compra)" },
];

export function ProductSheetPanel({ productId, sheet, canEdit }: { productId: string; sheet: { characteristics: Array<{ name: string; value: string }>; heightMm: number | null; widthMm: number | null; lengthMm: number | null; lifecycle: string | null }; canEdit: boolean }) {
  const [rows, setRows] = useState(sheet.characteristics.length ? sheet.characteristics : [{ name: "", value: "" }]);
  const dims = [sheet.heightMm, sheet.widthMm, sheet.lengthMm];
  if (!canEdit) {
    return (
      <div className="space-y-2 text-sm">
        {sheet.characteristics.length === 0 && !dims.some(Boolean) && !sheet.lifecycle ? <p className="text-slate-500">Sem ficha complementar.</p> : null}
        {sheet.characteristics.map((c) => <p key={c.name}><span className="text-slate-500">{c.name}:</span> {c.value}</p>)}
        {dims.some(Boolean) && <p><span className="text-slate-500">A × L × C:</span> {dims.map((d) => d ?? "—").join(" × ")} mm</p>}
        {sheet.lifecycle && <p><span className="text-slate-500">Ciclo:</span> {LIFECYCLE_OPTS.find((o) => o.value === sheet.lifecycle)?.label ?? sheet.lifecycle}</p>}
      </div>
    );
  }
  const set = (i: number, patch: Partial<{ name: string; value: string }>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  return (
    <ActionForm action={saveProductSheetAction} className="space-y-3">
      {({ pending }) => (
        <>
          <input type="hidden" name="productId" value={productId} />
          <input type="hidden" name="characteristics" value={JSON.stringify(rows.filter((r) => r.name.trim() && r.value.trim()))} />
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-slate-600">Características (ex.: Cor = Azul, Voltagem = 220 V)</p>
            {rows.map((r, i) => (
              <div key={i} className="flex gap-1.5">
                <Input aria-label="Característica" placeholder="Nome" value={r.name} onChange={(e) => set(i, { name: e.target.value })} className="h-8 text-xs" />
                <Input aria-label="Valor" placeholder="Valor" value={r.value} onChange={(e) => set(i, { value: e.target.value })} className="h-8 text-xs" />
                <Button type="button" size="sm" variant="ghost" aria-label="Remover característica" onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((_, k) => k !== i) : [{ name: "", value: "" }]))}><X className="size-4" /></Button>
              </div>
            ))}
            <Button type="button" size="sm" variant="ghost" onClick={() => setRows((rs) => [...rs, { name: "", value: "" }])}><Plus className="size-4" /> Característica</Button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <Field label="Altura (mm)"><Input name="heightMm" inputMode="numeric" defaultValue={sheet.heightMm ?? ""} /></Field>
            <Field label="Largura (mm)"><Input name="widthMm" inputMode="numeric" defaultValue={sheet.widthMm ?? ""} /></Field>
            <Field label="Compr. (mm)"><Input name="lengthMm" inputMode="numeric" defaultValue={sheet.lengthMm ?? ""} /></Field>
          </div>
          <Field label="Ciclo de vida">
            <Select name="lifecycle" defaultValue={sheet.lifecycle ?? ""} options={LIFECYCLE_OPTS} placeholder="Não informado" />
          </Field>
          <div className="flex justify-end">
            <SubmitButton pending={pending} size="sm" variant="secondary">Salvar ficha</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}
