"use client";

import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { inputClass } from "@/components/ui/form";
import { cn } from "@/components/ui/cn";
import { formatMoney } from "@/lib/money";
import { searchFoodSkusAction, type FoodSkuHit } from "../actions";

const show = (c: number | null) => (c === null ? "" : (c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

/** Preço opcional: vazio = sem preço próprio (diferente de 0,00). */
export function PriceInput({ value, onChange, placeholder, label, className }: { value: number | null; onChange: (v: number | null) => void; placeholder?: string; label: string; className?: string }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      inputMode="decimal" aria-label={label} placeholder={placeholder ?? "—"} className={cn(inputClass, "tabular h-9 text-right", className)}
      value={text ?? show(value)} onFocus={() => setText(show(value))} onBlur={() => setText(null)}
      onChange={(e) => {
        setText(e.target.value);
        const raw = e.target.value.replace(/[^\d,.]/g, "");
        if (!raw) return onChange(null);
        const n = Math.round(Number(raw.includes(",") ? raw.replace(/\./g, "").replace(",", ".") : raw) * 100);
        if (Number.isFinite(n)) onChange(n);
      }}
    />
  );
}

export interface PickedSku { id: string; name: string }

/** Produto do ERP: mostra o escolhido e permite trocar ou tirar. */
export function ProductPick({ value, onChange, placeholder, clearable = true }: { value: PickedSku | null; onChange: (v: FoodSkuHit | null) => void; placeholder: string; clearable?: boolean }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<FoodSkuHit[] | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    const mine = ++seq.current;
    if (q.trim().length < 2) {
      setHits(null);
      return;
    }
    const t = setTimeout(async () => {
      const r = await searchFoodSkusAction(q);
      // só a última busca vale (resposta atrasada não troca a lista)
      if (mine === seq.current) setHits(r.ok ? (r.data ?? []) : []);
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  if (value)
    return (
      <div className="flex min-h-9 items-center justify-between gap-2 rounded-md border border-line bg-slate-50 px-3 py-1.5 text-sm">
        <span className="min-w-0 truncate">{value.name}</span>
        <button type="button" className="focus-ring shrink-0 rounded text-xs font-medium text-brand-700" onClick={() => onChange(null)}>{clearable ? <X className="size-4" aria-label="Tirar produto" /> : "Trocar"}</button>
      </div>
    );
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" aria-hidden />
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} aria-label={placeholder} className={cn(inputClass, "h-9 pl-8")} onKeyDown={(e) => e.key === "Enter" && e.preventDefault()} />
      {hits && (
        <ul className="absolute z-30 mt-1 max-h-64 w-full min-w-56 overflow-y-auto rounded-md border border-line bg-white py-1 shadow-lg">
          {!hits.length && <li className="px-3 py-2 text-sm text-slate-500">Nenhum produto encontrado.</li>}
          {hits.map((h) => (
            <li key={h.id}>
              <button type="button" className="flex w-full justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-brand-50" onClick={() => { onChange(h); setQ(""); setHits(null); }}>
                <span>{h.name}<span className="block text-xs text-slate-500">{h.sku}</span></span>
                <span className="tabular text-xs text-slate-500">{formatMoney(h.price)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export const move = <T,>(list: T[], i: number, by: number): T[] => {
  const j = i + by;
  if (j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
};
