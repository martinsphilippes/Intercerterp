import { detId, isConflict, listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { unscoped } from "@/lib/db/scoped-store";
import { nowIso } from "@/lib/dates";
import type { Ctx } from "@/lib/core/ctx";
import { requireAction } from "@/lib/core/ctx";
import { assert, BusinessError, PermissionError } from "@/lib/core/errors";
import { audit } from "@/lib/core/audit";
import { MODULE_MAP } from "@/lib/modules/catalog";
import { enabledSet, loadCompanyModules } from "@/lib/modules/access";
import { UNITS_V2 } from "@/lib/modules/units-v2.generated";
import { applyChanges } from "../modules/changes";
import { takeBaseline } from "../modules/baseline";
import { contractModuleOfV1Key, contractOf } from "../tenancy/contract";

/**
 * Fase 7 — modo piloto (homologação).
 *
 * Problema: a unidade ainda não vendável (integração externa pendente) não pode ser ligada para nenhuma empresa — e o
 * teste real que a tornaria vendável precisa dela ligada numa empresa. O modo piloto quebra esse ciclo sem tocar no
 * catálogo nem no Interos:
 *  - só o ADMINISTRADOR DA PLATAFORMA liga, empresa por empresa, com motivo; o administrador da empresa cliente não;
 *  - só unidades ainda NÃO vendáveis do tipo da empresa (o que é vendável continua vindo do contrato, pelo Interos);
 *  - dependência não vendável entra junto (CT-e leva MDF-e e NF-e); dependência vendável fora do contrato recusa;
 *  - só homologação: recusa ligar com configuração fiscal em produção, e a produção fica recusada enquanto durar
 *    (MDF-e, CT-e, CIOT e SEFAZ direto já recusam produção no próprio emissor até a liberação);
 *  - a licença do Interos não desliga a unidade piloto (fica como acesso preservado); encerrar o piloto desliga o que
 *    continuar não vendável, com os dependentes, e deixa a consulta do histórico;
 *  - tudo auditado (ligar e encerrar), com o antes e o depois.
 */

export const pilotId = (companyId: string) => detId("hompilot", companyId);

export interface PilotCandidate {
  code: string;
  key: string;
  name: string;
  devStatus: string;
}

/** Unidades que o modo piloto pode ligar numa empresa deste tipo: ainda não vendáveis, disponíveis e do tipo. */
export function pilotCandidates(kind = "retail"): PilotCandidate[] {
  return UNITS_V2.filter((u) => {
    if (u.sellable !== false || !u.v1Key) return false;
    const d = MODULE_MAP.get(u.v1Key);
    return Boolean(d && d.availability !== "planned" && (d.classification === "commercial" || d.classification === "optional_function") && (d.kinds as readonly string[]).includes(kind));
  }).map((u) => ({ code: u.code, key: u.v1Key!, name: u.name, devStatus: u.devStatus }));
}

/** Chaves das unidades do piloto ATIVO da empresa (vazio = sem piloto). */
export async function activePilotKeys(store: Store, companyId: string): Promise<string[]> {
  if (!companyId) return [];
  const p = await unscoped(store).get("homologation_pilots", pilotId(companyId)).catch(() => null);
  return p?.status === "active" ? ((p.units as string[] | undefined) ?? []) : [];
}

export async function pilotStatus(store: Store, companyId: string) {
  const p = await unscoped(store).get("homologation_pilots", pilotId(companyId));
  return p ?? null;
}

function guard(ctx: Ctx) {
  if (!ctx.user.isAdmin) throw new PermissionError("Só o administrador da plataforma liga ou encerra o modo piloto.");
  requireAction(ctx, "homologacao.pilot");
}

const nameOf = (key: string) => UNITS_V2.find((u) => u.v1Key === key)?.name ?? MODULE_MAP.get(key)?.name ?? key;

/**
 * Fecha as dependências das unidades pedidas: dependência já ligada passa; não vendável do tipo entra junto; vendável
 * desligada recusa (vem do contrato). Grupo "basta um" sem nenhuma ligada: entra a primeira opção não vendável.
 */
export function pilotClosure(requested: string[], enabled: Set<string>, kind = "retail"): string[] {
  const candidates = new Map(pilotCandidates(kind).map((c) => [c.key, c]));
  const out: string[] = [];
  const seen = new Set<string>();
  const requestedSet = new Set(requested);
  const visit = (key: string, from: string | null) => {
    if (seen.has(key)) return;
    seen.add(key);
    const d = MODULE_MAP.get(key);
    if (!d || d.classification === "platform") return;
    if (enabled.has(key) && !requestedSet.has(key)) return;
    if (!candidates.has(key)) {
      if (enabled.has(key)) return;
      throw new BusinessError(from ? `${nameOf(from)} precisa de ${nameOf(key)}, que vem do contrato: peça ao Interos para ligar antes.` : `${nameOf(key)} não pode entrar no modo piloto: só unidades ainda não vendáveis.`, "pilot_dependency");
    }
    for (const dep of [...(d.parent ? [d.parent] : []), ...(d.requires ?? [])]) visit(dep, key);
    for (const group of d.requiresAny ?? []) {
      if (group.some((g) => enabled.has(g) || requestedSet.has(g))) continue;
      const pick = group.find((g) => candidates.has(g));
      if (!pick) throw new BusinessError(`${nameOf(key)} precisa de ${group.map(nameOf).join(" ou ")}, que vem do contrato: peça ao Interos para ligar antes.`, "pilot_dependency");
      visit(pick, key);
    }
    out.push(key);
  };
  for (const k of requested) visit(k, null);
  return out;
}

async function productionConfigs(store: Store, companyId: string): Promise<Doc[]> {
  const cfgs = await listAll(store, "fiscal_configs", { filters: [["eq", "companyId", companyId]] });
  return cfgs.filter((c) => c.environment === "producao" && c.provider !== "simulated");
}

/** Liga (ou amplia) o modo piloto na empresa do contexto. `codes` = códigos comerciais (04.05) ou chaves v1. */
export async function startPilot(ctx: Ctx, input: { codes: string[]; reason: string }) {
  guard(ctx);
  const store = unscoped(ctx.store);
  const company = await store.get("companies", ctx.companyId);
  assert(company, "Empresa não encontrada.");
  assert(!company.isPlatform, "A empresa da plataforma não entra no modo piloto: escolha a empresa cliente no topo da tela.");
  assert(company.status !== "inactive", "Empresa inativa: reative antes do teste real.");
  const reason = (input.reason ?? "").trim();
  assert(reason.length >= 5, "Diga o motivo do piloto (ex.: teste real do MDF-e na filial matriz).");
  const kind = (company.kind as string | undefined) ?? "retail";
  const candidates = pilotCandidates(kind);
  const requested = [...new Set((input.codes ?? []).map((c) => candidates.find((x) => x.code === c || x.key === c)?.key ?? c))];
  assert(requested.length > 0, "Escolha pelo menos uma unidade.");
  for (const k of requested) assert(candidates.some((c) => c.key === k), `${nameOf(k)} não pode entrar no modo piloto: só unidades ainda não vendáveis deste tipo de empresa.`, "pilot_unit");
  const prod = await productionConfigs(store, ctx.companyId);
  assert(!prod.length, "O modo piloto é só para homologação: troque o ambiente fiscal para homologação (Fiscal → Configurações → Conexão e ambiente) antes de ligar.", "pilot_production");

  if (!(await loadCompanyModules(store, ctx.companyId))) await takeBaseline(store, ctx.companyId, "modo piloto");
  const doc = await loadCompanyModules(store, ctx.companyId);
  const on = enabledSet(doc);
  const keys = pilotClosure(requested, on, kind);
  const toEnable = keys.filter((k) => !on.has(k));
  const actor = `${ctx.user.name ?? ctx.user.id} (${ctx.user.id})`.slice(0, 200);
  if (toEnable.length) {
    await applyChanges(store, { companyId: ctx.companyId, changes: toEnable.map((module) => ({ module, action: "enable" as const })) }, {
      actor, actorType: "platform_admin", reason: `Modo piloto (homologação): ${reason}`.slice(0, 500), expectedVersion: doc?.version ?? null,
    });
  }

  // contrato amplo (menu e perfis): a área da unidade piloto passa a valer enquanto durar o piloto
  const contract = contractOf(company);
  const areas = [...new Set(keys.map(contractModuleOfV1Key).filter((a): a is string => Boolean(a)))];
  const added = contract ? areas.filter((a) => !contract.modules.includes(a)) : [];
  if (contract && added.length) await store.update("companies", company.id, { contract: { ...contract, modules: [...contract.modules, ...added].sort(), updatedAt: nowIso(), updatedBy: `modo piloto:${ctx.user.id}` } });

  const id = pilotId(ctx.companyId);
  const before = await store.get("homologation_pilots", id);
  const active = before?.status === "active";
  const units = [...new Set([...(active ? ((before!.units as string[]) ?? []) : []), ...keys])];
  const addedAreas = [...new Set([...(active ? ((before!.addedAreas as string[]) ?? []) : []), ...added])];
  const history = [...(((before?.history as unknown[]) ?? []) as unknown[]), { at: nowIso(), action: "start", by: actor, units: keys, enabled: toEnable, reason }].slice(-50);
  const patch = { companyId: ctx.companyId, status: "active", units, addedAreas, reason, startedAt: active ? before!.startedAt : nowIso(), startedBy: active ? before!.startedBy : actor, endedAt: null, endedBy: null, history };
  let after: Doc;
  if (before) after = await store.update("homologation_pilots", id, patch);
  else {
    try {
      after = await store.create("homologation_pilots", patch, id);
    } catch (e) {
      if (!isConflict(e)) throw e;
      after = await store.update("homologation_pilots", id, patch);
    }
  }
  await audit(ctx, {
    module: "admin", action: "pilot.start", entityType: "homologation_pilot", entityId: id, reason,
    summary: `Modo piloto (homologação) ligado: ${keys.map(nameOf).join(", ")}`.slice(0, 480), before, after,
  });
  return { units, enabled: toEnable, addedAreas: added };
}

/** Encerra o modo piloto: desliga o que continua não vendável (com os dependentes); o histórico fica em consulta. */
export async function endPilot(ctx: Ctx, input: { reason: string }) {
  guard(ctx);
  const store = unscoped(ctx.store);
  const id = pilotId(ctx.companyId);
  const before = await store.get("homologation_pilots", id);
  assert(before?.status === "active", "Esta empresa não está no modo piloto.");
  const reason = (input.reason ?? "").trim();
  assert(reason.length >= 5, "Diga o motivo do encerramento (ex.: teste real concluído).");
  const stillPilot = new Set(pilotCandidates().map((c) => c.key));
  const doc = await loadCompanyModules(store, ctx.companyId);
  const on = enabledSet(doc);
  const toDisable = ((before.units as string[]) ?? []).filter((k) => stillPilot.has(k) && on.has(k));
  const actor = `${ctx.user.name ?? ctx.user.id} (${ctx.user.id})`.slice(0, 200);
  if (toDisable.length) {
    await applyChanges(store, { companyId: ctx.companyId, changes: toDisable.map((module) => ({ module, action: "disable" as const, history: "read" as const })), cascade: true }, {
      actor, actorType: "platform_admin", reason: `Fim do modo piloto: ${reason}`.slice(0, 500), expectedVersion: doc?.version ?? null,
    });
  }
  // o direito preservado que o piloto criou acaba junto: a próxima licença do Interos não religa o que foi desligado
  const pilotUnits = new Set(((before.units as string[]) ?? []).filter((k) => stillPilot.has(k)));
  const { licenseId } = await import("../licensing/license");
  const lic = await store.get("company_licenses", licenseId(ctx.companyId));
  const kept = ((lic?.preservedAccess as string[] | undefined) ?? []);
  if (lic && kept.some((k) => pilotUnits.has(k))) await store.update("company_licenses", lic.id, { preservedAccess: kept.filter((k) => !pilotUnits.has(k)) });
  // a área que só o piloto abria sai do contrato amplo (a não ser que algo ligado ainda dependa dela)
  const company = await store.get("companies", ctx.companyId);
  const contract = contractOf(company);
  const nowOn = enabledSet(await loadCompanyModules(store, ctx.companyId));
  const stillNeeded = new Set([...nowOn].map(contractModuleOfV1Key).filter(Boolean) as string[]);
  const drop = ((before.addedAreas as string[]) ?? []).filter((a) => !stillNeeded.has(a));
  if (contract && drop.length) await store.update("companies", ctx.companyId, { contract: { ...contract, modules: contract.modules.filter((m) => !drop.includes(m)), updatedAt: nowIso(), updatedBy: `fim do modo piloto:${ctx.user.id}` } });
  const history = [...(((before.history as unknown[]) ?? []) as unknown[]), { at: nowIso(), action: "end", by: actor, disabled: toDisable, reason }].slice(-50);
  const after = await store.update("homologation_pilots", id, { status: "ended", endedAt: nowIso(), endedBy: actor, history });
  await audit(ctx, {
    module: "admin", action: "pilot.end", entityType: "homologation_pilot", entityId: id, reason,
    summary: `Modo piloto encerrado${toDisable.length ? `: desligado ${toDisable.map(nameOf).join(", ")}` : ""}`.slice(0, 480), before, after,
  });
  return { disabled: toDisable };
}

/** Produção fiscal recusada enquanto durar o piloto (chamado ao gravar a configuração fiscal). */
export async function assertNoProductionDuringPilot(store: Store, companyId: string, environment: unknown) {
  if (environment !== "producao") return;
  if ((await activePilotKeys(store, companyId)).length)
    throw new BusinessError("Esta empresa está no modo piloto (homologação): a produção só depois do teste real e do fim do piloto.", "pilot_production");
}
