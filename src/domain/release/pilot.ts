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
import { applyChanges, simulateChanges } from "../modules/changes";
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

/** A empresa está no modo piloto (mesmo que nenhuma unidade tenha sido ligada por ele)? */
export async function pilotActive(store: Store, companyId: string): Promise<boolean> {
  if (!companyId) return false;
  const p = await unscoped(store).get("homologation_pilots", pilotId(companyId)).catch(() => null);
  return p?.status === "active";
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

const PRODUCTION_MSG = "O modo piloto é só para homologação: troque o ambiente fiscal para homologação (Fiscal → Configurações → Conexão e ambiente) antes de ligar.";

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
  const { assertCreationFinished } = await import("../modules/company-setup");
  await assertCreationFinished(store, ctx.companyId);
  const reason = (input.reason ?? "").trim();
  assert(reason.length >= 5, "Diga o motivo do piloto (ex.: teste real do MDF-e na filial matriz).");
  const kind = (company.kind as string | undefined) ?? "retail";
  const candidates = pilotCandidates(kind);
  const requested = [...new Set((input.codes ?? []).map((c) => candidates.find((x) => x.code === c || x.key === c)?.key ?? c))];
  assert(requested.length > 0, "Escolha pelo menos uma unidade.");
  for (const k of requested) assert(candidates.some((c) => c.key === k), `${nameOf(k)} não pode entrar no modo piloto: só unidades ainda não vendáveis deste tipo de empresa.`, "pilot_unit");
  assert(!(await productionConfigs(store, ctx.companyId)).length, PRODUCTION_MSG, "pilot_production");
  const actor = `${ctx.user.name ?? ctx.user.id} (${ctx.user.id})`.slice(0, 200);
  const { withLicenseLock } = await import("../licensing/license");
  // mesma trava da licença do Interos: um retrato aplicado ao mesmo tempo nunca vê o piloto pela metade
  return withLicenseLock(store, ctx.companyId, async () => {
    if (!(await loadCompanyModules(store, ctx.companyId))) await takeBaseline(store, ctx.companyId, "modo piloto");
    const doc = await loadCompanyModules(store, ctx.companyId);
    const on = enabledSet(doc);
    const keys = pilotClosure(requested, on, kind);
    // só o que o piloto LIGA é dele: unidade que a empresa já tinha (direito preservado) nunca é desligada no fim
    const toEnable = keys.filter((k) => !on.has(k));

    // 1) o registro do piloto vem antes da habilitação: quem grava a configuração fiscal em produção ao mesmo tempo
    //    vê o piloto (e desfaz); e aqui a produção é conferida de novo depois de gravar
    const id = pilotId(ctx.companyId);
    const before = await store.get("homologation_pilots", id);
    const active = before?.status === "active";
    const contract = contractOf(company);
    const areas = [...new Set(toEnable.map(contractModuleOfV1Key).filter((a): a is string => Boolean(a)))];
    const added = contract ? areas.filter((a) => !contract.modules.includes(a)) : [];
    const units = [...new Set([...(active ? ((before!.units as string[]) ?? []) : []), ...toEnable])];
    const addedAreas = [...new Set([...(active ? ((before!.addedAreas as string[]) ?? []) : []), ...added])];
    const history = [...(((before?.history as unknown[]) ?? []) as unknown[]), { at: nowIso(), action: "start", by: actor, requested, enabled: toEnable, alreadyOn: keys.filter((k) => on.has(k)), reason }].slice(-50);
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
    const undo = async () => {
      if (before) await store.update("homologation_pilots", id, { status: before.status, units: before.units, addedAreas: before.addedAreas, reason: before.reason, startedAt: before.startedAt, startedBy: before.startedBy, endedAt: before.endedAt ?? null, endedBy: before.endedBy ?? null, history: before.history });
      else await store.delete("homologation_pilots", id);
    };
    try {
      assert(!(await productionConfigs(store, ctx.companyId)).length, PRODUCTION_MSG, "pilot_production");
      if (toEnable.length) {
        await applyChanges(store, { companyId: ctx.companyId, changes: toEnable.map((module) => ({ module, action: "enable" as const })) }, {
          actor, actorType: "platform_admin", reason: `Modo piloto (homologação): ${reason}`.slice(0, 500), expectedVersion: doc?.version ?? null,
        });
      }
    } catch (e) {
      await undo();
      throw e;
    }
    // 2) contrato amplo (menu e perfis): a área da unidade piloto passa a valer enquanto durar o piloto
    if (contract && added.length) await store.update("companies", company.id, { contract: { ...contract, modules: [...contract.modules, ...added].sort(), updatedAt: nowIso(), updatedBy: `modo piloto:${ctx.user.id}` } });
    await audit(ctx, {
      module: "admin", action: "pilot.start", entityType: "homologation_pilot", entityId: id, reason,
      summary: `Modo piloto (homologação) ligado: ${toEnable.length ? toEnable.map(nameOf).join(", ") : "nenhuma unidade nova (já estavam ligadas)"}`.slice(0, 480), before, after,
    });
    return { units, enabled: toEnable, alreadyOn: keys.filter((k) => on.has(k)), addedAreas: added };
  });
}

/**
 * Encerra o modo piloto: desliga o que o piloto ligou e continua não vendável; o histórico fica em consulta. Recusa
 * enquanto uma unidade VENDÁVEL (do contrato) depender do que seria desligado — o Interos tira antes; desligar em
 * silêncio deixaria o contrato e o ERP divergentes e toda licença seguinte recusada.
 */
export async function endPilot(ctx: Ctx, input: { reason: string }) {
  guard(ctx);
  const store = unscoped(ctx.store);
  const id = pilotId(ctx.companyId);
  const first = await store.get("homologation_pilots", id);
  assert(first?.status === "active", "Esta empresa não está no modo piloto.");
  const reason = (input.reason ?? "").trim();
  assert(reason.length >= 5, "Diga o motivo do encerramento (ex.: teste real concluído).");
  const company = await store.get("companies", ctx.companyId);
  const stillPilot = new Set(pilotCandidates((company?.kind as string | undefined) ?? "retail").map((c) => c.key));
  const actor = `${ctx.user.name ?? ctx.user.id} (${ctx.user.id})`.slice(0, 200);
  const { withLicenseLock, licenseId } = await import("../licensing/license");
  return withLicenseLock(store, ctx.companyId, async () => {
    const before = await store.get("homologation_pilots", id);
    assert(before?.status === "active", "Esta empresa não está no modo piloto.");
    const doc = await loadCompanyModules(store, ctx.companyId);
    const on = enabledSet(doc);
    const pilotUnits = ((before.units as string[]) ?? []).filter((k) => stillPilot.has(k));
    const toDisable = pilotUnits.filter((k) => on.has(k));
    const changes = toDisable.map((module) => ({ module, action: "disable" as const, history: "read" as const }));
    let cascaded: string[] = [];
    if (changes.length) {
      const sim = await simulateChanges(store, { companyId: ctx.companyId, changes, cascade: true }, doc);
      cascaded = sim.impacts.filter((i) => i.cascadedFrom).map((i) => i.module);
      const blockers = cascaded.filter((k) => !stillPilot.has(k));
      if (blockers.length)
        throw new BusinessError(`Antes de encerrar, peça ao Interos para desligar ${blockers.map(nameOf).join(", ")}: depende de ${[...new Set(sim.impacts.filter((i) => blockers.includes(i.module)).map((i) => nameOf(i.cascadedFrom!)))].join(", ")}, que está só no piloto.`, "pilot_dependents");
      await applyChanges(store, { companyId: ctx.companyId, changes, cascade: true }, {
        actor, actorType: "platform_admin", reason: `Fim do modo piloto: ${reason}`.slice(0, 500), expectedVersion: doc?.version ?? null,
      });
    }
    const disabled = [...toDisable, ...cascaded];
    // o direito preservado que o piloto criou acaba junto (dentro da trava da licença: a próxima não religa)
    const gone = new Set(disabled);
    const lic = await store.get("company_licenses", licenseId(ctx.companyId));
    const kept = (lic?.preservedAccess as string[] | undefined) ?? [];
    if (lic && kept.some((k) => gone.has(k))) await store.update("company_licenses", lic.id, { preservedAccess: kept.filter((k) => !gone.has(k)) });
    const history = [...(((before.history as unknown[]) ?? []) as unknown[]), { at: nowIso(), action: "end", by: actor, disabled, reason }].slice(-50);
    const after = await store.update("homologation_pilots", id, { status: "ended", endedAt: nowIso(), endedBy: actor, history });
    // contrato amplo: com licença, recalculado dela (já sem o piloto); sem licença, sai a área que só o piloto abriu
    const contract = contractOf(company);
    if (company && contract) {
      let modules: string[] | null = null;
      if ((company.contract as { source?: string }).source === "licenca") {
        const { contractedAreas } = await import("../tenancy/contracted");
        const areas = await contractedAreas(store, company);
        if (areas) modules = [...areas].sort();
      } else {
        const nowOn = enabledSet(await loadCompanyModules(store, ctx.companyId));
        const stillNeeded = new Set([...nowOn].map(contractModuleOfV1Key).filter(Boolean) as string[]);
        const drop = ((before.addedAreas as string[]) ?? []).filter((a) => !stillNeeded.has(a));
        if (drop.length) modules = contract.modules.filter((m) => !drop.includes(m));
      }
      if (modules && JSON.stringify(modules) !== JSON.stringify(contract.modules)) await store.update("companies", company.id, { contract: { ...contract, modules, updatedAt: nowIso(), updatedBy: `fim do modo piloto:${ctx.user.id}` } });
    }
    await audit(ctx, {
      module: "admin", action: "pilot.end", entityType: "homologation_pilot", entityId: id, reason,
      summary: `Modo piloto encerrado${disabled.length ? `: desligado ${disabled.map(nameOf).join(", ")}` : ""}`.slice(0, 480), before, after,
    });
    return { disabled };
  });
}

/** Produção fiscal recusada enquanto durar o piloto (chamado ao gravar a configuração fiscal). */
export async function assertNoProductionDuringPilot(store: Store, companyId: string, environment: unknown) {
  if (environment !== "producao") return;
  if (await pilotActive(store, companyId))
    throw new BusinessError("Esta empresa está no modo piloto (homologação): a produção só depois do teste real e do fim do piloto.", "pilot_production");
}
