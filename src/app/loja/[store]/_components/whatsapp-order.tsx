"use client";

import { useEffect, useState } from "react";
import { MessageCircle } from "lucide-react";
import { absoluteUrl, whatsappOrderUrl } from "@/domain/ecommerce/catalog-mode";

interface Variant {
  skuId: string;
  label: string;
  sku: string | null;
  price: number;
  available: number;
}

const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Pedido pelo WhatsApp (11.12), no lugar do carrinho, quando a vitrine é só catálogo: o cliente escolhe a variação e a
 * quantidade e abre a conversa com a loja já com o produto, o código, o preço da vitrine e o link do produto.
 */
export function WhatsappOrder({ phone, storeName, title, variants, axis, path, compareAt }: { phone: string | null; storeName: string; title: string; variants: Variant[]; axis: string | null; path: string; compareAt: number | null }) {
  const [skuId, setSkuId] = useState(variants.find((v) => v.available > 0)?.skuId ?? variants[0]?.skuId ?? "");
  const [qty, setQty] = useState(1);
  const [url, setUrl] = useState(path);
  useEffect(() => setUrl(absoluteUrl(window.location.origin, path)), [path]);
  const v = variants.find((x) => x.skuId === skuId) ?? variants[0];
  if (!v) return null;
  const href = whatsappOrderUrl(phone, { storeName, title, variant: variants.length > 1 ? v.label : null, sku: v.sku, price: v.price, qty, url });
  return (
    <div className="space-y-4">
      <p>
        {compareAt && compareAt > v.price && <span className="mr-2 text-slate-400 line-through">{brl(compareAt)}</span>}
        <span className="text-3xl font-bold text-slate-900">{brl(v.price)}</span>
      </p>
      {variants.length > 1 && (
        <div>
          <label htmlFor="variacao" className="mb-1 block text-sm font-medium text-slate-700">{axis ?? "Opção"}</label>
          <select id="variacao" value={skuId} onChange={(e) => setSkuId(e.target.value)} className="h-11 w-full rounded-md border border-slate-300 bg-white px-3 text-sm">
            {variants.map((x) => (
              <option key={x.skuId} value={x.skuId}>{x.label} — {brl(x.price)}{x.available > 0 ? "" : " (sem estoque)"}</option>
            ))}
          </select>
        </div>
      )}
      <div>
        <label htmlFor="quantidade" className="mb-1 block text-sm font-medium text-slate-700">Quantidade</label>
        <input id="quantidade" type="number" min={1} max={999} value={qty} onChange={(e) => setQty(Math.min(999, Math.max(1, Math.floor(Number(e.target.value)) || 1)))} className="h-11 w-28 rounded-md border border-slate-300 bg-white px-3 text-sm" />
      </div>
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" className="flex w-full items-center justify-center gap-2 rounded-md bg-[var(--store-accent)] px-4 py-3 text-base font-semibold text-[var(--store-on-accent)] hover:brightness-95">
          <MessageCircle className="size-5" aria-hidden /> Pedir pelo WhatsApp
        </a>
      ) : (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">Fale com a loja pelos contatos do rodapé para fazer o pedido.</p>
      )}
      <p className="text-xs text-slate-500">A loja confirma preço, disponibilidade, pagamento e entrega pela conversa.</p>
    </div>
  );
}
