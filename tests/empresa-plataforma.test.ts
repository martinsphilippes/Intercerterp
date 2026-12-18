import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrap: async () => undefined }));
import { freshStore } from "./helpers";
import { listAll } from "@/lib/db";
import { seedBase } from "@/domain/seed/base";
import { runPlatformSetup, maskEmail, PLATFORM_COMPANY_NAME } from "@/domain/maintenance/platform-setup";
import { PLATFORM_ROUTINES } from "@/domain/scheduler";
import { ALWAYS_RUN_ROUTINES } from "@/lib/modules/catalog";

/** Empresa da plataforma (autorização do titular, 18/12/2026): cria uma empresa nova, não marca nenhuma existente. */
describe("empresa da plataforma e contagens", () => {
  it("e-mail mascarado", () => {
    expect(maskEmail("fulano@exemplo.com")).toBe("ful***@exemplo.com");
    expect(maskEmail("ab@x.com")).toBe("ab***@x.com");
    expect(maskEmail("")).toBeNull();
  });

  it("cria uma única empresa nova marcada como plataforma; nada existente muda; roda uma vez; log só com números", async () => {
    const store = freshStore();
    await seedBase(store);
    const before = await listAll(store, "companies");
    const snapshot = JSON.stringify(before.map((c) => ({ id: c.id, isPlatform: c.isPlatform ?? null, name: c.name, status: c.status })));
    const usersBefore = JSON.stringify((await listAll(store, "users")).map((u) => [u.id, u.companyIds]));
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const r: any = await runPlatformSetup(store, before[0].id);
    const after = await listAll(store, "companies");
    const plat = after.filter((c) => c.isPlatform === true);
    expect(plat).toHaveLength(1);
    expect(plat[0].name).toBe(PLATFORM_COMPANY_NAME);
    expect(before.some((c) => c.id === plat[0].id)).toBe(false);
    expect(JSON.stringify(after.filter((c) => c.id !== plat[0].id).map((c) => ({ id: c.id, isPlatform: c.isPlatform ?? null, name: c.name, status: c.status })))).toBe(snapshot);
    expect(JSON.stringify((await listAll(store, "users")).map((u) => [u.id, u.companyIds]))).toBe(usersBefore);
    expect(await listAll(store, "customers", { filters: [["eq", "companyId", plat[0].id]] })).toHaveLength(0);
    expect(r.empresaPlataforma).toBe("criada");
    expect(typeof r.empresas).toBe("number");
    const line = String(log.mock.calls.find((c) => String(c[0]).startsWith("[platform_setup]"))?.[0]);
    for (const c of before) expect(line).not.toContain(String(c.name));
    expect((await runPlatformSetup(store, before[0].id) as any).skipped).toBe("já executada");
    expect((await listAll(store, "companies")).filter((c) => c.isPlatform === true)).toHaveLength(1);
    log.mockRestore();
    expect(PLATFORM_ROUTINES.has("admin.platform_setup")).toBe(true);
    expect(ALWAYS_RUN_ROUTINES.has("admin.platform_setup")).toBe(true);
  });

  it("já existe empresa da plataforma: não cria outra", async () => {
    const store = freshStore();
    await seedBase(store);
    const c = (await listAll(store, "companies"))[0];
    await store.update("companies", c.id, { isPlatform: true });
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const r: any = await runPlatformSetup(store, c.id);
    log.mockRestore();
    expect(r.empresaPlataforma).toBe("ja_existia");
    expect((await listAll(store, "companies")).filter((x) => x.isPlatform === true)).toHaveLength(1);
  });
});
