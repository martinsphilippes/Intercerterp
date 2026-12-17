import { formatMoney, formatQty } from "@/lib/money";
import { formatDoc } from "@/lib/core/text";

/**
 * Recibo em texto para impressora térmica (23.01): o conteúdo do `POST /print` do conector local (format "text";
 * o conector converte em ESC/POS). Puro: mesma informação do recibo do navegador, em colunas fixas
 * (80 mm = 48 colunas, 58 mm = 32). Sem acentos removidos: o conector escolhe a página de código da impressora.
 */

export const receiptColumns = (paperWidth: number) => (paperWidth === 58 ? 32 : 48);

export function center(text: string, cols: number) {
  const t = text.slice(0, cols);
  const pad = Math.floor((cols - t.length) / 2);
  return " ".repeat(Math.max(0, pad)) + t;
}

/** Linha com texto à esquerda e valor à direita; quebra o texto quando não cabe. */
export function leftRight(left: string, right: string, cols: number): string[] {
  const room = cols - right.length - 1;
  if (left.length <= room) return [left + " ".repeat(cols - left.length - right.length) + right];
  const out = wrap(left, cols);
  const last = out[out.length - 1];
  if (last.length <= room) out[out.length - 1] = last + " ".repeat(cols - last.length - right.length) + right;
  else out.push(" ".repeat(cols - right.length) + right);
  return out;
}

export function wrap(text: string, cols: number): string[] {
  const words = String(text).split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let cur = "";
  for (const w0 of words) {
    let w = w0;
    while (w.length > cols) {
      if (cur) {
        out.push(cur);
        cur = "";
      }
      out.push(w.slice(0, cols));
      w = w.slice(cols);
    }
    if (!w) continue;
    if (!cur) cur = w;
    else if (cur.length + 1 + w.length <= cols) cur += ` ${w}`;
    else {
      out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  return out.length ? out : [""];
}

export interface ReceiptData {
  companyName: string;
  legalName?: string | null;
  cnpj?: string | null;
  address?: string | null;
  saleNumber: number | string;
  when: string;
  branchName?: string | null;
  terminalName?: string | null;
  operatorName?: string | null;
  customer?: string | null;
  cancelled?: boolean;
  items: Array<{ seq: number; description: string; qty: number; unitCode?: string | null; unitPrice: number; discount: number; total: number }>;
  subtotal: number;
  discountTotal: number;
  surchargeTotal: number;
  total: number;
  payments: Array<{ label: string; amount: number }>;
  change: number;
  fiscalLine?: string | null;
}

export function receiptText(r: ReceiptData, paperWidth = 80): string {
  const cols = receiptColumns(paperWidth);
  const sep = "-".repeat(cols);
  const L: string[] = [];
  L.push(center(r.companyName, cols));
  if (r.legalName && r.legalName !== r.companyName) L.push(...wrap(r.legalName, cols).map((l) => center(l, cols)));
  if (r.cnpj) L.push(center(`CNPJ ${formatDoc(r.cnpj)}`, cols));
  if (r.address) L.push(...wrap(r.address, cols).map((l) => center(l, cols)));
  L.push(sep, ...wrap("COMPROVANTE DE VENDA - NAO E DOCUMENTO FISCAL", cols).map((l) => center(l, cols)), sep);
  L.push(`Venda n ${r.saleNumber} - ${r.when}`);
  const where = [r.branchName, r.terminalName, r.operatorName ? `Op.: ${r.operatorName}` : null].filter(Boolean).join(" - ");
  if (where) L.push(...wrap(where, cols));
  L.push(...wrap(`Cliente: ${r.customer || "Consumidor final"}`, cols));
  if (r.cancelled) L.push(sep, center("*** VENDA CANCELADA ***", cols));
  L.push(sep);
  for (const i of r.items) {
    L.push(...wrap(`${String(i.seq).padStart(3, "0")} ${i.description}`, cols));
    L.push(...leftRight(`   ${formatQty(i.qty)} ${i.unitCode ?? ""} x ${formatMoney(i.unitPrice)}${i.discount > 0 ? ` (-${formatMoney(i.discount)})` : ""}`.replace(/\s+x/, " x"), formatMoney(i.total), cols));
  }
  L.push(sep);
  L.push(...leftRight("Subtotal", formatMoney(r.subtotal), cols));
  if (r.discountTotal > 0) L.push(...leftRight("Descontos", `-${formatMoney(r.discountTotal)}`, cols));
  if (r.surchargeTotal > 0) L.push(...leftRight("Acrescimos", `+${formatMoney(r.surchargeTotal)}`, cols));
  L.push(...leftRight("TOTAL", formatMoney(r.total), cols));
  L.push(sep);
  for (const p of r.payments) L.push(...leftRight(p.label, formatMoney(p.amount), cols));
  if (r.change > 0) L.push(...leftRight("Troco", formatMoney(r.change), cols));
  L.push(sep);
  if (r.fiscalLine) L.push(...wrap(r.fiscalLine, cols));
  L.push(center("Obrigado pela preferencia!", cols));
  return L.map((l) => l.replace(/\u00a0/g, " ")).join("\n") + "\n";
}
