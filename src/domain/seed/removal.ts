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
 * empresa da plataforma "(DEMO)" — com todo o movimento delas, a rede de certificação inteira (registros da rede no
 * escopo `NETWORK_SCOPE`) e usuários `isDemo`. Em produção (`ERP_AMBIENTE=producao`) esses acessos já são recusados; esta
 * rotina tira os dados do banco.
 *
 * O que sai: todo registro de empresa de demonstração (qualquer tabela com `companyId`), os registros marcados `isDemo`
 * fora de empresa real, a rede quando nenhum nó é de empresa real, o conteúdo dos arquivos, os numeradores dessas
 * empresas, os rastros da plataforma sobre elas (solicitações do Interos, vínculos, revisões e observações da
 * migração), os usuários `isDemo` (com sessões e preferências) e, por último, as próprias empresas.
 * O que fica: empresas e usuários reais (dos usuários reais saem só as referências às empresas apagadas), chamados da
 * tela de login (`companyId = "public"`), conteúdo global (sem empresa), o histórico das migrações e as execuções desta
 * rotina (`migration_runs`, tipo "remocao-demonstracao").
 *
 * Segurança (falha fechada): a aplicação é recusada — nada é apagado — se algum registro de empresa real aponta para a
 * demonstração (ou o contrário), se há registro marcado `isDemo` dentro de empresa real, ou se não sobraria nenhum
 * administrador real com acesso. "simular" (padrão) só lê e devolve o mesmo relatório.
 *
 * Retomável: com `deadline`, a aplicação para num ponto seguro (empresas por último, então a próxima chamada ainda sabe
 * o que é demonstração) e devolve `done: false`; repita até `done: true`. Repetir depois de concluída não apaga nada.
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
}

export interface RealCompanyInfo extends DemoCompanyInfo {
  criadaEm: string;
  ligadaAoInteros: boolean;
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
    demonstracao: number;
    /** usuários reais que perdem as referências às empresas apagadas */
    ajustados: Array<{ id: string; nome: string; empresasRemovidas: number; ficaSemEmpresa: boolean }>;
    /** administradores reais ativos, com credencial, que continuam com acesso */
    administradoresReais: number;
  };
  /** registros por tabela: a apagar (simulação) ou apagados (aplicação) */
  registros: Record<string, number>;
  arquivos: { conteudosRemovidos: number; falhas: number };
  numeradores: number;
  /** registros de acesso (login) de pessoas reais que estavam na empresa de demonstração: ficam, sem empresa */
  acessosReaisMantidos: number;
  /** motivos que impedem a aplicação (nada é apagado enquanto houver algum) */
  bloqueios: string[];
  /** consequências que o titular precisa conhecer */
  avisos: string[];
}

const BATCH = 200;
const PARALLEL = 4;
/** reserva de tempo para fechar a execução (numeradores e registro) depois do prazo */
const CLOSING_MS = 10_000;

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
/** "companyId fora do conjunto" (inclui sem empresa): o `ne` é seguro para nulo nos dois armazenamentos */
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

/** Partes de um texto que podem ser ids (chaves de numeradores, preferências): comparação exata, nunca por trecho. */
function tokens(text: string): string[] {
  return text.split(/[^A-Za-z0-9_-]+/).filter(Boolean);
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
  const empresas = {
    demonstracao: demoCompanies.map((c) => ({ id: c.id, nome: String(c.tradeName || c.name || c.id), tipo: String(c.kind ?? "retail"), plataforma: c.isPlatform === true })),
    reais: realCompanies.map((c) => ({
      id: c.id, nome: String(c.tradeName || c.name || c.id), tipo: String(c.kind ?? "retail"), plataforma: c.isPlatform === true,
      criadaEm: String(c.createdAt ?? ""), ligadaAoInteros: Boolean(c.interosAccountId),
    })),
  };

  const users = await all(store, "users");
  const demoUsers = users.filter((u) => u.isDemo === true);
  const realUsers = users.filter((u) => u.isDemo !== true);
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

  // filiais e perfis das empresas de demonstração (para os ajustes dos usuários reais)
  const demoBranches = demoIds.length ? await all(store, "branches", [inList("companyId", demoIds)]) : [];
  const demoBranchIds = new Set(demoBranches.map((b) => b.id));
  const demoRoleIds = new Set(demoIds.length ? (await all(store, "roles", [inList("companyId", demoIds)])).map((r) => r.id) : []);
  const demoSet = new Set(demoIds);

  // ── 2) bloqueios (falha fechada)
  if (!nothingLeft) {
    if (administradoresReais === 0) bloqueios.push("Nenhum administrador real ativo (com senha) sobraria: a instalação ficaria sem quem a administre. Crie o administrador geral (?step=owner) antes.");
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
    avisos.push(`A empresa da plataforma (${plataforma.tradeName || plataforma.name}) é da demonstração: depois da remoção não há empresa da plataforma — a rede de certificação e a equipe de certificação ficam sem efeito até a Intercert real ser cadastrada e marcada como plataforma.`);
  if (demoIds.length && realCompanies.length === 0)
    avisos.push("Não sobra nenhuma empresa: ninguém entra no ERP até o Interos implantar a primeira empresa contratante (o login explica isso na tela).");

  // ajustes dos usuários reais (referências às empresas, filiais e perfis apagados)
  const adjustments = realUsers.flatMap((u) => {
    const patch: Record<string, unknown> = {};
    const companyIds: string[] = u.companyIds ?? [];
    const keptCompanies = companyIds.filter((id) => !demoSet.has(id));
    if (keptCompanies.length !== companyIds.length) patch.companyIds = keptCompanies;
    const branchIds: string[] = u.branchIds ?? [];
    const keptBranches = branchIds.filter((id) => !demoBranchIds.has(id));
    if (keptBranches.length !== branchIds.length) patch.branchIds = keptBranches;
    for (const key of USER_COMPANY_MAPS) {
      const map = u[key];
      if (map && typeof map === "object" && Object.keys(map).some((id) => demoSet.has(id))) patch[key] = Object.fromEntries(Object.entries(map).filter(([id]) => !demoSet.has(id)));
    }
    if (u.roleId && demoRoleIds.has(u.roleId)) patch.roleId = null;
    if (!Object.keys(patch).length) return [];
    return [{ user: u, patch, info: { id: u.id, nome: String(u.name ?? u.id), empresasRemovidas: companyIds.length - keptCompanies.length, ficaSemEmpresa: !u.isAdmin && companyIds.length > 0 && keptCompanies.length === 0 } }];
  });
  const semEmpresa = adjustments.filter((a) => a.info.ficaSemEmpresa);
  if (semEmpresa.length) avisos.push(`${semEmpresa.length} usuário(s) real(is) ficam sem empresa (${semEmpresa.map((a) => a.info.nome).join(", ")}): não entram até serem vinculados a uma empresa real.`);

  const finish = async (done: boolean, status: string): Promise<DemoRemovalReport> => {
    const report: DemoRemovalReport = {
      runId, modo: opts.mode, done, podeAplicar: bloqueios.length === 0, iniciadoEm, concluidoEm: nowIso(), empresas, redeDemonstracao,
      usuarios: { demonstracao: demoUsers.length, ajustados: adjustments.map((a) => a.info), administradoresReais },
      registros, arquivos, numeradores, acessosReaisMantidos, bloqueios, avisos,
    };
    await store.create("migration_runs", { kind: "remocao-demonstracao", mode: opts.mode, status, startedAt: iniciadoEm, finishedAt: report.concluidoEm, report, requestedBy: opts.requestedBy }, runId).catch(() => undefined);
    // resumo nos registros da função (sem nomes): conferência da execução pelos logs
    const total = Object.values(registros).reduce((a, b) => a + b, 0);
    console.info(`[remocao-demonstracao] ${opts.mode} ${status}: ${demoIds.length} empresa(s) de demonstração, ${realIds.length} real(is), ${total} registro(s), ${numeradores} numerador(es), ${bloqueios.length} bloqueio(s)`);
    return report;
  };

  // nada a fazer (instalação sem demonstração, ou remoção já concluída)
  if (nothingLeft) return finish(true, "vazia");

  // ── 4) simulação (ou aplicação bloqueada): contagens do que sairia
  if (!apply || bloqueios.length) {
    if (realLogins) acessosReaisMantidos = await count(store, "audit_logs", realLogins);
    for (const c of COMPANY_TABLES) {
      add(c, (await count(store, c, [inList("companyId", scope)])) - (c === "audit_logs" ? acessosReaisMantidos : 0));
      if (HAS_IS_DEMO.has(c)) add(c, await count(store, c, [["eq", "isDemo", true], notIn("companyId", [...scope, ...realIds])]));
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
  const drain = async (collection: string, filters: Filter[], before?: (row: Doc) => Promise<void>): Promise<boolean> => {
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
            if (before) await before(row);
            if ((await store.delete(collection, row.id)) !== false) add(collection, 1);
            removed.add(row.id);
          }),
        );
      }
    }
  };

  // usuários primeiro (as filiais e perfis apagados ainda existem para o ajuste); o usuário de demonstração só sai
  // depois das sessões e preferências dele — sem ele, a próxima execução não as acharia
  for (const a of adjustments) await store.update("users", a.user.id, a.patch);
  for (const [c, filters] of userTables(demoUsers.map((u) => u.id))) if (filters && !(await drain(c, filters))) complete = false;
  if (complete) for (const u of demoUsers) if ((await store.delete("users", u.id)) !== false) add("users", 1);

  // conteúdo dos arquivos antes do registro (sem o registro, o conteúdo ficaria sem dono)
  const removeContent = async (row: Doc) => {
    if (!row.storageId || !row.bucket) return;
    try {
      await files.remove(String(row.bucket), String(row.storageId));
      arquivos.conteudosRemovidos++;
    } catch (e) {
      arquivos.falhas++;
      console.warn(`[remocao-demonstracao] conteúdo de files/${row.id} não removido`, (e as Error)?.message ?? e);
    }
  };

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

  for (const c of complete ? COMPANY_TABLES : []) {
    if (!(await drain(c, [inList("companyId", scope)], c === "files" ? removeContent : undefined))) {
      complete = false;
      break;
    }
    // marcados como demonstração fora de empresa real (sem empresa, chamados públicos, empresa que já não existe)
    if (HAS_IS_DEMO.has(c) && !(await drain(c, [["eq", "isDemo", true], notIn("companyId", [...scope, ...realIds])], c === "files" ? removeContent : undefined))) {
      complete = false;
      break;
    }
  }

  if (complete) {
    for (const [c, rows] of Object.entries(await platformRows(store, demoIds, realIds))) {
      for (const r of rows) if ((await store.delete(c, r.id)) !== false) add(c, 1);
    }
  }

  // numeradores das empresas, filiais e registros apagados NESTA execução (caixas, terminais, lotes…)
  for (const counter of await countersFor(store, removed)) if ((await store.delete("counters", counter.id)) !== false) numeradores++;

  // empresas por último: enquanto existirem, a próxima execução sabe o que é demonstração. Antes, a conferência de que
  // nenhuma tabela ainda tem registro delas (uma rotina agendada pode ter gravado algo durante a remoção)
  if (complete) {
    for (const c of COMPANY_TABLES) {
      if (late() || (await count(store, c, [inList("companyId", scope)])) > 0) {
        complete = false;
        break;
      }
    }
  }
  if (complete && !late()) {
    for (const c of demoCompanies) if ((await store.delete("companies", c.id)) !== false) add("companies", 1);
    return finish(true, "aplicada");
  }
  return finish(false, "parcial");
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
  out.tenant_provisionings = await all(store, "tenant_provisionings", [inList("targetCompanyId", demoIds)]);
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
