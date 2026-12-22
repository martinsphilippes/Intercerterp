import { listAll } from "@/lib/db";
import type { Store } from "@/lib/db/types";
import { unscoped } from "@/lib/db/scoped-store";
import { ReadOnlyStore } from "@/lib/db/read-only";
import { CENSUS_DATE } from "./module-contract-census";

/**
 * Quantas empresas de verdade já emitem nota em PRODUÇÃO pelo ERP (pedido do titular, 22/12/2026: risco da CBS/IBS em
 * janeiro). Só lê e escreve uma linha só com números no registro do servidor. Roda junto com a contagem de módulos e
 * sai do sistema com ela.
 */
export interface ProductionEmitters {
  completo: number;
  empresasReais: number;
  /** configuradas para produção, com provedor de verdade (podem ainda não ter emitido) */
  configuradas: number;
  /** com ao menos uma nota autorizada em produção */
  jaEmitiram: number;
  emitiram90d: number;
  porModelo: { nfe: number; nfce: number; nfse: number };
  porRegime: { simples: number; mei: number; normal: number };
}

export async function productionEmitters(store: Store, now = new Date(), budgetMs = 10_000): Promise<ProductionEmitters> {
  const started = Date.now();
  const base = new ReadOnlyStore(unscoped(store));
  const since = new Date(now.getTime() - 90 * 86400000).toISOString();
  const real = (await listAll(base, "companies")).filter((c) => !c.isDemo);
  const configs = await listAll(base, "fiscal_configs", { filters: [["eq", "environment", "producao"]] });
  const configured = new Set(configs.filter((c) => c.provider && c.provider !== "simulated").map((c) => c.companyId));
  const out: ProductionEmitters = {
    completo: 1, empresasReais: real.length, configuradas: real.filter((c) => configured.has(c.id)).length, jaEmitiram: 0, emitiram90d: 0,
    porModelo: { nfe: 0, nfce: 0, nfse: 0 }, porRegime: { simples: 0, mei: 0, normal: 0 },
  };
  for (const c of real) {
    if (Date.now() - started > budgetMs) {
      out.completo = 0;
      break;
    }
    let last = "";
    for (const model of ["nfe", "nfce", "nfse"] as const) {
      const r = await base.list("fiscal_documents", {
        filters: [["eq", "companyId", c.id], ["eq", "model", model], ["eq", "environment", "producao"], ["eq", "status", ["authorized", "cancelled"]], ["eq", "isSimulated", false]],
        orderBy: [{ field: "issuedAt", dir: "desc" }], limit: 1, total: false,
      });
      if (!r.items.length) continue;
      out.porModelo[model] += 1;
      if (String(r.items[0].issuedAt) > last) last = String(r.items[0].issuedAt);
    }
    if (!last) continue;
    out.jaEmitiram += 1;
    if (last >= since) out.emitiram90d += 1;
    out.porRegime[c.regime === "mei" ? "mei" : c.regime === "simples" ? "simples" : "normal"] += 1;
  }
  return out;
}

/** Só na madrugada autorizada; nunca atrapalha a rotina que a chama. */
export async function runProductionEmittersOnce(store: Store, now = new Date()): Promise<boolean> {
  if (now.toISOString().slice(0, 10) !== CENSUS_DATE || now.getUTCHours() >= 9) return false;
  try {
    console.info(`[notas_producao] ${JSON.stringify(await productionEmitters(store, now))}`);
    return true;
  } catch (e) {
    console.error(`[notas_producao] não concluída: ${(e as Error)?.name ?? "erro"}`);
    return false;
  }
}
