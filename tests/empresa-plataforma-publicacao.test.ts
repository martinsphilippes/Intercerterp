import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
const later: Array<() => unknown> = [];
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: (fn: () => unknown) => void later.push(fn) }));
const setup = vi.hoisted(() => ({ calls: 0, fail: false }));
vi.mock("@/domain/maintenance/platform-setup", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/domain/maintenance/platform-setup")>();
  return {
    ...orig,
    runPlatformSetup: async (...args: Parameters<typeof orig.runPlatformSetup>) => {
      setup.calls++;
      if (setup.fail) throw new Error("banco fora do ar");
      return orig.runPlatformSetup(...args);
    },
  };
});
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import { listAll } from "@/lib/db";
import { detId } from "@/lib/db/ids";
import { seedBase } from "@/domain/seed/base";
import { PLATFORM_COMPANY_NAME, runPlatformSetup } from "@/domain/maintenance/platform-setup";
import { schedulePostDeployOnce } from "@/lib/server/post-deploy";

/**
 * Pedido do titular (18/12/2026): criar a "Intercert (plataforma)" e escrever a linha dos números logo depois da
 * publicação, sem depender do ciclo diário, rodando uma vez só — e trazer na linha a conferência de que a empresa nasceu
 * sem usuário, sem CNPJ e sem dados de cliente.
 */

const ROOT = path.resolve(__dirname, "..");
const ONCE_ID = detId("maintenance", "platform-setup", "v1");

describe("empresa da plataforma — logo depois da publicação, uma vez só", () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    later.length = 0;
    setup.calls = 0;
    setup.fail = false;
    delete (globalThis as { __intercertPostDeploy?: boolean }).__intercertPostDeploy;
    vi.spyOn(console, "info").mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" ")));
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" ")));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("a linha traz a conferência: nenhum usuário vinculado, CNPJ vazio, sem clientes, produtos ou vendas — só números", async () => {
    const store = freshStore();
    await seedBase(store);
    const names = (await listAll(store, "companies")).map((c) => String(c.name));
    const r: any = await runPlatformSetup(store, "");
    expect(r.empresaPlataforma).toBe("criada");
    expect(r.verificacaoEmpresaPlataforma).toEqual({ usuariosVinculados: 0, cnpj: "vazio", clientes: 0, produtos: 0, vendas: 0 });
    const plat = (await listAll(store, "companies")).find((c) => c.isPlatform === true)!;
    expect(plat).toMatchObject({ name: PLATFORM_COMPANY_NAME, cnpj: null });
    const line = logs.find((l) => l.startsWith("[platform_setup] "))!;
    const parsed = JSON.parse(line.slice("[platform_setup] ".length));
    expect(parsed.verificacaoEmpresaPlataforma).toEqual(r.verificacaoEmpresaPlataforma);
    expect(Object.keys(parsed)).toEqual(expect.arrayContaining(["empresas", "empresasComAcesso30d", "limpezaProcessou", "emailAdministradorInstalacao"]));
    for (const n of [...names, PLATFORM_COMPANY_NAME]) expect(line).not.toContain(n);
    expect(line).not.toMatch(/@demo\.intercert\.local/);
  });

  it("falhou no meio: a marca é liberada e a próxima tentativa conclui sem duplicar a empresa; servidor que caiu no meio é retomado depois de 15 min", async () => {
    const store = freshStore();
    await seedBase(store);
    const realUpdate = store.update.bind(store);
    let broke = false;
    vi.spyOn(store, "update").mockImplementation(async (coll: string, id: string, patch: any, guard?: any) => {
      if (coll === "companies" && patch?.isPlatform === true && !broke) {
        broke = true;
        throw new Error("conexão perdida");
      }
      return realUpdate(coll, id, patch, guard);
    });
    await expect(runPlatformSetup(store, "")).rejects.toThrow(/conexão perdida/);
    expect(await store.get("maintenance_markers", ONCE_ID)).toBeNull();
    const r: any = await runPlatformSetup(store, "");
    expect(r.empresaPlataforma).toBe("criada");
    expect((await listAll(store, "companies")).filter((c) => c.name === PLATFORM_COMPANY_NAME)).toHaveLength(1);
    expect(((await runPlatformSetup(store, "")) as any).skipped).toBe("já executada");

    // marca sem fim (servidor caiu no meio): recente → espera; com mais de 15 min → retoma uma vez
    const store2 = freshStore();
    await seedBase(store2);
    await store2.create("maintenance_markers", { key: "platform-setup-v1", startedAt: new Date().toISOString() }, ONCE_ID);
    expect(((await runPlatformSetup(store2, "")) as any).skipped).toBe("já executada");
    await store2.update("maintenance_markers", ONCE_ID, { startedAt: new Date(Date.now() - 16 * 60_000).toISOString() });
    expect(((await runPlatformSetup(store2, "")) as any).empresaPlataforma).toBe("criada");
    expect((await store2.get("maintenance_markers", ONCE_ID))!.finishedAt).toBeTruthy();
    expect(((await runPlatformSetup(store2, "")) as any).skipped).toBe("já executada");
  });

  it("logo depois da publicação: só em produção com banco de verdade, depois da resposta, uma vez por servidor; nunca em prévia, build ou testes", async () => {
    // testes / desenvolvimento / prévia / build / sem banco de verdade: nada é agendado
    schedulePostDeployOnce();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATA_BACKEND", "postgres");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "preview");
    schedulePostDeployOnce();
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    schedulePostDeployOnce();
    vi.stubEnv("NEXT_PHASE", "");
    vi.stubEnv("DATA_BACKEND", "memory");
    schedulePostDeployOnce();
    expect(later).toHaveLength(0);
    // produção na Vercel com Postgres: agenda uma vez (depois da resposta) e não agenda de novo no mesmo servidor
    vi.stubEnv("DATA_BACKEND", "postgres");
    setup.fail = true;
    schedulePostDeployOnce();
    schedulePostDeployOnce();
    expect(later).toHaveLength(1);
    expect(setup.calls).toBe(0); // nada roda antes de a página responder
    await later[0]();
    expect(setup.calls).toBe(1);
    // falha passageira: registra só a mensagem e a próxima página tenta de novo
    expect(logs.some((l) => l.includes("[platform_setup] não concluída: banco fora do ar"))).toBe(true);
    schedulePostDeployOnce();
    expect(later).toHaveLength(2);
    // ligado à inicialização que a tela de login já chama, antes de qualquer outra coisa
    const boot = fs.readFileSync(path.join(ROOT, "src/lib/server/bootstrap.ts"), "utf8");
    expect(boot).toMatch(/export function ensureBootstrap\(\) \{\n {2}schedulePostDeployOnce\(\);/);
    const login = fs.readFileSync(path.join(ROOT, "src/app/(auth)/login/page.tsx"), "utf8");
    expect(login).toContain("await ensureBootstrap();");
  });
});
