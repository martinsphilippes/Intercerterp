import { assert } from "@/lib/core/errors";
import { requirePerm, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { onlyDigits } from "@/lib/core/text";

/**
 * Conferência fiscal do item da nota de entrada (03.15): compara NCM, CEST e origem da mercadoria do XML com o cadastro
 * do produto e aponta as diferenças na conferência. Só informa; nada é alterado sozinho. Quem pode editar produto pode
 * copiar NCM/CEST da nota para o cadastro (ação auditada).
 */
export interface FiscalDivergence {
  field: "ncm" | "cest" | "origin";
  label: string;
  note: string | null;
  product: string | null;
  message: string;
}

const norm = (v: unknown) => onlyDigits(String(v ?? "")) || null;

export function fiscalDivergences(item: { ncm?: string | null; cest?: string | null; fiscal?: { orig?: string | number | null } | null }, product: { ncm?: string | null; cest?: string | null; origin?: string | null } | null): FiscalDivergence[] {
  if (!product) return [];
  const out: FiscalDivergence[] = [];
  const nNcm = norm(item.ncm);
  const pNcm = norm(product.ncm);
  if (nNcm && nNcm !== "00000000") {
    if (!pNcm) out.push({ field: "ncm", label: "NCM", note: nNcm, product: null, message: `Produto sem NCM; a nota traz ${nNcm}.` });
    else if (pNcm !== nNcm) out.push({ field: "ncm", label: "NCM", note: nNcm, product: pNcm, message: `NCM da nota ${nNcm} diferente do produto ${pNcm}.` });
  }
  const nCest = norm(item.cest);
  const pCest = norm(product.cest);
  if (nCest) {
    if (!pCest) out.push({ field: "cest", label: "CEST", note: nCest, product: null, message: `Produto sem CEST; a nota traz ${nCest}.` });
    else if (pCest !== nCest) out.push({ field: "cest", label: "CEST", note: nCest, product: pCest, message: `CEST da nota ${nCest} diferente do produto ${pCest}.` });
  }
  const nOrig = item.fiscal?.orig != null && item.fiscal.orig !== "" ? String(item.fiscal.orig) : null;
  const pOrig = product.origin != null && product.origin !== "" ? String(product.origin) : null;
  // origem: na revenda pode mudar (importado comprado no Brasil); só avisa quando o produto tem origem cadastrada
  if (nOrig && pOrig && nOrig !== pOrig) out.push({ field: "origin", label: "Origem", note: nOrig, product: pOrig, message: `Origem da nota ${nOrig} diferente do produto ${pOrig}: confira (na revenda de importado a origem pode mudar).` });
  return out;
}

/** Copia NCM e/ou CEST do item da nota para o produto (só os campos pedidos e que diferem). Auditado. */
export async function applyNoteFiscalToProduct(ctx: Ctx, receiptId: string, idx: number, fields: Array<"ncm" | "cest">) {
  requirePerm(ctx, "products", "edit");
  const r = await ctx.store.getOrThrow("receipts", receiptId);
  assert(r.companyId === ctx.companyId, "Recebimento de outra empresa.");
  const it = (r.items ?? []).find((x: any) => x.idx === idx);
  assert(it?.skuId, "Item sem produto associado.");
  const sku = await ctx.store.getOrThrow("skus", it.skuId);
  const product = await ctx.store.getOrThrow("products", sku.productId);
  assert(product.companyId === ctx.companyId, "Produto de outra empresa.");
  const divs = fiscalDivergences(it, product).filter((d) => (fields as string[]).includes(d.field) && d.note);
  assert(divs.length, "Nada a atualizar: NCM e CEST já conferem com a nota.");
  const patch: Record<string, string> = {};
  for (const d of divs) patch[d.field] = d.note!;
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, product[k] ?? null]));
  await ctx.store.update("products", product.id, patch);
  await audit(ctx, {
    module: "products", action: "product.fiscal_from_receipt", entityType: "product", entityId: product.id,
    summary: `${divs.map((d) => `${d.label} ${d.product ?? "vazio"} → ${d.note}`).join(", ")} (nota do recebimento nº ${r.number})`,
    before, after: patch,
  });
  return patch;
}
