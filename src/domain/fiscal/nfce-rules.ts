import type { Doc } from "@/lib/db/types";

/**
 * Regras de apoio da NFC-e sem acesso ao banco (usadas pelo serviço e pelas telas, inclusive no navegador):
 * contingência com QR Code x fila manual, mercadoria que já saiu e estados sem inutilização de numeração.
 */

/** Contingência com QR Code (tpEmis 9, off-line): só o caminho SEFAZ direto a emite daqui. */
export function offlineQrOn(cfg: Doc | null | undefined): boolean {
  return Boolean(cfg?.contingency && cfg.contingencyQr && cfg.provider === "sefaz");
}

/** NFC-e sem nota válida para o cliente: só guardada na fila manual ou com falha antes de existir uma nota (sem chave). */
export function heldWithoutNote(doc: Doc | null | undefined): boolean {
  if (!doc || doc.model !== "nfce" || doc.originType === "disable") return false;
  if (doc.contingency && doc.status === "queued" && !((doc.attempts ?? 0) > 0)) return true;
  return doc.provider === "sefaz" && doc.status === "error" && !doc.accessKey;
}

/** A chave é de contingência off-line (tpEmis 9): o impresso com QR Code já foi gerado e pode estar com o cliente. */
export const offlineKey = (doc: Doc | null | undefined) => Boolean(doc && doc.model === "nfce" && String(doc.accessKey ?? "")[34] === "9");

/** NFC-e em contingência off-line: assinada, com QR Code, válida para o cliente e ainda não autorizada pela SEFAZ. */
export function offlineIssued(doc: Doc | null | undefined): boolean {
  return Boolean(doc && doc.model === "nfce" && doc.provider === "sefaz" && doc.contingency && doc.status === "processing" && doc.qrCodeUrl);
}

export const HELD_NOTE_TEXT = "O CLIENTE ESTÁ SEM NOTA VÁLIDA: esta NFC-e ainda não foi emitida nem autorizada.";

export const GOODS_LEFT_DISCARD_TEXT = "A mercadoria já saiu com esta nota: ela não pode ser descartada. Corrija os dados e use “Retransmitir”.";

export const GOODS_LEFT_TEXT =
  "A mercadoria já saiu: a NFC-e não pode ser cancelada, nem dentro do prazo. Registre a devolução em Vendas › abra a venda › “Troca ou devolução”; o sistema prepara a nota de entrada.";

/** Estados em que o pedido de inutilização deixou de existir (Ajustes SINIEF 38/2026, NFC-e, e 40/2026, NF-e). */
export const NO_DISABLE_UFS = ["AC", "BA", "SP"];
export const disableEnded = (uf: string | null | undefined) => NO_DISABLE_UFS.includes(String(uf ?? "").toUpperCase());
