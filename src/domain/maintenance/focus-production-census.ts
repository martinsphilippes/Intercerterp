import { listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { unscoped } from "@/lib/db/scoped-store";

/**
 * Conferência SÓ DE LEITURA pedida pelo titular (etapa 10, 20/12/2026), antes de programar a trava de produção da
 * Focus NFe: existe empresa ou filial com a Focus em ambiente "produção"?
 *  - Não grava nada: nenhum marcador, nenhuma configuração, nenhum documento.
 *  - Escreve no registro do servidor UMA linha só com números (nenhum nome, CNPJ, token ou dado de cliente).
 *  - Roda uma vez por servidor, logo depois da publicação (src/lib/server/post-deploy.ts).
 * Configuração efetiva da filial = a da própria filial ou, se ela não tiver, a da empresa (getFiscalConfig).
 */

export interface FocusProductionCensus {
  configsFocusProducao: { empresa: number; filial: number };
  empresasReaisComFocusProducao: number;
  filiaisReaisAtivasComFocusProducao: number;
  filiaisReaisAtivasComFocusProducaoPorModelo: { nfe: number; nfce: number };
  notasFocusProducaoAutorizadas: { total: number; ultimos30dias: number; empresas: number };
  sefazDiretoProducao: { filiaisReaisAtivas: number };
  empresasDemonstracaoComFocusProducao: number;
}

export async function focusProductionCensus(store: Store, now = new Date()): Promise<FocusProductionCensus> {
  const base = unscoped(store);
  const companies = await listAll(base, "companies");
  const demo = new Set(companies.filter((c) => c.isDemo).map((c) => c.id));
  const configs = await listAll(base, "fiscal_configs");
  const key = (companyId: string, branchId: string | null) => `${companyId}|${branchId ?? ""}`;
  const byScope = new Map<string, Doc>(configs.map((c) => [key(c.companyId, c.branchId ?? null), c]));
  const isFocusProd = (c: Doc | undefined | null) => Boolean(c && c.provider === "focusnfe" && c.environment === "producao");
  const focusProd = configs.filter(isFocusProd);
  const branches = (await listAll(base, "branches")).filter((b) => b.status !== "inactive" && !demo.has(b.companyId));
  let focusBranches = 0;
  let nfe = 0;
  let nfce = 0;
  let sefazBranches = 0;
  const realCompanies = new Set<string>();
  for (const b of branches) {
    const eff = byScope.get(key(b.companyId, b.id)) ?? byScope.get(key(b.companyId, null));
    if (eff?.provider === "sefaz" && eff.environment === "producao") sefazBranches += 1;
    if (!isFocusProd(eff)) continue;
    focusBranches += 1;
    realCompanies.add(b.companyId);
    if (eff!.nfeEnabled !== false) nfe += 1;
    if (eff!.nfceEnabled === true) nfce += 1;
  }
  for (const c of focusProd) if (!demo.has(c.companyId)) realCompanies.add(c.companyId);
  const since = new Date(now.getTime() - 30 * 86400000).toISOString();
  const docs = (await listAll(base, "fiscal_documents", { filters: [["eq", "provider", "focusnfe"], ["eq", "environment", "producao"]] })).filter(
    (d) => !demo.has(d.companyId) && d.isSimulated !== true && ["authorized", "cancelled"].includes(String(d.status)),
  );
  return {
    configsFocusProducao: { empresa: focusProd.filter((c) => !c.branchId).length, filial: focusProd.filter((c) => c.branchId).length },
    empresasReaisComFocusProducao: realCompanies.size,
    filiaisReaisAtivasComFocusProducao: focusBranches,
    filiaisReaisAtivasComFocusProducaoPorModelo: { nfe, nfce },
    notasFocusProducaoAutorizadas: {
      total: docs.length,
      ultimos30dias: docs.filter((d) => String(d.authorizedAt ?? d.createdAt ?? "") >= since).length,
      empresas: new Set(docs.map((d) => d.companyId)).size,
    },
    sefazDiretoProducao: { filiaisReaisAtivas: sefazBranches },
    empresasDemonstracaoComFocusProducao: new Set(focusProd.filter((c) => demo.has(c.companyId)).map((c) => c.companyId)).size,
  };
}

export async function logFocusProductionCensus(store: Store): Promise<FocusProductionCensus> {
  const r = await focusProductionCensus(store);
  console.info(`[focus_producao] ${JSON.stringify(r)}`);
  return r;
}
