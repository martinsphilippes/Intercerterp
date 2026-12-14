import { describe, it, expect, vi, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import type { PoolClient } from "pg";
import { driverOnPool, CONNECT_POLICY, type PoolLike } from "@/lib/db/postgres/driver";
import { dbOutageOf, outageMessage } from "@/lib/db/outage";

/**
 * Banco parado (achado da rodada final, 13/12): a conexão que não abre por falha passageira é tentada de novo uma vez;
 * a que ficou parada além do limite, pelo relógio, é descartada; a queda da conexão em uso não derruba o processo; e
 * nada que possa ter chegado ao banco é repetido. Conjunto de conexões simulado: os testes não dependem de um servidor.
 */

class FakeClient extends EventEmitter {
  queries: string[] = [];
  releases: Array<boolean | Error | undefined> = [];
  constructor(readonly id: number, private readonly onQuery?: (c: FakeClient) => Promise<unknown>) {
    super();
  }
  async query(text: string) {
    this.queries.push(text);
    if (this.onQuery) return this.onQuery(this);
    return { rows: [{ id: this.id }], rowCount: 1 };
  }
  release(discard?: boolean | Error) {
    this.releases.push(discard);
  }
}

/** Cada `connect` usa o próximo item do roteiro: um erro recusa; um cliente é entregue. */
function fakePool(script: Array<Error | FakeClient>) {
  let next = 0;
  const pool = {
    connects: 0,
    async connect() {
      pool.connects++;
      const item = script[Math.min(next++, script.length - 1)];
      if (item instanceof Error) throw item;
      return item as unknown as PoolClient;
    },
    async end() {},
  };
  return pool satisfies PoolLike;
}

const fast = { ...CONNECT_POLICY, retryPauseMs: 5 };
const timeout = () => new Error("timeout exceeded when trying to connect");

afterEach(() => vi.restoreAllMocks());

describe("banco parado: a conexão que não abre é tentada de novo", () => {
  it("o padrão é uma nova tentativa, 1 s depois", () => {
    expect(CONNECT_POLICY).toEqual({ attempts: 2, retryPauseMs: 1_000, staleAfterMs: 5_000 });
  });

  it("tempo esgotado na primeira: a segunda abre e a consulta segue (a tela não vê erro)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const c1 = new FakeClient(1);
    const pool = fakePool([timeout(), c1]);
    const db = driverOnPool(pool, fast);
    await expect(db.query("select 1")).resolves.toEqual({ rows: [{ id: 1 }], rowCount: 1 });
    expect(pool.connects).toBe(2);
    expect(c1.releases).toEqual([false]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/não abriu \(tentativa 1 de 2\)/);
  });

  it("conexão recusada ou derrubada ao abrir (rede, banco subindo) também é tentada de novo", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const err of [Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }), Object.assign(new Error("the database system is starting up"), { code: "57P03" }), new Error("Connection terminated unexpectedly")]) {
      const pool = fakePool([err, new FakeClient(2)]);
      await expect(driverOnPool(pool, fast).query("select 1")).resolves.toMatchObject({ rowCount: 1 });
      expect(pool.connects).toBe(2);
    }
  });

  it("duas falhas: o erro chega a quem chamou, e a tela mostra \"O banco de dados não respondeu agora\"", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const pool = fakePool([timeout(), timeout(), new FakeClient(3)]);
    const err = await driverOnPool(pool, fast).query("select 1").catch((e) => e);
    expect(pool.connects).toBe(2);
    expect(outageMessage(dbOutageOf(err)!)).toMatch(/^O banco de dados não respondeu agora/);
  });

  it("acesso recusado e cota esgotada não são repetidos", async () => {
    for (const err of [Object.assign(new Error("password authentication failed for user \"u\""), { code: "28P01" }), new Error("Your project has exceeded the compute time quota.")]) {
      const pool = fakePool([err, new FakeClient(4)]);
      await expect(driverOnPool(pool, fast).query("select 1")).rejects.toBe(err);
      expect(pool.connects).toBe(1);
    }
  });

  it("erro de consulta não é repetido, e a conexão que deu erro não volta para o conjunto (como no pool.query)", async () => {
    const dup = Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" });
    const c = new FakeClient(5, async () => {
      throw dup;
    });
    const pool = fakePool([c]);
    await expect(driverOnPool(pool, fast).query("insert …")).rejects.toBe(dup);
    expect(pool.connects).toBe(1);
    expect(c.queries).toHaveLength(1);
    expect(c.releases).toEqual([true]);
  });

  it("a transação também espera a segunda tentativa; erro de transporte descarta a conexão, erro de regra não", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const c = new FakeClient(6);
    const db = driverOnPool(fakePool([timeout(), c]), fast);
    await expect(db.withConnection(async (conn) => (await conn.query("select 1")).rows[0].id)).resolves.toBe(6);
    await expect(db.withConnection(async () => Promise.reject(Object.assign(new Error("x"), { code: "23505" })))).rejects.toThrow("x");
    await expect(db.withConnection(async () => Promise.reject(Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" })))).rejects.toThrow("ECONNRESET");
    // o servidor encerrando a conexão (o banco parando) também a descarta
    await expect(db.withConnection(async () => Promise.reject(Object.assign(new Error("terminating connection due to administrator command"), { code: "57P01" })))).rejects.toThrow("terminating");
    await expect(db.withConnection(async () => Promise.reject(Object.assign(new Error("canceling statement due to user request"), { code: "57014" })))).rejects.toThrow("canceling");
    expect(c.releases).toEqual([false, false, true, true, false]);
  });
});

describe("conexão parada além do limite e queda durante o uso", () => {
  it("parada além do limite pelo relógio (função suspensa com ela aberta): descartada, e uma nova é aberta", async () => {
    const now = vi.spyOn(Date, "now");
    const c1 = new FakeClient(7);
    const c2 = new FakeClient(8);
    const pool = fakePool([c1, c1, c1, c2]);
    const db = driverOnPool(pool, fast);
    now.mockReturnValue(1_000_000);
    await db.query("select 1"); // c1 volta para o conjunto
    now.mockReturnValue(1_000_000 + 4_000);
    await expect(db.query("select 1")).resolves.toEqual({ rows: [{ id: 7 }], rowCount: 1 }); // dentro do limite: reaproveitada
    now.mockReturnValue(1_000_000 + 4_000 + 60 * 60_000); // uma hora depois, sem o conjunto ter rodado
    await expect(db.query("select 1")).resolves.toEqual({ rows: [{ id: 8 }], rowCount: 1 });
    expect(c1.releases).toEqual([false, false, true]);
    expect(c1.queries).toHaveLength(2);
    expect(pool.connects).toBe(4);
  });

  it("queda da conexão no meio da consulta: a consulta recebe o erro e o processo não cai", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const dropped = new Error("Connection terminated unexpectedly");
    const c = new FakeClient(9, (self) => new Promise((_, reject) => setImmediate(() => {
      self.emit("error", dropped); // sem ouvinte, este evento derrubaria o processo
      reject(dropped);
    })));
    const db = driverOnPool(fakePool([c]), fast);
    await expect(db.withConnection((conn) => conn.query("select pg_sleep(5)"))).rejects.toBe(dropped);
    expect(logged).toHaveBeenCalledWith("[postgres] conexão encerrada durante o uso", dropped.message);
    expect(c.listenerCount("error")).toBe(0); // o ouvinte sai com a devolução
    expect(c.releases).toEqual([false]); // sem código de transporte: o conjunto descarta a conexão que não responde
  });
});
