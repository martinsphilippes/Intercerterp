"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface Offer { kind: string; minQty: number; unitPrice: number; total: number; label: string; validTo: string | null }
type Result =
  | { found: false; message: string; code?: string }
  | {
      found: true; name: string; unitCode: string; price: number; regularPrice: number | null; promo: { name: string; validTo: string | null } | null;
      offers: Offer[]; scale: { qty: number; total: number } | null; pack?: { unit: string; qty: number; total: number } | null; availability: "available" | "ask" | null; imageFileId: string | null;
    };

const money = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const day = (d: string | null) => (d ? d.split("-").reverse().join("/") : null);
const unitLabel = (u: string) => (u.toUpperCase() === "KG" ? "kg" : u.toUpperCase() === "UN" ? "unidade" : u.toLowerCase());
const weight = (milli: number) => (milli / 1000).toLocaleString("pt-BR", { minimumFractionDigits: 3, maximumFractionDigits: 3 });

/**
 * Tela do terminal: espera → leitura (leitor em modo teclado, digitação ou câmera) → resultado → volta sozinha à espera.
 * Tela cheia e sempre acesa (Wake Lock) quando o navegador permite. O leitor USB/Bluetooth "digita" o código e um Enter.
 */
export function Kiosk({ title, messages, idleSeconds, deviceName, demo }: { title: string; messages: string[]; idleSeconds: number; deviceName: string; demo: boolean }) {
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(true);
  const [msgIdx, setMsgIdx] = useState(0);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const [camera, setCamera] = useState(false);
  const buffer = useRef("");
  const lastKey = useRef(0);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hasDetector = typeof window !== "undefined" && "BarcodeDetector" in window;

  const backToIdle = useCallback(() => {
    setResult(null);
    setTyping(false);
    setTyped("");
  }, []);

  const lookup = useCallback(async (code: string) => {
    const c = code.trim();
    if (!c || busy) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/consulta-precos/consulta?codigo=${encodeURIComponent(c)}`, { credentials: "same-origin", cache: "no-store" });
      if (r.status === 401 || r.status === 403) {
        window.location.reload();
        return;
      }
      setResult((await r.json()) as Result);
      setOnline(true);
    } catch {
      setOnline(false);
      setResult({ found: false, message: "Sem conexão com a internet. Procure um vendedor." });
    } finally {
      setBusy(false);
      setTyping(false);
      setTyped("");
      if (idleTimer.current) clearTimeout(idleTimer.current);
      idleTimer.current = setTimeout(backToIdle, idleSeconds * 1000);
    }
  }, [busy, idleSeconds, backToIdle]);

  // leitor em modo teclado: caracteres rápidos seguidos de Enter
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing) return;
      const now = Date.now();
      if (now - lastKey.current > 400) buffer.current = "";
      lastKey.current = now;
      if (e.key === "Enter") {
        const code = buffer.current;
        buffer.current = "";
        if (code.length >= 3) void lookup(code);
        e.preventDefault();
      } else if (e.key.length === 1) {
        buffer.current = (buffer.current + e.key).slice(-64);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lookup, typing]);

  // tela sempre acesa enquanto visível
  useEffect(() => {
    let lock: any = null;
    const request = async () => {
      try {
        lock = await (navigator as any).wakeLock?.request("screen");
      } catch {
        lock = null;
      }
    };
    void request();
    const onVis = () => document.visibilityState === "visible" && void request();
    document.addEventListener("visibilitychange", onVis);
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    setOnline(navigator.onLine);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
      lock?.release?.().catch?.(() => undefined);
    };
  }, []);

  // rodízio das mensagens da tela de espera
  useEffect(() => {
    if (messages.length < 2) return;
    const t = setInterval(() => setMsgIdx((i) => (i + 1) % messages.length), 6000);
    return () => clearInterval(t);
  }, [messages.length]);

  // câmera (quando o navegador tem leitor de código de barras embutido)
  useEffect(() => {
    if (!camera || !hasDetector) return;
    let stream: MediaStream | null = null;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (!videoRef.current) return;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        const detector = new (window as any).BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128"] });
        const tick = async () => {
          if (stop || !videoRef.current) return;
          const codes = await detector.detect(videoRef.current).catch(() => []);
          if (codes[0]?.rawValue) {
            setCamera(false);
            void lookup(codes[0].rawValue);
            return;
          }
          timer = setTimeout(tick, 300);
        };
        void tick();
      } catch {
        setCamera(false);
      }
    })();
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [camera, hasDetector, lookup]);

  const fullscreen = () => document.documentElement.requestFullscreen?.().catch(() => undefined);

  return (
    <main className="flex min-h-screen flex-col bg-[#0f2147] text-white" onClick={() => !document.fullscreenElement && fullscreen()}>
      <header className="flex items-center justify-between px-6 py-4">
        <span className="text-2xl font-semibold">{title}</span>
        <span className="flex items-center gap-3 text-sm text-white/70">
          {demo && <span className="rounded bg-amber-400 px-2 py-0.5 font-semibold text-amber-950">DEMONSTRAÇÃO</span>}
          <span className={`inline-block h-2.5 w-2.5 rounded-full ${online ? "bg-emerald-400" : "bg-red-500"}`} aria-hidden />
          {online ? "Conectado" : "Sem internet"}
        </span>
      </header>

      <section className="flex flex-1 items-center justify-center px-6 pb-6" aria-live="polite">
        {busy && !result ? (
          <p className="text-4xl">Consultando…</p>
        ) : result ? (
          <div className="w-full max-w-4xl rounded-3xl bg-white p-8 text-slate-900 shadow-2xl" onClick={(e) => { e.stopPropagation(); backToIdle(); }}>
            {result.found ? (
              <div className="flex gap-8">
                {result.imageFileId && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`/api/consulta-precos/imagem/${result.imageFileId}`} alt="" className="h-48 w-48 shrink-0 rounded-2xl object-contain" />
                )}
                <div className="min-w-0 flex-1">
                  <h1 className="text-4xl font-semibold leading-tight">{result.name}</h1>
                  {result.scale ? (
                    <>
                      <p className="mt-6 text-2xl text-slate-600">Peso da etiqueta: {weight(result.scale.qty)} kg · {money(result.price)} o kg</p>
                      <p className="mt-2 text-7xl font-bold text-[#0f2147]">{money(result.scale.total)}</p>
                    </>
                  ) : result.pack ? (
                    <>
                      <p className="mt-6 text-2xl text-slate-600">{result.pack.unit} com {(result.pack.qty / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 3 })} {unitLabel(result.unitCode)} · {money(result.price)} / {unitLabel(result.unitCode)}</p>
                      <p className="mt-2 text-7xl font-bold text-[#0f2147]">{money(result.pack.total)}</p>
                    </>
                  ) : (
                    <>
                      {result.regularPrice != null && <p className="mt-6 text-3xl text-slate-500">De <s>{money(result.regularPrice)}</s> por</p>}
                      <p className="mt-2 text-7xl font-bold text-[#0f2147]">
                        {money(result.price)} <span className="text-3xl font-medium text-slate-500">/ {unitLabel(result.unitCode)}</span>
                      </p>
                    </>
                  )}
                  {result.promo && (
                    <p className="mt-4 inline-block rounded-xl bg-amber-100 px-4 py-2 text-2xl font-semibold text-amber-900">
                      {result.promo.name}{result.promo.validTo ? ` — até ${day(result.promo.validTo)}` : ""}
                    </p>
                  )}
                  {result.offers.length > 0 && (
                    <ul className="mt-5 space-y-2 text-2xl">
                      {result.offers.map((o) => (
                        <li key={`${o.kind}-${o.minQty}`} className="rounded-xl bg-emerald-50 px-4 py-2 text-emerald-900">
                          {o.label}: {o.kind === "buy_x_pay_y" ? <><strong>{money(o.total)}</strong> no total</> : <><strong>{money(o.unitPrice)}</strong> cada</>}{o.validTo ? ` (até ${day(o.validTo)})` : ""}
                        </li>
                      ))}
                    </ul>
                  )}
                  {result.availability && (
                    <p className="mt-5 text-2xl font-medium">{result.availability === "available" ? "Disponível" : "Consulte um vendedor"}</p>
                  )}
                </div>
              </div>
            ) : (
              <div className="text-center">
                <h1 className="text-4xl font-semibold">Ops!</h1>
                <p className="mt-4 text-3xl text-slate-700">{result.message}</p>
              </div>
            )}
          </div>
        ) : camera ? (
          <div className="text-center" onClick={(e) => e.stopPropagation()}>
            <video ref={videoRef} className="mx-auto max-h-[60vh] rounded-2xl" muted playsInline />
            <button className="mt-6 rounded-xl bg-white/15 px-6 py-3 text-xl" onClick={() => setCamera(false)}>Fechar câmera</button>
          </div>
        ) : typing ? (
          <form className="w-full max-w-xl text-center" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); void lookup(typed); }}>
            <label className="block text-3xl" htmlFor="typed">Digite o código de barras</label>
            <input id="typed" autoFocus inputMode="numeric" value={typed} onChange={(e) => setTyped(e.target.value.replace(/\s/g, ""))} maxLength={64} className="mt-6 w-full rounded-2xl px-6 py-4 text-center font-mono text-4xl text-slate-900" />
            <div className="mt-6 flex justify-center gap-4">
              <button type="button" className="rounded-xl bg-white/15 px-6 py-3 text-xl" onClick={backToIdle}>Voltar</button>
              <button type="submit" className="rounded-xl bg-white px-6 py-3 text-xl font-semibold text-[#0f2147]">Consultar</button>
            </div>
          </form>
        ) : (
          <div className="text-center">
            <p className="text-6xl font-bold">Consulte o preço aqui</p>
            <p className="mt-6 text-3xl text-white/80">{messages[msgIdx % messages.length]}</p>
            <div className="mt-12 flex justify-center gap-4" onClick={(e) => e.stopPropagation()}>
              <button className="rounded-xl bg-white/15 px-6 py-3 text-xl" onClick={() => setTyping(true)}>Digitar código</button>
              {hasDetector && <button className="rounded-xl bg-white/15 px-6 py-3 text-xl" onClick={() => setCamera(true)}>Usar a câmera</button>}
            </div>
          </div>
        )}
      </section>
      <footer className="px-6 pb-3 text-right text-xs text-white/40">{deviceName}</footer>
    </main>
  );
}
