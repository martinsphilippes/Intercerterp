import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", async (original) => ({ ...(await original<typeof import("@/lib/server/bootstrap")>()), ensureBootstrap: async () => undefined }));

// cookies/cabeçalhos da requisição (loginAction) — controlados pelo teste
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string) => void jar.delete(k),
  }),
  headers: async () => new Headers(),
}));

// a rota de instalação só roda com Postgres: nos testes, o armazenamento em memória responde como se fosse
const backend = { route: false };
vi.mock("@/lib/db", async (original) => {
  const mod = await original<typeof import("@/lib/db")>();
  return { ...mod, configuredBackend: () => (backend.route ? "postgres" : mod.configuredBackend()) };
});

import { NextRequest } from "next/server";
import { freshStore } from "./helpers";
import { seedDemo } from "@/domain/seed";
import { removeDemo, type DemoRemovalReport } from "@/domain/seed/removal";
import { createCompanyWithDefaults } from "@/domain/setup";
import { listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { COLLECTIONS } from "@/lib/db/schema";
import { getFileStorage } from "@/lib/core/files";
import { hashPassword } from "@/lib/auth/provider";
import { NETWORK_SCOPE } from "@/domain/network/common";
import { loginAction } from "@/app/actions/session";
import { SESSION_COOKIE } from "@/lib/server/session";

/**
 * Remoção da demonstração do banco de produção (regras-assumidas §54): sai tudo o que é da demonstração, fica tudo o
 * que é real; a simulação mostra exatamente o que a aplicação faz; vínculo entre a demonstração e empresa real bloqueia.
 */

const OWNER_PASSWORD = "Dono#Real2026";

interface Installation {
  store: Store;
  demoIds: string[];
  real: Doc;
  owner: Doc;
  orphan: Doc;
  worker: Doc;
  demoStorage: string;
  realStorage: string;
}

/** Produção como ficou: a demonstração carregada, o administrador geral (?step=owner) e uma empresa real. */
async function installation(opts: { withReal?: boolean; withOwner?: boolean } = {}): Promise<Installation> {
  const store = freshStore();
  await seedDemo(store, { historyDays: 1 });
  const demoIds = (await listAll(store, "companies")).map((c) => c.id);
  const real = opts.withReal === false ? ({} as Doc) : (await createCompanyWithDefaults(store, { name: "Cliente Real Ltda", cnpj: "45723174000110", key: "cliente-real" })).company;
  const realIds = real.id ? [real.id] : [];
  const owner =
    opts.withOwner === false
      ? ({} as Doc)
      : await store.create("users", {
          name: "Dono Real", email: "dono@real.example", login: "dono", status: "active", isAdmin: true, authId: "local:dono@real.example", passwordHash: hashPassword(OWNER_PASSWORD),
          companyIds: [...demoIds, ...realIds], branchIds: [], roleByCompany: Object.fromEntries([...demoIds, ...realIds].map((id) => [id, `perfil-${id}`])), firstAccessAt: new Date().toISOString(),
        });
  // pessoa real que só testou dentro da loja de demonstração
  const orphan = await store.create("users", { name: "Testador Real", email: "testador@real.example", login: "testador", status: "active", companyIds: [demoIds[0]], branchIds: [], roleByCompany: { [demoIds[0]]: "perfil" } });
  const worker = real.id ? await store.create("users", { name: "Funcionária Real", email: "func@real.example", login: "func", status: "active", companyIds: [real.id], branchIds: [] }) : ({} as Doc);
  // o login do dono fica registrado na primeira empresa da lista (a da demonstração)
  if (owner.id) await store.create("audit_logs", { companyId: demoIds[0], userId: owner.id, userName: owner.name, module: "admin", action: "auth.login", entityType: "login", entityId: "dono", summary: "Login de Dono Real", result: "success", occurredAt: new Date().toISOString() });
  // arquivos: um da demonstração e um da empresa real (conteúdo no armazenamento de arquivos)
  const fs = getFileStorage();
  const demoStorage = await fs.put("documents", "demo.txt", Buffer.from("demonstração"), "text/plain");
  await store.create("files", { companyId: demoIds[0], name: "demo.txt", storageId: demoStorage, bucket: "documents", isDemo: true });
  const realStorage = await fs.put("documents", "real.txt", Buffer.from("real"), "text/plain");
  if (real.id) await store.create("files", { companyId: real.id, name: "real.txt", storageId: realStorage, bucket: "documents" });
  // conteúdo global e da plataforma que nunca é da demonstração
  await store.create("help_articles", { companyId: null, area: "geral", title: "Ajuda real", slug: "ajuda-real", body: "texto", published: true }, "ajuda-real");
  await store.create("operations", { companyId: null, type: "installation", status: "done", entityType: "installation", entityId: "completed" }, "instalacao");
  await store.create("tickets", { companyId: "public", number: 1, category: "acesso", priority: "normal", subject: "Acesso — pessoa real", status: "open" }, "chamado-publico");
  if (real.id) await store.create("counters", { key: `teste:${real.id}`, value: 7 }, "numerador-real");
  await store.create("counters", { key: `teste:${demoIds[0]}`, value: 99 }, "numerador-demo");
  return { store, demoIds, real, owner, orphan, worker, demoStorage, realStorage };
}

/** Quantidade de registros por tabela (sem as execuções desta rotina). */
async function snapshot(store: Store): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const c of COLLECTIONS) if (c.id !== "migration_runs") out[c.id] = (await store.list(c.id, { limit: 1 })).total;
  return out;
}

async function leftovers(store: Store, demoIds: string[]): Promise<string[]> {
  const found: string[] = [];
  for (const c of COLLECTIONS) {
    if (c.fields.companyId) {
      const n = (await store.list(c.id, { filters: [["eq", "companyId", [...demoIds, NETWORK_SCOPE]]], limit: 1 })).total;
      if (n) found.push(`${c.id}: ${n} da demonstração`);
    }
    if (c.fields.isDemo) {
      const n = (await store.list(c.id, { filters: [["eq", "isDemo", true]], limit: 1 })).total;
      if (n) found.push(`${c.id}: ${n} marcados isDemo`);
    }
  }
  return found;
}

const saved = { ambiente: process.env.ERP_AMBIENTE, setup: process.env.SETUP_TOKEN, remocao: process.env.REMOCAO_DEMO_TOKEN };
afterEach(() => {
  backend.route = false;
  for (const [k, v] of [["ERP_AMBIENTE", saved.ambiente], ["SETUP_TOKEN", saved.setup], ["REMOCAO_DEMO_TOKEN", saved.remocao]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
beforeEach(() => jar.clear());

describe("simular: só lê e mostra exatamente o que a aplicação fará", () => {
  it("plano completo, sem alterar nada; a aplicação apaga o mesmo que a simulação contou", async () => {
    const inst = await installation();
    const { store, demoIds, real, owner, orphan } = inst;
    const before = await snapshot(store);
    const sim = await removeDemo(store, { mode: "simular", requestedBy: "teste" });
    expect(await snapshot(store)).toEqual(before);

    expect(sim.podeAplicar).toBe(true);
    expect(sim.done).toBe(false);
    expect(sim.bloqueios).toEqual([]);
    expect(sim.empresas.demonstracao.map((c) => c.id).sort()).toEqual([...demoIds].sort());
    expect(sim.empresas.demonstracao.some((c) => c.plataforma)).toBe(true);
    expect(sim.empresas.reais.map((c) => c.id)).toEqual([real.id]);
    expect(sim.redeDemonstracao).toBe(true);
    expect(sim.usuarios.demonstracao).toBeGreaterThan(5);
    expect(sim.usuarios.administradoresReais).toBe(1);
    const ownerAdj = sim.usuarios.ajustados.find((a) => a.id === owner.id)!;
    expect(ownerAdj.empresasRemovidas).toBe(demoIds.length);
    expect(ownerAdj.ficaSemEmpresa).toBe(false);
    expect(sim.usuarios.ajustados.find((a) => a.id === orphan.id)?.ficaSemEmpresa).toBe(true);
    expect(sim.registros.companies).toBe(demoIds.length);
    expect(sim.registros.sales).toBeGreaterThan(0);
    // os arquivos que a própria demonstração guardou e o do teste
    expect(sim.registros.files).toBeGreaterThan(1);
    expect(sim.acessosReaisMantidos).toBe(1);
    expect(sim.numeradores).toBeGreaterThan(0);
    expect(sim.avisos.join(" ")).toMatch(/empresa da plataforma/);
    expect(sim.avisos.join(" ")).toMatch(/Testador Real/);

    const done = await removeDemo(store, { mode: "aplicar", requestedBy: "teste" });
    expect(done.done).toBe(true);
    expect(done.registros).toEqual(sim.registros);
    expect(done.acessosReaisMantidos).toBe(sim.acessosReaisMantidos);
    const runs = await listAll(store, "migration_runs", { filters: [["eq", "kind", "remocao-demonstracao"]] });
    expect(runs.map((r) => r.status).sort()).toEqual(["aplicada", "simulada"]);
  }, 180_000);
});

describe("aplicar: sai toda a demonstração, fica tudo o que é real", () => {
  it("dados, usuários, arquivos, numeradores e rede da demonstração; empresa, usuários e conteúdo reais intactos", async () => {
    const { store, demoIds, real, owner, orphan, worker, demoStorage, realStorage } = await installation();
    const realBefore = Object.fromEntries(await Promise.all(["branches", "warehouses", "financial_accounts"].map(async (c) => [c, (await listAll(store, c, { filters: [["eq", "companyId", real.id]] })).length] as const)));
    const report = await removeDemo(store, { mode: "aplicar", requestedBy: "teste" });
    expect(report.done).toBe(true);
    expect(report.bloqueios).toEqual([]);

    // nada da demonstração em nenhuma tabela
    expect(await leftovers(store, demoIds)).toEqual([]);
    expect((await listAll(store, "companies")).map((c) => c.id)).toEqual([real.id]);
    expect(await listAll(store, "users", { filters: [["eq", "isDemo", true]] })).toEqual([]);
    expect((await listAll(store, "sessions")).length).toBe(0);

    // empresa real e o que é dela
    for (const [c, n] of Object.entries(realBefore)) expect((await listAll(store, c, { filters: [["eq", "companyId", real.id]] })).length).toBe(n);
    // usuários reais: só perdem as referências às empresas apagadas
    const ownerAfter = (await store.get("users", owner.id))!;
    expect(ownerAfter.companyIds).toEqual([real.id]);
    expect(ownerAfter.roleByCompany).toEqual({ [real.id]: `perfil-${real.id}` });
    expect(ownerAfter.isAdmin).toBe(true);
    expect(ownerAfter.passwordHash).toBe(owner.passwordHash);
    const orphanAfter = (await store.get("users", orphan.id))!;
    expect(orphanAfter.companyIds).toEqual([]);
    expect(orphanAfter.roleByCompany).toEqual({});
    expect((await store.get("users", worker.id))!.updatedAt).toBe(worker.updatedAt);

    // conteúdo global, chamados públicos e o marco da instalação ficam
    expect(await store.get("help_articles", "ajuda-real")).not.toBeNull();
    expect(await store.get("operations", "instalacao")).not.toBeNull();
    expect(await store.get("tickets", "chamado-publico")).not.toBeNull();
    // numeradores: o da empresa real fica, o da demonstração sai
    expect((await store.get("counters", "numerador-real"))?.value).toBe(7);
    expect(await store.get("counters", "numerador-demo")).toBeNull();
    expect((await listAll(store, "counters")).filter((c) => demoIds.some((id) => String(c.key).split(":").includes(id)))).toEqual([]);
    // arquivos: o conteúdo da demonstração sai junto com o registro; o real fica
    expect(report.arquivos).toEqual({ conteudosRemovidos: report.registros.files, falhas: 0 });
    await expect(getFileStorage().get("documents", demoStorage)).rejects.toThrow();
    expect((await getFileStorage().get("documents", realStorage)).toString()).toBe("real");
    // o histórico de acesso do dono fica, sem empresa
    const logins = await listAll(store, "audit_logs", { filters: [["eq", "entityType", "login"], ["eq", "userId", owner.id]] });
    expect(logins).toHaveLength(1);
    expect(logins[0].companyId).toBeNull();
    expect(report.acessosReaisMantidos).toBe(1);

    // repetir depois de concluída não apaga nada
    const again = await removeDemo(store, { mode: "aplicar", requestedBy: "teste" });
    expect(again.done).toBe(true);
    expect(again.registros).toEqual({});
    expect(again.numeradores).toBe(0);
  }, 180_000);

  it("prazo esgotado: para num ponto seguro (empresas ficam) e a próxima execução termina", async () => {
    const { store, demoIds } = await installation();
    const partial = await removeDemo(store, { mode: "aplicar", requestedBy: "teste", deadline: 0 });
    expect(partial.done).toBe(false);
    expect((await listAll(store, "companies", { filters: [["eq", "isDemo", true]] })).length).toBe(demoIds.length);
    const runs = await listAll(store, "migration_runs", { filters: [["eq", "kind", "remocao-demonstracao"]] });
    expect(runs.map((r) => r.status)).toEqual(["parcial"]);
    const rest = await removeDemo(store, { mode: "aplicar", requestedBy: "teste" });
    expect(rest.done).toBe(true);
    expect(await leftovers(store, demoIds)).toEqual([]);
  }, 180_000);
});

describe("bloqueios: na dúvida, nada é apagado", () => {
  async function blocked(store: Store, match: RegExp): Promise<DemoRemovalReport> {
    const before = await snapshot(store);
    const sim = await removeDemo(store, { mode: "simular", requestedBy: "teste" });
    expect(sim.podeAplicar).toBe(false);
    expect(sim.bloqueios.join(" ")).toMatch(match);
    const applied = await removeDemo(store, { mode: "aplicar", requestedBy: "teste" });
    expect(applied.done).toBe(false);
    expect(applied.podeAplicar).toBe(false);
    expect(await snapshot(store)).toEqual(before);
    return applied;
  }

  it("registro de empresa real apontando para a demonstração", async () => {
    const { store, demoIds, real } = await installation();
    await store.create("accounting_clients", { companyId: real.id, personType: "PJ", name: "Cliente da loja demo", status: "active", linkedCompanyId: demoIds[0] });
    await blocked(store, /accounting_clients\.linkedCompanyId/);
  }, 180_000);

  it("registro marcado como demonstração dentro de empresa real", async () => {
    const { store, real } = await installation();
    await store.create("tickets", { companyId: real.id, subject: "Chamado de teste", status: "open", isDemo: true });
    await blocked(store, /tickets: 1 registro\(s\) marcados como demonstração dentro de empresa real/);
  }, 180_000);

  it("sem administrador real, a instalação ficaria sem dono", async () => {
    const { store } = await installation({ withOwner: false });
    await blocked(store, /Nenhum administrador real/);
  }, 180_000);

  it("plataforma real com a rede de demonstração misturada: a rede não sai inteira e o resto aponta para a demonstração", async () => {
    const { store, real } = await installation();
    await store.update("companies", real.id, { isPlatform: true });
    const report = await blocked(store, /apontam para empresa de demonstração/);
    expect(report.redeDemonstracao).toBe(false);
  }, 180_000);
});

describe("depois da remoção, sem nenhuma empresa", () => {
  it("o login do administrador explica que as empresas chegam pelo Interos (sem abrir sessão nem contar como erro de senha)", async () => {
    const { store } = await installation({ withReal: false });
    const report = await removeDemo(store, { mode: "aplicar", requestedBy: "teste" });
    expect(report.done).toBe(true);
    expect(report.avisos.join(" ")).toMatch(/Não sobra nenhuma empresa/);
    expect(await listAll(store, "companies")).toEqual([]);
    const fd = new FormData();
    fd.set("login", "dono");
    fd.set("password", OWNER_PASSWORD);
    for (let i = 0; i < 6; i++) {
      const res = await loginAction(fd);
      expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/Ainda não há empresas nesta instalação/) });
    }
    expect(jar.has(SESSION_COOKIE)).toBe(false);
    expect(await listAll(store, "sessions")).toEqual([]);
    // senha errada continua sendo senha errada
    fd.set("password", "errada");
    expect(await loginAction(fd)).toMatchObject({ ok: false, error: expect.stringMatching(/inválidos/) });
  }, 180_000);
});

describe("rota de instalação: etapa remover-demonstracao", () => {
  const call = async (query: string, token: string) => {
    backend.route = true;
    const { GET } = await import("@/app/api/setup/run/route");
    const res = await GET(new NextRequest(`http://erp.test/api/setup/run?${query}`, { headers: { "x-setup-token": token } }));
    backend.route = false;
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  it("só em produção; o token próprio da remoção não abre nenhuma outra etapa", async () => {
    const { store, demoIds } = await installation();
    process.env.SETUP_TOKEN = "setup-token-de-teste-123";
    process.env.REMOCAO_DEMO_TOKEN = "remocao-token-de-teste-456";

    // homologação: recusa
    expect((await call("step=remover-demonstracao", "remocao-token-de-teste-456")).status).toBe(409);
    process.env.ERP_AMBIENTE = "producao";
    // token da remoção em outra etapa: recusado
    expect((await call("step=status", "remocao-token-de-teste-456")).status).toBe(401);
    expect((await call("step=diagnostico", "remocao-token-de-teste-456")).status).toBe(401);
    // token errado: recusado
    expect((await call("step=remover-demonstracao", "outro")).status).toBe(401);
    // simulação (padrão), com o token da remoção ou o da instalação
    const sim = await call("step=remover-demonstracao", "remocao-token-de-teste-456");
    expect(sim.status).toBe(200);
    expect(sim.body).toMatchObject({ ok: true, step: "remover-demonstracao", modo: "simular", done: false, podeAplicar: true });
    expect((await listAll(store, "companies", { filters: [["eq", "isDemo", true]] })).length).toBe(demoIds.length);
    expect((await call("step=remover-demonstracao", "setup-token-de-teste-123")).status).toBe(200);
    // aplicação
    const applied = await call("step=remover-demonstracao&modo=aplicar", "remocao-token-de-teste-456");
    expect(applied.body).toMatchObject({ ok: true, modo: "aplicar", done: true });
    expect(await leftovers(store, demoIds)).toEqual([]);
  }, 180_000);
});
