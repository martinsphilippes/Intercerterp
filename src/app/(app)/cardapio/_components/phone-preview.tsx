"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Minus, Plus, UtensilsCrossed } from "lucide-react";
import { cn } from "@/components/ui/cn";
import { formatMoney } from "@/lib/money";
import type { MenuView, Quote, ViewGroup, ViewItem } from "@/domain/food/engine";
import { quoteFoodAction } from "../actions";

const STORE_TEXT = { open: "Aberto agora", closed: "Fechado agora", no_hours: "Horário não definido" } as const;

function Photo({ id, name, className }: { id: string | null; name: string; className: string }) {
  if (!id) return <div className={cn("flex shrink-0 items-center justify-center bg-orange-50 text-orange-300", className)} aria-hidden><UtensilsCrossed className="size-7" /></div>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={`/api/files/${id}?inline=1`} alt={name} className={cn("shrink-0 object-cover", className)} />;
}

function rule(g: ViewGroup, max: number) {
  if (g.kind === "flavor") return max === 1 ? "Escolha 1 sabor" : `Escolha de 1 a ${max} sabores`;
  if (g.min === 0) return `Opcional · até ${max}`;
  return g.min === max ? `Obrigatório · escolha ${max}` : `Obrigatório · de ${g.min} a ${max}`;
}

function ItemSheet({ item, branchId, when, onBack }: { item: ViewItem; branchId: string; when: string; onBack: () => void }) {
  const [sizeId, setSizeId] = useState(item.sizes.length === 1 ? item.sizes[0].id : "");
  const [picked, setPicked] = useState<Record<string, number>>({});
  const [qty, setQty] = useState(1);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [error, setError] = useState<string | null>(null);
  const size = item.sizes.find((s) => s.id === sizeId);
  const needsSize = item.sizes.length > 0 && !size;
  const limit = (g: ViewGroup) => (g.kind === "flavor" ? Math.max(1, size?.maxFlavors || g.max) : g.max);
  const units = (g: ViewGroup) => g.options.reduce((a, o) => a + (picked[`${g.id}|${o.id}`] ?? 0), 0);
  const body = JSON.stringify({ itemId: item.id, sizeId: size?.id ?? null, qty, choices: Object.entries(picked).filter(([, n]) => n > 0).map(([k, n]) => ({ groupId: k.split("|")[0], optionId: k.split("|")[1], qty: n })) });

  // o preço vem SEMPRE do servidor; só a última resposta vale (toques rápidos)
  const seq = useRef(0);
  useEffect(() => {
    const mine = ++seq.current;
    if (needsSize) {
      setQuote(null);
      return;
    }
    const t = setTimeout(async () => {
      const r = await quoteFoodAction(branchId, when, JSON.parse(body));
      if (mine !== seq.current) return;
      setError(r.ok ? null : r.error);
      setQuote(r.ok ? (r.data ?? null) : null);
    }, 150);
    return () => clearTimeout(t);
  }, [body, branchId, when, needsSize]);

  const change = (g: ViewGroup, optionId: string, by: number) => {
    const key = `${g.id}|${optionId}`;
    setPicked((p) => {
      const next = { ...p };
      // grupo de uma escolha só: tocar em outra troca
      if (by > 0 && limit(g) === 1) for (const o of g.options) next[`${g.id}|${o.id}`] = 0;
      next[key] = Math.max(0, (next[key] ?? 0) + by);
      return next;
    });
  };
  const chooseSize = (id: string) => {
    setSizeId(id);
    // troca de tamanho: tira o sabor que não cabe ou não é vendido no tamanho novo
    const max = item.sizes.find((s) => s.id === id)?.maxFlavors || 1;
    setPicked((p) => {
      const next = { ...p };
      for (const g of item.groups.filter((x) => x.kind === "flavor")) {
        let left = max;
        for (const o of g.options) {
          const key = `${g.id}|${o.id}`;
          if (!next[key]) continue;
          if (left <= 0 || !(id in o.price)) next[key] = 0;
          else left--;
        }
      }
      return next;
    });
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 overflow-y-auto">
        <div className="relative">
          <Photo id={item.imageFileId} name={item.name} className="h-32 w-full" />
          <button type="button" onClick={onBack} aria-label="Voltar ao cardápio" className="absolute left-3 top-3 rounded-full bg-white p-2 shadow"><ArrowLeft className="size-5" /></button>
        </div>
        <div className="px-4 py-3">
          <h2 className="text-lg font-bold text-ink">{item.name}</h2>
          {item.description && <p className="text-sm text-slate-600">{item.description}</p>}
          {item.halfRule && <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">{item.halfRule}</p>}
        </div>
        {item.sizes.length > 0 && (
          <section>
            <header className="flex items-center justify-between bg-slate-100 px-4 py-2"><h3 className="text-sm font-semibold">Tamanho</h3><span className="text-xs text-slate-600">Obrigatório · escolha 1</span></header>
            <div className="grid grid-cols-3 gap-2 px-4 py-3">
              {item.sizes.map((z) => (
                <button key={z.id} type="button" aria-pressed={z.id === sizeId} onClick={() => chooseSize(z.id)} className={cn("rounded-lg border px-2 py-2 text-center", z.id === sizeId ? "border-orange-600 bg-orange-50 ring-1 ring-orange-600" : "border-line")}>
                  <span className="block font-semibold">{z.name}</span>
                  <span className="block text-[11px] text-slate-600">a partir de {formatMoney(z.from)}</span>
                </button>
              ))}
            </div>
          </section>
        )}
        {needsSize ? <p className="px-4 py-4 text-sm text-slate-500">Escolha o tamanho para ver os sabores e adicionais com o preço certo.</p> : item.groups.map((g) => {
          const max = limit(g);
          const full = units(g) >= max;
          return (
            <section key={g.id}>
              <header className="flex items-center justify-between gap-2 bg-slate-100 px-4 py-2">
                <div><h3 className="text-sm font-semibold">{g.name}</h3><p className="text-xs text-slate-600">{rule(g, max)}</p></div>
                <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", units(g) >= g.min && units(g) > 0 ? "bg-emerald-100 text-emerald-800" : "bg-white text-slate-600")}>{units(g)}/{max}</span>
              </header>
              <ul className="divide-y divide-line px-4">
                {g.options.filter((o) => (size?.id ?? "") in o.price).map((o) => {
                  const n = picked[`${g.id}|${o.id}`] ?? 0;
                  const price = o.price[size?.id ?? ""];
                  const canAdd = o.available && n < o.maxQty && (!full || max === 1);
                  return (
                    <li key={o.id} className={cn("flex items-center justify-between gap-3 py-2.5", !o.available && "opacity-50")}>
                      <div className="min-w-0">
                        <p className="text-sm">{o.name}{o.maxQty > 1 && <span className="text-xs text-slate-500"> (até {o.maxQty}x)</span>}</p>
                        <p className="text-xs text-slate-600">{!o.available ? "Indisponível no momento" : g.kind === "flavor" ? formatMoney(price) : price > 0 ? `+ ${formatMoney(price)}` : "Grátis"}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {n > 0 && <button type="button" aria-label={`Tirar ${o.name}`} onClick={() => change(g, o.id, -1)} className="rounded-full border border-orange-600 p-1.5 text-orange-700"><Minus className="size-4" /></button>}
                        {n > 0 && <span className="w-5 text-center text-sm font-semibold">{n}</span>}
                        <button type="button" aria-label={`Escolher ${o.name}`} disabled={!canAdd} onClick={() => change(g, o.id, 1)} className="rounded-full bg-orange-600 p-1.5 text-white disabled:bg-slate-200"><Plus className="size-4" /></button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
      <footer className="border-t border-line bg-white px-4 py-3">
        {quote?.ok && quote.lines.length > 0 && (
          <ul className="mb-2 max-h-24 space-y-0.5 overflow-y-auto text-xs text-slate-600">
            {quote.lines.map((l, i) => <li key={i} className="flex justify-between gap-3"><span>{l.qty > 1 ? `${l.qty}x ` : ""}{l.label}</span><span className="tabular whitespace-nowrap">{l.total > 0 ? formatMoney(l.total) : "Grátis"}</span></li>)}
            {quote.halfRule && <li className="font-medium text-amber-800">{quote.halfRule.label}</li>}
          </ul>
        )}
        <p aria-live="polite" className="mb-2 text-xs text-red-700 empty:hidden">{error ?? (quote && !quote.ok ? quote.error : "")}</p>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 rounded-lg border border-line px-2 py-1.5">
            <button type="button" aria-label="Menos um" disabled={qty <= 1} onClick={() => setQty(qty - 1)} className="p-1 disabled:opacity-30"><Minus className="size-4" /></button>
            <span className="w-5 text-center text-sm font-semibold">{qty}</span>
            <button type="button" aria-label="Mais um" disabled={qty >= 99} onClick={() => setQty(qty + 1)} className="p-1"><Plus className="size-4" /></button>
          </div>
          <div className={cn("flex flex-1 items-center justify-between rounded-lg px-4 py-2.5 text-sm font-semibold", quote?.ok ? "bg-orange-600 text-white" : "bg-slate-200 text-slate-600")}><span>Total</span><span className="tabular">{quote?.ok ? formatMoney(quote.total) : "—"}</span></div>
        </div>
        <p className="mt-2 text-center text-[11px] text-slate-500">Prévia: ainda não recebe pedidos.</p>
      </footer>
    </div>
  );
}

/** Cardápio como o cliente vai ver. No computador aparece numa moldura de celular; no celular ocupa a tela. */
export function PhonePreview({ view, branchName, branchId, when }: { view: MenuView; branchName: string; branchId: string; when: string }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const items = view.categories.flatMap((c) => c.items);
  const open = items.find((i) => i.id === openId && i.available);
  return (
    <div className="mx-auto h-[calc(100dvh-7rem)] w-full max-w-[390px] overflow-hidden rounded-xl border border-line bg-white shadow-xl sm:h-[720px] sm:rounded-3xl sm:border-4 sm:border-slate-800" data-testid="food-preview">
      {open ? (
        <ItemSheet key={open.id} item={open} branchId={branchId} when={when} onBack={() => setOpenId(null)} />
      ) : (
        <div className="h-full overflow-y-auto">
          <header className="bg-orange-600 px-4 pb-4 pt-6 text-white">
            <h2 className="text-xl font-bold">{view.name}</h2>
            <p className="text-sm opacity-90">{branchName}</p>
            <span className={cn("mt-2 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold", view.store === "open" ? "bg-emerald-100 text-emerald-900" : "bg-white text-slate-800")}>{STORE_TEXT[view.store]}</span>
          </header>
          {!view.categories.length && <p className="px-4 py-10 text-center text-sm text-slate-500">Nenhum item para mostrar ainda.</p>}
          {view.categories.map((c) => (
            <section key={c.id} className="px-4 pt-4">
              <h3 className="text-base font-bold text-ink">{c.name}</h3>
              {c.description && <p className="text-xs text-slate-500">{c.description}</p>}
              <ul className="divide-y divide-line">
                {c.items.map((i) => (
                  <li key={i.id}>
                    <button type="button" disabled={!i.available} onClick={() => setOpenId(i.id)} className="flex w-full items-center justify-between gap-3 py-3 text-left disabled:cursor-not-allowed">
                      <span className={cn("min-w-0", !i.available && "opacity-60")}>
                        <span className="block font-medium text-ink">{i.name}</span>
                        {i.description && <span className="line-clamp-2 text-xs text-slate-500">{i.description}</span>}
                        {i.available ? <span className="mt-1 block text-sm font-semibold text-orange-700">{i.hasRange ? "a partir de " : ""}{formatMoney(i.from)}</span> : null}
                      {i.note && <span className="mt-1 inline-block rounded-full bg-slate-200 px-2 py-0.5 text-xs font-semibold text-slate-800">{i.note}</span>}
                      </span>
                      <Photo id={i.imageFileId} name={i.name} className={cn("size-20 rounded-lg", !i.available && "opacity-50 grayscale")} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
