import type { Ctx } from "@/lib/core/ctx";
import { QTY } from "@/lib/money";
import type { DemoRefs } from "./base";

/**
 * Garante saldo disponível na Matriz para um cenário da demonstração: completa só a diferença, com entrada manual
 * identificada como demonstração e idempotente pela chave (`<prefixo>:<sku>`).
 *
 * O histórico de vendas consome o estoque inicial (o caderno é o 2º mais vendido da curva ABC) e o que sobra depende de
 * quantos dias foram carregados: com 45 dias sobram 5 cadernos dos 60. Um cenário não pode contar com essa sobra.
 * `needs` em unidades inteiras, por chave de SKU da demonstração.
 */
export async function ensureDemoStock(refs: DemoRefs, ctx: Ctx, needs: Record<string, number>, opts: { idemPrefix: string; reason: string }) {
  const { availableMap, postMovements } = await import("../stock");
  const keys = Object.keys(needs).filter((k) => refs.skus[k]);
  const avail = await availableMap(refs.seeder.store, refs.branches.matriz.id, keys.map((k) => refs.skus[k].id));
  const added: Record<string, number> = {};
  for (const k of keys) {
    const want = needs[k] * QTY;
    const a = avail.get(refs.skus[k].id)?.available ?? 0;
    if (a >= want) continue;
    await postMovements(ctx, [
      { warehouseId: refs.warehouses["matriz-main"].id, skuId: refs.skus[k].id, qty: want - a, type: "manual_in", unitCost: refs.skus[k].costTotal, originType: "seed", reason: opts.reason, idemKey: `${opts.idemPrefix}:${k}` },
    ]);
    added[k] = (want - a) / QTY;
  }
  return added;
}
