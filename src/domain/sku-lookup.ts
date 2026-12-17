import type { Doc, Store } from "@/lib/db/types";
import { resolveScaleBarcode, type ScaleResolution } from "./scale";
import { packagingByBarcode, type PackHit } from "./packaging";

/**
 * Leitura de um código no PDV (leitor ou digitação): código de barras principal, SKU exato, código de barras adicional,
 * GTIN do produto (sem variação) e, por último, etiqueta de balança (EAN-13 iniciado por 2: PLU + peso/valor).
 * Extraída da busca do PDV (`/api/pdv/products`) sem mudança de comportamento, para a consulta de preços (46.11) ler o
 * código exatamente como o caixa lê. Devolve os SKUs encontrados (ainda sem filtrar inativos) e a leitura da balança.
 */
export async function findSkusByCode(
  store: Store,
  input: { companyId: string; branchId: string; priceTableId: string | null; code: string },
): Promise<{ hit: Doc[]; scale: ScaleResolution | null; pack?: PackHit | null }> {
  const { companyId: cid, branchId, priceTableId, code } = input;
  const byBarcode = await store.list("skus", { filters: [["eq", "companyId", cid], ["eq", "barcode", code]], limit: 2 });
  let hit = byBarcode.items;
  if (!hit.length) hit = (await store.list("skus", { filters: [["eq", "companyId", cid], ["eq", "sku", code.toUpperCase()]], limit: 2 })).items;
  if (!hit.length) hit = (await store.list("skus", { filters: [["eq", "companyId", cid], ["contains", "extraBarcodes", code]], limit: 2 }).catch(() => ({ items: [] as Doc[] }))).items;
  if (!hit.length) {
    // GTIN do produto (produtos sem variação)
    const prods = (await store.list("products", { filters: [["eq", "companyId", cid], ["eq", "gtin", code]], limit: 2 })).items;
    if (prods.length) hit = (await store.list("skus", { filters: [["eq", "productId", prods.map((p) => p.id)]], limit: 2 })).items;
  }
  if (!hit.length) {
    // código de barras da embalagem (09.21/46.08): a caixa lança N unidades do produto; sem embalagem cadastrada, nada muda
    const pk = await packagingByBarcode(store, cid, code);
    if (pk) return { hit: [pk.sku], scale: null, pack: pk.pack };
  }
  let scale: ScaleResolution | null = null;
  if (!hit.length) {
    // etiqueta de balança: PLU + peso/valor (recurso desligado ou código comum → null, segue como antes)
    scale = await resolveScaleBarcode(store, { companyId: cid, branchId, priceTableId, code });
    if (scale && !scale.ok) return { hit: [], scale };
    if (scale?.ok) hit = (await store.list("skus", { filters: [["eq", "id", scale.skuId]], limit: 1 })).items;
  }
  return { hit, scale };
}
