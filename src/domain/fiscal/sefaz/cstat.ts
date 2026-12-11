import type { ProviderDocStatus } from "../providers";

/**
 * cStat da SEFAZ → estado do contrato FiscalProvider.
 *
 * Regra do titular: 100/150 autorizado; 110/301/302/303 denegado; 135/155 evento registrado; 102 inutilização;
 * demais rejeitado com a mensagem da SEFAZ. Três exceções deliberadas, porque "rejeitado" pede correção do documento
 * e nestes casos o documento está certo:
 *  - 103/104/105: lote recebido ou em processamento → "processing" (consulta depois);
 *  - 108/109 (serviço paralisado) e 999 (erro interno da SEFAZ) → "error" (nova tentativa automática);
 *  - 204/539 (duplicidade) → tratados antes, consultando pela chave (nunca emitir duas vezes).
 */
export const CSTAT_AUTHORIZED = new Set(["100", "150"]);
export const CSTAT_DENIED = new Set(["110", "301", "302", "303"]);
export const CSTAT_EVENT_OK = new Set(["135", "155"]);
export const CSTAT_CANCELLED = new Set(["101", "151"]);
export const CSTAT_PROCESSING = new Set(["103", "104", "105"]);
export const CSTAT_UNAVAILABLE = new Set(["108", "109", "999"]);
export const CSTAT_DUPLICATE = new Set(["204", "539"]);
/** Consulta: chave não consta na base da SEFAZ. */
export const CSTAT_NOT_FOUND = new Set(["217", "562"]);

export function mapCStat(cStat: string, context: "document" | "event" | "disable" = "document"): ProviderDocStatus {
  if (CSTAT_PROCESSING.has(cStat)) return "processing";
  if (CSTAT_UNAVAILABLE.has(cStat)) return "error";
  if (context === "event") return CSTAT_EVENT_OK.has(cStat) ? "authorized" : "rejected";
  if (context === "disable") return cStat === "102" ? "unused" : "rejected";
  if (CSTAT_AUTHORIZED.has(cStat)) return "authorized";
  if (CSTAT_DENIED.has(cStat)) return "denied";
  if (CSTAT_CANCELLED.has(cStat)) return "cancelled";
  if (cStat === "102") return "unused";
  return "rejected";
}
