/**
 * Venda por grade (47.05): monta a tabela linha × coluna das variações de um produto (ex.: cor × tamanho) a partir dos
 * atributos dos SKUs. A primeira característica vira linha; as demais, juntas, viram coluna. Duas variações na mesma
 * célula (cadastro ambíguo) ou menos de duas variações: sem grade (null) — o PDV segue com a escolha item a item.
 */
export interface GridSku {
  skuId: string;
  attributes?: Record<string, string> | null;
}

export interface VariantGrid {
  rowAxis: string;
  colAxis: string | null;
  rows: string[];
  cols: string[];
  /** chave `linha|coluna` → SKU */
  cells: Record<string, string>;
}

export const cellKey = (row: string, col: string) => `${row}|${col}`;

export function variantGrid(items: GridSku[]): VariantGrid | null {
  if (items.length < 2) return null;
  const axes: string[] = [];
  for (const i of items) for (const k of Object.keys(i.attributes ?? {})) if (!axes.includes(k)) axes.push(k);
  if (!axes.length) return null;
  const [rowAxis, ...rest] = axes;
  const rows: string[] = [];
  const cols: string[] = [];
  const cells: Record<string, string> = {};
  for (const i of items) {
    const a = i.attributes ?? {};
    const row = String(a[rowAxis] ?? "—");
    const col = rest.length ? rest.map((k) => String(a[k] ?? "—")).join(" / ") : "";
    const key = cellKey(row, col);
    if (cells[key]) return null;
    cells[key] = i.skuId;
    if (!rows.includes(row)) rows.push(row);
    if (!cols.includes(col)) cols.push(col);
  }
  return { rowAxis, colAxis: rest.length ? rest.join(" / ") : null, rows, cols, cells };
}

/** Quantidades digitadas na grade (milésimos por célula) → itens a lançar, na ordem da grade; zeros e células vazias saem. */
export function gridSelections(grid: VariantGrid, qtys: Record<string, number>): Array<{ skuId: string; qty: number }> {
  const out: Array<{ skuId: string; qty: number }> = [];
  for (const r of grid.rows) {
    for (const c of grid.cols) {
      const key = cellKey(r, c);
      const skuId = grid.cells[key];
      const q = Math.round(Number(qtys[key] ?? 0));
      if (skuId && Number.isFinite(q) && q > 0) out.push({ skuId, qty: q });
    }
  }
  return out;
}
