/**
 * PDV sem internet (07.18) — cálculos puros que rodam no navegador do caixa, sobre o pacote baixado do servidor.
 * Sem dependências de servidor. A leitura de código segue a mesma ordem do PDV (`findSkusByCode`) e os totais usam a
 * mesma função do atendimento on-line (`cartTotals`); na sincronização o servidor recalcula tudo pela regra do PDV e
 * qualquer diferença vira pendência para o gerente — o off-line nunca grava um preço que o servidor não confirmou.
 */
import { cartTotals, type CartItem } from "./cart-calc";
import { parseScaleBarcode, qtyForLabelValue } from "./scale-barcode";
import { lineTotal, QTY } from "@/lib/money";
import { promoClock, type PromoRule } from "./promotions-calc";

export interface OfflineItem {
  skuId: string;
  productId: string;
  categoryId: string | null;
  name: string;
  sku: string;
  unitCode: string;
  barcode: string | null;
  extraBarcodes: string[];
  gtin: string | null;
  /** códigos de barras de embalagem (09.21/46.08): a caixa lança `factor` unidades do item. Ausente em pacotes antigos. */
  packs?: Array<{ barcode: string; unit: string; factor: number }>;
  listPrice: number;
  wholesalePrice: number | null;
  wholesaleMinQty: number | null;
  service: boolean;
}

export interface OfflineMethod {
  id: string;
  name: string;
  kind: string;
  allowsChange: boolean;
  maxInstallments: number;
  /** Pix sem internet: o caixa registra como "Pix a conferir" (o cliente paga na chave ou no QR Code fixo da loja). */
  toVerify?: boolean;
}

export interface OfflinePackage {
  id: string;
  version: 1;
  companyId: string;
  companyName: string;
  branchId: string;
  branchName: string;
  terminalId: string;
  terminalName: string;
  sessionId: string;
  operator: { id: string; name: string };
  issuedAt: string;
  expiresAt: string;
  priceTableId: string | null;
  items: OfflineItem[];
  promotions: { rules: PromoRule[]; tz: string; branchId: string };
  scale: { enabled: boolean; layout: string; content: "weight" | "value"; plu: Record<string, string> };
  methods: OfflineMethod[];
  /** Pix sem internet ligado na filial: valor máximo por venda (centavos). Ausente = o caixa não registra Pix sem internet. */
  pix?: { maxPerSale: number } | null;
}

export interface OfflineLine {
  skuId: string;
  qty: number;
  scale?: { barcode: string; content: "weight" | "value"; labelValue?: number | null } | null;
}

export interface OfflinePayment {
  methodId: string;
  amount: number;
  received?: number | null;
  installments?: number | null;
  nsu?: string | null;
  authCode?: string | null;
  cardBrand?: string | null;
  /** Pix a conferir: código do comprovante, quando o caixa anotou (opcional). */
  reference?: string | null;
}

/** Venda guardada no aparelho até sincronizar. */
export interface OfflineSale {
  idemKey: string;
  packageId: string;
  terminalId: string;
  occurredAt: string;
  items: OfflineLine[];
  payments: OfflinePayment[];
  cpfOnInvoice?: string | null;
  /** total que o caixa cobrou (calculado no aparelho) */
  expectedTotal: number;
}

export type OfflineFind =
  | { ok: true; item: OfflineItem; qty: number; scale: OfflineLine["scale"] }
  | { ok: false; error: string };

/** Preço de tabela na quantidade (atacado quando atinge o mínimo) — mesma regra de `resolvePrices`/`tablePrice`. */
export function offlineTablePrice(item: Pick<OfflineItem, "listPrice" | "wholesalePrice" | "wholesaleMinQty">, qty: number) {
  return item.wholesalePrice && item.wholesaleMinQty && qty >= item.wholesaleMinQty ? item.wholesalePrice : item.listPrice;
}

/** Procura o código no pacote na mesma ordem do PDV: código de barras, código do item, códigos extras, GTIN, balança. */
export function findInPackage(pkg: OfflinePackage, raw: string): OfflineFind {
  const code = String(raw ?? "").trim();
  if (!code) return { ok: false, error: "Leia ou digite um código." };
  const up = code.toUpperCase();
  const steps: Array<(i: OfflineItem) => boolean> = [
    (i) => i.barcode === code,
    (i) => i.sku.toUpperCase() === up,
    (i) => i.extraBarcodes.includes(code),
    (i) => i.gtin === code,
  ];
  for (const step of steps) {
    const hit = pkg.items.filter(step);
    if (hit.length === 1) return { ok: true, item: hit[0], qty: QTY, scale: null };
    if (hit.length > 1) return { ok: false, error: `Código ${code} ligado a mais de um item: escolha pelo nome.` };
  }
  // embalagem: o código da caixa lança as unidades do item (mesma ordem do PDV online: depois do GTIN, antes da balança)
  for (const i of pkg.items) {
    const pk = (i.packs ?? []).find((x) => x.barcode === code);
    if (pk) return { ok: true, item: i, qty: pk.factor, scale: null };
  }
  if (/^2\d{12}$/.test(code) && pkg.scale.enabled) {
    const parsed = parseScaleBarcode(code, { layout: pkg.scale.layout, content: pkg.scale.content });
    if (!parsed.ok) return { ok: false, error: parsed.message };
    const skuId = pkg.scale.plu[String(parsed.plu)];
    const item = skuId ? pkg.items.find((i) => i.skuId === skuId) : undefined;
    if (!item) return { ok: false, error: `Etiqueta ${code}: PLU ${parsed.plu} fora do pacote deste caixa.` };
    if (parsed.content === "weight") {
      if (item.unitCode.toUpperCase() !== "KG") return { ok: false, error: `${item.name} não é vendido em KG.` };
      return { ok: true, item, qty: parsed.weight!, scale: { barcode: code, content: "weight", labelValue: null } };
    }
    // valor ÷ preço; se atingir o atacado, recalcula pelo preço de atacado (mesma regra de `resolveScaleBarcode`)
    let qty = qtyForLabelValue(parsed.value!, item.listPrice);
    const at = offlineTablePrice(item, qty);
    if (at !== item.listPrice && at > 0) {
      const q2 = qtyForLabelValue(parsed.value!, at);
      if (offlineTablePrice(item, q2) === at) qty = q2;
    }
    return { ok: true, item, qty, scale: { barcode: code, content: "value", labelValue: parsed.value } };
  }
  return { ok: false, error: `Produto ${code} não está no pacote deste caixa.` };
}

/** Busca por nome ou código (no máximo 30). */
export function searchPackage(pkg: OfflinePackage, q: string, limit = 30): OfflineItem[] {
  const terms = q.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  return pkg.items.filter((i) => { const t = norm(`${i.name} ${i.sku} ${i.barcode ?? ""}`); return terms.every((x) => t.includes(x)); }).slice(0, limit);
}

/** Linhas do pacote no formato do atendimento (para `cartTotals`). */
export function toCartItems(pkg: OfflinePackage, lines: OfflineLine[]): CartItem[] {
  const by = new Map(pkg.items.map((i) => [i.skuId, i]));
  return lines.map((l) => {
    const i = by.get(l.skuId);
    return {
      skuId: l.skuId, qty: l.qty, name: i?.name, sku: i?.sku, unitCode: i?.unitCode, listPrice: i?.listPrice ?? 0, wholesalePrice: i?.wholesalePrice ?? null,
      wholesaleMinQty: i?.wholesaleMinQty ?? null, productId: i?.productId ?? null, categoryId: i?.categoryId ?? null, service: i?.service, scale: l.scale ?? null,
    };
  });
}

/** Totais da venda sem internet: a mesma função do atendimento on-line, no relógio informado. */
export function offlineTotals(pkg: OfflinePackage, lines: OfflineLine[], at: Date = new Date()) {
  const items = toCartItems(pkg, lines);
  const r = cartTotals({ items }, { rules: pkg.promotions.rules, tz: pkg.promotions.tz, branchId: pkg.promotions.branchId, clock: promoClock(at, pkg.promotions.tz) });
  return { ...r, items };
}

/** Total de uma linha pelo preço de tabela (exibição). */
export function offlineLineTotal(pkg: OfflinePackage, line: OfflineLine) {
  const i = pkg.items.find((x) => x.skuId === line.skuId);
  return i ? lineTotal(offlineTablePrice(i, line.qty), line.qty) : 0;
}

/** Situação do pacote: válido, vencido (passou das 24 h) ou de outro caixa. */
export function packageState(pkg: OfflinePackage | null, now = new Date()): "missing" | "valid" | "expired" {
  if (!pkg) return "missing";
  return Date.parse(pkg.expiresAt) > now.getTime() ? "valid" : "expired";
}

/** Chave de idempotência gerada no aparelho (aleatória, 32 caracteres). */
export function newOfflineIdemKey(): string {
  const bytes = new Uint8Array(24);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[b & 63]).join("");
}
