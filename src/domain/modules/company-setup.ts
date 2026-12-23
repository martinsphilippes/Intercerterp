import { detId } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { BusinessError } from "@/lib/core/errors";
import { nowIso } from "@/lib/dates";
import { companyModulesId, loadCompanyModules } from "@/lib/modules/access";

/**
 * Criação de empresa com o controle de módulos desde o nascimento (regras-assumidas §92). A empresa e o seu registro de
 * módulos são gravados JUNTOS, com o controle aplicado e nenhum módulo (só o básico da plataforma: administração,
 * usuários). É a versão 0: "criação em andamento". A escolha dos módulos é a última etapa e grava a versão 1. Se a
 * criação parar no meio, a empresa fica com controle e só com o mínimo, e repetir o cadastro continua de onde parou.
 */
export interface CompanyControlSeed {
  actor: string;
  actorType: "provisioning" | "platform_admin";
  /** dados para retomar pela tela (o Interos retoma pela conta e não precisa deles) */
  resume?: ResumeInfo;
}

export interface ResumeInfo {
  origin: "tela" | "rede";
  /** chave dos identificadores: repetir a criação com ela reencontra os mesmos registros */
  setupKey: string;
  userId: string;
  /** rede: posição pedida; só quem repete a mesma posição retoma */
  parentNodeId?: string | null;
  level?: string | null;
}

/** Grava a empresa e o controle mínimo na mesma transação. */
export async function createControlledCompany(store: Store, data: Record<string, any>, id: string, seed: CompanyControlSeed): Promise<Doc> {
  const now = nowIso();
  return store.transaction(async (tx) => {
    const company = await tx.create("companies", data, id);
    await tx.create("company_modules", { companyId: id, mode: "enforced", version: 0, modules: {}, baselineAt: null, updatedBy: `${seed.actorType}:${seed.actor}`.slice(0, 200) }, companyModulesId(id));
    if (seed.resume)
      await tx.create("module_changes", {
        companyId: id, version: 0, operationId: null, actor: seed.actor, actorType: seed.actorType, reason: "Criação da empresa iniciada: controle aplicado e só o básico até a escolha dos módulos.",
        changes: { resume: seed.resume }, before: null, after: { mode: "enforced", modules: {} }, at: now,
      }, detId("modchg", id, 0));
    return company;
  });
}

/** Dados para retomar, se a criação desta empresa parou no meio (null = concluída, ou criada por outro caminho). */
export async function unfinishedCreation(store: Store, companyId: string): Promise<ResumeInfo | null> {
  const doc = await loadCompanyModules(store, companyId);
  if (!doc || doc.version !== 0) return null;
  const row = await store.get("module_changes", detId("modchg", companyId, 0));
  return (row?.changes as { resume?: ResumeInfo } | undefined)?.resume ?? null;
}

/**
 * Empresa do cadastro repetido cuja criação parou no meio: mesmo CNPJ ou, sem CNPJ, mesma razão social (também sem CNPJ).
 * Pode haver homônimas já concluídas: só vale a que está em andamento e que `match` aceita (quem pode retomar).
 */
export async function findResumable(store: Store, companies: Doc[], data: { cnpj: string | null; name: string }, match: (r: ResumeInfo) => boolean): Promise<{ company: Doc; info: ResumeInfo } | null> {
  const name = data.name.toLowerCase();
  for (const c of companies) {
    if (data.cnpj ? c.cnpj !== data.cnpj : c.cnpj || String(c.name ?? "").toLowerCase() !== name) continue;
    const info = await unfinishedCreation(store, c.id);
    if (info && match(info)) return { company: c, info };
  }
  return null;
}

/** Empresa pela metade não entra no piloto nem é vinculada ao Interos: primeiro a criação é concluída (senão não dá mais para retomar). */
export async function assertCreationFinished(store: Store, companyId: string) {
  // pela versão, e não pelo registro de retomada: a criação pelo Interos não grava esse registro
  if ((await loadCompanyModules(store, companyId))?.version === 0) throw new BusinessError("A criação desta empresa não terminou. Repita a criação por onde ela começou (o cadastro com o mesmo CNPJ ou o Interos) e tente de novo.", "creation_unfinished");
}
