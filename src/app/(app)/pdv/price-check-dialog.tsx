"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, ScanBarcode } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/ui/form";
import { cn } from "@/components/ui/cn";
import { formatMoney, formatQty } from "@/lib/money";
import type { ProductHit } from "./product-search";

/** Código de barras / SKU lido pelo leitor (mesma regra da busca do PDV). */
export const looksLikePriceCode = (t: string) => /^[0-9]{6,14}$/.test(t) || /^[A-Z0-9][A-Z0-9-]{2,}$/.test(t);

/**
 * Consulta rápida de preço no caixa (07.20, tecla F3): o operador lê o código ou digita a descrição e vê o preço
 * vigente da tabela do atendimento, o atacado e o disponível na filial — SEM lançar o item na venda.
 * Usa a mesma busca do PDV (/api/pdv/products), então vale a mesma permissão e as mesmas regras de preço.
 */
export function PriceCheckDialog({ open, onClose, priceTableId }: { open: boolean; onClose: () => void; priceTableId: string | null }) {
  const [term, setTerm] = useState("");
  const [items, setItems] = useState<ProductHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (!open) return;
    setTerm("");
    setItems(null);
    setError(null);
    const t = setTimeout(() => inputRef.current?.focus(), 30);
    return () => clearTimeout(t);
  }, [open]);

  const search = async (raw: string) => {
    const q = raw.trim();
    if (!q) return;
    const my = ++seq.current;
    // limpa só o que foi enviado: um código lido enquanto a consulta anda não se perde
    setTerm((t) => (t.trim() === q ? "" : t));
    setBusy(true);
    setError(null);
    try {
      const params: Record<string, string> = looksLikePriceCode(q.toUpperCase()) ? { code: q } : { q, limit: "10" };
      const qs = new URLSearchParams({ ...params, ...(priceTableId ? { tabela: priceTableId } : {}) });
      const res = await fetch(`/api/pdv/products?${qs}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Não foi possível consultar.");
      let found: ProductHit[] = data.items ?? [];
      // código não achado: tenta pela descrição
      if (!found.length && params.code) {
        const r2 = await fetch(`/api/pdv/products?${new URLSearchParams({ q, limit: "10", ...(priceTableId ? { tabela: priceTableId } : {}) })}`, { cache: "no-store" });
        if (r2.ok) found = ((await r2.json().catch(() => ({})))?.items ?? []) as ProductHit[];
      }
      if (my !== seq.current) return; // chegou depois de uma consulta mais nova
      setItems(found);
    } catch (e) {
      if (my !== seq.current) return;
      setError(e instanceof Error ? e.message : "Não foi possível consultar.");
      setItems(null);
    } finally {
      if (my === seq.current) setBusy(false);
      inputRef.current?.focus();
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title="Consultar preço (F3)" size="lg" footer={<Button onClick={onClose}>Voltar ao atendimento (Esc)</Button>}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void search(term);
        }}
        className="flex gap-2"
      >
        <div className="relative flex-1">
          <ScanBarcode className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <input ref={inputRef} value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Leia o código de barras ou digite o nome" aria-label="Código ou nome do produto" className={cn(inputClass, "h-9 pl-8")} autoComplete="off" />
        </div>
        <Button type="submit" variant="primary" disabled={!term.trim()}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : "Consultar"}
        </Button>
      </form>
      <p className="mt-2 text-xs text-slate-500">Só consulta: o item não entra na venda.</p>
      {error && <p role="alert" className="mt-3 rounded border border-red-200 bg-red-50 p-2 text-sm text-red-800">{error}</p>}
      {items && !items.length && <p className="mt-3 text-sm text-slate-600">Nenhum produto encontrado.</p>}
      {items && items.length > 0 && (
        <ul className="mt-3 divide-y divide-line rounded border border-line" aria-label="Resultado da consulta">
          {items.map((h) => (
            <li key={h.skuId} className="flex flex-wrap items-baseline justify-between gap-2 p-3">
              <div className="min-w-0">
                <p className="font-medium text-ink">{h.name}</p>
                <p className="text-xs text-slate-500">
                  {h.sku}
                  {h.barcode ? ` · ${h.barcode}` : ""}
                  {h.brandName ? ` · ${h.brandName}` : ""}
                </p>
              </div>
              <div className="w-full sm:w-auto sm:text-right">
                <p className="text-2xl font-bold tabular-nums text-ink">{h.priced ? formatMoney(h.listPrice) : "Sem preço"}</p>
                <p className="text-xs text-slate-500">por {h.unitCode}</p>
                {h.wholesalePrice != null && h.wholesaleMinQty != null && (
                  <p className="text-xs text-slate-600">Atacado: {formatMoney(h.wholesalePrice)} a partir de {formatQty(h.wholesaleMinQty)}</p>
                )}
                {!h.service && h.available != null && <p className={`text-xs ${h.available > 0 ? "text-emerald-700" : "text-red-700"}`}>Disponível: {formatQty(h.available)}</p>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
