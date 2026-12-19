"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatMoney, formatQty, QTY } from "@/lib/money";
import {
  findInPackage, newOfflineIdemKey, offlineLineTotal, offlineTotals, packageState, searchPackage, type OfflineItem, type OfflineLine, type OfflinePackage, type OfflinePayment,
} from "@/domain/pdv-offline-calc";
import { idb, type QueuedSale } from "./idb";

/**
 * PDV sem internet (07.18): vende com o pacote guardado no aparelho e sincroniza sozinho quando a internet volta.
 * Cliente não identificado, sem desconto manual; dinheiro e cartão em maquininha avulsa. A conta é a mesma do PDV
 * on-line (`cartTotals`); o servidor confere tudo na sincronização e o que não bater vira pendência para o gerente.
 */
type Line = OfflineLine & { key: string };
type Result = { idemKey: string; status: string; message?: string | null; saleNumber?: number | null };

const SYNC_EVERY_MS = 30_000;
const BATCH = 20;

function dateTime(iso: string) {
  const d = new Date(iso);
  return `${d.toLocaleDateString("pt-BR")} ${d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
}

export function OfflineApp() {
  const [terminalId, setTerminalId] = useState<string | null>(null);
  const [pkg, setPkg] = useState<OfflinePackage | null>(null);
  const [queue, setQueue] = useState<QueuedSale[]>([]);
  const [online, setOnline] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "warn" | "error"; text: string } | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [code, setCode] = useState("");
  const [search, setSearch] = useState("");
  /** instante fixado ao abrir o recebimento: o valor pago e o horário da venda usam o mesmo relógio */
  const [payAt, setPayAt] = useState<Date | null>(null);
  const [lastSync, setLastSync] = useState<string | null>(null);
  /** preparo revogado pelo servidor (a filial passou a emitir NFC-e): o aparelho descartou o pacote e não baixa outro sozinho */
  const [revoked, setRevoked] = useState<string | null>(null);
  /** só depois de ler o que está guardado no aparelho (pacote e aviso de revogação) é que se decide baixar outro pacote */
  const [ready, setReady] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const codeRef = useRef<HTMLInputElement>(null);
  const syncing = useRef(false);

  const state = packageState(pkg, now);
  const totals = useMemo(() => (pkg ? offlineTotals(pkg, lines, now) : null), [pkg, lines, now]);
  const byId = useMemo(() => new Map((pkg?.items ?? []).map((i) => [i.skuId, i])), [pkg]);

  const reloadQueue = useCallback(async (t: string) => setQueue(await idb.listSales(t)), []);

  // terminal: da URL (aberto pelo ERP) ou o último usado neste aparelho
  useEffect(() => {
    (async () => {
      const fromUrl = new URLSearchParams(window.location.search).get("terminal");
      const t = fromUrl || (await idb.getMeta<string>("terminal")) || null;
      if (fromUrl) await idb.setMeta("terminal", fromUrl);
      setTerminalId(t);
      if (t) {
        setPkg((await idb.getPackage(t)) ?? null);
        setRevoked((await idb.getMeta<string>(`revoked:${t}`)) ?? null);
        await reloadQueue(t);
      }
      setReady(true);
    })().catch(() => setNotice({ tone: "error", text: "Este navegador não permite guardar dados no aparelho (modo anônimo?). Use o navegador normal." }));
    setOnline(navigator.onLine);
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    const tick = setInterval(() => setNow(new Date()), 30_000);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); clearInterval(tick); };
  }, [reloadQueue]);

  const download = useCallback(async () => {
    if (!terminalId) return;
    setBusy("Baixando o pacote do caixa…");
    try {
      const r = await fetch(`/api/pdv-offline/pacote?terminal=${encodeURIComponent(terminalId)}`, { credentials: "same-origin", cache: "no-store" });
      const body = await r.json().catch(() => ({}));
      if (r.status === 401) throw new Error("Entre no ERP (com internet) para baixar o pacote.");
      // a filial não pode mais vender sem internet (ex.: passou a emitir NFC-e): o pacote guardado também deixa de valer
      if (body.code === "offline_blocked_nfce" && (await idb.getPackage(terminalId))) {
        const text = "O preparo deste caixa foi cancelado: esta filial passou a emitir NFC-e, e venda com NFC-e precisa de internet. Venda pelo PDV on-line. Se a internet cair, use a internet reserva da loja (chip ou roteador 4G).";
        await idb.setMeta(`revoked:${terminalId}`, text);
        await idb.deletePackage(terminalId);
        setRevoked(text); setPkg(null); setLines([]); setPayAt(null);
        return;
      }
      if (!r.ok) throw new Error(body.error ?? "Não foi possível baixar o pacote.");
      await idb.putPackage(body as OfflinePackage);
      await idb.setMeta(`revoked:${terminalId}`, null);
      setRevoked(null);
      setPkg(body as OfflinePackage);
      setNotice({ tone: "ok", text: `Pacote atualizado: ${(body as OfflinePackage).items.length} itens, vale até ${dateTime((body as OfflinePackage).expiresAt)}.` });
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "Falha ao baixar o pacote." });
    } finally {
      setBusy(null);
    }
  }, [terminalId]);

  /** A cada contato com o servidor: se o preparo foi revogado, o aparelho descarta o pacote e avisa o operador. */
  const checkPackage = useCallback(async () => {
    if (!terminalId || !navigator.onLine) return;
    const cur = await idb.getPackage(terminalId);
    if (!cur) return;
    try {
      const r = await fetch(`/api/pdv-offline/situacao?terminal=${encodeURIComponent(terminalId)}&pacote=${encodeURIComponent(cur.id)}`, { credentials: "same-origin", cache: "no-store" });
      if (!r.ok) return;
      const body = (await r.json().catch(() => ({}))) as { status?: string; message?: string | null };
      if (body.status !== "revoked") return;
      const text = body.message ?? "O preparo deste caixa foi cancelado pelo servidor. Venda pelo PDV on-line.";
      await idb.setMeta(`revoked:${terminalId}`, text);
      await idb.deletePackage(terminalId);
      setRevoked(text);
      setPkg(null);
      setLines([]);
      setPayAt(null);
    } catch {
      // sem rede: confere no próximo contato
    }
  }, [terminalId]);

  const sync = useCallback(async () => {
    if (!terminalId || syncing.current || !navigator.onLine) return;
    const pending = (await idb.listSales(terminalId)).filter((s) => s.localStatus === "queued" || s.localStatus === "error");
    if (!pending.length) return;
    syncing.current = true;
    try {
      for (let i = 0; i < pending.length; i += BATCH) {
        const part = pending.slice(i, i + BATCH);
        const r = await fetch("/api/pdv-offline/sincronizar", {
          method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sales: part.map(({ localStatus: _l, lastError: _e, saleLabel: _s, ...sale }) => sale) }),
        });
        const body = await r.json().catch(() => ({}));
        if (r.status === 401) { setNotice({ tone: "warn", text: "Internet de volta: entre no ERP nesta aba para enviar as vendas guardadas." }); break; }
        if (!r.ok) { setNotice({ tone: "warn", text: body.error ?? "O envio das vendas falhou; nova tentativa em instantes." }); break; }
        for (const res of (body.results ?? []) as Result[]) {
          const s = part.find((x) => x.idemKey === res.idemKey);
          if (!s) continue;
          // concluída ou entregue ao gerente como pendência: sai do aparelho (com o CPF, se houver)
          if (res.status === "synced" || res.status === "pending" || res.status === "discarded") await idb.deleteSale(s.idemKey);
          else await idb.putSale({ ...s, localStatus: "error", lastError: res.message ?? "Recusada pelo servidor." });
          if (res.status === "pending") setNotice({ tone: "warn", text: `Uma venda ficou pendente para o gerente: ${res.message ?? ""}` });
        }
      }
      setLastSync(new Date().toISOString());
    } catch {
      // sem rede no meio do envio: tenta de novo no próximo ciclo
    } finally {
      syncing.current = false;
      await reloadQueue(terminalId);
    }
  }, [terminalId, reloadQueue]);

  useEffect(() => {
    if (!terminalId) return;
    const cycle = () => { void checkPackage(); void sync(); };
    cycle();
    const t = setInterval(cycle, SYNC_EVERY_MS);
    return () => clearInterval(t);
  }, [terminalId, online, sync, checkPackage]);

  useEffect(() => {
    if (ready && online && terminalId && !pkg && !revoked) void download();
  }, [ready, online, terminalId, pkg, revoked, download]);

  // guarda esta página e os arquivos dela no cache do navegador (mesmos nomes do service worker), para abrir sem internet
  useEffect(() => {
    if (!online || typeof caches === "undefined") return;
    (async () => {
      const assets = performance.getEntriesByType("resource").map((e) => new URL(e.name)).filter((u) => u.origin === location.origin && u.pathname.startsWith("/_next/static/")).map((u) => u.pathname);
      const staticCache = await caches.open("intercert-v1-static");
      await Promise.all([...new Set(assets)].map((a) => staticCache.match(a).then((hit) => (hit ? undefined : staticCache.add(a))).catch(() => undefined)));
      const page = await fetch("/pdv-offline", { credentials: "same-origin" });
      if (page.ok && !page.redirected) await (await caches.open("intercert-v1-pdv-offline")).put("/pdv-offline", page);
    })().catch(() => undefined);
  }, [online]);

  const addLine = (item: OfflineItem, qty: number, scale: OfflineLine["scale"]) => {
    setLines((ls) => {
      if (!scale) {
        const i = ls.findIndex((l) => l.skuId === item.skuId && !l.scale);
        if (i >= 0) return ls.map((l, k) => (k === i ? { ...l, qty: l.qty + qty } : l));
      }
      return [...ls, { key: newOfflineIdemKey(), skuId: item.skuId, qty, scale }];
    });
  };

  const read = (raw: string) => {
    if (!pkg || state !== "valid") return;
    const f = findInPackage(pkg, raw);
    if (!f.ok) { setNotice({ tone: "error", text: f.error }); return; }
    addLine(f.item, f.qty, f.scale);
    setNotice(null);
    setCode("");
  };

  const finish = async (payments: OfflinePayment[], cpf: string | null) => {
    if (!pkg || !terminalId || !payAt) return;
    const at = payAt;
    const fresh = offlineTotals(pkg, lines, at);
    if (payments.reduce((a, p) => a + p.amount, 0) !== fresh.total) { setNotice({ tone: "error", text: "O total mudou: confira e receba de novo." }); setPayAt(null); return; }
    const sale: QueuedSale = {
      idemKey: newOfflineIdemKey(), packageId: pkg.id, terminalId, occurredAt: at.toISOString(), items: lines.map(({ skuId, qty, scale }) => ({ skuId, qty, scale: scale ?? null })),
      payments, cpfOnInvoice: cpf, expectedTotal: fresh.total, localStatus: "queued", saleLabel: `${lines.length} item(ns) — ${formatMoney(fresh.total)}`,
    };
    await idb.putSale(sale);
    setLines([]);
    setPayAt(null);
    await reloadQueue(terminalId);
    setNotice({ tone: "ok", text: `Venda guardada no aparelho (${formatMoney(fresh.total)}). Ela será enviada sozinha quando a internet voltar.` });
    void checkPackage();
    void sync();
    codeRef.current?.focus();
  };

  const wipe = async () => {
    const waiting = queue.length;
    const msg = waiting
      ? `Há ${waiting} venda(s) ainda não enviada(s). Apagar agora PERDE essas vendas. Digite APAGAR para confirmar.`
      : "Apagar o pacote e os dados deste aparelho?";
    if (waiting ? window.prompt(msg) !== "APAGAR" : !window.confirm(msg)) return;
    await idb.wipe();
    setPkg(null); setQueue([]); setLines([]);
    setNotice({ tone: "ok", text: "Dados deste aparelho apagados." });
  };

  if (!terminalId) {
    return (
      <Shell online={online}>
        <div className="mx-auto max-w-xl rounded-2xl bg-white p-6 text-slate-800 shadow">
          <h1 className="text-xl font-semibold">PDV sem internet</h1>
          <p className="mt-2 text-sm">Este aparelho ainda não foi preparado. Com internet, abra o ERP em <strong>Vendas → PDV sem internet</strong> e clique em <strong>Preparar este caixa</strong>.</p>
          <a href="/pdv/sem-internet" className="mt-4 inline-block rounded-lg bg-[#0f2147] px-4 py-2 text-sm font-medium text-white">Abrir no ERP</a>
        </div>
      </Shell>
    );
  }

  return (
    <Shell online={online}>
      <header className="flex flex-wrap items-center gap-3 rounded-2xl bg-white p-4 text-slate-800 shadow">
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-semibold">PDV sem internet {pkg ? `— ${pkg.terminalName}` : ""}</h1>
          <p className="text-sm text-slate-600">
            {pkg ? <>{pkg.companyName} · {pkg.branchName} · operador {pkg.operator.name} · pacote {state === "valid" ? `válido até ${dateTime(pkg.expiresAt)}` : "VENCIDO"}</> : "Sem pacote neste aparelho."}
          </p>
        </div>
        <span className={`rounded-full px-3 py-1 text-sm font-medium ${queue.length ? "bg-amber-100 text-amber-900" : "bg-emerald-100 text-emerald-900"}`}>
          {queue.length ? `${queue.length} venda(s) aguardando envio` : "Nada aguardando envio"}
        </span>
        <button className="rounded-lg border px-3 py-1.5 text-sm" disabled={!online || Boolean(busy)} onClick={() => void download()}>Atualizar pacote</button>
        <button className="rounded-lg border px-3 py-1.5 text-sm" disabled={!online || !queue.length} onClick={() => void sync()}>Enviar agora</button>
        <a className="rounded-lg border px-3 py-1.5 text-sm" href="/pdv">PDV on-line</a>
        <button className="rounded-lg border border-red-300 px-3 py-1.5 text-sm text-red-700" onClick={() => void wipe()}>Apagar dados do aparelho</button>
      </header>

      {busy && <p className="mt-3 rounded-lg bg-white/90 p-3 text-sm text-slate-800">{busy}</p>}
      {notice && (
        <p role="status" className={`mt-3 rounded-lg p-3 text-sm ${notice.tone === "ok" ? "bg-emerald-50 text-emerald-900" : notice.tone === "warn" ? "bg-amber-50 text-amber-900" : "bg-red-50 text-red-900"}`}>{notice.text}</p>
      )}
      {lastSync && <p className="mt-1 text-xs text-white/70">Último envio: {dateTime(lastSync)}</p>}

      {!pkg && revoked ? (
        <div role="alert" className="mt-6 rounded-2xl border-2 border-amber-400 bg-amber-50 p-6 text-amber-950">
          <h2 className="text-lg font-semibold">Este caixa não pode mais vender sem internet</h2>
          <p className="mt-2 text-sm">{revoked}</p>
          {queue.length > 0 && <p className="mt-2 text-sm">As {queue.length} venda(s) guardadas neste aparelho não se perdem: elas são enviadas ao gerente, que decide o que fazer com cada uma.</p>}
          <a href="/pdv" className="mt-4 inline-block rounded-lg bg-[#0f2147] px-4 py-2 text-sm font-medium text-white">Abrir o PDV on-line</a>
        </div>
      ) : !pkg ? (
        <p className="mt-6 rounded-2xl bg-white p-6 text-slate-800">{online ? "Baixando o pacote…" : "Sem pacote e sem internet: este aparelho não pode vender agora. Conecte e baixe o pacote."}</p>
      ) : state !== "valid" ? (
        <p className="mt-6 rounded-2xl bg-white p-6 text-slate-800">O pacote passou das 24 horas e não pode mais ser usado para vender. {online ? "Clique em Atualizar pacote." : "Conecte à internet para baixar um novo."}</p>
      ) : (
        <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_380px]">
          <section className="rounded-2xl bg-white p-4 text-slate-800 shadow">
            <form onSubmit={(e) => { e.preventDefault(); read(code); }} className="flex gap-2">
              <input ref={codeRef} autoFocus value={code} onChange={(e) => setCode(e.target.value)} placeholder="Leia ou digite o código" aria-label="Código do produto" className="flex-1 rounded-lg border px-3 py-2 font-mono text-lg" />
              <button className="rounded-lg bg-[#0f2147] px-4 py-2 text-white">Lançar</button>
            </form>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar pelo nome" aria-label="Buscar pelo nome" className="mt-2 w-full rounded-lg border px-3 py-2 text-sm" />
            {search.trim().length >= 2 && (
              <ul className="mt-2 max-h-56 overflow-auto rounded-lg border">
                {searchPackage(pkg, search).map((i) => (
                  <li key={i.skuId}>
                    <button className="flex w-full justify-between px-3 py-2 text-left text-sm hover:bg-slate-50" onClick={() => { addLine(i, QTY, null); setSearch(""); codeRef.current?.focus(); }}>
                      <span>{i.name} <span className="text-slate-500">{i.sku}</span></span><span>{formatMoney(i.listPrice)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <table className="mt-4 w-full text-sm">
              <thead><tr className="text-left text-slate-500"><th>Item</th><th className="text-right">Qtd.</th><th className="text-right">Total</th><th /></tr></thead>
              <tbody>
                {lines.map((l, k) => {
                  const it = byId.get(l.skuId);
                  const lineValue = offlineLineTotal(pkg, l) - (totals?.promos[k]?.promoDiscount ?? 0);
                  return (
                    <tr key={l.key} className="border-t">
                      <td className="py-2">{it?.name ?? l.skuId}{totals?.promos[k]?.promoName ? <span className="ml-2 rounded bg-emerald-100 px-1.5 text-xs text-emerald-900">{totals.promos[k].promoName}</span> : null}</td>
                      <td className="text-right">
                        {l.scale ? formatQty(l.qty) : (
                          <span className="inline-flex items-center gap-1">
                            <button aria-label="Menos um" className="rounded border px-2" onClick={() => setLines((ls) => ls.flatMap((x) => (x.key === l.key ? (x.qty > QTY ? [{ ...x, qty: x.qty - QTY }] : []) : [x])))}>−</button>
                            {formatQty(l.qty)}
                            <button aria-label="Mais um" className="rounded border px-2" onClick={() => setLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, qty: x.qty + QTY } : x)))}>+</button>
                          </span>
                        )} {it?.unitCode}
                      </td>
                      <td className="text-right">{formatMoney(lineValue)}</td>
                      <td className="text-right"><button className="text-red-700" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>Remover</button></td>
                    </tr>
                  );
                })}
                {!lines.length && <tr><td colSpan={4} className="py-6 text-center text-slate-500">Nenhum item lançado.</td></tr>}
              </tbody>
            </table>
          </section>

          <aside className="rounded-2xl bg-white p-4 text-slate-800 shadow">
            <p className="text-sm text-slate-500">Total</p>
            <p className="text-4xl font-bold">{formatMoney(totals?.total ?? 0)}</p>
            {totals && totals.total !== totals.subtotal && <p className="text-sm text-emerald-800">Descontos de promoção: {formatMoney(totals.subtotal - totals.total)}</p>}
            {payAt ? (
              <Payment pkg={pkg} total={offlineTotals(pkg, lines, payAt).total} onCancel={() => setPayAt(null)} onDone={(p, cpf) => void finish(p, cpf)} />
            ) : (
              <button className="mt-4 w-full rounded-xl bg-emerald-700 py-3 text-lg font-semibold text-white disabled:opacity-40" disabled={!lines.length || !(totals && totals.total > 0)} onClick={() => setPayAt(new Date())}>Receber</button>
            )}
            <p className="mt-4 text-xs text-slate-500">Sem internet: cliente não identificado, sem desconto manual. Aceita dinheiro e cartão em maquininha avulsa{pkg.pix ? ` e Pix a conferir até ${formatMoney(pkg.pix.maxPerSale)} por venda` : ""}. {pkg.pix ? "Crediário" : "Pix, crediário"}, boleto e vale só no PDV on-line.</p>
          </aside>
        </div>
      )}

      {queue.length > 0 && (
        <section className="mt-4 rounded-2xl bg-white p-4 text-slate-800 shadow">
          <h2 className="font-semibold">Vendas guardadas neste aparelho</h2>
          <ul className="mt-2 divide-y text-sm">
            {queue.map((s) => (
              <li key={s.idemKey} className="flex justify-between py-1.5">
                <span>{dateTime(s.occurredAt)} — {s.saleLabel ?? formatMoney(s.expectedTotal)}</span>
                <span className={s.localStatus === "error" ? "text-red-700" : "text-amber-800"}>{s.localStatus === "error" ? s.lastError : "aguardando envio"}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Shell>
  );
}

function Payment({ pkg, total, onCancel, onDone }: { pkg: OfflinePackage; total: number; onCancel: () => void; onDone: (p: OfflinePayment[], cpf: string | null) => void }) {
  const [methodId, setMethodId] = useState(pkg.methods[0]?.id ?? "");
  const [received, setReceived] = useState("");
  const [nsu, setNsu] = useState("");
  const [authCode, setAuthCode] = useState("");
  const [cpf, setCpf] = useState("");
  const [pixRef, setPixRef] = useState("");
  const method = pkg.methods.find((m) => m.id === methodId);
  // Pix a conferir: só até o valor máximo por venda que a loja definiu (acima dele o caixa não registra Pix sem internet)
  const isPix = method?.kind === "pix";
  const pixMax = pkg.pix?.maxPerSale ?? 0;
  const pixOver = isPix && total > pixMax;
  const cents = Math.round(Number(received.replace(/\./g, "").replace(",", ".")) * 100) || 0;
  const isCash = method?.kind === "cash";
  const change = isCash ? Math.max(0, cents - total) : 0;
  const ok = method && !pixOver && (!isCash || cents >= total) && (!cpf || [11, 14].includes(cpf.replace(/\D/g, "").length));
  if (!pkg.methods.length) return <p className="mt-4 text-sm text-red-700">Nenhum meio de pagamento aceito sem internet está cadastrado.</p>;
  return (
    <form className="mt-4 space-y-3" onSubmit={(e) => {
      e.preventDefault();
      if (!ok || !method) return;
      onDone([isPix ? { methodId: method.id, amount: total, reference: pixRef.trim() || null } : { methodId: method.id, amount: total, received: isCash ? cents : null, nsu: nsu || null, authCode: authCode || null }], cpf.replace(/\D/g, "") || null);
    }}>
      <div className="flex flex-wrap gap-2">
        {pkg.methods.map((m) => (
          <button type="button" key={m.id} onClick={() => setMethodId(m.id)} className={`rounded-lg border px-3 py-2 text-sm ${m.id === methodId ? "border-[#0f2147] bg-[#0f2147] text-white" : ""}`}>{m.kind === "pix" ? "Pix a conferir" : m.name}</button>
        ))}
      </div>
      {isPix ? (
        <div className="space-y-2 text-sm">
          {pixOver ? (
            <p className="rounded-lg bg-red-50 p-2 text-red-800">Pix sem internet só até {formatMoney(pixMax)} por venda. Esta venda é de {formatMoney(total)}: receba em dinheiro ou no cartão.</p>
          ) : (
            <>
              <p className="rounded-lg bg-amber-50 p-2 text-amber-900">O cliente paga na chave ou no QR Code fixo da loja. Confira o comprovante no celular do cliente. A venda fica como “Pix a conferir” e o gerente confere quando a internet voltar.</p>
              <label className="block">Código do comprovante (opcional)<input value={pixRef} onChange={(e) => setPixRef(e.target.value.slice(0, 60))} className="mt-1 w-full rounded-lg border px-2 py-1.5" /></label>
            </>
          )}
        </div>
      ) : isCash ? (
        <label className="block text-sm">Valor recebido
          <input inputMode="decimal" autoFocus value={received} onChange={(e) => setReceived(e.target.value)} placeholder={formatMoney(total)} className="mt-1 w-full rounded-lg border px-3 py-2 text-lg" />
          {cents >= total && <span className="mt-1 block font-medium">Troco: {formatMoney(change)}</span>}
        </label>
      ) : (
        <div className="grid grid-cols-2 gap-2 text-sm">
          <label>NSU da maquininha<input value={nsu} onChange={(e) => setNsu(e.target.value.slice(0, 40))} className="mt-1 w-full rounded-lg border px-2 py-1.5" /></label>
          <label>Autorização<input value={authCode} onChange={(e) => setAuthCode(e.target.value.slice(0, 40))} className="mt-1 w-full rounded-lg border px-2 py-1.5" /></label>
        </div>
      )}
      <label className="block text-sm">CPF/CNPJ na nota (opcional)
        <input inputMode="numeric" value={cpf} onChange={(e) => setCpf(e.target.value.slice(0, 18))} className="mt-1 w-full rounded-lg border px-3 py-2" />
      </label>
      <div className="flex gap-2">
        <button type="button" className="flex-1 rounded-xl border py-3" onClick={onCancel}>Voltar</button>
        <button className="flex-1 rounded-xl bg-emerald-700 py-3 font-semibold text-white disabled:opacity-40" disabled={!ok}>Concluir</button>
      </div>
    </form>
  );
}

function Shell({ online, children }: { online: boolean; children: React.ReactNode }) {
  return (
    <main className="min-h-screen bg-[#0f2147] p-4">
      <p className={`mb-3 inline-block rounded-full px-3 py-1 text-xs font-medium ${online ? "bg-emerald-200 text-emerald-950" : "bg-amber-200 text-amber-950"}`}>{online ? "Com internet" : "Sem internet — vendas ficam guardadas no aparelho"}</p>
      {children}
    </main>
  );
}
