import { unscoped } from "@/lib/db/scoped-store";
import type { Store } from "@/lib/db/types";
import { audit } from "@/lib/core/audit";
import { requireAction, type Ctx } from "@/lib/core/ctx";
import { assert, PermissionError } from "@/lib/core/errors";
import { getSetting, setSetting } from "@/lib/core/settings";
import { today } from "@/lib/dates";

/**
 * Alíquotas do IBS e da CBS por data (regras-assumidas §88). São da lei, iguais para todas as empresas: ficam numa
 * tabela da plataforma, corrigível na tela (sem programar), sempre com o ato oficial de origem.
 *
 *  - Documento com data até 31/12/2026: esta tabela NÃO é usada — continuam valendo as alíquotas de teste do grupo
 *    tributário (IBS 0,1% e CBS 0,9%), exatamente como antes.
 *  - A partir de 01/01/2027: IBS 0,05% do estado + 0,05% do município (LC 214/2025, art. 344) e CBS = alíquota de
 *    referência de 10,5% (Resolução do Senado 61/2026) reduzida em 0,1 ponto (LC 214/2025, art. 347) = 10,4%.
 *    Nenhum ato escreve "10,4%": o número resulta dos dois atos.
 */
export const RATES_START = "2027-01-01";
export const REFORM_RATES_ACTION = "fiscal.reform_rates";
export const REFORM_PLATFORM_SCOPE = "platform";
const KEY = "fiscal.reformRates";
const NOTICE_KEY = "fiscal.nfse2027Notice";

export interface DatedRate {
  /** início da vigência (AAAA-MM-DD) */
  from: string;
  /** último dia coberto pelo ato (null = sem fim conhecido) */
  to: string | null;
  ibsUfBps: number;
  ibsMunBps: number;
  cbsBps: number;
  /** ato oficial que fundamenta a alíquota */
  source: string;
}

export const DEFAULT_RATES: DatedRate[] = [
  {
    from: "2027-01-01", to: "2027-12-31", ibsUfBps: 5, ibsMunBps: 5, cbsBps: 1040,
    source: "IBS: LC 214/2025, art. 344 (0,05% estadual + 0,05% municipal). CBS: Resolução do Senado Federal 61/2026, art. 1º (10,5%), reduzida em 0,1 ponto percentual pela LC 214/2025, art. 347.",
  },
];

const byDate = (a: DatedRate, b: DatedRate) => a.from.localeCompare(b.from);

/** Tabela em vigor: a gravada pela plataforma ou, sem gravação, a padrão. */
export async function reformRates(store: Store): Promise<DatedRate[]> {
  const saved = await getSetting<DatedRate[] | null>(unscoped(store), REFORM_PLATFORM_SCOPE, null, KEY, null);
  return (Array.isArray(saved) && saved.length ? saved : DEFAULT_RATES).slice().sort(byDate);
}

/** Alíquotas da data. null até 31/12/2026 (vale o grupo tributário). Depois do fim da última linha, ela continua valendo, com aviso. */
export function pickRate(rates: DatedRate[], date: string): DatedRate | null {
  if (date < RATES_START) return null;
  const past = rates.filter((r) => r.from <= date).sort(byDate);
  return past[past.length - 1] ?? null;
}

export async function reformRateFor(store: Store, date: string): Promise<DatedRate | null> {
  if (date < RATES_START) return null;
  const r = pickRate(await reformRates(store), date);
  assert(r, `Não há alíquota de IBS/CBS cadastrada para ${date.split("-").reverse().join("/")}. Fale com o administrador da plataforma.`, "reform_rate_missing");
  return r;
}

/** A última linha da tabela termina em até 60 dias (ou já terminou): falta cadastrar a próxima. */
export function rateExpiring(rates: DatedRate[], date = today()): string | null {
  const last = rates[rates.length - 1];
  if (!last?.to) return null;
  const days = Math.round((Date.parse(`${last.to}T12:00:00Z`) - Date.parse(`${date}T12:00:00Z`)) / 86400000);
  return days <= 60 ? last.to : null;
}

function guard(ctx: Ctx) {
  if (!ctx.user.isAdmin) throw new PermissionError("Só o administrador da plataforma altera as alíquotas do IBS e da CBS.");
  requireAction(ctx, REFORM_RATES_ACTION);
}

const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;

/** Inclui ou corrige a linha que começa em `from`. */
export async function saveReformRate(ctx: Ctx, input: DatedRate): Promise<DatedRate[]> {
  guard(ctx);
  assert(isDate(input.from) && input.from >= RATES_START, "O início deve ser a partir de 01/01/2027 (até 31/12/2026 valem as alíquotas de teste do grupo tributário).");
  assert(!input.to || (isDate(input.to) && input.to >= input.from), "O fim da vigência deve ser igual ou posterior ao início.");
  for (const [k, v] of [["IBS do estado", input.ibsUfBps], ["IBS do município", input.ibsMunBps], ["CBS", input.cbsBps]] as const) assert(Number.isInteger(v) && v >= 0 && v <= 10000, `Alíquota de ${k} inválida (0% a 100%).`);
  const source = String(input.source ?? "").trim();
  assert(source.length >= 10, "Informe o ato oficial que fixa a alíquota (lei, resolução, número e artigo).");
  const row: DatedRate = { from: input.from, to: input.to || null, ibsUfBps: input.ibsUfBps, ibsMunBps: input.ibsMunBps, cbsBps: input.cbsBps, source: source.slice(0, 500) };
  const before = await reformRates(ctx.store);
  const after = [...before.filter((r) => r.from !== row.from), row].sort(byDate);
  await persist(ctx, before, after, `Alíquotas de IBS/CBS a partir de ${row.from.split("-").reverse().join("/")}: IBS ${pct(row.ibsUfBps)} + ${pct(row.ibsMunBps)}, CBS ${pct(row.cbsBps)}. Fonte: ${row.source}`);
  return after;
}

export async function deleteReformRate(ctx: Ctx, from: string): Promise<DatedRate[]> {
  guard(ctx);
  const before = await reformRates(ctx.store);
  assert(before.some((r) => r.from === from), "Vigência não encontrada.");
  assert(from !== before[0].from, "A primeira vigência não pode ser excluída: corrija os valores.");
  const after = before.filter((r) => r.from !== from);
  await persist(ctx, before, after, `Alíquotas de IBS/CBS com início em ${from.split("-").reverse().join("/")} excluídas`);
  return after;
}

const pct = (bps: number) => `${(bps / 100).toFixed(2).replace(".", ",")}%`;

async function persist(ctx: Ctx, before: DatedRate[], after: DatedRate[], summary: string) {
  await setSetting(unscoped(ctx.store), REFORM_PLATFORM_SCOPE, null, KEY, after, ctx.user.id);
  await audit(ctx, { module: "fiscal", action: "reform.rates", entityType: "settings", entityId: KEY, summary: summary.slice(0, 480), before: { rates: before }, after: { rates: after } });
}

// ───────────────────────────── aviso às empresas que emitem nota de serviço

/** Aviso ligado pela plataforma? Nasce desligado: nenhuma empresa vê nada até a plataforma ligar. */
export async function nfse2027NoticeOn(store: Store): Promise<boolean> {
  return (await getSetting<boolean>(unscoped(store), REFORM_PLATFORM_SCOPE, null, NOTICE_KEY, false)) === true;
}

export async function setNfse2027Notice(ctx: Ctx, on: boolean): Promise<void> {
  guard(ctx);
  const before = await nfse2027NoticeOn(ctx.store);
  await setSetting(unscoped(ctx.store), REFORM_PLATFORM_SCOPE, null, NOTICE_KEY, on, ctx.user.id);
  await audit(ctx, { module: "fiscal", action: "reform.nfse_notice", entityType: "settings", entityId: NOTICE_KEY, summary: `Aviso de IBS/CBS na nota de serviço ${on ? "ligado" : "desligado"} para as empresas que emitem em produção`, before: { on: before }, after: { on } });
}
