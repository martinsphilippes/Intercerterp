import { describe, it, expect, afterEach, vi } from "vitest";
import { brandClass } from "@/lib/core/brand";
import { setStore, ConflictError, NotFoundError } from "@/lib/db";
import { PostgresStore } from "@/lib/db/postgres/store";
import { BusinessError, PermissionError } from "@/lib/core/errors";
import { freshPostgresStore } from "./pglite";

/**
 * O Next.js carrega uma cópia dos módulos do servidor por camada: a página em "rsc", a ação chamada da tela em
 * "action-browser". O Store e os arquivos ficam em `globalThis` e passam de uma camada para a outra. Em 11/12, a ação de
 * /produtos/novo não reconheceu o PostgresStore criado pela página e recusou a imagem ("Arquivos no banco exigem o
 * armazenamento Postgres."). Aqui, `vi.resetModules()` faz a segunda cópia, como a outra camada.
 */
const g = globalThis as unknown as { __intercertFiles?: unknown; __intercertStore?: unknown };
const savedBackend = process.env.DATA_BACKEND;

afterEach(() => {
  process.env.DATA_BACKEND = savedBackend;
  g.__intercertFiles = undefined;
  g.__intercertStore = undefined;
});

describe("instanceof entre cópias do mesmo módulo (brandClass)", () => {
  it("reconhece a instância de outra cópia da classe, e só da classe marcada", () => {
    class CopiaA extends Error {}
    class CopiaB extends Error {}
    brandClass(CopiaA, "Teste.Copia");
    brandClass(CopiaB, "Teste.Copia");
    class Outra extends Error {}
    brandClass(Outra, "Teste.Outra");

    expect(new CopiaA() instanceof CopiaB).toBe(true);
    expect(new CopiaB() instanceof CopiaA).toBe(true);
    expect(new Outra() instanceof CopiaA).toBe(false);
    expect(new Error("x") instanceof CopiaA).toBe(false);
    for (const v of [null, undefined, 0, "CopiaA", {}, Object.create(null)]) expect(v instanceof CopiaA).toBe(false);
  });

  it("subclasse sem marca própria continua com o instanceof comum", () => {
    class Mae extends Error {}
    class MaeOutraCopia extends Error {}
    brandClass(Mae, "Teste.Mae");
    brandClass(MaeOutraCopia, "Teste.Mae");
    class Filha extends Mae {}

    expect(new Filha() instanceof Filha).toBe(true);
    expect(new Filha() instanceof Mae).toBe(true);
    expect(new Filha() instanceof MaeOutraCopia).toBe(true);
    // a filha não passa a aceitar qualquer instância da mãe
    expect(new Mae() instanceof Filha).toBe(false);
    expect(new MaeOutraCopia() instanceof Filha).toBe(false);
  });
});

describe("imagem do produto conferida antes de gravar o produto", () => {
  it("recusa tipo e tamanho fora do permitido com mensagem de regra", async () => {
    const { assertProductImage } = await import("@/domain/products");
    expect(() => assertProductImage({ mime: "image/png", size: 1024 })).not.toThrow();
    expect(() => assertProductImage({ mime: "application/pdf", size: 1024 })).toThrow(BusinessError);
    expect(() => assertProductImage({ mime: "image/jpeg", size: 5 * 1024 * 1024 + 1 })).toThrow("A imagem deve ter até 5 MB.");
    expect(() => assertProductImage({ mime: "image/webp", size: 0 })).toThrow(BusinessError);
  });
});

describe("Store e arquivos criados por uma camada, usados pela outra", () => {
  it("a outra cópia acha o PostgresStore e grava a imagem no banco (o erro de 11/12)", async () => {
    process.env.DATA_BACKEND = "postgres";
    // camada da página: cria o Store global com a sua cópia das classes
    const store = freshPostgresStore();
    setStore(store);
    g.__intercertFiles = undefined;

    // camada da ação: outra cópia dos módulos
    vi.resetModules();
    const pgB = await import("@/lib/db/postgres/store");
    const dbB = await import("@/lib/db");
    const filesB = await import("@/lib/core/files");
    expect(pgB.PostgresStore).not.toBe(PostgresStore); // é mesmo outra cópia

    expect(dbB.postgresStore()).toBe(store);
    const storage = filesB.getFileStorage();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const id = await storage.put("images", "produto.png", png, "image/png");
    expect(Buffer.compare(await storage.get("images", id), png)).toBe(0);
  });

  it("os erros do Store e de regra são reconhecidos pela outra cópia", async () => {
    vi.resetModules();
    const typesB = await import("@/lib/db/types");
    const errorsB = await import("@/lib/core/errors");
    const dbB = await import("@/lib/db");
    expect(typesB.ConflictError).not.toBe(ConflictError);

    expect(new ConflictError("x", "products", "unique") instanceof typesB.ConflictError).toBe(true);
    expect(new NotFoundError("products", "p1") instanceof typesB.NotFoundError).toBe(true);
    expect(new NotFoundError("products", "p1") instanceof typesB.ConflictError).toBe(false);
    expect(new BusinessError("Regra") instanceof errorsB.BusinessError).toBe(true);
    expect(new PermissionError() instanceof errorsB.PermissionError).toBe(true);
    expect(new PermissionError() instanceof errorsB.BusinessError).toBe(true);
    expect(new BusinessError("Regra") instanceof errorsB.PermissionError).toBe(false);

    // conflito lançado pelo Store da outra cópia: a nova tentativa automática acontece
    let calls = 0;
    const out = await dbB.retryOnConflict(async () => {
      calls++;
      if (calls === 1) throw new ConflictError("alterado ao mesmo tempo", "products", "tx_conflict");
      return "ok";
    });
    expect(out).toBe("ok");
    expect(calls).toBe(2);
  });
});
