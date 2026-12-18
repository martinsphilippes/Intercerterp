"use client";

import { useState } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface CepResult {
  zip: string;
  street?: string;
  district?: string;
  cityName?: string;
  cityCode?: string;
  uf?: string;
}

/** Consulta pública ViaCEP feita pelo navegador (só o CEP é enviado). 01.18 — com `feature.buscaCep`. */
export async function lookupCep(zip: string): Promise<CepResult | null> {
  const z = String(zip ?? "").replace(/\D/g, "");
  if (z.length !== 8) return null;
  try {
    const res = await fetch(`https://viacep.com.br/ws/${z}/json/`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const j = (await res.json()) as { erro?: boolean; logradouro?: string; bairro?: string; localidade?: string; ibge?: string; uf?: string };
    if (j.erro) return null;
    return { zip: z, street: j.logradouro || undefined, district: j.bairro || undefined, cityName: j.localidade || undefined, cityCode: j.ibge || undefined, uf: j.uf || undefined };
  } catch {
    return null;
  }
}

export function CepButton({ zip, onFound }: { zip: string | undefined; onFound: (r: CepResult) => void }) {
  const [state, setState] = useState<"idle" | "busy" | "notfound">("idle");
  return (
    <span className="inline-flex items-center gap-1">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={state === "busy"}
        aria-label="Buscar endereço pelo CEP"
        onClick={async () => {
          setState("busy");
          const r = await lookupCep(zip ?? "");
          if (r) {
            onFound(r);
            setState("idle");
          } else setState("notfound");
        }}
      >
        <Search className="size-4" /> Buscar
      </Button>
      {state === "notfound" && <span className="text-xs text-warn-700">CEP não encontrado</span>}
    </span>
  );
}
