/**
 * IPI na emissão (02.07). Regra assumida (§57 de docs/regras-assumidas.md — validar com a contabilidade):
 *  - só NF-e (modelo 55) de empresa do REGIME NORMAL com CST do IPI no grupo tributário — a NFC-e não leva IPI e o
 *    Simples Nacional recolhe o IPI no DAS, sem destaque na nota;
 *  - CST tributados (00, 49, 50, 99): base = valor do item (produtos − desconto + frete + seguro + outras despesas),
 *    IPI = base × alíquota do grupo; demais CST (01–05, 51–55): grupo IPINT, sem valores;
 *  - o IPI soma no total da nota (vNF) e entra na base do ICMS quando o destinatário é consumidor final ou não
 *    contribuinte (CF art. 155 §2º XI); PIS/COFINS não mudam;
 *  - cEnq (enquadramento legal) do grupo; vazio = 999.
 */
import { pct } from "@/lib/money";

export const IPI_TAXED_CST = new Set(["00", "49", "50", "99"]);
export const IPI_NT_CST = new Set(["01", "02", "03", "04", "05", "51", "52", "53", "54", "55"]);

export interface ItemIpi {
  cst: string;
  enq: string;
  base: number;
  rateBps: number;
  value: number;
  /** o IPI entrou na base do ICMS (consumidor final/não contribuinte) — usado no valor da redução de base do SPED */
  inIcmsBase?: boolean;
}

const OUT_CST = new Set(["50", "51", "52", "53", "54", "55", "99"]);
const IN_CST = new Set(["00", "01", "02", "03", "04", "05", "49"]);

/** CST do IPI válido para o tipo da nota (saída: 50–55 e 99; entrada: 00–05 e 49). */
export function isValidIpiCst(cst: string, direction: "saida" | "entrada" = "saida"): boolean {
  return (direction === "saida" ? OUT_CST : IN_CST).has(cst);
}

/** IPI do item, ou null quando a operação não leva IPI (NFC-e, Simples Nacional ou grupo sem CST do IPI). */
export function computeItemIpi(p: { model: string; simples: boolean; cst: string | null | undefined; rateBps: number | null | undefined; enq?: string | null; net: number }): ItemIpi | null {
  const cst = String(p.cst ?? "").trim();
  if (p.model !== "nfe" || p.simples || !cst) return null;
  const enq = String(p.enq ?? "").replace(/\D/g, "").slice(0, 3) || "999";
  if (!IPI_TAXED_CST.has(cst)) return { cst, enq, base: 0, rateBps: 0, value: 0 };
  const rateBps = Math.max(0, Number(p.rateBps ?? 0));
  const base = Math.max(0, p.net);
  return { cst, enq, base, rateBps, value: rateBps ? pct(base, rateBps) : 0 };
}

/** O IPI entra na base do ICMS? (consumidor final ou não contribuinte) */
export function ipiInIcmsBase(r: { finalConsumer?: boolean; nonContributor?: boolean } | null | undefined): boolean {
  return Boolean(r && (r.finalConsumer || r.nonContributor));
}
