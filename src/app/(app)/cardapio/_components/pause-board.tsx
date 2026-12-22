"use client";

import { useState } from "react";
import { ActionButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import type { PauseRow } from "@/domain/food/pause";
import { pauseFoodAction, resumeFoodAction } from "../actions";

/** Pausar com um toque (feito para o celular na cozinha). Não mostra preço. */
export function PauseBoard({ rows, branchId, until }: { rows: PauseRow[]; branchId: string; until: Record<string, string> }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const norm = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const shown = rows.filter((r) => norm(`${r.name} ${r.group}`).includes(norm(q)));
  const paused = shown.filter((r) => r.paused);
  const live = (type: PauseRow["type"]) => shown.filter((r) => !r.paused && r.type === type);
  const line = (r: PauseRow) => {
    const key = `${r.type}|${r.id}`;
    return (
      <li key={key} className="px-3 py-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="font-medium text-ink">{r.name}</p>
            <p className="truncate text-xs text-slate-500">{r.group}</p>
            {r.paused && <p className="mt-1 text-xs text-amber-800">{until[key] ? `Volta sozinho ${until[key]}` : "Até alguém voltar"}{r.by ? ` · por ${r.by}` : ""}</p>}
          </div>
          {r.paused ? (
            <ActionButton action={resumeFoodAction.bind(null, branchId, r.type, r.id)} label="Voltar" variant="primary" size="lg" />
          ) : (
            <div className="flex shrink-0 gap-2">
              <ActionButton action={pauseFoodAction.bind(null, branchId, r.type, r.id, "today", null)} label="Pausar hoje" size="lg" />
              <Button type="button" size="lg" variant="ghost" aria-expanded={open === key} aria-label={`Outro tempo para ${r.name}`} onClick={() => setOpen(open === key ? null : key)}>Outro</Button>
            </div>
          )}
        </div>
        {!r.paused && open === key && (
          <div className="mt-2 flex flex-wrap gap-2">
            {[1, 2, 4].map((h) => <ActionButton key={h} action={pauseFoodAction.bind(null, branchId, r.type, r.id, "hours", h)} label={`${h} h`} size="lg" />)}
            <ActionButton action={pauseFoodAction.bind(null, branchId, r.type, r.id, "indefinite", null)} label="Até eu voltar" size="lg" />
          </div>
        )}
      </li>
    );
  };
  const box = (title: string, list: PauseRow[], tone?: "warn") =>
    list.length > 0 && (
      <section className="overflow-hidden rounded-lg border border-line bg-white">
        <h2 className="flex items-center gap-2 border-b border-line bg-slate-50 px-3 py-2 text-sm font-semibold">{title} <Badge tone={tone ?? "neutral"}>{list.length}</Badge></h2>
        <ul className="divide-y divide-line">{list.map(line)}</ul>
      </section>
    );
  return (
    <div className="space-y-4">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Procurar item ou adicional" aria-label="Procurar" className="h-11" />
      {box("Pausados agora", paused, "warn")}
      {box("Itens", live("item"))}
      {box("Adicionais e sabores", live("option"))}
      {!shown.length && <p className="py-6 text-center text-sm text-slate-500">Nada encontrado.</p>}
    </div>
  );
}
