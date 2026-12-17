import { listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { assert } from "@/lib/core/errors";
import { onlyDigits } from "@/lib/core/text";
import { QTY } from "@/lib/money";

/**
 * Embalagens comerciais, conversão de unidades e fracionamento (09.21, 15.13, 46.08; 09.07 é o mesmo recurso).
 *
 * Uma embalagem é a conversão já existente do produto "1 <embalagem> = N <unidade do produto>" (ex.: 1 CX = 12 UN) com
 * um código de barras próprio (opcional). Com o código cadastrado:
 *  - o PDV e a consulta de preços leem o código da caixa e lançam N unidades do produto (estoque, preço e nota sempre
 *    na unidade do produto — vende-se fracionado o que se compra fechado);
 *  - a entrada pela nota do fornecedor reconhece a caixa pelo código (cEAN) e converte a quantidade.
 * Sem código cadastrado, nada muda: a leitura e a entrada seguem como antes.
 */

const UN_ALIASES = new Set(["UN", "UND", "UNID", "UNIDADE", "UNI", "UNIT", "U"]);

/** Unidade normalizada para comparar a unidade da nota (uCom) com a do produto: maiúsculas, sem ponto e sinônimos de UN. */
export function normUnit(u: string | null | undefined): string {
  const x = String(u ?? "").trim().toUpperCase().replace(/[.\s]/g, "");
  return UN_ALIASES.has(x) ? "UN" : x;
}

export const sameUnit = (a: string | null | undefined, b: string | null | undefined) => normUnit(a) === normUnit(b);

/** Quantidade em milésimos com até 3 casas, no formato brasileiro. */
const fmtQty = (q: number) => (q / QTY).toLocaleString("pt-BR", { maximumFractionDigits: 3 });

/**
 * Confere o código de barras de uma embalagem antes de gravar (null = sem código). Regras: 8 a 14 dígitos; só para
 * "1 embalagem = N unidades do produto" com N maior que 1; produto sem variações (o código aponta para um único item);
 * código único na empresa (não pode ser código de outro produto, variação, GTIN ou outra embalagem).
 */
export async function checkPackagingBarcode(store: Store, companyId: string, product: Doc, conv: { id: string; fromUnit: string; toUnit: string; factor: number }, raw: string | null | undefined): Promise<string | null> {
  const code = onlyDigits(raw ?? "");
  if (!code) return null;
  assert(code.length >= 8 && code.length <= 14, "Código de barras da embalagem: de 8 a 14 dígitos (EAN-8, EAN-13 ou DUN-14).");
  assert(conv.toUnit === product.unitCode && conv.fromUnit !== product.unitCode, `O código de barras vale para a embalagem: "1 ${conv.fromUnit === product.unitCode ? "CX" : conv.fromUnit} = N ${product.unitCode}" (unidade do produto).`);
  assert(conv.factor > QTY, "A embalagem com código de barras precisa ter mais de 1 unidade do produto.");
  const skus = (await listAll(store, "skus", { filters: [["eq", "productId", product.id]] })).filter((k) => k.active !== false);
  assert(skus.length === 1, "Produto com variações: cadastre o código de barras em cada variação (o código da embalagem vale só para produto sem variação).");
  const clash = async (): Promise<string | null> => {
    const bySku = (await store.list("skus", { filters: [["eq", "companyId", companyId], ["eq", "barcode", code]], limit: 1 })).items[0];
    if (bySku) return `variação ${bySku.sku}`;
    const byExtra = (await store.list("skus", { filters: [["eq", "companyId", companyId], ["contains", "extraBarcodes", code]], limit: 1 }).catch(() => ({ items: [] as Doc[] }))).items[0];
    if (byExtra) return `código adicional da variação ${byExtra.sku}`;
    const byGtin = (await store.list("products", { filters: [["eq", "companyId", companyId], ["eq", "gtin", code]], limit: 1 })).items[0];
    if (byGtin) return `GTIN do produto ${byGtin.name}`;
    const other = (await store.list("unit_conversions", { filters: [["eq", "companyId", companyId], ["eq", "barcode", code]], limit: 2 })).items.find((c) => c.id !== conv.id);
    if (other) return `embalagem ${other.fromUnit} de outro cadastro`;
    return null;
  };
  const used = await clash();
  assert(!used, `O código ${code} já é usado (${used}).`);
  return code;
}

export interface PackHit {
  barcode: string;
  /** unidade da embalagem (ex.: CX) */
  unit: string;
  /** unidades do produto por embalagem (milésimos) */
  factor: number;
  /** unidade do produto (estoque e venda) */
  productUnit: string;
}

/** Embalagem pelo código de barras: o SKU único do produto e o fator (null = não é código de embalagem). */
export async function packagingByBarcode(store: Store, companyId: string, code: string): Promise<{ sku: Doc; pack: PackHit } | null> {
  const c = onlyDigits(code);
  if (c.length < 8) return null;
  const conv = (await store.list("unit_conversions", { filters: [["eq", "companyId", companyId], ["eq", "barcode", c]], limit: 2 })).items[0];
  if (!conv) return null;
  const product = await store.get("products", conv.productId);
  if (!product || product.companyId !== companyId) return null;
  const sku = (await listAll(store, "skus", { filters: [["eq", "productId", product.id]] })).find((k) => k.active !== false);
  if (!sku) return null;
  return { sku, pack: { barcode: c, unit: conv.fromUnit, factor: conv.factor, productUnit: conv.toUnit } };
}

/** Quantidade da leitura de uma embalagem: "3 caixas" (milésimos) × unidades por caixa. */
export const packQty = (entryQty: number, factor: number) => Math.round((entryQty * factor) / QTY);

export interface XmlUnitResult {
  factor: number;
  /** aviso para a conferência (null = unidades iguais ou fator do fornecedor já cadastrado) */
  notice: string | null;
  converted: boolean;
}

/**
 * Unidade da nota (uCom) × unidade do produto na entrada (15.13): com unidades diferentes, converte pela conversão do
 * produto (direta ou inversa) quando a empresa ligou "usar na entrada de nota" nela (ou é embalagem com código), e
 * avisa; sem isso, só avisa com o fator sugerido — a quantidade continua como hoje. O fator do vínculo do fornecedor, quando diferente de
 * 1:1, é decisão já tomada no cadastro e continua valendo como antes.
 */
export async function xmlUnitFor(store: Store, skuId: string, uCom: string | null | undefined, currentFactor: number): Promise<XmlUnitResult> {
  const keep = { factor: currentFactor, notice: null, converted: false };
  if (!uCom || currentFactor !== QTY) return keep;
  const sku = await store.get("skus", skuId);
  const product = sku ? await store.get("products", sku.productId) : null;
  if (!sku || !product) return keep;
  const unit = String(sku.unitCode ?? product.unitCode ?? "UN");
  if (sameUnit(uCom, unit)) return keep;
  const convs = await listAll(store, "unit_conversions", { filters: [["eq", "productId", product.id]] });
  const direct = convs.find((c) => sameUnit(c.fromUnit, uCom) && sameUnit(c.toUnit, unit));
  const inverse = direct ? null : convs.find((c) => sameUnit(c.fromUnit, unit) && sameUnit(c.toUnit, uCom));
  const conv = direct ?? inverse;
  const factor = direct ? direct.factor : inverse && inverse.factor > 0 ? Math.round((QTY * QTY) / inverse.factor) : null;
  if (!conv || !factor || factor <= 0) {
    return { factor: currentFactor, notice: `Unidade da nota (${uCom}) diferente da do produto (${unit}) e sem conversão cadastrada: confira a quantidade ou cadastre a conversão no produto.`, converted: false };
  }
  // só converte sozinho quando a empresa ligou "usar na entrada" ou cadastrou o código da embalagem (novidade opcional)
  if (conv.onReceipt === true || conv.barcode) return { factor, notice: `Unidade da nota ${uCom} convertida para ${unit}: 1 ${uCom} = ${fmtQty(factor)} ${unit}.`, converted: true };
  return { factor: currentFactor, notice: `Unidade da nota (${uCom}) diferente da do produto (${unit}). O produto tem a conversão 1 ${uCom} = ${fmtQty(factor)} ${unit}: ajuste o fator do item ou marque "usar na entrada de nota" na conversão.`, converted: false };
}
