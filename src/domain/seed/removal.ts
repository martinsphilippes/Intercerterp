import { detId } from "@/lib/db";
import type { Doc, Filter, Store } from "@/lib/db/types";
import { COLLECTIONS } from "@/lib/db/schema";
import { unscoped } from "@/lib/db/scoped-store";
import { getFileStorage, type FileStorage } from "@/lib/core/files";
import { nowIso } from "@/lib/dates";
import { NETWORK_SCOPE } from "../network/common";

/**
 * Remoção da demonstração de uma instalação de produção (decisão do titular, 01/12/2026; regras-assumidas §54).
 *
 * A carga de demonstração (`seedDemo`) cria empresas marcadas `isDemo` — loja, escritório contábil, parceiros da rede e a
 * empresa da plataforma "(DEMO)" — com todo o movimento delas, a rede de certificação inteira (registros no escopo
 * `NETWORK_SCOPE`) e usuários `isDemo`. Em produção (`ERP_AMBIENTE=producao`) esses acessos já são recusados; esta rotina
 * tira os dados do banco.
 *
 * O que sai: todo registro de empresa de demonstração (qualquer tabela com `companyId`), os registros marcados `isDemo`
 * fora de empresa real, a rede quando ela é toda da demonstração, o conteúdo dos arquivos, os numeradores, os rastros da
 * plataforma sobre essas empresas, os usuários da demonstração (marcados `isDemo`, com e-mail da demonstração, ou criados
 * por um usuário da demonstração só em empresas da demonstração — ex.: visitantes do acesso rápido), com sessões e
 * preferências e, por último, as próprias empresas.
 * O que fica: empresas e usuários reais (dos usuários reais saem só as referências às empresas apagadas), o histórico de
 * login de pessoas reais (sem empresa), chamados da tela de login (`companyId = "public"`), conteúdo global, o registro
 * diário de funcionamento (`keepalive`) e as execuções das migrações e desta rotina (`migration_runs`).
 *
 * Segurança (falha fechada): a aplicação é recusada — nada é apagado — se algum registro de empresa real aponta para a
 * demonstração (ou o contrário), se há registro `isDemo` dentro de empresa real, se uma empresa "de demonstração" tem
 * sinal de empresa real (ligada ao Interos, implantada por ele ou com licença aplicada) ou se não sobraria nenhum
 * administrador real com acesso. "simular" (padrão) só lê e devolve o mesmo relatório.
 *
 * Retomável: com `deadline`, a aplicação para num ponto seguro (empresas por último, depois de conferir que nenhuma tabela
 * ainda tem registro delas) e devolve `done: false`; repita até `done: true`. Repetir depois de concluída não apaga nada.
 */

export type DemoRemovalMode = "simular" | "aplicar";

export interface DemoRemovalOptions {
  mode: DemoRemovalMode;
  /** quem pediu (fica no registro da execução) */
  requestedBy: string;
  /** prazo (ms desde a época): passado dele, a aplicação para num ponto seguro e devolve done=false */
  deadline?: number;
  /** armazenamento de arquivos (padrão: o da instalação) */
  files?: FileStorage;
}

export interface DemoCompanyInfo {
  id: string;
  nome: string;
  tipo: string;
  plataforma: boolean;
  ligadaAoInteros: boolean;
}

export interface RealCompanyInfo extends DemoCompanyInfo {
  criadaEm: string;
}

export interface DemoRemovalReport {
  runId: string;
  modo: DemoRemovalMode;
  /** não sobrou nada de demonstração (aplicação concluída, ou instalação já sem demonstração) */
  done: boolean;
  /** sem bloqueio: a aplicação pode rodar */
  podeAplicar: boolean;
  iniciadoEm: string;
  concluidoEm: string;
  empresas: { demonstracao: DemoCompanyInfo[]; reais: RealCompanyInfo[] };
  /** a rede de certificação inteira é da demonstração (nenhum nó de empresa real): os registros da rede saem */
  redeDemonstracao: boolean;
  usuarios: {
    /** usuários da demonstração (inclui os criados dentro dela) */
    demonstracao: number;
    /** da demonstração sem a marca `isDemo` (e-mail da demonstração, ou criados dentro dela — ex.: por visitantes do acesso rápido) */
    criadosNaDemonstracao: Array<{ id: string; nome: string }>;
    /** usuários reais que perdem as referências às empresas apagadas */
    ajustados: Array<{ id: string; nome: string; empresasRemovidas: number; ficaSemEmpresa: boolean; restricaoDeFilialMantida: boolean }>;
    /** administradores reais ativos, com credencial, que continuam com acesso */
    administradoresReais: number;
  };
  /** registros por tabela: a apagar (simulação) ou apagados (aplicação) */
  registros: Record<string, number>;
  arquivos: { conteudosRemovidos: number; falhas: number };
  /**
   * numeradores: na simulação, os das empresas e filiais da demonstração; na aplicação, também os de caixas, terminais e
   * demais registros apagados na execução
   */
  numeradores: number;
  /** registros de acesso (login) de pessoas reais que estavam na empresa de demonstração: ficam, sem empresa */
  acessosReaisMantidos: number;
  /** motivos que impedem a aplicação (nada é apagado enquanto houver algum) */
  bloqueios: string[];
  /** consequências que o titular precisa conhecer */
  avisos: string[];
  /** execução interrompida por erro (a próxima continua de onde esta parou) */
  erro?: string;
}

const BATCH = 200;
const PARALLEL = 4;
/** reserva de tempo para fechar a execução (numeradores e registro) depois do prazo */
const CLOSING_MS = 10_000;
/** e-mail dos usuários criados pela carga da demonstração */
const DEMO_EMAIL = /@demo\.intercert\.local$/i;

/** Tabelas com empresa (`companyId`): o grosso da demonstração. */
const COMPANY_TABLES = COLLECTIONS.filter((c) => c.fields.companyId).map((c) => c.id);
/** Campos que apontam para outra empresa além do dono do registro (vínculos entre empresas). */
const COMPANY_REFS: Array<[string, string]> = COLLECTIONS.filter((c) => c.fields.companyId).flatMap((c) =>
  Object.keys(c.fields)
    .filter((f) => f !== "companyId" && f.endsWith("CompanyId"))
    .map((f) => [c.id, f] as [string, string]),
);
const HAS_IS_DEMO = new Set(COLLECTIONS.filter((c) => c.fields.isDemo).map((c) => c.id));
/** mapas por empresa no cadastro do usuário ({ [companyId]: … }) */
const USER_COMPANY_MAPS = ["roleByCompany", "jobTitleByCompany", "branchIdsByCompany", "departmentByCompany", "jobFunctionByCompany"] as const;

const inList = (field: string, ids: string[]): Filter => ["eq", field, ids];
/** "campo fora do conjunto" (inclui vazio): o `ne` é seguro para nulo nos dois armazenamentos */
const notIn = (field: string, ids: string[]): Filter => ["and", ids.map((id) => ["ne", field, id] as Filter)];

async function count(store: Store, collection: string, filters: Filter[]): Promise<number> {
  return (await store.list(collection, { filters, limit: 1 })).total;
}

async function all(store: Store, collection: string, filters: Filter[] = []): Promise<Doc[]> {
  const out: Doc[] = [];
  for (let offset = 0; ; offset += 500) {
    const page = await store.list(collection, { filters, limit: 500, offset, total: false });
    out.push(...page.items);
    if (page.items.length < 500) return out;
  }
}

/** Partes de um texto que podem ser ids (chaves de numeradores): comparação exata, nunca por trecho. */
function tokens(text: string): string[] {
  return text.split(/[^A-Za-z0-9_-]+/).filter(Boolean);
}

/**
 * Usuários da demonstração: marcados `isDemo`; com e-mail da carga da demonstração; ou criados por um usuário da
 * demonstração (na falta de quem criou, quem convidou — o convite reenviado troca `invitedBy`). Os dois últimos só sem
 * empresa real: não têm a marca, mas são fictícios (ex.: login criado por visitante do acesso rápido usando o
 * administrador da demonstração) e não podem sobrar com senha. Nunca o administrador geral (`isAdmin`).
 * Usuário da demonstração ligado a empresa real é bloqueio: ex.: login criado na demonstração e depois vinculado pelo
 * Interos como administrador de uma empresa real — a senha pode ter sido definida por um visitante.
 */
export function demoUserIds(users: Doc[], demoCompanyIds: Set<string>, realCompanyIds: Set<string>): { ids: Set<string>; unflagged: Doc[]; removalOrder: Doc[]; linkedToReal: Doc[] } {
  const hasReal = (u: Doc) => (u.companyIds ?? []).some((id: string) => realCompanyIds.has(id));
  const creatorOf = (u: Doc): string | undefined => u.createdBy || u.invitedBy || undefined;
  const flagged = new Set(users.filter((u) => u.isDemo === true).map((u) => u.id));
  const byEmail = users.filter((u) => !flagged.has(u.id) && u.isAdmin !== true && DEMO_EMAIL.test(String(u.email ?? "")));
  const ids = new Set([...flagged, ...byEmail.map((u) => u.id)]);
  const found: Doc[] = [];
  for (let changed = true; changed; ) {
    changed = false;
    for (const u of users) {
      if (ids.has(u.id) || u.isAdmin === true) continue;
      const creator = creatorOf(u);
      if (creator && ids.has(creator)) {
        ids.add(u.id);
        found.push(u);
        changed = true;
      }
    }
  }
  const linkedToReal = users.filter((u) => ids.has(u.id) && hasReal(u));
  for (const u of linkedToReal) ids.delete(u.id);
  // ordem de exclusão: quem foi criado por último sai primeiro e os marcados por último — numa execução interrompida,
  // quem criou continua existindo e a próxima execução ainda reconhece o que ele criou
  const removalOrder = [...found.reverse(), ...byEmail, ...users.filter((u) => flagged.has(u.id))].filter((u) => ids.has(u.id));
  return { ids, unflagged: users.filter((u) => ids.has(u.id) && u.isDemo !== true), removalOrder, linkedToReal };
}

interface UserAdjustment {
  patch: Record<string, unknown>;
  info: DemoRemovalReport["usuarios"]["ajustados"][number];
}

/** Ajuste de um usuário real: tira as referências às empresas, filiais e perfis da demonstração. */
function userAdjustment(u: Doc, demoSet: Set<string>, demoBranchIds: Set<string>, demoRoleIds: Set<string>): UserAdjustment | null {
  const patch: Record<string, unknown> = {};
  const companyIds: string[] = u.companyIds ?? [];
  const keptCompanies = companyIds.filter((id) => !demoSet.has(id));
  if (keptCompanies.length !== companyIds.length) patch.companyIds = keptCompanies;
  // lista antiga de filiais: vazia quer dizer TODAS. Se ela só tinha filiais da demonstração e alguma empresa que fica
  // depende dela (sem atribuição própria), esvaziá-la ampliaria o acesso — fica como está (sem filial liberada)
  const branchIds: string[] = u.branchIds ?? [];
  const keptBranches = branchIds.filter((id) => !demoBranchIds.has(id));
  const dependsOnList = u.isAdmin !== true && keptCompanies.some((c) => !Array.isArray(u.branchIdsByCompany?.[c]));
  const restricaoDeFilialMantida = branchIds.length > 0 && keptBranches.length === 0 && dependsOnList;
  if (keptBranches.length !== branchIds.length && !restricaoDeFilialMantida) patch.branchIds = keptBranches;
  for (const key of USER_COMPANY_MAPS) {
    const map = u[key];
    if (map && typeof map === "object" && Object.keys(map).some((id) => demoSet.has(id))) patch[key] = Object.fromEntries(Object.entries(map).filter(([id]) => !demoSet.has(id)));
  }
  if (u.roleId && demoRoleIds.has(u.roleId)) patch.roleId = null;
  if (!Object.keys(patch).length && !restricaoDeFilialMantida) return null;
  return {
    patch,
    info: { id: u.id, nome: String(u.name ?? u.id), empresasRemovidas: companyIds.length - keptCompanies.length, ficaSemEmpresa: u.isAdmin !== true && companyIds.length > 0 && keptCompanies.length === 0, restricaoDeFilialMantida },
  };
}

export async function removeDemo(input: Store, opts: DemoRemovalOptions): Promise<DemoRemovalReport> {
  const store = unscoped(input);
  const apply = opts.mode === "aplicar";
  const deadline = opts.deadline ?? Infinity;
  const late = () => Date.now() > deadline - CLOSING_MS;
  const iniciadoEm = nowIso();
  const runId = detId("rdemo", iniciadoEm, opts.mode);
  const registros: Record<string, number> = {};
  const add = (collection: string, n: number) => {
    if (n) registros[collection] = (registros[collection] ?? 0) + n;
  };
  const bloqueios: string[] = [];
  const avisos: string[] = [];
  const arquivos = { conteudosRemovidos: 0, falhas: 0 };
  let numeradores = 0;
  let acessosReaisMantidos = 0;

  // ── 1) o que é demonstração e o que é real
  const companies = await all(store, "companies");
  const demoCompanies = companies.filter((c) => c.isDemo === true);
  const realCompanies = companies.filter((c) => c.isDemo !== true);
  const demoIds = demoCompanies.map((c) => c.id);
  const realIds = realCompanies.map((c) => c.id);
  const demoSet = new Set(demoIds);
  const info = (c: Doc): DemoCompanyInfo => ({ id: c.id, nome: String(c.tradeName || c.name || c.id), tipo: String(c.kind ?? "retail"), plataforma: c.isPlatform === true, ligadaAoInteros: Boolean(c.interosAccountId) });
  const empresas = { demonstracao: demoCompanies.map(info), reais: realCompanies.map((c) => ({ ...info(c), criadaEm: String(c.createdAt ?? "") })) };

  const users = await all(store, "users");
  const realSet = new Set(realIds);
  const demo = demoUserIds(users, demoSet, realSet);
  const demoUsers = users.filter((u) => demo.ids.has(u.id));
  const realUsers = users.filter((u) => !demo.ids.has(u.id));
  // o login fica registrado na primeira empresa da lista da pessoa: o histórico de acesso de quem é real não é demonstração
  const realLogins: Filter[] | null = demoIds.length && realUsers.length ? [["eq", "entityType", "login"], inList("companyId", demoIds), inList("userId", realUsers.map((u) => u.id))] : null;
  const administradoresReais = realUsers.filter((u) => u.isAdmin === true && u.authId && u.status === "active" && !u.loginDisabled).length;

  // nada de demonstração: execução vazia (repetir depois de concluída)
  const nothingLeft = demoIds.length === 0 && demoUsers.length === 0;

  // rede da demonstração: há demonstração, nenhum nó é de empresa real (dono do nó ou empresa do nó) e nenhuma empresa
  // real é a plataforma (a plataforma real pode ter a rede configurada antes do primeiro parceiro)
  const realNodes = realIds.length ? (await count(store, "cert_network_nodes", [inList("companyId", realIds)])) + (await count(store, "cert_network_nodes", [inList("nodeCompanyId", realIds)])) : 0;
  const redeDemonstracao = demoIds.length > 0 && realNodes === 0 && !realCompanies.some((c) => c.isPlatform === true);
  /** escopos que saem inteiros */
  const scope = redeDemonstracao ? [...demoIds, NETWORK_SCOPE] : demoIds;
  /** registros do escopo que saem (o registro diário de funcionamento fica no escopo da plataforma e não é da rede) */
  const inScope = (c: string): Filter[] => (c === "settings" && redeDemonstracao ? [inList("companyId", scope), ["ne", "key", "keepalive"]] : [inList("companyId", scope)]);
  /** marcados como demonstração fora de empresa real (sem empresa, chamados públicos, empresa que já não existe) */
  const strayDemo: Filter[] = [["eq", "isDemo", true], notIn("companyId", [...scope, ...realIds])];

  // filiais e perfis das empresas de demonstração (para os ajustes dos usuários reais)
  const demoBranches = demoIds.length ? await all(store, "branches", [inList("companyId", demoIds)]) : [];
  const demoBranchIds = new Set(demoBranches.map((b) => b.id));
  const demoRoleIds = new Set(demoIds.length ? (await all(store, "roles", [inList("companyId", demoIds)])).map((r) => r.id) : []);

  // ── 2) bloqueios (falha fechada)
  if (!nothingLeft) {
    if (administradoresReais === 0) bloqueios.push("Nenhum administrador real ativo (com senha) sobraria: a instalação ficaria sem quem a administre. Crie o administrador geral (?step=owner) antes.");
    // usuário da demonstração (marcado, e-mail da demonstração ou criado dentro dela) ligado a empresa real
    if (demo.linkedToReal.length)
      bloqueios.push(`Usuário(s) da demonstração ligado(s) a empresa real (${demo.linkedToReal.map((u) => String(u.name ?? u.id)).join(", ")}): a senha pode ter sido definida durante a demonstração. Redefina a senha e confira o vínculo antes.`);
    // empresa "de demonstração" com sinal de empresa real: a demonstração nunca é ligada nem implantada pelo Interos
    for (const c of demoCompanies) if (c.interosAccountId) bloqueios.push(`Empresa de demonstração ligada ao Interos (${info(c).nome}): pode ser uma empresa real marcada por engano.`);
    if (demoIds.length) {
      const provisioned = await count(store, "tenant_provisionings", [inList("targetCompanyId", demoIds)]);
      if (provisioned) bloqueios.push(`tenant_provisionings: ${provisioned} implantação(ões) do Interos apontam para empresa de demonstração (empresa real marcada por engano?).`);
      const licensed = await count(store, "company_licenses", [inList("companyId", demoIds), ["gt", "licenseVersion", 0]]);
      if (licensed) bloqueios.push(`company_licenses: ${licensed} licença(s) aplicada(s) pelo Interos em empresa de demonstração (empresa real marcada por engano?).`);
    }
    for (const c of COMPANY_TABLES) {
      // demonstração dentro de empresa real
      if (HAS_IS_DEMO.has(c) && realIds.length) {
        const n = await count(store, c, [["eq", "isDemo", true], inList("companyId", realIds)]);
        if (n) bloqueios.push(`${c}: ${n} registro(s) marcados como demonstração dentro de empresa real.`);
      }
    }
    for (const [c, field] of COMPANY_REFS) {
      // registro real apontando para empresa de demonstração (ficaria órfão)
      if (demoIds.length) {
        const outside = await all(store, c, [inList(field, demoIds), notIn("companyId", scope)]);
        const real = outside.filter((r) => r.isDemo !== true || realIds.includes(r.companyId));
        if (real.length) bloqueios.push(`${c}.${field}: ${real.length} registro(s) de fora da demonstração apontam para empresa de demonstração.`);
      }
      // registro da demonstração apontando para empresa real (apagá-lo tiraria dado de que a empresa real depende)
      if (realIds.length && scope.length) {
        const n = await count(store, c, [inList("companyId", scope), inList(field, realIds)]);
        if (n) bloqueios.push(`${c}.${field}: ${n} registro(s) da demonstração apontam para empresa real.`);
      }
    }
    if (demoIds.length && realIds.length) {
      const mixed = (await all(store, "company_relations", [["or", [inList("fromCompanyId", demoIds), inList("toCompanyId", demoIds)]]])).filter((r) => realIds.includes(r.fromCompanyId) || realIds.includes(r.toCompanyId));
      if (mixed.length) bloqueios.push(`company_relations: ${mixed.length} vínculo(s) entre empresa real e empresa de demonstração.`);
    }
  }

  // ── 3) avisos (consequências)
  const plataforma = demoCompanies.find((c) => c.isPlatform === true);
  if (plataforma && !realCompanies.some((c) => c.isPlatform === true))
    avisos.push(`A empresa da plataforma (${info(plataforma).nome}) é da demonstração: depois da remoção não há empresa da plataforma — a rede de certificação e a equipe de certificação ficam sem efeito (e as configurações delas voltam ao padrão) até a Intercert real ser cadastrada e marcada como plataforma.`);
  if (demoIds.length && realCompanies.length === 0)
    avisos.push("Não sobra nenhuma empresa: ninguém entra no ERP até o Interos implantar a primeira empresa contratante (o login explica isso na tela).");
  if (demo.unflagged.length)
    avisos.push(`${demo.unflagged.length} usuário(s) da demonstração sem a marca de demonstração (e-mail da demonstração ou criados dentro dela) também saem: ${demo.unflagged.map((u) => String(u.name ?? u.id)).join(", ")}.`);

  // ajustes dos usuários reais (referências às empresas, filiais e perfis apagados)
  const adjustments = realUsers.flatMap((u) => {
    const a = userAdjustment(u, demoSet, demoBranchIds, demoRoleIds);
    return a ? [{ user: u, ...a }] : [];
  });
  const semEmpresa = adjustments.filter((a) => a.info.ficaSemEmpresa);
  if (semEmpresa.length) avisos.push(`${semEmpresa.length} usuário(s) real(is) ficam sem empresa (${semEmpresa.map((a) => a.info.nome).join(", ")}): não entram até serem vinculados a uma empresa real.`);
  const semFilial = adjustments.filter((a) => a.info.restricaoDeFilialMantida);
  if (semFilial.length) avisos.push(`${semFilial.length} usuário(s) real(is) só tinham filiais da demonstração liberadas (${semFilial.map((a) => a.info.nome).join(", ")}): continuam sem filial liberada nas empresas reais até o administrador definir as filiais deles.`);

  const finish = async (done: boolean, status: string, erro?: string): Promise<DemoRemovalReport> => {
    if (arquivos.falhas) avisos.push(`${arquivos.falhas} arquivo(s) da demonstração não saíram do armazenamento (ex.: Blob desconectado): os registros deles ficam e as empresas não saem até isso ser resolvido.`);
    const report: DemoRemovalReport = {
      runId, modo: opts.mode, done, podeAplicar: bloqueios.length === 0, iniciadoEm, concluidoEm: nowIso(), empresas, redeDemonstracao,
      usuarios: { demonstracao: demoUsers.length, criadosNaDemonstracao: demo.unflagged.map((u) => ({ id: u.id, nome: String(u.name ?? u.id) })), ajustados: adjustments.map((a) => a.info), administradoresReais },
      registros, arquivos, numeradores, acessosReaisMantidos, bloqueios, avisos, ...(erro ? { erro } : {}),
    };
    await store.create("migration_runs", { kind: "remocao-demonstracao", mode: opts.mode, status, startedAt: iniciadoEm, finishedAt: report.concluidoEm, report, requestedBy: opts.requestedBy }, runId).catch(() => undefined);
    // resumo nos registros da função (sem nomes): conferência da execução pelos logs
    const total = Object.values(registros).reduce((a, b) => a + b, 0);
    console.info(`[remocao-demonstracao] ${opts.mode} ${status}: ${demoIds.length} empresa(s) de demonstração, ${realIds.length} real(is), ${total} registro(s), ${numeradores} numerador(es), ${bloqueios.length} bloqueio(s)${erro ? `, erro: ${erro}` : ""}`);
    return report;
  };

  // nada a fazer (instalação sem demonstração, ou remoção já concluída)
  if (nothingLeft) return finish(true, "vazia");

  // ── 4) simulação (ou aplicação bloqueada): contagens do que sairia
  if (!apply || bloqueios.length) {
    if (realLogins) acessosReaisMantidos = await count(store, "audit_logs", realLogins);
    for (const c of COMPANY_TABLES) {
      add(c, (await count(store, c, inScope(c))) - (c === "audit_logs" ? acessosReaisMantidos : 0));
      if (HAS_IS_DEMO.has(c)) add(c, await count(store, c, strayDemo));
    }
    for (const [c, rows] of Object.entries(await platformRows(store, demoIds, realIds))) add(c, rows.length);
    for (const [c, filters] of userTables(demoUsers.map((u) => u.id))) if (filters) add(c, await count(store, c, filters));
    add("users", demoUsers.length);
    add("companies", demoIds.length);
    numeradores = (await countersFor(store, new Set([...demoIds, ...demoBranchIds, ...(redeDemonstracao ? [NETWORK_SCOPE] : [])]))).length;
    return finish(false, bloqueios.length ? "bloqueada" : "simulada");
  }

  // ── 5) aplicação
  const files = opts.files ?? getFileStorage();
  const removed = new Set<string>([...demoIds, ...demoBranchIds, ...(redeDemonstracao ? [NETWORK_SCOPE] : [])]);
  let complete = true;

  /** apaga, em lotes, tudo o que o filtro alcança; devolve false se o prazo acabou antes */
  const drain = async (collection: string, filters: Filter[]): Promise<boolean> => {
    let last = "";
    for (;;) {
      if (late()) return false;
      const page = (await store.list(collection, { filters, limit: BATCH, total: false })).items;
      if (!page.length) return true;
      if (page[0].id === last) throw new Error(`Remoção da demonstração: ${collection}/${last} não foi apagado (sem progresso).`);
      last = page[0].id;
      for (let i = 0; i < page.length; i += PARALLEL) {
        await Promise.all(
          page.slice(i, i + PARALLEL).map(async (row) => {
            if ((await store.delete(collection, row.id)) !== false) add(collection, 1);
            removed.add(row.id);
          }),
        );
      }
    }
  };

  /** conteúdo do arquivo; falhou, o registro fica para a próxima execução (sem ele, o conteúdo ficaria sem dono) */
  const removeContent = async (row: Doc): Promise<boolean> => {
    if (!row.storageId || !row.bucket) return true;
    try {
      await files.remove(String(row.bucket), String(row.storageId));
      arquivos.conteudosRemovidos++;
      return true;
    } catch (e) {
      arquivos.falhas++;
      console.warn(`[remocao-demonstracao] conteúdo de files/${row.id} não removido`, (e as Error)?.message ?? e);
      return false;
    }
  };

  /** arquivos: conteúdo e depois o registro; os que falham ficam (e a execução não termina) */
  const drainFiles = async (filters: Filter[]): Promise<boolean> => {
    let kept = 0;
    for (;;) {
      if (late()) return false;
      const page = (await store.list("files", { filters, limit: BATCH, offset: kept, total: false })).items;
      if (!page.length) return kept === 0;
      for (const row of page) {
        if (!(await removeContent(row))) {
          kept++;
          continue;
        }
        if ((await store.delete("files", row.id)) !== false) add("files", 1);
        removed.add(row.id);
      }
    }
  };

  /** numeradores das empresas, filiais e registros apagados NESTA execução (caixas, terminais, lotes…) */
  const dropCounters = async () => {
    for (const counter of await countersFor(store, removed)) if ((await store.delete("counters", counter.id)) !== false) numeradores++;
  };

  try {
    // usuários primeiro (filiais e perfis ainda existem para o ajuste). Cada usuário real é relido na hora: o ajuste não
    // desfaz uma alteração feita depois da leitura inicial (ex.: vínculo novo pelo Interos)
    for (const a of adjustments) {
      const fresh = await store.get("users", a.user.id);
      if (!fresh) continue;
      const now = userAdjustment(fresh, demoSet, demoBranchIds, demoRoleIds);
      if (now && Object.keys(now.patch).length) await store.update("users", fresh.id, now.patch);
    }
    // o usuário da demonstração só sai depois das sessões e preferências dele — sem ele, a próxima execução não as acharia
    for (const [c, filters] of userTables(demoUsers.map((u) => u.id))) if (filters && !(await drain(c, filters))) complete = false;
    // cada um relido na hora: quem virou administrador ou ganhou empresa real durante a execução fica, e a exclusão
    // dos usuários para ali — quem o criou (mais adiante na ordem) continua existindo, e a próxima execução o reconhece
    // e mostra o bloqueio
    if (complete) {
      for (const u of demo.removalOrder) {
        const fresh = await store.get("users", u.id);
        if (!fresh) continue;
        if (fresh.isAdmin === true || (fresh.companyIds ?? []).some((id: string) => realSet.has(id))) {
          complete = false;
          break;
        }
        if ((await store.delete("users", u.id)) !== false) add("users", 1);
      }
    }

    // histórico de acesso de pessoas reais: fica, sem empresa (antes de apagar o registro de auditoria da demonstração)
    if (complete && realLogins) {
      for (let last = ""; !late(); ) {
        const page = (await store.list("audit_logs", { filters: realLogins, limit: BATCH, total: false })).items;
        if (!page.length) break;
        if (page[0].id === last) throw new Error(`Remoção da demonstração: audit_logs/${last} não foi atualizado (sem progresso).`);
        last = page[0].id;
        for (const row of page) await store.update("audit_logs", row.id, { companyId: null });
        acessosReaisMantidos += page.length;
      }
      if (late()) complete = false;
    }

    if (complete && !((await drainFiles(inScope("files"))) && (await drainFiles(strayDemo)))) complete = false;

    for (const c of complete ? COMPANY_TABLES : []) {
      if (c === "files") continue;
      if (!(await drain(c, inScope(c))) || (HAS_IS_DEMO.has(c) && !(await drain(c, strayDemo)))) {
        complete = false;
        break;
      }
    }

    if (complete) {
      for (const [c, rows] of Object.entries(await platformRows(store, demoIds, realIds))) {
        for (const r of rows) if ((await store.delete(c, r.id)) !== false) add(c, 1);
      }
    }

    await dropCounters();

    // empresas por último: enquanto existirem, a próxima execução sabe o que é demonstração. Antes, a conferência de
    // que nenhuma tabela ainda tem registro delas (uma rotina agendada pode ter gravado algo durante a remoção)
    if (complete) {
      for (const c of COMPANY_TABLES) {
        if (late() || (await count(store, c, inScope(c))) > 0) {
          complete = false;
          break;
        }
      }
    }
    if (complete && !late()) {
      for (const c of demoCompanies) if ((await store.delete("companies", c.id)) !== false) add("companies", 1);
      return await finish(true, "aplicada");
    }
    return await finish(false, "parcial");
  } catch (e) {
    // a próxima execução não acharia os numeradores dos registros já apagados nesta: saem agora; e a falha fica registrada
    await dropCounters().catch(() => undefined);
    await finish(false, "falhou", String((e as Error)?.message ?? e)).catch(() => undefined);
    throw e;
  }
}

/** Sessões, logins em duas etapas pendentes e preferências dos usuários de demonstração. */
function userTables(userIds: string[]): Array<[string, Filter[] | null]> {
  const f: Filter[] | null = userIds.length ? [inList("userId", userIds)] : null;
  return [
    ["sessions", f],
    ["auth_challenges", f],
    ["user_prefs", f],
  ];
}

/** Rastros da plataforma sobre as empresas de demonstração (tabelas sem `companyId`). */
async function platformRows(store: Store, demoIds: string[], realIds: string[]): Promise<Record<string, Doc[]>> {
  if (!demoIds.length) return {};
  const demo = new Set(demoIds);
  const real = new Set(realIds);
  const out: Record<string, Doc[]> = {};
  out.service_requests = await all(store, "service_requests", [inList("targetCompanyId", demoIds)]);
  // vínculo com uma empresa real é bloqueio (passo 2); aqui só os dois lados de demonstração ou sem a outra ponta
  out.company_relations = (await all(store, "company_relations", [["or", [inList("fromCompanyId", demoIds), inList("toCompanyId", demoIds)]]])).filter((r) => !real.has(r.fromCompanyId) && !real.has(r.toCompanyId));
  out.tenancy_reviews = (await all(store, "tenancy_reviews")).filter((r) => demo.has(r.resolvedCompanyId) || (Array.isArray(r.candidates) && r.candidates.length > 0 && r.candidates.every((c: string) => demo.has(c))));
  // observação que envolve empresa real é trilha de segurança: fica
  out.tenancy_violations = (await all(store, "tenancy_violations", [["or", [inList("scopeCompanyId", demoIds), inList("targetCompanyId", demoIds)]]])).filter((r) => !real.has(r.scopeCompanyId) && !real.has(r.targetCompanyId));
  return out;
}

/** Numeradores cuja chave tem como parte um id removido (ex.: "sale:<empresa>", "rps:<filial>", "cash:<terminal>"). */
async function countersFor(store: Store, ids: Set<string>): Promise<Doc[]> {
  if (!ids.size) return [];
  return (await all(store, "counters")).filter((c) => tokens(String(c.key ?? "")).some((t) => ids.has(t)));
}
