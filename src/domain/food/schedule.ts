import { addDays, toLocalDate, startOfLocalDay, DEFAULT_TZ } from "@/lib/dates";
import { assert } from "@/lib/core/errors";

/**
 * Food — horários (puro, sem banco). Tudo é calculado no FUSO DA FILIAL (`branches.timezone`), nunca no do servidor.
 *
 * Turno: `{ day: 0-6 (0 = domingo), from: "HH:MM", to: "HH:MM" }`. `to` menor que `from` = o turno passa da meia-noite
 * (18:00–02:00 de sexta vale até as 2h de sábado). Horas iguais = 24 horas.
 */

export interface Shift { day: number; from: string; to: string }
export interface DayShift { from: string; to: string }
/** Dia especial: fechado, ou aberto nos turnos informados (troca o horário daquele dia). */
export interface SpecialDay { date: string; closed: boolean; shifts: DayShift[]; reason?: string | null }

export const WEEKDAYS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = 24 * 60;
const MIN = 60_000;

const minutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
/** Início e fim em minutos desde a meia-noite do dia do turno (fim > 1440 = passa da meia-noite). */
const span = (s: DayShift): [number, number] => {
  const a = minutes(s.from);
  const b = minutes(s.to);
  return [a, b > a ? b : b + DAY];
};

/** Fuso válido da filial (vazio ou inválido: o padrão da instalação). */
export function safeTz(tz: string | null | undefined): string {
  if (!tz) return DEFAULT_TZ;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TZ;
  }
}

export function localNow(now: Date, tz: string): { date: string; day: number; minute: number } {
  const date = toLocalDate(now, tz);
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => Number(p.find((x) => x.type === t)!.value);
  return { date, day: weekdayOf(date), minute: get("hour") * 60 + get("minute") };
}

export const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** Turnos que COMEÇAM na data (o dia especial troca os da semana). */
export function shiftsOf(date: string, week: Shift[], specials: SpecialDay[] = []): DayShift[] {
  const sp = specials.find((s) => s.date === date);
  if (sp) return sp.closed ? [] : sp.shifts;
  const day = weekdayOf(date);
  return week.filter((s) => s.day === day);
}

/** Turno em andamento agora: o de hoje ou o de ontem que passou da meia-noite. */
export function currentShift(now: Date, tz: string, week: Shift[], specials: SpecialDay[] = []): { date: string; from: string; to: string; endMinute: number } | null {
  const l = localNow(now, tz);
  for (const [date, minute] of [[l.date, l.minute], [addDays(l.date, -1), l.minute + DAY]] as Array<[string, number]>) {
    for (const s of shiftsOf(date, week, specials)) {
      const [a, b] = span(s);
      if (minute >= a && minute < b) return { date, from: s.from, to: s.to, endMinute: b };
    }
  }
  return null;
}

export const isOpen = (now: Date, tz: string, week: Shift[], specials: SpecialDay[] = []) => currentShift(now, tz, week, specials) !== null;

/** Instante (UTC) de um minuto local contado a partir da meia-noite de `date`. */
function instant(date: string, minute: number, tz: string): Date {
  const d = addDays(date, Math.floor(minute / DAY));
  return new Date(new Date(startOfLocalDay(d, tz)).getTime() + (minute % DAY) * MIN);
}

/**
 * Fim do "hoje" da filial, para a pausa "só hoje": se há um turno em andamento que passa da meia-noite, vale até o fim
 * dele (pausar às 23h ou à 1h numa loja que fecha às 2h volta às 2h); senão, até o fim do último turno que começa hoje
 * ou a meia-noite, o que for mais tarde.
 */
export function endOfToday(now: Date, tz: string, week: Shift[], specials: SpecialDay[] = []): Date {
  const l = localNow(now, tz);
  const cur = currentShift(now, tz, week, specials);
  if (cur && cur.date !== l.date) return instant(cur.date, cur.endMinute, tz);
  const last = Math.max(DAY, ...shiftsOf(l.date, week, specials).map((s) => span(s)[1]));
  return instant(l.date, last, tz);
}

/** Próxima abertura nos próximos 8 dias (null = sem horário). */
export function nextOpening(now: Date, tz: string, week: Shift[], specials: SpecialDay[] = []): Date | null {
  const l = localNow(now, tz);
  for (let i = 0; i <= 8; i++) {
    const date = addDays(l.date, i);
    const starts = shiftsOf(date, week, specials).map((s) => minutes(s.from)).filter((m) => i > 0 || m > l.minute).sort((a, b) => a - b);
    if (starts.length) return instant(date, starts[0], tz);
  }
  return null;
}

/** Confere os turnos do dia: hora válida e sem sobreposição. */
export function cleanShifts(raw: unknown, label = "Horário"): DayShift[] {
  const list = (Array.isArray(raw) ? raw : []).map((s: any) => ({ from: String(s?.from ?? "").trim(), to: String(s?.to ?? "").trim() })).filter((s) => s.from || s.to);
  for (const s of list) assert(HM.test(s.from) && HM.test(s.to), `${label}: preencha início e fim (ex.: 18:00 e 02:00).`);
  list.sort((a, b) => a.from.localeCompare(b.from));
  for (let i = 1; i < list.length; i++) assert(span(list[i])[0] >= span(list[i - 1])[1], `${label}: os horários ${list[i - 1].from}–${list[i - 1].to} e ${list[i].from}–${list[i].to} se misturam.`);
  assert(list.length <= 6, `${label}: no máximo 6 turnos no mesmo dia.`);
  return list;
}

/** Confere a semana inteira, inclusive o turno que passa da meia-noite contra o do dia seguinte (sábado → domingo). */
export function cleanWeek(raw: unknown): Shift[] {
  const src = Array.isArray(raw) ? raw : [];
  const week: Shift[] = [];
  for (let day = 0; day < 7; day++) for (const s of cleanShifts(src.filter((x: any) => Number(x?.day) === day), WEEKDAYS[day])) week.push({ day, ...s });
  for (const s of week) {
    const spill = span(s)[1] - DAY;
    if (spill <= 0) continue;
    const next = (s.day + 1) % 7;
    const hit = week.find((x) => x.day === next && minutes(x.from) < spill);
    assert(!hit, `${WEEKDAYS[s.day]} vai até ${s.to} do dia seguinte e se mistura com ${WEEKDAYS[next]} às ${hit?.from}.`);
  }
  return week;
}

/** "Seg 18:00–02:00 · Ter 18:00–23:00" para telas. */
export function describeWeek(week: Shift[]): string {
  if (!week.length) return "Sem horário";
  return week.map((s) => `${WEEKDAYS[s.day].slice(0, 3)} ${s.from === s.to ? "24 h" : `${s.from}–${s.to}`}`).join(" · ");
}
