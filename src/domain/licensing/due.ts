import { unscoped } from "@/lib/db/scoped-store";
import type { Store } from "@/lib/db/types";
import { BusinessError } from "@/lib/core/errors";

/**
 * Transições vencidas aplicadas NA HORA (correção 3 da homologação com o Interos).
 *
 * Fim de teste e de carência, ativação e suspensão agendadas, fim de vigência, operações de módulos agendadas e
 * desligamentos em conclusão não esperam a rotina diária. A primeira requisição da empresa depois do instante aplica:
 * tela, ação, vitrine ou leitura do Interos (licença, sincronização, histórico, módulos). A rotina diária continua como
 * rede de segurança para empresas sem movimento.
 *
 * Nunca derruba a requisição. Com outra aplicação em andamento (`license_busy`), espera a trava por até 2 s e relê:
 * duas leituras juntas (duas abas, o Interos e uma tela) saem as duas com o estado novo, e a transição é aplicada uma
 * vez só (achado da rodada final, D+2). Se a trava não sair a tempo, ou com qualquer falha, segue com o estado gravado
 * e a próxima requisição tenta de novo.
 */
const DRAIN_CHECK_MS = 5 * 60_000;
const drainChecked = new Map<string, number>();
const BUSY_STEP_MS = 100;
let busyWaitMs = 2_000;

/** Aplica a licença vencida; com a trava ocupada, tenta de novo a cada 100 ms até o limite (a contagem não usa o relógio). */
async function maintainWhenFree(base: Store, companyId: string, now: Date) {
  const { maintainLicense } = await import("./license");
  const tries = Math.max(1, Math.ceil(busyWaitMs / BUSY_STEP_MS));
  for (let i = 1; ; i++) {
    try {
      return await maintainLicense(base, companyId, now);
    } catch (e) {
      if (!(e instanceof BusinessError && e.code === "license_busy") || i > tries) throw e;
    }
    await new Promise((resolve) => setTimeout(resolve, BUSY_STEP_MS));
  }
}

export async function applyDueTransitions(store: Store, companyId: string, now = new Date()): Promise<{ license: boolean; operations: boolean; drains: boolean }> {
  const out = { license: false, operations: false, drains: false };
  if (!companyId) return out;
  const base = unscoped(store);
  try {
    const { licenseId } = await import("./license");
    const lic = await base.get("company_licenses", licenseId(companyId));
    if (lic?.nextTransitionAt && Date.parse(lic.nextTransitionAt) <= now.getTime()) {
      await maintainWhenFree(base, companyId, now);
      out.license = true;
    }
    const due = await base.list("module_operations", { filters: [["eq", "companyId", companyId], ["eq", "status", "scheduled"], ["lte", "scheduledFor", now.toISOString()]], limit: 1 });
    if (due.items.length) {
      const { runModulesMaintenance } = await import("../modules/operations");
      await runModulesMaintenance(base, companyId);
      out.operations = true;
    }
    // desligamento em conclusão (drain): confere as pendências no máximo a cada 5 min por empresa e instância
    const last = drainChecked.get(companyId) ?? 0;
    if (now.getTime() - last >= DRAIN_CHECK_MS) {
      const doc = await base.get("company_modules", (await import("@/lib/modules/access")).companyModulesId(companyId));
      const draining = Object.values((doc?.modules ?? {}) as Record<string, { state?: string }>).some((e) => e.state === "draining" || e.state === "scheduled_off");
      drainChecked.set(companyId, now.getTime());
      if (draining) {
        const { finalizePendingDeactivations } = await import("../modules/changes");
        out.drains = (await finalizePendingDeactivations(base, companyId)).finalized.length > 0;
      }
    }
  } catch (e) {
    if (!(e instanceof BusinessError && e.code === "license_busy")) console.warn(`[licença] transição vencida não aplicada agora (${companyId}): ${(e as Error)?.message ?? e}`);
  }
  return out;
}

/**
 * Transições vencidas de VÁRIAS empresas de uma vez (listas do Interos, como `GET /api/interos/v2/companies`): sem esperar a rotina diária, mesmo para a empresa que ninguém abriu. Só toca as
 * empresas com algo vencido (licença com `nextTransitionAt` passado ou operação agendada vencida).
 */
export async function applyDueTransitionsForAll(store: Store, onlyCompanyIds: string[] | null = null, now = new Date()): Promise<number> {
  const base = unscoped(store);
  const iso = now.toISOString();
  const scope = onlyCompanyIds ? [["eq", "companyId", onlyCompanyIds] as any] : [];
  const { listAll } = await import("@/lib/db");
  // o banco compara o texto gravado. Desde 14/12 o instante é gravado em UTC; valores mais antigos podem ter fuso
  // (`…-03:00`). A busca vai até 14 h à frente (o maior fuso) e o instante de cada um decide: nenhuma vencida fica de fora
  const ahead = new Date(now.getTime() + MAX_UTC_OFFSET_MS).toISOString();
  const [candidates, ops] = await Promise.all([
    listAll(base, "company_licenses", { filters: [["notNull", "nextTransitionAt"], ["lte", "nextTransitionAt", ahead], ...scope] }),
    listAll(base, "module_operations", { filters: [["eq", "status", "scheduled"], ["lte", "scheduledFor", iso], ...scope] }),
  ]);
  const lics = candidates.filter((l) => Date.parse(String(l.nextTransitionAt)) <= now.getTime());
  const due = [...new Set([...lics.map((l) => l.companyId as string), ...ops.map((o) => o.companyId as string)].filter(Boolean))];
  for (const companyId of due) await applyDueTransitions(base, companyId, now);
  return due.length;
}

/** Maior fuso horário (+14:00): limite da busca por texto de `nextTransitionAt` gravado com fuso. */
const MAX_UTC_OFFSET_MS = 14 * 3_600_000;

/** Só para testes: esquece quando os desligamentos em conclusão foram conferidos. */
export function resetDueTransitionChecks() {
  drainChecked.clear();
}

/** Só para testes: muda a espera pela trava ocupada (padrão 2 s). Devolve o valor anterior. */
export function setLicenseBusyWaitForTests(ms: number): number {
  const before = busyWaitMs;
  busyWaitMs = ms;
  return before;
}
