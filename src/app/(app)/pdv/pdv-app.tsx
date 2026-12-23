"use client";

import { formatTime, formatDateTime } from "@/lib/dates";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle, ArrowLeftRight, BadgePercent, Ban, CheckCircle2, ClipboardList, CloudOff, CreditCard, FileInput, HandCoins, LogOut, Minus, Monitor, Pencil, Plus, RefreshCcw, Save, ShoppingCart, Tag, Trash2, UserRound, Wallet,
} from "lucide-react";
import { Dialog, Drawer } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button, LinkButton } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/components/ui/cn";
import { formatMoney, formatQty, formatBps, QTY, pct } from "@/lib/money";
import { formatDoc, formatPhone } from "@/lib/core/text";
import { cartTotals, effectiveUnitPrice, tablePrice, type CartItem, type CartPromotions } from "@/domain/cart-calc";
import { ProductSearch, type ProductHit, type ProductSearchHandle, type ScaleHit } from "./product-search";
import { CustomerPicker, type CustomerInfo } from "./customer-picker";
import { OverdueAlert } from "./overdue-alert";
import { cancelCartAction, importDocumentAction, parkCartAction, removeCartItemAction, resumeCartAction, saveCartAction, startExchangeAction, type PlainCart } from "./actions";
import { ImportDocumentDialog } from "./import-document-dialog";
import { ReceivablesDialog, type ReceiveMethod } from "./receivables-dialog";
import { PriceCheckDialog } from "./price-check-dialog";

type Line = CartItem & { key?: string };

export interface PdvProps {
  branch: { id: string; name: string };
  companyName: string;
  operator: { id: string; name: string; discountLimitBps: number; canOverLimit: boolean; canCreateCustomer: boolean; canViewFinance?: boolean; canCancelCart?: boolean };
  terminal: { id: string; name: string; code: string; printerMode: string | null; scannerMode: string | null };
  terminals: Array<{ id: string; name: string; code: string; status: string }>;
  session: { id: string; number: number; openedAt: string; operatorName: string; status: string; operatorMismatch?: "warn" | "block" | null } | null;
  cart: PlainCart;
  customer: CustomerInfo | null;
  priceTables: Array<{ value: string; label: string }>;
  categories: Array<{ value: string; label: string }>;
  brands: Array<{ value: string; label: string }>;
  sellers: Array<{ value: string; label: string }>;
  quickMethods: Array<{ id: string; name: string; kind: string }>;
  fiscal: { label: string; tone: "sim" | "warn" | "good" | "neutral" };
  parked: Array<{ id: string; name: string | null; customerName: string | null; total: number; itemsCount: number; parkedAt: string; expired: boolean; operatorName: string; terminalName: string }>;
  allowNegative: boolean;
  /** venda por grade (47.05) ligada em Parâmetros */
  gridSale?: boolean;
  exchange: { returnId: string; number: number; saleNumber: number; voucherCode: string | null; voucherBalance: number } | null;
  pendingExchange: { returnId: string; number: number; itemsTotal: number; credit: number } | null;
  /** recebimento de parcelas do crediário no caixa (parâmetro feature.recebimentoPdv + permissão); null = ação oculta */
  receivables: { methods: ReceiveMethod[]; canReverse: boolean } | null;
  /** orçamento/pedido (PDV-12): parâmetro feature.documentoComercial + acesso a Vendas; null = ação oculta */
  salesDocs?: { importId: string | null } | null;
  /** promoções vigentes (CAD-15, parâmetro feature.promocoes); null = sem promoção */
  promotions?: CartPromotions | null;
}

const TERMINAL_COOKIE = "ic_pdv_terminal";
const lsKey = (cartId: string) => `ic.pdv.cart.${cartId}`;

function isTyping(el: Element | null) {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const input = el as HTMLInputElement;
    return input.value.length > 0 || !input.hasAttribute("data-pdv-search");
  }
  return (el as HTMLElement).isContentEditable;
}

/**
 * Frente de caixa (Tela 4) — modo dedicado em tela cheia: área de itens ampla, totais sempre visíveis,
 * operação por teclado e leitor, atendimento gravado no servidor (e cópia local) a cada alteração.
 */
export function PdvApp(props: PdvProps) {
  const router = useRouter();
  const toast = useToast();
  const [cart, setCart] = useState<PlainCart>(props.cart);
  const [customer, setCustomer] = useState<CustomerInfo | null>(props.customer);
  const [selected, setSelected] = useState(props.cart.items.length ? props.cart.items.length - 1 : -1);
  const [saveState, setSaveState] = useState<{ state: "saved" | "saving" | "error"; at?: string; error?: string }>({ state: "saved", at: props.cart.updatedAt });
  const [dialog, setDialog] = useState<null | "customer" | "discount" | "line" | "park" | "cancel" | "new" | "parked" | "receive" | "import" | "remove" | "price">(props.salesDocs?.importId ? "import" : null);
  // §44: item já registrado a remover que exige autorização do supervisor; atendimento/pré-venda a cancelar
  const [removal, setRemoval] = useState<{ index: number; skuId: string; name: string; qty: number; removedQty: number; unitCode?: string; error?: string; after?: () => void } | null>(null);
  const [cancelTarget, setCancelTarget] = useState<{ id: string; total: number; parked: boolean } | null>(null);
  const [pending, start] = useTransition();
  const searchRef = useRef<ProductSearchHandle>(null);
  const dirty = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cartRef = useRef(cart);
  cartRef.current = cart;

  // relógio das promoções por dia/horário: recalcula a cada minuto (o servidor confere de novo na conclusão)
  const [minute, setMinute] = useState(0);
  useEffect(() => {
    if (!props.promotions) return;
    const t = setInterval(() => setMinute((m) => m + 1), 60000);
    return () => clearInterval(t);
  }, [props.promotions]);
  const totals = useMemo(() => cartTotals(cart, cart.salesDocumentId ? null : props.promotions), [cart, props.promotions, minute]); // eslint-disable-line react-hooks/exhaustive-deps
  const items = cart.items as Line[];

  // Outro atendimento (retomada, nova venda) chega com outro id e remonta o componente (key);
  // re-renderizações do servidor para o MESMO atendimento não sobrescrevem o estado local ainda não gravado.

  // ── terminal escolhido fica no navegador
  useEffect(() => {
    try {
      document.cookie = `${TERMINAL_COOKIE}=${props.branch.id}:${props.terminal.id}; path=/; max-age=31536000; samesite=lax`;
      localStorage.setItem(`ic.pdv.terminal.${props.branch.id}`, props.terminal.id);
    } catch {
      /* sem armazenamento */
    }
  }, [props.branch.id, props.terminal.id]);

  // ── recuperação: cópia local mais nova que a do servidor (ex.: queda de rede antes do autosalvamento)
  useEffect(() => {
    try {
      const raw = localStorage.getItem(lsKey(props.cart.id));
      if (!raw) return;
      const backup = JSON.parse(raw);
      if (backup && backup.synced === false && backup.cart?.id === props.cart.id && backup.savedAt > (props.cart.updatedAt ?? "")) {
        setCart((c) => ({ ...c, ...backup.cart, id: c.id }));
        dirty.current = true;
        toast("info", "Atendimento recuperado da cópia local deste navegador.");
        scheduleSave(0);
      }
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.cart.id]);

  const persist = useCallback(async () => {
    if (!dirty.current) return true;
    const c = cartRef.current;
    dirty.current = false;
    setSaveState({ state: "saving" });
    const res = await saveCartAction(c.id, {
      items: c.items, customerId: c.customerId, cpfOnInvoice: c.cpfOnInvoice, priceTableId: c.priceTableId, globalDiscount: c.globalDiscount, globalDiscountBps: c.globalDiscountBps, surcharge: c.surcharge, notes: c.notes,
      sellerId: c.sellerId, emitFiscal: c.emitFiscal,
    });
    if (!res.ok) {
      setSaveState({ state: "error", error: res.error });
      if (res.code === "cart_converted" || res.code === "cart_not_open") {
        toast("error", res.error);
        router.refresh();
      } else if (res.code === "remove_item_required") {
        // cópia local com menos itens que o servidor: a remoção precisa passar pela autorização — recarrega do servidor
        toast("error", res.error);
        try {
          localStorage.removeItem(lsKey(c.id));
        } catch {
          /* ignore */
        }
        window.location.reload();
      } else dirty.current = true;
      return false;
    }
    try {
      localStorage.setItem(lsKey(c.id), JSON.stringify({ cart: c, savedAt: new Date().toISOString(), synced: true }));
    } catch {
      /* ignore */
    }
    setSaveState({ state: "saved", at: res.data!.updatedAt });
    return true;
  }, [router, toast]);

  const scheduleSave = useCallback(
    (delay = 500) => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => void persist(), delay);
    },
    [persist],
  );

  const update = useCallback(
    (fn: (c: PlainCart) => PlainCart) => {
      setCart((c) => {
        const next = fn(c);
        try {
          localStorage.setItem(lsKey(next.id), JSON.stringify({ cart: next, savedAt: new Date().toISOString(), synced: false }));
        } catch {
          /* ignore */
        }
        return next;
      });
      dirty.current = true;
      scheduleSave();
    },
    [scheduleSave],
  );

  // grava pendências ao sair/atualizar
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if (dirty.current) {
        void persist();
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [persist]);

  // ── itens
  const qtyInCart = (skuId: string, exceptIdx = -1) => items.reduce((a, l, i) => (l.skuId === skuId && i !== exceptIdx ? a + l.qty : a), 0);

  const stockBlocks = (line: Pick<Line, "service" | "available" | "skuId" | "name">, newQty: number, idx = -1) => {
    if (line.service || props.allowNegative || line.available == null) return null;
    const total = qtyInCart(line.skuId, idx) + newQty;
    if (total > line.available) return `Sem saldo disponível para ${line.name}: disponível ${formatQty(line.available)}, no atendimento ${formatQty(total)}. A configuração comercial não permite venda sem saldo.`;
    return null;
  };

  const addHit = (hit: ProductHit, qty: number, scale?: ScaleHit) => {
    if (!hit.priced) {
      toast("error", `${hit.name} sem preço vigente na tabela selecionada.`);
      return false;
    }
    // etiqueta de balança vira linha própria (o total de cada etiqueta fica visível e não se mistura a outra leitura)
    const existing = scale ? -1 : items.findIndex((l) => l.skuId === hit.skuId && l.unitPrice == null && !l.itemDiscount && !l.itemSurcharge && !l.scale && !l.lot);
    const block = stockBlocks({ ...hit }, existing >= 0 ? items[existing].qty + qty : qty, existing);
    if (block) {
      toast("error", block);
      return false;
    }
    if (!hit.service && hit.available != null && qtyInCart(hit.skuId) + qty > hit.available) toast("info", `Venda sem saldo permitida pela configuração comercial: ${hit.name} (disponível ${formatQty(hit.available)}).`);
    update((c) => {
      const list = [...(c.items as Line[])];
      if (existing >= 0) {
        list[existing] = { ...list[existing], qty: list[existing].qty + qty, available: hit.available };
        setSelected(existing);
      } else {
        list.push({
          skuId: hit.skuId, qty, unitPrice: null, itemDiscount: 0, itemSurcharge: 0, sku: hit.sku, name: hit.name, unitCode: hit.unitCode, listPrice: hit.listPrice,
          wholesalePrice: hit.wholesalePrice, wholesaleMinQty: hit.wholesaleMinQty, available: hit.available, service: hit.service, maxDiscountBps: hit.maxDiscountBps, attributes: hit.attributes,
          ...(scale ? { scale: { barcode: scale.barcode, content: scale.content, labelValue: scale.labelValue } } : {}),
          productId: hit.productId, categoryId: hit.categoryId,
          ...(hit.lotControl ? { lotControl: true, lot: null } : {}),
        });
        setSelected(list.length - 1);
      }
      return { ...c, items: list };
    });
    if (scale?.difference) toast("info", `${scale.message}. Diferença de ${formatMoney(scale.difference)} pelo arredondamento da quantidade ao milésimo.`);
    return true;
  };

  const setQty = (idx: number, qty: number) => {
    const line = items[idx];
    if (!line) return;
    if (qty <= 0) return removeLine(idx);
    // diminuir a quantidade de item já lançado = remoção parcial (registrada; pode exigir autorização — §44)
    if (qty < line.qty) return requestRemoval(idx, qty);
    const block = stockBlocks(line, qty, idx);
    if (block && qty > line.qty) {
      toast("error", block);
      return;
    }
    // quantidade alterada à mão deixa de ser a da etiqueta de balança
    update((c) => ({ ...c, items: (c.items as Line[]).map((l, i) => (i === idx ? { ...l, qty, scale: null } : l)) }));
  };

  const removeLine = (idx: number) => requestRemoval(idx, 0);

  /**
   * Remoção de item (§44): grava o que estiver pendente e pede ao servidor, que confere permissão, parâmetro e a exceção
   * de item recém-lançado. Sem permissão, abre a autorização do supervisor (login e senha, como no desconto acima do limite).
   */
  const requestRemoval = (idx: number, newQty: number, approval?: { login: string; password: string } | null, reason?: string | null, after?: () => void) =>
    !pending &&
    start(async () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      const saved = await persist();
      if (!saved && dirty.current) return toast("error", "Não foi possível gravar o atendimento. Verifique a conexão e tente novamente.");
      const c = cartRef.current;
      const line = (c.items as Line[])[idx];
      if (!line) return;
      const res = await removeCartItemAction(c.id, { index: idx, skuId: line.skuId, qty: newQty, reason: reason ?? null, approval: approval ?? null });
      if (!res.ok) {
        if (res.code === "approval_required" || res.code === "approval_denied") {
          setRemoval({ index: idx, skuId: line.skuId, name: line.name ?? line.sku ?? "Item", qty: newQty, removedQty: line.qty - newQty, unitCode: line.unitCode, error: res.code === "approval_denied" ? res.error : undefined, after });
          setDialog("remove");
          return;
        }
        return toast("error", res.error);
      }
      const server = res.data!;
      setCart((x) => {
        const next = { ...x, items: server.items, total: server.total, revision: server.revision, updatedAt: server.updatedAt };
        try {
          localStorage.setItem(lsKey(next.id), JSON.stringify({ cart: next, savedAt: new Date().toISOString(), synced: true }));
        } catch {
          /* ignore */
        }
        return next;
      });
      setSaveState({ state: "saved", at: server.updatedAt });
      if (!newQty) setSelected((s) => Math.max(-1, Math.min(s, server.items.length - 1)));
      setRemoval(null);
      setDialog((d) => (d === "remove" ? null : d));
      toast("info", res.message ?? `Item removido: ${line.name ?? line.sku}`);
      after?.();
    });

  // ── tabela de preço: reconsulta preços dos itens
  const changeTable = async (priceTableId: string) => {
    const ids = [...new Set(items.map((l) => l.skuId))];
    let map = new Map<string, ProductHit>();
    if (ids.length) {
      const res = await fetch(`/api/pdv/products?ids=${ids.join(",")}&tabela=${priceTableId}`, { cache: "no-store" });
      const body = await res.json();
      if (!res.ok) return toast("error", body.error ?? "Falha ao consultar preços.");
      map = new Map((body.items as ProductHit[]).map((h) => [h.skuId, h]));
      const missing = ids.filter((id) => !map.get(id)?.priced);
      if (missing.length) toast("error", `${missing.length} item(ns) sem preço na tabela escolhida — mantidos com o preço anterior até a revisão.`);
    }
    update((c) => ({
      ...c,
      priceTableId,
      items: (c.items as Line[]).map((l) => {
        const h = map.get(l.skuId);
        return h?.priced ? { ...l, listPrice: h.listPrice, wholesalePrice: h.wholesalePrice, wholesaleMinQty: h.wholesaleMinQty, maxDiscountBps: h.maxDiscountBps, available: h.available, productId: h.productId, categoryId: h.categoryId } : l;
      }),
    }));
  };

  // ── navegação
  const goPayment = async (methodId?: string) => {
    if (!items.length) return toast("error", "Adicione itens ao atendimento.");
    if (!props.session) return toast("error", "Caixa fechado neste terminal: abra o caixa para receber pagamentos.");
    if (saveTimer.current) clearTimeout(saveTimer.current);
    const ok = await persist();
    if (!ok && dirty.current) return toast("error", "Não foi possível gravar o atendimento. Verifique a conexão e tente novamente.");
    router.push(`/pdv/pagamento?carrinho=${cart.id}${methodId ? `&meio=${methodId}` : ""}`);
  };

  const anyDialog = dialog !== null;
  // ── atalhos de teclado (exibidos na interface). preventDefault evita F4/F10 do navegador.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "F2") {
        e.preventDefault();
        setDialog(null);
        searchRef.current?.focus();
        return;
      }
      if (e.key === "F3") {
        // 07.20: consulta rápida de preço sem lançar o item
        e.preventDefault();
        // não troca um diálogo aberto (item, recebimento, autorização do supervisor) pela consulta
        if (!dialog) setDialog("price");
        return;
      }
      if (e.key === "F4") {
        e.preventDefault();
        setDialog("customer");
        return;
      }
      if (e.key === "F10") {
        e.preventDefault();
        if (!anyDialog) void goPayment();
        return;
      }
      if (e.key === "F6") {
        e.preventDefault();
        if (items.length) setDialog("park");
        return;
      }
      if (e.key === "F8") {
        e.preventDefault();
        setDialog("discount");
        return;
      }
      if (e.key === "F9") {
        e.preventDefault();
        if (props.receivables) setDialog("receive");
        return;
      }
      if (anyDialog) return; // Esc nos diálogos é tratado por eles
      if (e.key === "Escape") {
        if (searchRef.current?.isOpen() || searchRef.current?.hasText()) {
          e.preventDefault();
          searchRef.current?.close();
        }
        return;
      }
      const typing = isTyping(document.activeElement);
      if (typing) return;
      if (e.key === "Delete" && selected >= 0) {
        e.preventDefault();
        removeLine(selected);
      } else if ((e.key === "+" || e.code === "NumpadAdd") && selected >= 0) {
        e.preventDefault();
        setQty(selected, items[selected].qty + QTY);
      } else if ((e.key === "-" || e.code === "NumpadSubtract") && selected >= 0) {
        e.preventDefault();
        setQty(selected, items[selected].qty - QTY);
      } else if (e.key === "ArrowDown" && items.length) {
        e.preventDefault();
        setSelected((s) => Math.min(items.length - 1, s + 1));
      } else if (e.key === "ArrowUp" && items.length) {
        e.preventDefault();
        setSelected((s) => Math.max(0, s - 1));
      } else if (e.key === "Enter" && selected >= 0 && document.activeElement?.tagName !== "BUTTON") {
        e.preventDefault();
        setDialog("line");
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

  // foco previsível: busca ao abrir e após fechar diálogos
  useEffect(() => {
    if (!dialog) searchRef.current?.focus();
  }, [dialog]);

  const terminalChange = (id: string) => {
    try {
      document.cookie = `${TERMINAL_COOKIE}=${props.branch.id}:${id}; path=/; max-age=31536000; samesite=lax`;
      localStorage.setItem(`ic.pdv.terminal.${props.branch.id}`, id);
    } catch {
      /* ignore */
    }
    router.push(`/pdv?terminal=${id}`);
  };

  const run = (fn: () => Promise<{ ok: boolean; error?: string; message?: string; data?: any }>, after?: (d: any) => void) =>
    start(async () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      await persist();
      const res = await fn();
      if (!res.ok) return toast("error", res.error ?? "Falha.");
      if (res.message) toast("success", res.message);
      after?.(res.data);
      setDialog(null);
      router.refresh();
    });

  // importar orçamento/pedido: o atendimento é montado no servidor (o atual com itens vai para espera)
  const importDocument = (documentId: string, quantities: Record<string, number> | null) =>
    start(async () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      await persist();
      const res = await importDocumentAction(props.terminal.id, documentId, quantities);
      if (!res.ok) return toast("error", res.error);
      toast("success", res.message ?? "Documento importado.");
      setDialog(null);
      router.replace(`/pdv?terminal=${props.terminal.id}`);
      router.refresh();
    });

  const line = selected >= 0 ? items[selected] : null;
  // limite do operador: só o desconto manual (promoção fora), sobre o valor já promocional — mesma regra do servidor
  const manualBase = totals.subtotal - totals.promoDiscount;
  const discountBps = manualBase > 0 ? Math.round(((totals.discountTotal - totals.promoDiscount) * 10000) / manualBase) : 0;
  const overLimit = !props.operator.canOverLimit && discountBps > props.operator.discountLimitBps;
  const exchangeVoucher = props.exchange?.voucherBalance ?? 0;

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-canvas text-ink" data-pdv>
      {/* Barra superior: filial, terminal, operador e sessão de caixa */}
      <header className="flex flex-wrap items-center gap-x-4 gap-y-1 bg-brand-900 px-3 py-2 text-sm text-white">
        <span className="flex items-center gap-2 font-semibold">
          <ShoppingCart className="size-5 text-accent-500" /> PDV
        </span>
        <span className="hidden text-brand-200 2xl:inline">{props.companyName} · {props.branch.name}</span>
        <span className="hidden flex-col leading-tight md:flex" title={`Atendimento ${cart.id}`}>
          <span className="text-[11px] text-brand-200">{cart.exchangeReturnId ? "Troca em andamento" : "Venda em andamento"}</span>
          <span className="font-mono text-xs">#{cart.id.slice(0, 8).toUpperCase()}</span>
        </span>
        <label className="flex items-center gap-1.5">
          <Monitor className="size-4 text-brand-200" aria-hidden />
          <span className="sr-only">Terminal</span>
          <select value={props.terminal.id} onChange={(e) => terminalChange(e.target.value)} className="rounded bg-brand-800 px-2 py-1 text-sm text-white focus:outline-none focus:ring-2 focus:ring-brand-300" aria-label="Terminal ativo">
            {props.terminals.map((t) => (
              <option key={t.id} value={t.id} disabled={t.status !== "active"}>
                {t.code} — {t.name}
              </option>
            ))}
          </select>
        </label>
        <span className="hidden items-center gap-1.5 text-brand-100 xl:flex" title="Operador">
          <UserRound className="size-4" aria-hidden /> {props.operator.name}
        </span>
        {props.session ? (
          <Link href={`/caixa/${props.session.id}`} className="flex items-center gap-1.5 rounded bg-emerald-600/20 px-2 py-0.5 text-emerald-100 hover:bg-emerald-600/30">
            <Wallet className="size-4" /> <span className="size-2 rounded-full bg-emerald-400" aria-hidden /> {props.session.status === "reopened" ? "Reaberto" : "Aberto"} <span className="hidden lg:inline">· sessão nº {props.session.number} · {props.session.operatorName}</span>
          </Link>
        ) : (
          <Link href={`/caixa/abertura?terminal=${props.terminal.id}`} className="flex items-center gap-1.5 rounded bg-red-500/20 px-2 py-0.5 text-red-100 hover:bg-red-500/30">
            <AlertTriangle className="size-4" /> Caixa fechado — abrir
          </Link>
        )}
        <span className={cn("ml-auto flex items-center gap-1 text-xs", saveState.state === "error" ? "text-red-200" : "text-brand-200")} role="status" aria-live="polite" title="Gravação automática do atendimento">
          {saveState.state === "saving" ? <RefreshCcw className="size-3.5 animate-spin" /> : saveState.state === "error" ? <CloudOff className="size-3.5" /> : <CheckCircle2 className="size-3.5" />}
          <span className="hidden md:inline">{saveState.state === "saving" ? "Gravando…" : saveState.state === "error" ? "Não gravado no servidor (cópia local mantida)" : `Gravado ${saveState.at ? formatTime(saveState.at, true) : ""}`}</span>
        </span>
        <div className="flex items-center gap-1">
          {props.receivables && (
            <button type="button" onClick={() => setDialog("receive")} className="flex items-center gap-1 rounded px-2 py-1 hover:bg-brand-800" title="Receber parcelas do crediário (F9)">
              <HandCoins className="size-4" /> <span className="hidden sm:inline">Receber parcelas</span> <kbd className="hidden rounded border border-white/30 px-1 text-[10px] lg:inline">F9</kbd>
            </button>
          )}
          {props.salesDocs && (
            <button type="button" onClick={() => setDialog("import")} className="flex items-center gap-1 rounded px-2 py-1 hover:bg-brand-800" title="Importar orçamento ou pedido de venda">
              <FileInput className="size-4" /> <span className="hidden sm:inline">Importar orçamento/pedido</span>
            </button>
          )}
          <button type="button" onClick={() => setDialog("price")} className="flex items-center gap-1 rounded px-2 py-1 hover:bg-brand-800" title="Consultar preço sem lançar o item (F3)">
            <Tag className="size-4" /> <span className="hidden sm:inline">Consultar preço</span> <kbd className="hidden rounded border border-white/30 px-1 text-[10px] lg:inline">F3</kbd>
          </button>
          <button type="button" onClick={() => setDialog("parked")} className="flex items-center gap-1 rounded px-2 py-1 hover:bg-brand-800">
            <ClipboardList className="size-4" /> Pré-vendas{props.parked.length ? <span className="rounded-full bg-accent-500 px-1.5 text-xs">{props.parked.length}</span> : null}
          </button>
          <Link href="/caixa/movimentos" className="hidden items-center gap-1 rounded px-2 py-1 hover:bg-brand-800 lg:flex">
            <Wallet className="size-4" /> Caixa
          </Link>
          <Link href="/vendas" className="flex items-center gap-1 rounded px-2 py-1 hover:bg-brand-800" title="Sair do PDV (histórico de vendas)">
            <LogOut className="size-4" /> <span className="hidden sm:inline">Sair do PDV</span>
          </Link>
        </div>
      </header>

      {!props.session && (
        <div className="flex flex-wrap items-center gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900" role="alert">
          <AlertTriangle className="size-4" /> Não há caixa aberto no terminal {props.terminal.name}. Você pode montar o atendimento, mas o pagamento exige caixa aberto.
          <LinkButton href={`/caixa/abertura?terminal=${props.terminal.id}`} size="sm" variant="primary">Abrir caixa</LinkButton>
        </div>
      )}
      {props.session?.operatorMismatch && (
        <div className={`flex flex-wrap items-center gap-3 border-b px-4 py-2 text-sm ${props.session.operatorMismatch === "block" ? "border-red-200 bg-red-50 text-red-900" : "border-amber-200 bg-amber-50 text-amber-900"}`} role="alert">
          <AlertTriangle className="size-4" />
          {props.session.operatorMismatch === "block"
            ? `O caixa deste terminal foi aberto por ${props.session.operatorName}. Para vender, use um terminal com o seu próprio caixa aberto ou peça a um supervisor.`
            : `O caixa deste terminal foi aberto por ${props.session.operatorName}: suas vendas entram na gaveta dele e o supervisor será avisado.`}
          <LinkButton href="/caixa/abertura" size="sm" variant={props.session.operatorMismatch === "block" ? "primary" : "secondary"}>Abrir caixa em outro terminal</LinkButton>
        </div>
      )}
      {props.pendingExchange && (
        <div className="flex flex-wrap items-center gap-3 border-b border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-900">
          <ArrowLeftRight className="size-4" /> Troca da devolução nº {props.pendingExchange.number} ({props.pendingExchange.credit > 0 ? `vale de ${formatMoney(props.pendingExchange.credit)}` : "sem vale: valor abatido do título a prazo"}) aguardando. O atendimento atual tem itens.
          <Button size="sm" variant="primary" loading={pending} onClick={() => run(() => startExchangeAction(props.terminal.id, props.pendingExchange!.returnId))}>
            Salvar atual como pré-venda e iniciar a troca
          </Button>
        </div>
      )}
      {cart.salesDocumentId && (
        <div className="flex flex-wrap items-center gap-2 border-b border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-900">
          <FileInput className="size-4" /> Faturando {cart.salesDocumentLabel ?? "orçamento/pedido"}: a venda concluída marca as quantidades no documento (preços do documento; quantidade acima do saldo é recusada).
        </div>
      )}
      {props.exchange && (
        <div className="flex flex-wrap items-center gap-2 border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-900">
          <ArrowLeftRight className="size-4" /> Troca — devolução nº {props.exchange.number} (venda nº {props.exchange.saleNumber}).{" "}
          {props.exchange.voucherCode ? `Vale ${props.exchange.voucherCode} com ${formatMoney(exchangeVoucher)} será aplicado no pagamento.` : "Valor abatido do título a prazo da venda de origem; sem vale a aplicar."}
          <span className="font-semibold">
            {totals.total >= exchangeVoucher ? `Diferença a pagar pelo cliente: ${formatMoney(totals.total - exchangeVoucher)}` : `Diferença a favor do cliente: ${formatMoney(exchangeVoucher - totals.total)} (permanece no vale)`}
          </span>
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto p-3 lg:grid-cols-[minmax(0,1fr)_360px] lg:overflow-hidden">
        {/* Itens */}
        <section className="flex min-h-0 flex-col gap-3" aria-label="Itens do atendimento">
          <ProductSearch ref={searchRef} priceTableId={cart.priceTableId} categories={props.categories} brands={props.brands} branchName={props.branch.name} allowNegative={props.allowNegative} onAdd={addHit} gridSale={Boolean(props.gridSale)} />
          <div className="min-h-[260px] flex-1 overflow-auto rounded-lg border border-line bg-white lg:min-h-0">
            {items.length === 0 ? (
              <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-2 p-8 text-center text-slate-500">
                <ShoppingCart className="size-12 text-slate-300" />
                <p className="text-base font-medium text-slate-700">Atendimento vazio</p>
                <p className="text-sm">Leia o código de barras ou pesquise o produto (F2). Use 3*código para lançar quantidade.</p>
              </div>
            ) : (
              <>
              {/* 07.24: no celular, cada item vira um cartão (a tabela larga escondia preço, total e ações) */}
              <ul className="divide-y divide-line sm:hidden" aria-label="Itens (celular)">
                {items.map((l, i) => {
                  const calc = totals.items[i];
                  const short = !l.service && l.available != null && qtyInCart(l.skuId) > l.available;
                  const disc = calc ? calc.itemDiscount + calc.globalDiscount : 0;
                  return (
                    <li key={`m-${l.skuId}-${i}`} onClick={() => setSelected(i)} aria-current={i === selected ? "true" : undefined} className={cn("p-3", i === selected && "bg-brand-50")}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-medium text-ink">{i + 1}. {l.name ?? l.sku}</p>
                          <p className="font-mono text-xs text-slate-500">{[l.sku, ...Object.values(l.attributes ?? {}), l.unitCode].filter(Boolean).join(" • ")} · {formatMoney(effectiveUnitPrice(l))}</p>
                          <p className="flex flex-wrap gap-1 text-xs">
                            {short && <Badge tone="warn">sem saldo ({formatQty(l.available)})</Badge>}
                            {totals.promos[i]?.promoName && <Badge tone="good">{totals.promos[i].promoName}</Badge>}
                            {l.scale && <Badge tone="info">balança</Badge>}
                            {l.lotControl && <Badge tone={l.lot ? "brand" : "neutral"}>{l.lot ? `lote ${l.lot}` : "lote: vence primeiro"}</Badge>}
                            {disc > 0 && <span className="text-red-700">desconto −{formatMoney(disc)}</span>}
                            {calc && calc.surcharge > 0 && <span className="text-emerald-700">acréscimo +{formatMoney(calc.surcharge)}</span>}
                          </p>
                        </div>
                        <p className="tabular shrink-0 text-base font-semibold">{formatMoney(calc?.total ?? 0)}</p>
                      </div>
                      <div className="mt-2 flex items-center justify-between">
                        <div className="flex items-center gap-1">
                          <button type="button" aria-label="Diminuir quantidade" className="focus-ring rounded border border-line p-2 hover:bg-slate-100" onClick={(e) => { e.stopPropagation(); setQty(i, l.qty - QTY); }}>
                            <Minus className="size-4" />
                          </button>
                          <span className="tabular min-w-[56px] text-center text-base font-semibold">{formatQty(l.qty)}</span>
                          <button type="button" aria-label="Aumentar quantidade" className="focus-ring rounded border border-line p-2 hover:bg-slate-100" onClick={(e) => { e.stopPropagation(); setQty(i, l.qty + QTY); }}>
                            <Plus className="size-4" />
                          </button>
                        </div>
                        <div className="flex gap-1">
                          <button type="button" aria-label="Editar item" className="focus-ring rounded p-2 text-slate-500 hover:bg-slate-100 hover:text-ink" onClick={(e) => { e.stopPropagation(); setSelected(i); setDialog("line"); }}>
                            <Pencil className="size-4" />
                          </button>
                          <button type="button" aria-label="Remover item" className="focus-ring rounded p-2 text-slate-500 hover:bg-red-50 hover:text-red-700" onClick={(e) => { e.stopPropagation(); removeLine(i); }}>
                            <Trash2 className="size-4" />
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
              <table className="hidden w-full min-w-[720px] text-sm sm:table">
                <thead className="sticky top-0 z-10 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">Produto</th>
                    <th className="px-3 py-2 text-center">Quantidade</th>
                    <th className="px-3 py-2 text-right">Preço un.</th>
                    <th className="px-3 py-2 text-right">Desc./acrés.</th>
                    <th className="px-3 py-2 text-right">Subtotal</th>
                    <th className="px-3 py-2" aria-label="Ações" />
                  </tr>
                </thead>
                <tbody>
                  {items.map((l, i) => {
                    const calc = totals.items[i];
                    const unit = effectiveUnitPrice(l);
                    const table = tablePrice(l);
                    const wholesale = l.unitPrice == null && table !== (l.listPrice ?? 0);
                    const short = !l.service && l.available != null && qtyInCart(l.skuId) > l.available;
                    return (
                      <tr
                        key={`${l.skuId}-${i}`}
                        onClick={() => setSelected(i)}
                        onDoubleClick={() => {
                          setSelected(i);
                          setDialog("line");
                        }}
                        aria-selected={i === selected}
                        className={cn("cursor-pointer border-b border-line", i === selected ? "bg-brand-50 ring-1 ring-inset ring-brand-300" : "hover:bg-slate-50")}
                      >
                        <td className="tabular px-3 py-2 text-slate-500">{i + 1}</td>
                        <td className="px-3 py-2">
                          <p className="font-medium text-ink">{l.name ?? l.sku}</p>
                          <p className="font-mono text-xs text-slate-500">
                            {[l.sku, ...Object.values(l.attributes ?? {}), l.unitCode].filter(Boolean).join(" • ")}
                            {wholesale && <Badge tone="accent" className="ml-2">atacado</Badge>}
                            {totals.promos[i]?.promoName && <Badge tone="good" className="ml-2" title={`Promoção: ${totals.promos[i].promoName}`}>{totals.promos[i].promoName}</Badge>}
                            {short && <Badge tone="warn" className="ml-2">sem saldo ({formatQty(l.available)})</Badge>}
                            {l.scale && <Badge tone="info" className="ml-2" title={`Etiqueta de balança ${l.scale.barcode}`}>balança</Badge>}
                            {l.lotControl && <Badge tone={l.lot ? "brand" : "neutral"} className="ml-2" title="Lote (Enter para escolher)">{l.lot ? `lote ${l.lot}` : "lote: vence primeiro"}</Badge>}
                          </p>
                          {l.scale?.labelValue != null && calc && calc.grossTotal !== l.scale.labelValue && (
                            <p className="text-xs text-amber-700">Etiqueta {formatMoney(l.scale.labelValue)} · calculado {formatMoney(calc.grossTotal)} (quantidade arredondada ao milésimo)</p>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex items-center justify-center gap-1">
                            <button type="button" aria-label="Diminuir quantidade (−)" className="focus-ring rounded border border-line p-1.5 hover:bg-slate-100" onClick={(e) => { e.stopPropagation(); setQty(i, l.qty - QTY); }}>
                              <Minus className="size-3.5" />
                            </button>
                            <span className="tabular min-w-[64px] text-center text-base font-semibold">{formatQty(l.qty)}</span>
                            <button type="button" aria-label="Aumentar quantidade (+)" className="focus-ring rounded border border-line p-1.5 hover:bg-slate-100" onClick={(e) => { e.stopPropagation(); setQty(i, l.qty + QTY); }}>
                              <Plus className="size-3.5" />
                            </button>
                          </div>
                        </td>
                        <td className="tabular px-3 py-2 text-right">
                          {formatMoney(unit)}
                          {l.unitPrice != null && l.unitPrice !== table && <span className="block text-xs text-slate-400 line-through">{formatMoney(table)}</span>}
                        </td>
                        <td className="tabular px-3 py-2 text-right text-xs">
                          {calc && calc.promoDiscount > 0 && <span className="block text-emerald-700" title="Desconto de promoção">promo −{formatMoney(calc.promoDiscount)}</span>}
                          {calc && calc.itemDiscount + calc.globalDiscount - calc.promoDiscount > 0 && <span className="block text-red-700">−{formatMoney(calc.itemDiscount + calc.globalDiscount - calc.promoDiscount)}</span>}
                          {calc && calc.surcharge > 0 && <span className="block text-emerald-700">+{formatMoney(calc.surcharge)}</span>}
                          {calc && calc.itemDiscount + calc.globalDiscount === 0 && calc.surcharge === 0 && <span className="text-slate-300">—</span>}
                        </td>
                        <td className="tabular px-3 py-2 text-right text-base font-semibold">{formatMoney(calc?.total ?? 0)}</td>
                        <td className="px-2 py-2">
                          <div className="flex justify-end gap-1">
                            <button type="button" aria-label="Editar item (Enter)" className="focus-ring rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-ink" onClick={(e) => { e.stopPropagation(); setSelected(i); setDialog("line"); }}>
                              <Pencil className="size-4" />
                            </button>
                            <button type="button" aria-label="Remover item (Del)" className="focus-ring rounded p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-700" onClick={(e) => { e.stopPropagation(); removeLine(i); }}>
                              <Trash2 className="size-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </>
            )}
          </div>
          <p className="text-xs text-slate-500" aria-live="polite">
            {items.length} {items.length === 1 ? "produto" : "produtos"} • {formatQty(items.reduce((a, l) => a + l.qty, 0))} {items.length === 1 && items[0].unitCode ? items[0].unitCode : "unidades"} na venda
            {selected >= 0 && items[selected] ? ` · selecionado: ${selected + 1}` : ""}
          </p>
        </section>

        {/* Painel lateral: cliente, tabela, totais e ações */}
        <aside className="flex min-h-0 flex-col gap-3" aria-label="Resumo do atendimento">
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
          <button type="button" onClick={() => setDialog("customer")} className="focus-ring w-full rounded-lg border border-line bg-white p-3 text-left hover:border-brand-300">
            <p className="flex items-center justify-between text-xs font-medium text-slate-500">
              Cliente da venda <span className="flex items-center gap-1"><Pencil className="size-3.5" /><kbd className="rounded border border-line px-1">F4</kbd></span>
            </p>
            {customer ? (
              <>
                <p className="mt-1 font-semibold text-ink">{customer.name} {customer.vip && <Badge tone="accent">VIP</Badge>}</p>
                <p className="text-xs text-slate-500">{[customer.doc ? formatDoc(customer.doc) : "sem documento", formatPhone(customer.mobile)].filter(Boolean).join(" · ")}</p>
                {customer.creditLimit > 0 && <p className="text-xs text-slate-500">Crediário disponível: <b className="tabular">{formatMoney(customer.creditAvailable)}</b></p>}
                {customer.loyalty && (
                  <p className="text-xs text-emerald-800">
                    Pontos de fidelidade: <b className="tabular">{customer.loyalty.points.toLocaleString("pt-BR")}</b> ({formatMoney(customer.loyalty.value)})
                    {customer.loyalty.nextExpiry ? ` · ${customer.loyalty.nextExpiry.points.toLocaleString("pt-BR")} vencem em ${customer.loyalty.nextExpiry.date.split("-").reverse().join("/")}` : ""}
                  </p>
                )}
              </>
            ) : (
              <>
                <p className="mt-1 font-semibold text-ink">Consumidor final</p>
                <p className="text-xs text-slate-500">{cart.cpfOnInvoice ? `CPF/CNPJ na nota: ${formatDoc(cart.cpfOnInvoice)}` : "CPF não informado · F4 identificar cliente"}</p>
              </>
            )}
          </button>
          {customer && <OverdueAlert customerId={customer.id} overdue={customer.overdue} canReceive={Boolean(props.operator.canViewFinance)} />}
          <div className="grid grid-cols-2 gap-2 rounded-lg border border-line bg-white p-3">
            <Field label="Tabela de preço">
              <Select value={cart.priceTableId ?? ""} onChange={(e) => void changeTable(e.target.value)} options={props.priceTables} aria-label="Tabela de preço" />
            </Field>
            <Field label="Vendedor">
              <Select value={cart.sellerId ?? ""} onChange={(e) => update((c) => ({ ...c, sellerId: e.target.value || null }))} options={props.sellers} placeholder="— operador —" aria-label="Vendedor" />
            </Field>
            <label className="col-span-2 flex items-center justify-between gap-2 text-sm">
              <span className="flex items-center gap-2">
                <input type="checkbox" className="size-4 accent-brand-700" checked={cart.emitFiscal !== false} onChange={(e) => update((c) => ({ ...c, emitFiscal: e.target.checked }))} />
                Emitir NFC-e
              </span>
              <Badge tone={props.fiscal.tone}>{props.fiscal.label}</Badge>
            </label>
            {cart.emitFiscal === false && <p className="col-span-2 text-xs text-amber-800">Sem NFC-e, a venda fica como “Sem documento fiscal”. No pagamento, a loja que emite NFC-e pede o motivo e a autorização de um responsável.</p>}
          </div>
          <div className="rounded-lg border border-line bg-white p-3">
            <p className="mb-2 text-xs font-medium text-slate-500">Forma de pagamento (escolha na próxima etapa; combine meios se preciso)</p>
            <div className="grid grid-cols-4 gap-1.5">
              {props.quickMethods.map((m) => (
                <button key={m.id} type="button" disabled={!items.length || !props.session} onClick={() => void goPayment(m.id)} className="focus-ring rounded-md border border-line px-1 py-2 text-xs font-medium hover:border-accent-500 hover:bg-accent-50 disabled:opacity-50">
                  {m.name}
                </button>
              ))}
            </div>
          </div>
          </div>
          {/* Totais e ações principais: sempre visíveis (rodapé fixo do painel) */}
          <div className="space-y-2">
            <div className="rounded-lg border border-line bg-white p-3" aria-live="polite">
              <dl className="grid grid-cols-3 gap-2 text-xs text-slate-600">
                <div><dt>Subtotal ({items.length} • {formatQty(items.reduce((a, l) => a + l.qty, 0))} un.)</dt><dd className="tabular text-sm text-ink">{formatMoney(totals.subtotal)}</dd></div>
                <div><dt>Descontos{cart.globalDiscountBps ? ` (${formatBps(cart.globalDiscountBps)})` : ""}</dt><dd className="tabular text-sm text-red-700" title={`Itens ${formatMoney(totals.itemDiscounts - totals.promoDiscount)} + promoções ${formatMoney(totals.promoDiscount)} + geral ${formatMoney(totals.globalDiscount)}`}>−{formatMoney(totals.discountTotal)}</dd>{totals.promoDiscount > 0 && <dd className="tabular text-[11px] text-emerald-700">promoções −{formatMoney(totals.promoDiscount)}</dd>}</div>
                <div><dt>Acréscimos</dt><dd className="tabular text-sm text-emerald-700">+{formatMoney(totals.surchargeTotal)}</dd></div>
              </dl>
              <div className="mt-2 flex items-end justify-between border-t border-line pt-2">
                <span className="text-sm font-medium text-slate-500">Total a pagar</span>
                <span className="tabular text-4xl font-bold tracking-tight text-brand-800" data-testid="pdv-total">{formatMoney(totals.total)}</span>
              </div>
              {overLimit && <p className="mt-2 rounded bg-amber-50 px-2 py-1 text-xs text-amber-800">Desconto de {formatBps(discountBps)} acima do seu limite ({formatBps(props.operator.discountLimitBps)}). A conclusão exigirá a autorização de um usuário com permissão.</p>}
            </div>
            <Button size="lg" variant="accent" className="h-14 w-full text-lg" onClick={() => void goPayment()} disabled={!items.length || !props.session}>
              <CreditCard className="size-5" /> Finalizar venda <kbd className="ml-1 rounded border border-white/40 px-1 text-xs">F10</kbd>
            </Button>
            <div className="grid grid-cols-4 gap-1.5">
              <Button size="sm" onClick={() => setDialog("discount")} title="Desconto geral e acréscimo (F8)"><BadgePercent className="size-4" /> Desconto</Button>
              <Button size="sm" onClick={() => setDialog("park")} disabled={!items.length} title="Salvar pré-venda (F6)"><Save className="size-4" /> Pré-venda</Button>
              <Button size="sm" onClick={() => setDialog("cancel")} disabled={!items.length} variant="ghost" className="text-red-700 hover:bg-red-50" title="Cancelar venda (atendimento)"><Ban className="size-4" /> Cancelar</Button>
              <Button size="sm" onClick={() => (items.length ? setDialog("new") : searchRef.current?.focus())} variant="ghost" title="Iniciar nova venda"><Plus className="size-4" /> Nova</Button>
            </div>
          </div>
        </aside>
      </div>

      <footer className="hidden flex-wrap gap-x-4 gap-y-1 border-t border-line bg-white px-3 py-1.5 text-xs text-slate-500 md:flex" aria-label="Atalhos de teclado">
        {[["F2", "Buscar"], ["F3", "Consultar preço"], ["F4", "Cliente"], ["F6", "Pré-venda"], ["F8", "Desconto"], ...(props.receivables ? [["F9", "Receber parcelas"]] : []), ["F10", "Pagamento"], ["↑↓", "Selecionar item"], ["Enter", "Editar item"], ["+ / −", "Quantidade"], ["Del", "Remover item"], ["Esc", "Fechar"]].map(([k, l]) => (
          <span key={k}><kbd className="rounded border border-line bg-slate-50 px-1 font-mono">{k}</kbd> {l}</span>
        ))}
        <span className="ml-auto">Leitor: {props.terminal.scannerMode === "keyboard_wedge" ? "teclado (emulação)" : (props.terminal.scannerMode ?? "—")} · Impressão: {props.terminal.printerMode === "browser" ? "navegador" : (props.terminal.printerMode ?? "—")}</span>
      </footer>

      <PriceCheckDialog open={dialog === "price"} onClose={() => setDialog(null)} priceTableId={cart.priceTableId} />

      <CustomerPicker
        open={dialog === "customer"}
        onClose={() => setDialog(null)}
        current={customer}
        cpfOnInvoice={cart.cpfOnInvoice}
        canCreate={props.operator.canCreateCustomer}
        total={totals.total}
        onSelect={(c) => {
          setCustomer(c);
          update((x) => ({ ...x, customerId: c.id, customerName: c.name, cpfOnInvoice: null }));
          setDialog(null);
          toast("success", `Cliente identificado: ${c.name}`);
          if (c.priceTableId && c.priceTableId !== cart.priceTableId) {
            void changeTable(c.priceTableId);
            toast("info", `Tabela de preço do cliente aplicada: ${c.priceTableName ?? "própria"}.`);
          }
        }}
        onConsumer={(cpf) => {
          setCustomer(null);
          update((x) => ({ ...x, customerId: null, customerName: null, cpfOnInvoice: cpf }));
          setDialog(null);
        }}
      />
      {line && dialog === "line" && (
        <LineDialog
          line={line}
          allowNegative={props.allowNegative}
          otherQty={qtyInCart(line.skuId, selected)}
          terminalId={props.terminal.id}
          onClose={() => setDialog(null)}
          onSave={(patch) => {
            if (patch.qty !== undefined) {
              const block = stockBlocks(line, patch.qty, selected);
              if (block && patch.qty > line.qty) return toast("error", block);
            }
            // quantidade menor: a redução passa pela remoção registrada (§44) e o restante da edição é aplicado depois dela
            const idx = selected;
            const apply = (p: Partial<Line>) => update((c) => ({ ...c, items: (c.items as Line[]).map((l, i) => (i === idx ? { ...l, ...p } : l)) }));
            setDialog(null);
            if (patch.qty !== undefined && patch.qty < line.qty) {
              const { qty: _qty, ...rest } = patch;
              requestRemoval(idx, patch.qty, null, null, () => apply(rest));
            } else apply(patch);
          }}
          onRemove={() => {
            removeLine(selected);
            setDialog(null);
          }}
        />
      )}
      {dialog === "discount" && (
        <DiscountDialog
          cart={cart}
          totals={totals}
          limitBps={props.operator.discountLimitBps}
          canOverLimit={props.operator.canOverLimit}
          onClose={() => setDialog(null)}
          onSave={(p) => {
            update((c) => ({ ...c, ...p }));
            setDialog(null);
          }}
        />
      )}
      {dialog === "park" && <ParkDialog defaultName={customer?.name ?? ""} pending={pending} onClose={() => setDialog(null)} onConfirm={(name) => run(() => parkCartAction(cart.id, name || null))} />}
      {dialog === "cancel" && (
        <CancelDialog
          pending={pending}
          total={cancelTarget?.total ?? totals.total}
          parked={Boolean(cancelTarget?.parked)}
          needsApproval={props.operator.canCancelCart === false}
          onClose={() => {
            setDialog(null);
            setCancelTarget(null);
          }}
          onConfirm={(reason, approval) => run(() => cancelCartAction(cancelTarget?.id ?? cart.id, reason || (cancelTarget?.parked ? "Pré-venda descartada" : null), approval), () => setCancelTarget(null))}
        />
      )}
      {dialog === "remove" && removal && (
        <RemoveItemDialog
          pending={pending}
          removal={removal}
          onClose={() => {
            setDialog(null);
            setRemoval(null);
          }}
          onConfirm={(reason, approval) => requestRemoval(removal.index, removal.qty, approval, reason, removal.after)}
        />
      )}
      <Dialog open={dialog === "new"} onClose={() => setDialog(null)} title="Iniciar nova venda" size="sm" footer={<Button onClick={() => setDialog(null)}>Voltar ao atendimento</Button>}>
        <p className="text-sm text-slate-600">O atendimento atual tem {items.length} item(ns) — {formatMoney(totals.total)}. O que fazer com ele?</p>
        <div className="mt-4 grid gap-2">
          <Button variant="primary" onClick={() => setDialog("park")}><Save className="size-4" /> Salvar como pré-venda</Button>
          <Button variant="danger" onClick={() => setDialog("cancel")}><Ban className="size-4" /> Cancelar o atendimento</Button>
        </div>
      </Dialog>
      {props.salesDocs && <ImportDocumentDialog open={dialog === "import"} onClose={() => setDialog(null)} initialId={props.salesDocs.importId} onImport={importDocument} busy={pending} />}
      {props.receivables && (
        <ReceivablesDialog
          open={dialog === "receive"}
          onClose={() => setDialog(null)}
          terminalId={props.terminal.id}
          blockReason={
            !props.session
              ? "Não há caixa aberto neste terminal: o recebimento exige caixa aberto (o valor entra na gaveta)."
              : props.session.operatorMismatch === "block"
                ? `O caixa deste terminal foi aberto por ${props.session.operatorName}: para receber, use um terminal com o seu próprio caixa aberto ou peça a um supervisor.`
                : null
          }
          methods={props.receivables.methods}
          initialCustomer={customer}
          canCreateCustomer={props.operator.canCreateCustomer}
          discountLimitBps={props.operator.discountLimitBps}
          canOverLimit={props.operator.canOverLimit}
          canReverse={props.receivables.canReverse}
        />
      )}
      <Drawer open={dialog === "parked"} onClose={() => setDialog(null)} title="Pré-vendas em espera">
        {props.parked.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhuma pré-venda salva nesta filial.</p>
        ) : (
          <ul className="space-y-2">
            {props.parked.map((p) => (
              <li key={p.id} className="rounded-md border border-line p-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-medium text-ink">{p.name ?? "Pré-venda"} {p.expired && <Badge tone="warn">vencida</Badge>}</p>
                    <p className="text-xs text-slate-500">{p.customerName ?? "Consumidor final"} · {p.itemsCount} item(ns) · {p.operatorName} · {p.terminalName}</p>
                    <p className="text-xs text-slate-500">Salva em {formatDateTime(p.parkedAt)}</p>
                  </div>
                  <span className="tabular font-semibold">{formatMoney(p.total)}</span>
                </div>
                <div className="mt-2 flex gap-2">
                  <Button size="sm" variant="primary" loading={pending} onClick={() => run(() => resumeCartAction(p.id, props.terminal.id))}>Retomar neste terminal</Button>
                  <Button size="sm" variant="ghost" className="text-red-700" disabled={pending} onClick={() => { setCancelTarget({ id: p.id, total: p.total, parked: true }); setDialog("cancel"); }}>Descartar</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-4 text-xs text-slate-500">Preços e saldos são revalidados na conclusão. Ao retomar, o atendimento atual com itens vai para a espera.</p>
      </Drawer>
    </div>
  );
}

function LineDialog({ line, allowNegative, otherQty, terminalId, onClose, onSave, onRemove }: { line: Line; allowNegative: boolean; otherQty: number; terminalId: string; onClose: () => void; onSave: (p: Partial<Line>) => void; onRemove: () => void }) {
  const [lot, setLot] = useState<string | null>(line.lot ?? null);
  const table = tablePrice(line);
  const [qtyText, setQtyText] = useState(String(line.qty / QTY).replace(".", ","));
  const [price, setPrice] = useState(line.unitPrice ?? table);
  const [discMode, setDiscMode] = useState<"value" | "pct">("value");
  const [disc, setDisc] = useState(line.itemDiscount ?? 0);
  const [discPct, setDiscPct] = useState("");
  const [sur, setSur] = useState(line.itemSurcharge ?? 0);
  const qty = Math.round(Number(qtyText.replace(/\./g, "").replace(",", ".") || 0) * QTY);
  const gross = Math.round((Math.max(price, table) * qty) / QTY);
  const discount = discMode === "pct" ? pct(gross, Math.round(Number(discPct.replace(",", ".") || 0) * 100)) : disc;
  const stockMsg = !line.service && !allowNegative && line.available != null && qty + otherQty > line.available ? `Disponível na filial: ${formatQty(line.available, line.unitCode)}.` : null;
  return (
    <Dialog
      open
      onClose={onClose}
      title={line.name ?? line.sku ?? "Item"}
      footer={
        <>
          <Button variant="ghost" className="mr-auto text-red-700" onClick={onRemove}><Trash2 className="size-4" /> Remover</Button>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" disabled={qty <= 0} onClick={() => onSave({ qty, unitPrice: price === table ? null : price, itemDiscount: Math.min(discount, gross), itemSurcharge: sur, ...(line.lotControl ? { lot } : {}) })}>Aplicar</Button>
        </>
      }
    >
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (qty > 0) onSave({ qty, unitPrice: price === table ? null : price, itemDiscount: Math.min(discount, gross), itemSurcharge: sur, ...(line.lotControl ? { lot } : {}) }); }}>
        <Field label={`Quantidade (${line.unitCode ?? "un"})`} error={stockMsg}>
          <Input value={qtyText} onChange={(e) => setQtyText(e.target.value)} inputMode="decimal" autoFocus className="tabular text-right" />
        </Field>
        <Field label="Preço unitário" hint={`Tabela: ${formatMoney(table)}${line.wholesalePrice && line.wholesaleMinQty ? ` · atacado ${formatMoney(line.wholesalePrice)} a partir de ${formatQty(line.wholesaleMinQty)}` : ""}`}>
          <MoneyInput value={price} onChange={setPrice} ariaLabel="Preço unitário" />
        </Field>
        <Field label="Desconto no item" hint={line.maxDiscountBps ? `Máximo da tabela: ${formatBps(line.maxDiscountBps)}` : undefined}>
          <div className="flex gap-1">
            <select className="focus-ring h-9 rounded-md border border-line bg-white px-2 text-sm" value={discMode} onChange={(e) => setDiscMode(e.target.value as any)} aria-label="Tipo de desconto">
              <option value="value">R$</option>
              <option value="pct">%</option>
            </select>
            {discMode === "value" ? <div className="flex-1"><MoneyInput value={disc} onChange={setDisc} ariaLabel="Desconto em reais" /></div> : <Input value={discPct} onChange={(e) => setDiscPct(e.target.value)} inputMode="decimal" placeholder="0,00" aria-label="Desconto em percentual" className="tabular text-right" />}
          </div>
        </Field>
        <Field label="Acréscimo no item">
          <MoneyInput value={sur} onChange={setSur} ariaLabel="Acréscimo" />
        </Field>
        {line.lotControl && <LotPicker skuId={line.skuId} terminalId={terminalId} qty={qty} unitCode={line.unitCode} value={lot} onChange={setLot} />}
        <p className="sm:col-span-2 rounded-md bg-slate-50 px-3 py-2 text-sm">
          Bruto {formatMoney(gross)} − desconto {formatMoney(Math.min(discount, gross) + (price < table ? Math.round(((table - price) * qty) / QTY) : 0))} + acréscimo {formatMoney(sur)}. Preço abaixo da tabela conta como desconto (limites do perfil e da tabela são validados na conclusão).
        </p>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

interface LotOption {
  lot: string;
  expiry: string | null;
  qty: number;
  status: "expired" | "expiring" | "ok" | "none";
}

/** Escolha do lote da linha (EST-02): automático = vence primeiro sai primeiro (FEFO); lotes vencidos não são vendidos. */
function LotPicker({ skuId, terminalId, qty, unitCode, value, onChange }: { skuId: string; terminalId: string; qty: number; unitCode?: string; value: string | null; onChange: (lot: string | null) => void }) {
  const [lots, setLots] = useState<LotOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetch(`/api/pdv/lots?sku=${encodeURIComponent(skuId)}&terminal=${encodeURIComponent(terminalId)}`)
      .then(async (r) => (r.ok ? r.json() : Promise.reject(new Error((await r.json().catch(() => ({})))?.error ?? "Falha ao consultar os lotes."))))
      .then((d) => alive && setLots(d.lots ?? []))
      .catch((e) => alive && setError(String(e?.message ?? e)));
    return () => {
      alive = false;
    };
  }, [skuId, terminalId]);
  const chosen = lots?.find((l) => l.lot === value);
  const msg = chosen && chosen.qty < qty ? `O lote ${chosen.lot} tem ${formatQty(chosen.qty, unitCode)} — divida a quantidade em outra linha ou use o automático.` : null;
  return (
    <Field label="Lote" className="sm:col-span-2" error={error ?? msg} hint={value ? undefined : "Automático: baixa primeiro o lote que vence antes (FEFO)."}>
      <select className="focus-ring h-9 w-full rounded-md border border-line bg-white px-2 text-sm" value={value ?? ""} onChange={(e) => onChange(e.target.value || null)} aria-label="Lote" disabled={!lots}>
        <option value="">{lots ? "Automático — vence primeiro sai primeiro" : "Carregando lotes…"}</option>
        {(lots ?? []).map((l) => (
          <option key={l.lot} value={l.lot} disabled={l.status === "expired"}>
            {l.lot} · {l.expiry ? `val. ${l.expiry.split("-").reverse().join("/")}` : "sem validade"} · {formatQty(l.qty, unitCode)}{l.status === "expired" ? " · VENCIDO" : l.status === "expiring" ? " · a vencer" : ""}
          </option>
        ))}
      </select>
    </Field>
  );
}

function DiscountDialog({ cart, totals, limitBps, canOverLimit, onClose, onSave }: { cart: PlainCart; totals: ReturnType<typeof cartTotals>; limitBps: number; canOverLimit: boolean; onClose: () => void; onSave: (p: Partial<PlainCart>) => void }) {
  const [mode, setMode] = useState<"value" | "pct">(cart.globalDiscountBps ? "pct" : "value");
  const [value, setValue] = useState(cart.globalDiscount ?? 0);
  const [pctText, setPctText] = useState(cart.globalDiscountBps ? String(cart.globalDiscountBps / 100).replace(".", ",") : "");
  const [sur, setSur] = useState(cart.surcharge ?? 0);
  const bps = Math.round(Number(pctText.replace(",", ".") || 0) * 100);
  const net = totals.subtotal - totals.itemDiscounts;
  const global = mode === "pct" ? pct(net, bps) : Math.min(value, net);
  // desconto manual (itens + geral); o de promoção fica fora do limite e da base (regra do servidor)
  const totalDisc = totals.itemDiscounts - totals.promoDiscount + global;
  const manualBase = totals.subtotal - totals.promoDiscount;
  const effBps = manualBase > 0 ? Math.round((totalDisc * 10000) / manualBase) : 0;
  const save = () => onSave(mode === "pct" ? { globalDiscountBps: bps, globalDiscount: 0, surcharge: sur } : { globalDiscount: value, globalDiscountBps: 0, surcharge: sur });
  return (
    <Dialog open onClose={onClose} title="Desconto geral e acréscimo (F8)" footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" onClick={save}>Aplicar</Button></>}>
      <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Field label="Desconto geral (rateado entre os itens)">
          <div className="flex gap-1">
            <select className="focus-ring h-9 rounded-md border border-line bg-white px-2 text-sm" value={mode} onChange={(e) => setMode(e.target.value as any)} aria-label="Tipo de desconto">
              <option value="value">R$</option>
              <option value="pct">%</option>
            </select>
            {mode === "value" ? <div className="flex-1"><MoneyInput value={value} onChange={setValue} autoFocus ariaLabel="Desconto em reais" /></div> : <Input value={pctText} onChange={(e) => setPctText(e.target.value)} inputMode="decimal" autoFocus placeholder="0,00" aria-label="Desconto percentual" className="tabular text-right" />}
          </div>
        </Field>
        <Field label="Acréscimo geral (ex.: entrega, embalagem)">
          <MoneyInput value={sur} onChange={setSur} ariaLabel="Acréscimo" />
        </Field>
        <div className="rounded-md bg-slate-50 px-3 py-2 text-sm">
          <p>Desconto manual: <b className="tabular">{formatMoney(totalDisc)}</b> ({formatBps(effBps)} {totals.promoDiscount > 0 ? "do valor com promoções" : "do bruto"}){totals.promoDiscount > 0 ? <> · promoções <b className="tabular">{formatMoney(totals.promoDiscount)}</b> (fora do limite)</> : null} · Novo total: <b className="tabular">{formatMoney(net - global + totals.surchargeTotal - (cart.surcharge ?? 0) + sur)}</b></p>
          <p className={cn("mt-1 text-xs", !canOverLimit && effBps > limitBps ? "text-amber-800" : "text-slate-500")}>
            Seu limite de desconto: {canOverLimit ? "sem limite (aprovação de desconto)" : formatBps(limitBps)}.{!canOverLimit && effBps > limitBps ? " Acima do limite — a venda será recusada sem um usuário autorizado." : ""}
          </p>
        </div>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function ParkDialog({ defaultName, pending, onClose, onConfirm }: { defaultName: string; pending: boolean; onClose: () => void; onConfirm: (name: string) => void }) {
  const [name, setName] = useState(defaultName);
  return (
    <Dialog open onClose={onClose} title="Salvar pré-venda (F6)" size="sm" footer={<><Button onClick={onClose}>Voltar</Button><Button variant="primary" loading={pending} onClick={() => onConfirm(name)}>Salvar e iniciar nova venda</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); onConfirm(name); }}>
        <Field label="Identificação" hint="Ex.: nome do cliente ou mesa. A pré-venda pode ser retomada em qualquer terminal da filial.">
          <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={120} />
        </Field>
      </form>
    </Dialog>
  );
}

/** Login e senha do supervisor no próprio terminal (mesmo padrão do desconto acima do limite). */
function SupervisorFields({ approval, setApproval, text }: { approval: { login: string; password: string }; setApproval: (a: { login: string; password: string }) => void; text: string }) {
  return (
    <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3">
      <p className="font-medium text-amber-900"><AlertTriangle className="mr-1 inline size-4" />Autorização do supervisor</p>
      <p className="text-xs text-amber-900">{text}</p>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <Input placeholder="Login do supervisor" value={approval.login} onChange={(e) => setApproval({ ...approval, login: e.target.value })} autoComplete="off" aria-label="Login do supervisor" />
        <Input placeholder="Senha" type="password" value={approval.password} onChange={(e) => setApproval({ ...approval, password: e.target.value })} autoComplete="new-password" aria-label="Senha do supervisor" />
      </div>
    </div>
  );
}

function CancelDialog({ pending, total, parked, needsApproval, onClose, onConfirm }: { pending: boolean; total: number; parked?: boolean; needsApproval?: boolean; onClose: () => void; onConfirm: (reason: string, approval: { login: string; password: string } | null) => void }) {
  const [reason, setReason] = useState("");
  const [approval, setApproval] = useState({ login: "", password: "" });
  const blocked = Boolean(needsApproval) && (!approval.login || !approval.password);
  const confirm = () => {
    if (!blocked) onConfirm(reason, needsApproval ? approval : null);
  };
  const title = parked ? "Descartar pré-venda" : "Cancelar atendimento";
  return (
    <Dialog open onClose={onClose} title={title} size="sm" footer={<><Button onClick={onClose}>Voltar</Button><Button variant="danger" loading={pending} disabled={blocked} onClick={confirm}>{title}</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); confirm(); }}>
        <p className="mb-3 text-sm text-slate-600">{parked ? "A pré-venda" : "O atendimento"} de {formatMoney(total)} será encerrado sem venda (fica registrado como cancelado, no histórico e no relatório do caixa). Cobranças Pix pendentes deste atendimento são canceladas.</p>
        <Field label="Motivo (opcional)">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus maxLength={300} />
        </Field>
        {needsApproval && <SupervisorFields approval={approval} setApproval={setApproval} text="Seu perfil não cancela atendimentos com itens: um usuário com a permissão “Cancelar atendimento do PDV com itens” informa login e senha. Quem autorizou fica registrado." />}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function RemoveItemDialog({ pending, removal, onClose, onConfirm }: { pending: boolean; removal: { name: string; qty: number; removedQty: number; unitCode?: string; error?: string }; onClose: () => void; onConfirm: (reason: string, approval: { login: string; password: string }) => void }) {
  const [reason, setReason] = useState("");
  const [approval, setApproval] = useState({ login: "", password: "" });
  const blocked = !approval.login || !approval.password;
  const confirm = () => {
    if (!blocked) onConfirm(reason, approval);
  };
  return (
    <Dialog open onClose={onClose} title={removal.qty ? "Diminuir quantidade" : "Remover item"} size="sm" footer={<><Button onClick={onClose}>Manter o item</Button><Button variant="danger" loading={pending} disabled={blocked} onClick={confirm}>{removal.qty ? "Diminuir" : "Remover"}</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); confirm(); }}>
        <p className="mb-3 text-sm text-slate-600">
          <b>{removal.name}</b> — {removal.qty ? `remover ${formatQty(removal.removedQty, removal.unitCode)} (restam ${formatQty(removal.qty, removal.unitCode)})` : `remover ${formatQty(removal.removedQty, removal.unitCode)} do atendimento`}. A remoção fica registrada no histórico e no relatório do caixa.
        </p>
        <Field label="Motivo (opcional)">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus maxLength={300} placeholder="Ex.: cliente desistiu, leitura em duplicidade" />
        </Field>
        <SupervisorFields approval={approval} setApproval={setApproval} text="Item já registrado: um usuário com a permissão “Remover item já registrado” informa login e senha para autorizar. Quem autorizou fica registrado." />
        {removal.error && <p className="mt-2 text-sm text-red-700" role="alert">{removal.error}</p>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

