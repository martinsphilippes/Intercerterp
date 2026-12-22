import type { Store } from "@/lib/db/types";
import { onlyDigits } from "@/lib/core/text";
import { getFiscalConfig } from "./service";
import { emissionRefusal, emitterUf } from "./production-release";
import { nfceValueRule } from "./nfce-rules";

/**
 * Regra de valor da NFC-e para uma venda da filial (regras-assumidas §89). null = nada a exigir: estado sem regra, valor
 * abaixo do limite ou filial que não emite NFC-e.
 */
export async function saleNoteRule(store: Store, companyId: string, branchId: string, total: number): Promise<"nfe" | "buyer" | null> {
  const branch = await store.get("branches", branchId);
  const uf = emitterUf(await store.get("companies", companyId), branch);
  const rule = nfceValueRule(uf, total);
  if (!rule) return null;
  const cfg = await getFiscalConfig(store, companyId, branchId);
  return cfg && cfg.nfceEnabled !== false ? rule : null;
}

/** A filial consegue emitir a NF-e no lugar da NFC-e? `blocked`: não oferecer; `warning`: a venda segue, mas a nota fica pendente. */
export async function nfeInsteadReadiness(store: Store, companyId: string, branchId: string): Promise<{ blocked: string | null; warning: string | null }> {
  const [cfg, branch, company] = await Promise.all([getFiscalConfig(store, companyId, branchId), store.get("branches", branchId), store.get("companies", companyId)]);
  if (cfg?.nfeEnabled === false) return { blocked: "A NF-e está desligada nesta filial. Peça ao gerente para ligar em Fiscal › Configurações fiscais › aba “NF-e, NFC-e e NFS-e”.", warning: null };
  if (cfg?.environment === "producao" && (cfg.provider === "sefaz" || cfg.provider === "focusnfe")) {
    const base = { companyId, branchId, uf: emitterUf(company, branch), cnpj: onlyDigits(branch?.cnpj ?? company?.cnpj), environment: "producao" as const };
    if (await emissionRefusal(store, { ...base, model: "nfe" })) {
      const text = "A NF-e desta filial ainda não foi liberada para produção.";
      // NFC-e também não liberada: a filial já vende sem nota autorizada; não cria um bloqueio novo
      return (await emissionRefusal(store, { ...base, model: "nfce" })) ? { blocked: null, warning: `${text} A nota ficará pendente.` } : { blocked: `${text} Chame o gerente.`, warning: null };
    }
  }
  return { blocked: null, warning: null };
}
