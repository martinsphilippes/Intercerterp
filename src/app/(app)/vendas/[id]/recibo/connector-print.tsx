"use client";

import { useEffect, useRef, useState } from "react";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Impressão do recibo direto na térmica pelo conector local (23.01). A chamada sai do NAVEGADOR do caixa para o
 * conector (normalmente 127.0.0.1) — o servidor nunca acessa a URL. O jobId fixo por venda evita impressão em dobro.
 * Se o conector não responder, avisa e oferece o diálogo do navegador (o jeito de sempre).
 */
export function ConnectorPrint({ url, jobId, paperWidth, content, auto }: { url: string; jobId: string; paperWidth: number; content: string; auto: boolean }) {
  const [state, setState] = useState<{ status: "idle" | "sending" | "ok" | "fail"; text?: string }>({ status: "idle" });
  const done = useRef(false);
  async function send() {
    setState({ status: "sending" });
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 8000);
    try {
      const r = await fetch(`${url}/print`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId, paperWidth, format: "text", content, cut: true, openDrawer: false }), signal: ctl.signal });
      const body = await r.json().catch(() => null);
      if (!r.ok || body?.status === "failed") throw new Error(body?.error || `HTTP ${r.status}`);
      setState({ status: "ok", text: body?.status === "queued" ? "Enviado à fila da impressora." : "Impresso na térmica." });
    } catch (e: any) {
      setState({ status: "fail", text: e?.name === "AbortError" ? "o conector não respondeu" : String(e?.message ?? e).slice(0, 120) });
    } finally {
      clearTimeout(t);
    }
  }
  useEffect(() => {
    if (auto && !done.current) {
      done.current = true;
      void send();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto]);
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Button variant="primary" loading={state.status === "sending"} onClick={() => void send()}>
        <Printer className="size-4" /> Imprimir na térmica
      </Button>
      {state.status === "ok" && <span className="text-sm text-emerald-700">{state.text}</span>}
      {state.status === "fail" && (
        <span className="text-sm text-red-700">
          Falha no conector ({state.text}).{" "}
          <button type="button" className="underline" onClick={() => window.print()}>
            Imprimir pelo navegador
          </button>
        </span>
      )}
    </span>
  );
}
