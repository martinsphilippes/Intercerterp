"use client";

import { useEffect, useRef, useState } from "react";
import { Minus, Plus, Trash2 } from "lucide-react";
import { Input, Field } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/money";
import { counterPresaleAction } from "../actions";

interface Hit { skuId: string; name: string; sku: string; unitCode: string; listPrice: number; priced: boolean; available: number | null; service: boolean }
interface Line { skuId: string; name: string; sku: string; unitCode: string; listPrice: number; qty: number }

/** Tela do balcão (14.04): busca simples (mesma busca do PDV), lista de itens e "Salvar pré-venda". Preço exibido é o de tabela; o caixa confere tudo na conclusão. */
export function CounterApp() {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, setPending] = useState(false);
  const req = useRef(0);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setHits([]); return; }
    const id = ++req.current;
    const t = setTimeout(async () => {
      const code = /^[0-9]{6,14}$/.test(term);
      const res = await fetch(`/api/pdv/products?${new URLSearchParams(code ? { code: term } : { q: term, limit: "20" })}`, { cache: "no-store" }).catch(() => null);
      const body = res?.ok ? await res.json() : { items: [] };
      if (id === req.current) setHits(body.items ?? []);
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const add = (h: Hit) => {
    if (!h.priced) { setMsg({ ok: false, text: `${h.name}: sem preço vigente.` }); return; }
    setLines((ls) => {
      const i = ls.findIndex((l) => l.skuId === h.skuId);
      if (i >= 0) return ls.map((l, k) => (k === i ? { ...l, qty: l.qty + 1000 } : l));
      return [...ls, { skuId: h.skuId, name: h.name, sku: h.sku, unitCode: h.unitCode, listPrice: h.listPrice, qty: 1000 }];
    });
    setQ("");
    setHits([]);
  };
  const setQty = (skuId: string, qty: number) => setLines((ls) => ls.map((l) => (l.skuId === skuId ? { ...l, qty: Math.max(1, qty) } : l)));
  const total = lines.reduce((a, l) => a + Math.round((l.listPrice * l.qty) / 1000), 0);

  const save = async () => {
    setPending(true);
    setMsg(null);
    const r = await counterPresaleAction({ name: name.trim() || null, notes: notes.trim() || null, items: lines.map((l) => ({ skuId: l.skuId, qty: l.qty })) });
    setPending(false);
    if (r.ok) { setLines([]); setName(""); setNotes(""); setMsg({ ok: true, text: r.message ?? "Pré-venda salva." }); }
    else setMsg({ ok: false, text: r.error });
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="space-y-2">
        <Input aria-label="Buscar produto" placeholder="Nome, código ou leia o código de barras" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        {hits.length > 0 && (
          <ul className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
            {hits.map((h) => (
              <li key={h.skuId}>
                <button type="button" className="flex w-full justify-between gap-2 px-3 py-2 text-left hover:bg-brand-50 disabled:opacity-50" disabled={!h.priced} onClick={() => add(h)}>
                  <span>{h.name} <span className="font-mono text-xs text-slate-500">{h.sku}</span></span>
                  <span className="tabular">{h.priced ? formatMoney(h.listPrice) : "sem preço"}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="space-y-3 rounded-lg border border-line bg-white p-3">
        {lines.length === 0 ? <p className="text-sm text-slate-500">Nenhum item.</p> : (
          <ul className="divide-y divide-line text-sm">
            {lines.map((l) => (
              <li key={l.skuId} className="flex items-center justify-between gap-2 py-1.5">
                <span className="min-w-0 flex-1 truncate">{l.name}</span>
                <span className="flex items-center gap-1">
                  <Button type="button" size="sm" variant="ghost" aria-label="Menos" onClick={() => setQty(l.skuId, l.qty - 1000)}><Minus className="size-4" /></Button>
                  <input aria-label={`Quantidade de ${l.name}`} className="h-8 w-16 rounded border border-line px-1 text-right tabular" type="number" min={0.001} step="any" value={l.qty / 1000} onChange={(e) => setQty(l.skuId, Math.round(Number(e.target.value || 0) * 1000))} />
                  <Button type="button" size="sm" variant="ghost" aria-label="Mais" onClick={() => setQty(l.skuId, l.qty + 1000)}><Plus className="size-4" /></Button>
                  <Button type="button" size="sm" variant="ghost" aria-label="Remover" onClick={() => setLines((ls) => ls.filter((x) => x.skuId !== l.skuId))}><Trash2 className="size-4" /></Button>
                </span>
                <span className="w-24 text-right tabular">{formatMoney(Math.round((l.listPrice * l.qty) / 1000))}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-right font-semibold">Total (tabela): {formatMoney(total)}</p>
        <Field label="Identificação (nome do cliente)"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Maria — camiseta azul" /></Field>
        <Field label="Observação (opcional)"><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <Button type="button" variant="primary" disabled={!lines.length || pending} loading={pending} onClick={save}>Salvar pré-venda e mandar para o caixa</Button>
        {msg && <p className={msg.ok ? "text-sm text-emerald-700" : "text-sm text-red-700"} role="status">{msg.text}</p>}
      </div>
    </div>
  );
}
