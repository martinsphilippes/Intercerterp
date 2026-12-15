import { z } from "zod";
import { ALIAS_OF, INCLUDED_IN, KNOWN_CODES, UNITS_V2, type UnitV2 } from "@/lib/modules/units-v2.generated";
import { toLocalDate } from "@/lib/dates";

/**
 * Licença comercial (contrato Interos v2): retrato completo e versionado, cálculo PURO do estado efetivo de cada
 * unidade num instante (teste, vigência, carência e agendamentos são resolvidos localmente — sem consultar o Interos).
 *
 * Decisões do titular (26/11/2026):
 *  - carência de 7 dias depois do vencimento do contrato sem renovação; depois, somente leitura;
 *  - teste vencido: 7 dias de carência antes de suspender;
 *  - emissão fiscal nunca é bloqueada por limite (só aviso e evento);
 *  - unidade dependente de integração externa só é vendável depois da homologação (clientes atuais preservados).
 */
export const LICENSE_POLICY = { contractGraceDays: 7, trialGraceDays: 7, staleSyncDays: 3 } as const;

export const ITEM_STATES = ["active", "inactive", "trial", "activation_scheduled", "suspension_scheduled", "suspended", "expired", "read_only"] as const;
export type ItemState = (typeof ITEM_STATES)[number];
export const DISPLAY_MODES = ["hidden", "locked", "upsell"] as const;
export type DisplayMode = (typeof DISPLAY_MODES)[number];

const iso = z.string().refine((v) => !Number.isNaN(Date.parse(v)), "data/hora ISO-8601 inválida");
export const licenseSnapshotSchema = z.object({
  licenseVersion: z.number().int().positive(),
  companyId: z.string().min(1).max(64),
  product: z.literal("erp-intercert"),
  commercialStatus: z.enum(ITEM_STATES),
  activationAt: iso.nullish(),
  validUntil: iso.nullish(),
  trial: z.object({ until: iso.nullish() }).nullish(),
  branches: z.object({ mode: z.enum(["all", "list"]), branchIds: z.array(z.string()).max(500).default([]) }).nullish(),
  limits: z.object({ users: z.number().int().min(0).nullish(), devices: z.number().int().min(0).nullish(), branches: z.number().int().min(0).nullish(), fiscalDocumentsPerMonth: z.number().int().min(0).nullish() }).nullish(),
  display: z.enum(DISPLAY_MODES).nullish(),
  /**
   * Exibição por unidade quando ela está desligada (fase A, 27/11/2026): vale só para a unidade indicada e, sem ela,
   * vale o padrão da empresa (`display`). Independe do estado contratado: serve também para unidade nunca contratada
   * (ex.: mostrar com "contratar"), sem criar item desligado — que encerraria direito preservado.
   */
  displays: z.array(z.object({ code: z.string().regex(/^\d\d(\.\d\d){0,2}$/), display: z.enum(DISPLAY_MODES) })).max(500).nullish(),
  controlMode: z.enum(["legacy", "shadow", "enforced"]).nullish(),
  /**
   * Revisão REAL das divergências da linha de base (correção 9): exigida para passar a "enforced" quando há divergência
   * aberta. Quem revisou (pessoa) e a observação. Sem ela, o controle não muda e o retrato volta com aviso review_required.
   */
  baselineReview: z.object({ reviewedBy: z.string().trim().min(3).max(200), notes: z.string().max(1000).nullish() }).nullish(),
  items: z.array(z.object({
    code: z.string().regex(/^\d\d(\.\d\d){0,2}$/),
    state: z.enum(ITEM_STATES),
    until: iso.nullish(),
    effectiveAt: iso.nullish(),
    reason: z.string().max(300).nullish(),
    config: z.record(z.string(), z.unknown()).nullish(),
  })).max(500),
  issuedAt: iso,
});
export type LicenseSnapshot = z.infer<typeof licenseSnapshotSchema>;

export interface ResolvedItem {
  code: string;
  units: string[];
  note?: "alias" | "included" | "module" | null;
}
export interface ItemIssue {
  code: string;
  reason: "unknown_code" | "not_contractable" | "not_homologated" | "dependency_missing" | "kind_not_supported" | "duplicate_entitlement" | "alias_resolved" | "included_item" | "module_expanded" | "preserved_access" | "review_required" | "unknown_branch" | "no_branch_allowed" | "display_not_supported";
  message: string;
}

const UNIT_BY_CODE = new Map(UNITS_V2.map((u) => [u.code, u]));
export const unitByCode = (code: string): UnitV2 | undefined => UNIT_BY_CODE.get(code);
export const unitByV1Key = (key: string): UnitV2 | undefined => UNITS_V2.find((u) => u.v1Key === key);

/** Código licenciado → unidades comerciais (alias → proprietário; incluído → unidade; módulo NN → suas unidades). */
export function resolveCode(code: string): { units: string[]; issue?: ItemIssue } {
  let c = code;
  let issue: ItemIssue | undefined;
  if (ALIAS_OF[c]) {
    issue = { code, reason: "alias_resolved", message: `${code} é alias de ${ALIAS_OF[c]}: licenciado pelo proprietário (sem cobrança dupla).` };
    c = ALIAS_OF[c];
  }
  if (UNIT_BY_CODE.has(c)) return { units: [c], issue };
  if (INCLUDED_IN[c]) return { units: [INCLUDED_IN[c]], issue: issue ?? { code, reason: "included_item", message: `${code} vem incluído na unidade ${INCLUDED_IN[c]}: licenciado por ela.` } };
  if (/^\d\d$/.test(c)) {
    // contratar o módulo NN inclui só as unidades PRINCIPAIS (includedInParent no catálogo); as adicionais exigem item
    // próprio — evita ligar (e cobrar) adicional sem querer (correção 12)
    const all = UNITS_V2.filter((u) => u.code.startsWith(`${c}.`));
    const units = all.filter((u) => u.includedInParent).map((u) => u.code);
    // só os adicionais contratáveis: unidade ainda não vendável (EXT, antes do teste real) não entra na lista
    const addOns = all.filter((u) => !u.includedInParent && u.sellable).map((u) => u.code);
    if (units.length) return { units, issue: { code, reason: "module_expanded", message: `Módulo ${c}: unidades principais ${units.join(", ")}${addOns.length ? `; adicionais exigem item próprio (${addOns.join(", ")})` : ""}.` } };
  }
  if (KNOWN_CODES.includes(c)) return { units: [], issue: { code, reason: "not_contractable", message: `${code} não é unidade comercial (CORE, compartilhado, permissão ou recurso futuro).` } };
  return { units: [], issue: { code, reason: "unknown_code", message: `${code} não existe no catálogo v2.` } };
}

/** Do menos ao mais visível: em empate, a escolha mais visível vence (como o estado mais permissivo dos itens). */
export const DISPLAY_RANK: Record<DisplayMode, number> = { hidden: 0, locked: 1, upsell: 2 };

/**
 * Exibição escolhida por unidade (`displays` do retrato), por chave v1. Unidade e alias valem para a própria unidade;
 * módulo NN vale para as unidades principais dele (como no licenciamento), e a escolha da unidade vence a do módulo.
 * Função incluída ainda não tem exibição própria (fase B): fica como aviso e vale a da unidade. Código inexistente ou
 * não contratável volta como item recusado, sem recusar o retrato.
 */
export function resolveDisplays(displays: LicenseSnapshot["displays"]): { byKey: Map<string, DisplayMode>; rejected: ItemIssue[]; warnings: ItemIssue[] } {
  const chosen = new Map<string, { display: DisplayMode; exact: boolean }>();
  const rejected: ItemIssue[] = [];
  const warnings: ItemIssue[] = [];
  for (const d of displays ?? []) {
    const r = resolveCode(d.code);
    if (r.issue?.reason === "unknown_code" || r.issue?.reason === "not_contractable") {
      rejected.push({ ...r.issue, message: `Exibição: ${r.issue.message}` });
      continue;
    }
    // função incluída, inclusive pelo alias dela (ex.: 09.02 ≡ função de 01.04): nunca decide pela unidade inteira
    const target = ALIAS_OF[d.code] ?? d.code;
    if (r.issue?.reason === "included_item" || INCLUDED_IN[target]) {
      warnings.push({ code: d.code, reason: "display_not_supported", message: `Exibição de ${d.code}: função dentro da unidade ${INCLUDED_IN[target] ?? r.units[0]} ainda não tem exibição própria; vale a da unidade.` });
      continue;
    }
    const exact = r.issue?.reason !== "module_expanded";
    for (const u of r.units) {
      const key = unitByCode(u)?.v1Key;
      if (!key) continue;
      const prev = chosen.get(key);
      if (!prev || (exact && !prev.exact) || (exact === prev.exact && DISPLAY_RANK[d.display] > DISPLAY_RANK[prev.display])) chosen.set(key, { display: d.display, exact });
    }
  }
  return { byKey: new Map([...chosen].map(([k, v]) => [k, v.display])), rejected, warnings };
}

/**
 * Exibição de uma tela desligada que qualquer uma de várias unidades libera: a mais visível entre as contratáveis, e a
 * unidade dela (destino da página "módulo indisponível"). Nenhuma contratável: escondida.
 */
export function pathDisplay(keys: readonly string[], displayFor: (key: string) => DisplayMode, contractable: (key: string) => boolean): { display: DisplayMode; module: string | null } {
  let best: { display: DisplayMode; module: string | null } = { display: "hidden", module: null };
  for (const k of keys) {
    if (!contractable(k)) continue;
    const d = displayFor(k);
    if (best.module === null || DISPLAY_RANK[d] > DISPLAY_RANK[best.display]) best = { display: d, module: k };
  }
  return best;
}

export interface Effective {
  on: boolean;
  /** depois de desligado: consulta histórica ou oculto */
  history: "read" | "none";
  state: ItemState;
  /** aviso para a interface e o Interos (carência em curso etc.) */
  notice?: string;
  /** próxima transição local (para a rotina) */
  nextAt?: string | null;
}

const addDays = (t: string, d: number) => new Date(Date.parse(t) + d * 86400000).toISOString();
/** Data dos avisos no fuso do ERP (America/Sao_Paulo), como o cliente lê: DD/MM/AAAA. Recortar o ISO em UTC
 * mostraria o dia seguinte para um prazo que vence à noite no horário de Brasília. */
const noticeDate = (iso: string) => {
  const [y, m, d] = toLocalDate(iso).split("-");
  return `${d}/${m}/${y}`;
};
const DAY = 86400000;
/** Ordem cronológica de instantes ISO. A ordem do texto erra com fusos diferentes: "…16T23:59:59-03:00" (17, 02:59Z)
 * viria antes de "…17T01:00:00Z", que é mais cedo. */
const byInstant = (a: string, b: string) => Date.parse(a) - Date.parse(b);

/** Estado efetivo de um item (sem o limite da empresa). */
export function itemEffective(item: { state: ItemState; until?: string | null; effectiveAt?: string | null }, now: Date): Effective {
  const t = now.getTime();
  switch (item.state) {
    case "active":
      return { on: true, history: "read", state: "active" };
    case "trial": {
      if (!item.until || t <= Date.parse(item.until)) return { on: true, history: "read", state: "trial", nextAt: item.until ?? null };
      const graceEnd = addDays(item.until, LICENSE_POLICY.trialGraceDays);
      if (t <= Date.parse(graceEnd)) return { on: true, history: "read", state: "trial", notice: `Teste vencido em ${noticeDate(item.until)}: carência até ${noticeDate(graceEnd)}.`, nextAt: graceEnd };
      return { on: false, history: "read", state: "suspended", notice: "Teste encerrado sem contratação." };
    }
    case "activation_scheduled":
      if (item.effectiveAt && t >= Date.parse(item.effectiveAt)) return { on: true, history: "read", state: "active" };
      return { on: false, history: "none", state: "activation_scheduled", nextAt: item.effectiveAt ?? null };
    case "suspension_scheduled":
      if (item.effectiveAt && t >= Date.parse(item.effectiveAt)) return { on: false, history: "read", state: "suspended" };
      return { on: true, history: "read", state: "suspension_scheduled", nextAt: item.effectiveAt ?? null };
    case "suspended":
    case "expired":
    case "read_only":
      return { on: false, history: "read", state: item.state };
    case "inactive":
    default:
      return { on: false, history: "read", state: "inactive" };
  }
}

/** Limite da empresa: estado comercial, ativação, vigência (com carência) e teste. */
export function companyCap(s: Pick<LicenseSnapshot, "commercialStatus" | "activationAt" | "validUntil" | "trial">, now: Date): { allowOn: boolean; state: ItemState; notice?: string; nextAt?: string | null } {
  const t = now.getTime();
  if (s.activationAt && t < Date.parse(s.activationAt)) return { allowOn: false, state: "activation_scheduled", nextAt: s.activationAt };
  const base = itemEffective({ state: s.commercialStatus, until: s.trial?.until ?? null, effectiveAt: null }, now);
  if (s.commercialStatus === "trial" && !s.trial?.until) return { allowOn: true, state: "trial" };
  if (!base.on) return { allowOn: false, state: base.state, notice: base.notice };
  if (s.validUntil && t > Date.parse(s.validUntil)) {
    const graceEnd = addDays(s.validUntil, LICENSE_POLICY.contractGraceDays);
    if (t <= Date.parse(graceEnd)) return { allowOn: true, state: base.state, notice: `Vigência encerrada em ${noticeDate(s.validUntil)} sem renovação recebida: carência até ${noticeDate(graceEnd)}, depois somente leitura.`, nextAt: graceEnd };
    return { allowOn: false, state: "read_only", notice: "Vigência encerrada sem renovação: somente leitura." };
  }
  const next = [base.nextAt, s.validUntil].filter((x): x is string => Boolean(x)).sort(byInstant)[0] ?? null;
  return { allowOn: true, state: base.state, notice: base.notice, nextAt: next };
}

/** Desejo por chave v1 a partir do retrato (sem regras de homologação nem dependências — aplicadas no serviço). */
export function desiredByUnit(snapshot: LicenseSnapshot, now: Date): { desired: Map<string, Effective & { config?: Record<string, unknown> | null }>; issues: ItemIssue[]; nextAt: string | null; cap: ReturnType<typeof companyCap> } {
  const cap = companyCap(snapshot, now);
  const desired = new Map<string, Effective & { config?: Record<string, unknown> | null }>();
  const issues: ItemIssue[] = [];
  const nexts: string[] = [];
  if (cap.nextAt) nexts.push(cap.nextAt);
  for (const it of snapshot.items) {
    const r = resolveCode(it.code);
    if (r.issue) issues.push(r.issue);
    const eff = itemEffective(it, now);
    if (eff.nextAt) nexts.push(eff.nextAt);
    const capped: Effective = cap.allowOn ? eff : { ...eff, on: false, state: cap.state, notice: cap.notice ?? eff.notice };
    for (const u of r.units) {
      const prev = desired.get(u);
      if (prev) issues.push({ code: it.code, reason: "duplicate_entitlement", message: `Unidade ${u} licenciada mais de uma vez no retrato: vale o estado mais permissivo, sem cobrança dupla.` });
      if (!prev || (!prev.on && capped.on)) desired.set(u, { ...capped, config: it.config ?? prev?.config ?? null });
    }
  }
  const nextAt = nexts.filter((x) => Date.parse(x) > now.getTime()).sort(byInstant)[0] ?? null;
  return { desired, issues, nextAt, cap };
}

export const DAY_MS = DAY;
