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

// ───────────────────────────── valor máximo da NFC-e por estado

/** Venda acima deste valor não pode sair com NFC-e: o estado manda emitir NF-e (modelo 55). Só estados com a regra conferida na norma. */
export const NFCE_MAX_BY_UF: Record<string, { max: number; state: string; law: string }> = {
  CE: { max: 1_000_000, state: "Ceará", law: "Decreto CE 35.061/2022, art. 81 e art. 73, III" },
};
const nfceMax = (uf: string | null | undefined) => NFCE_MAX_BY_UF[String(uf ?? "").toUpperCase()] ?? null;

/** Regra nacional (Ajuste SINIEF 19/2016): a partir deste valor a NFC-e precisa do CPF ou CNPJ, em qualquer estado. */
export const NFCE_BUYER_FROM = 1_000_000;

/** "nfe": acima do limite do estado, só NF-e; "buyer": a partir de R$ 10.000,00, NFC-e com CPF/CNPJ; null: nada a exigir. */
export function nfceValueRule(uf: string | null | undefined, total: number): "nfe" | "buyer" | null {
  const r = nfceMax(uf);
  if (r && total > r.max) return "nfe";
  return total >= NFCE_BUYER_FROM ? "buyer" : null;
}

export const NFCE_LIMIT_TEXT = "Venda acima de R$ 10.000,00 no Ceará não pode sair com NFC-e: a lei do estado exige NF-e.";
export const NFCE_BUYER_TEXT = "Venda de R$ 10.000,00 ou mais: a NFC-e precisa do CPF ou CNPJ do cliente.";

/** O que falta no cliente para a NF-e sair (as mesmas exigências da validação da nota). */
export function nfeBuyerMissing(c: Record<string, any> | null | undefined): string[] {
  if (!c) return ["cliente cadastrado, com CPF ou CNPJ e endereço"];
  const out: string[] = [];
  const doc = String(c.doc ?? "").replace(/\D/g, "");
  if (doc.length !== 11 && doc.length !== 14) out.push("CPF ou CNPJ");
  const a = (c.addresses ?? [])[0] ?? {};
  if (!a.street) out.push("rua");
  if (!a.cityCode) out.push("cidade");
  if (!a.uf) out.push("estado");
  return out;
}

// ───────────────────────────── venda com o prazo de cancelamento da nota encerrado

/** Empresa sem a unidade de devoluções (08.04): quem chamar. */
export const NO_RETURNS_UNIT_TEXT =
  "O caminho é a devolução, mas a unidade “Devolução de produto” (08.04) não está ligada nesta empresa. Chame o administrador da empresa: ele pede a ativação ao suporte. Até lá, a venda e a nota continuam valendo.";
export const LATE_CANCEL_CODE = "cancel_deadline";
export const lateCancelText = (note: string) =>
  `O prazo para cancelar a ${note} acabou: a venda não pode mais ser cancelada. Registre a devolução em Vendas › abra a venda › “Troca ou devolução”; o sistema prepara a nota de entrada.`;
