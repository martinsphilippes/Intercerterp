"use client";

import { useState } from "react";

/** Pareamento do aparelho: digita-se o código gerado em Administração → Terminais → Consulta de preços. */
export function PairingForm() {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/consulta-precos/parear", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }), credentials: "same-origin" });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) setError(body.error ?? "Não foi possível parear.");
      else window.location.reload();
    } catch {
      setError("Sem conexão com o servidor. Confira a internet do aparelho.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#0f2147] p-6 text-white">
      <form onSubmit={submit} className="w-full max-w-md rounded-2xl bg-white p-8 text-slate-900 shadow-xl">
        <h1 className="text-2xl font-semibold">Ligar terminal de consulta de preços</h1>
        <p className="mt-2 text-sm text-slate-600">
          Em <strong>Administração → Terminais → Consulta de preços</strong>, cadastre este aparelho e digite aqui o código mostrado (vale poucos minutos e só uma vez).
        </p>
        <label className="mt-6 block text-sm font-medium" htmlFor="code">Código de pareamento</label>
        <input
          id="code"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          autoFocus
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={12}
          placeholder="ABCD-2345"
          className="mt-1 w-full rounded-lg border border-slate-300 px-4 py-3 text-center font-mono text-3xl tracking-widest"
        />
        {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
        <button type="submit" disabled={busy || code.replace(/[^A-Za-z0-9]/g, "").length < 8} className="mt-6 w-full rounded-lg bg-[#0f2147] px-4 py-3 text-lg font-semibold text-white disabled:opacity-50">
          {busy ? "Ligando…" : "Ligar este aparelho"}
        </button>
      </form>
    </main>
  );
}
