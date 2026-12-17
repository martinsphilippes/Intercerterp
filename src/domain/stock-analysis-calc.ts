/**
 * Análises de estoque (10.18 giro, 10.25 contagem cíclica, 10.19 endereçamento, 10.26 rastreio de lote) — regras puras.
 * Quantidades em milésimos (QTY = 1000), valores em centavos, datas AAAA-MM-DD / ISO.
 */

const QTY = 1000;
const DAY_MS = 86_400_000;

export interface TurnoverMovement {
  qty: number;
  type: string;
  totalCost?: number | null;
  occurredAt: string;
}

export interface TurnoverResult {
  /** saldo no início do período (reconstruído pelos movimentos) */
  startQty: number;
  /** estoque médio do período ponderado pelo tempo (milésimos) */
  avgQty: number;
  /** custo das mercadorias vendidas no período, líquido de cancelamentos e devoluções (centavos) */
  cogs: number;
  /** quantidade vendida líquida no período */
  soldQty: number;
  /** estoque médio a custo (centavos, pelo custo médio atual) */
  avgValue: number;
  /** giro no período (vezes) — null sem estoque médio */
  turns: number | null;
  /** giro anualizado */
  turnsYear: number | null;
  /** dias de estoque (cobertura pelo custo vendido) — null sem venda */
  daysOfStock: number | null;
}

/** Tipos que formam o custo das vendas (saída por venda menos estornos e devoluções de cliente). */
export const COGS_TYPES = new Set(["sale", "sale_cancel", "return"]);

/**
 * Giro de estoque: CMV do período ÷ estoque médio a custo. O estoque médio é a média do saldo dia a dia, reconstruída
 * de trás para a frente a partir do saldo atual (cada movimento do período muda o saldo no instante em que ocorreu).
 */
export function computeTurnover(input: { currentQty: number; avgCost: number; movements: TurnoverMovement[]; start: string; end: string }): TurnoverResult {
  const startMs = Date.parse(input.start);
  const endMs = Math.max(Date.parse(input.end), startMs + 1);
  const span = endMs - startMs;
  const moves = input.movements
    .filter((m) => {
      const t = Date.parse(m.occurredAt);
      return t >= startMs && t < endMs;
    })
    .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
  const net = moves.reduce((a, m) => a + m.qty, 0);
  const startQty = input.currentQty - net;
  // integra o saldo no tempo (saldo negativo conta como zero: não há estoque a custear)
  let area = 0;
  let bal = startQty;
  let last = startMs;
  for (const m of moves) {
    const t = Date.parse(m.occurredAt);
    area += Math.max(0, bal) * (t - last);
    bal += m.qty;
    last = t;
  }
  area += Math.max(0, bal) * (endMs - last);
  const avgQty = Math.round(area / span);
  let cogs = 0;
  let soldQty = 0;
  for (const m of moves) {
    if (!COGS_TYPES.has(m.type)) continue;
    const cost = Math.abs(m.totalCost ?? 0);
    // saída (qty negativa) soma custo; estorno/devolução (qty positiva) desconta
    cogs += m.qty < 0 ? cost : -cost;
    soldQty -= m.qty;
  }
  const avgValue = Math.round((avgQty * input.avgCost) / QTY);
  const days = span / DAY_MS;
  const turns = avgValue > 0 ? cogs / avgValue : null;
  return {
    startQty,
    avgQty,
    cogs,
    soldQty,
    avgValue,
    turns: turns == null ? null : Math.round(turns * 100) / 100,
    turnsYear: turns == null ? null : Math.round(((turns * 365) / days) * 100) / 100,
    daysOfStock: cogs > 0 ? Math.round((avgValue * days) / cogs) : null,
  };
}

/** Faixa do giro para o selo: parado (sem venda com estoque), lento, normal, rápido (anualizado). */
export function turnoverBand(r: Pick<TurnoverResult, "turnsYear" | "avgQty" | "cogs">): "stopped" | "slow" | "normal" | "fast" | "none" {
  if (r.avgQty <= 0) return "none";
  if (r.cogs <= 0) return "stopped";
  const t = r.turnsYear ?? 0;
  if (t < 2) return "slow";
  if (t >= 12) return "fast";
  return "normal";
}

// ─────────────────────────── contagem cíclica (10.25)

export interface CycleConfig {
  daysA: number;
  daysB: number;
  daysC: number;
}

export const DEFAULT_CYCLE: CycleConfig = { daysA: 30, daysB: 60, daysC: 90 };

export function cycleDays(abc: "A" | "B" | "C" | null, cfg: CycleConfig = DEFAULT_CYCLE) {
  return abc === "A" ? cfg.daysA : abc === "B" ? cfg.daysB : cfg.daysC;
}

/**
 * Item vence a contagem quando passou o intervalo da sua classe desde a última contagem concluída (nunca contado =
 * vencido). Devolve a data em que vence e os dias de atraso (≤ 0 = ainda no prazo).
 */
export function cycleStatus(input: { abc: "A" | "B" | "C" | null; lastCount: string | null; today: string; cfg?: CycleConfig }) {
  const every = cycleDays(input.abc, input.cfg);
  if (!input.lastCount) return { every, dueDate: null as string | null, overdueDays: null as number | null, due: true };
  const last = input.lastCount.slice(0, 10);
  const dueMs = Date.parse(`${last}T00:00:00Z`) + every * DAY_MS;
  const dueDate = new Date(dueMs).toISOString().slice(0, 10);
  const overdueDays = Math.round((Date.parse(`${input.today}T00:00:00Z`) - dueMs) / DAY_MS);
  return { every, dueDate, overdueDays, due: overdueDays >= 0 };
}

export function normalizeCycleConfig(raw: Partial<Record<keyof CycleConfig, unknown>> | null | undefined): CycleConfig {
  const pick = (v: unknown, d: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= 1 && n <= 730 ? n : d;
  };
  return { daysA: pick(raw?.daysA, DEFAULT_CYCLE.daysA), daysB: pick(raw?.daysB, DEFAULT_CYCLE.daysB), daysC: pick(raw?.daysC, DEFAULT_CYCLE.daysC) };
}

// ─────────────────────────── endereçamento (10.19)

/**
 * Endereço de armazenagem no padrão rua-módulo-nível-posição (ex.: "A-03-02-1"). Aceita espaços, pontos e barras como
 * separador, letras minúsculas e partes sem zero à esquerda; devolve o endereço normalizado ou null se inválido.
 * Até 4 partes de 1 a 4 letras/dígitos; vazio = sem endereço.
 */
export function normalizeLocation(raw: string | null | undefined): string | null | false {
  const t = (raw ?? "").trim().toUpperCase();
  if (!t) return null;
  const parts = t.split(/[\s.\/_-]+/).filter(Boolean);
  if (parts.length < 1 || parts.length > 4) return false;
  if (!parts.every((p) => /^[A-Z0-9]{1,4}$/.test(p))) return false;
  return parts.map((p) => (/^\d+$/.test(p) && p.length < 2 ? p.padStart(2, "0") : p)).join("-");
}

/** Ordem de separação: compara endereços parte a parte (números como números). */
export function compareLocation(a: string | null | undefined, b: string | null | undefined) {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const pa = a.split("-");
  const pb = b.split("-");
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? "";
    const y = pb[i] ?? "";
    if (x === y) continue;
    const nx = /^\d+$/.test(x) ? Number(x) : NaN;
    const ny = /^\d+$/.test(y) ? Number(y) : NaN;
    if (!Number.isNaN(nx) && !Number.isNaN(ny)) return nx - ny;
    return x.localeCompare(y);
  }
  return 0;
}

// ─────────────────────────── rastreio de lote (10.26)

/** Quantidade do lote num movimento: divisão por lote (`lots`) ou o lote único do movimento. */
export function lotQtyInMovement(m: { qty: number; lot?: string | null; lots?: Array<{ lot: string; qty: number }> | null }, lot: string): number {
  const want = lot.trim().toUpperCase();
  if (Array.isArray(m.lots) && m.lots.length) {
    // as partes gravadas no movimento já têm sinal (saída −, entrada +; o reenquadramento do inventário tem os dois)
    return m.lots.filter((p) => String(p.lot ?? "").trim().toUpperCase() === want).reduce((a, p) => a + (Number(p.qty) || 0), 0);
  }
  return String(m.lot ?? "").trim().toUpperCase() === want ? m.qty : 0;
}

// ─────────────────────────── mapa de endereços (41.02)

export interface LocationMapRow { skuId: string; sku: string; name: string; physical: number; location: string | null }
export interface LocationMapNode { key: string; label: string; items: LocationMapRow[]; children: LocationMapNode[]; itemCount: number; conflict: boolean }

const LEVEL_LABEL = ["Rua", "Módulo", "Nível", "Posição"];

/**
 * Agrupa os endereços rua → módulo → nível → posição (separados por "-"), na ordem de separação. Uma posição completa
 * (4 partes) com mais de um produto é marcada como conflito (`conflict`), para o depósito conferir. Sem endereço fica
 * fora do mapa (a lista de endereços mostra quantos são).
 */
export function buildLocationMap(rows: LocationMapRow[]): LocationMapNode[] {
  const root: LocationMapNode = { key: "", label: "", items: [], children: [], itemCount: 0, conflict: false };
  const sorted = rows.filter((r) => r.location).sort((a, b) => compareLocation(a.location, b.location) || a.name.localeCompare(b.name, "pt-BR"));
  for (const r of sorted) {
    const parts = r.location!.split("-").map((p) => p.trim()).filter(Boolean);
    let node = root;
    parts.forEach((p, i) => {
      const key = parts.slice(0, i + 1).join("-");
      let child = node.children.find((c) => c.key === key);
      if (!child) {
        child = { key, label: `${LEVEL_LABEL[i] ?? "Parte"} ${p}`, items: [], children: [], itemCount: 0, conflict: false };
        node.children.push(child);
      }
      child.itemCount += 1;
      node = child;
    });
    node.items.push(r);
  }
  const mark = (n: LocationMapNode): boolean => {
    const own = n.key.split("-").length >= 4 && n.items.length > 1;
    const kids = n.children.map(mark).some(Boolean);
    n.conflict = own;
    return own || kids;
  };
  root.children.forEach(mark);
  return root.children;
}

/** Endereços (posições) com mais de um produto, no mapa. */
export function locationConflicts(nodes: LocationMapNode[]): string[] {
  const out: string[] = [];
  const walk = (n: LocationMapNode) => { if (n.conflict) out.push(n.key); n.children.forEach(walk); };
  nodes.forEach(walk);
  return out;
}
