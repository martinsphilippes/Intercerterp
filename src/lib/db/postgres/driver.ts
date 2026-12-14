import { Pool, type PoolClient } from "pg";
import { attachDatabasePool } from "@vercel/functions";
import { dbOutageOf } from "../outage";

/**
 * Acesso ao Postgres por uma interface mínima, para o Store não depender do cliente usado:
 *  - produção e desenvolvimento: `pg` (node-postgres) com um conjunto de conexões por instância;
 *  - testes: Postgres embutido (PGlite), em `tests/pglite.ts`.
 */
export interface PgResult {
  rows: Record<string, any>[];
  rowCount: number;
}

export interface PgConn {
  query(text: string, params?: unknown[]): Promise<PgResult>;
  /** Vários comandos sem parâmetros numa única ida ao banco (criação de tabelas e índices). */
  exec(sql: string): Promise<void>;
}

export interface PgDriver extends PgConn {
  /** Conexão dedicada enquanto `fn` roda (transações: BEGIN … COMMIT na mesma conexão). */
  withConnection<R>(fn: (conn: PgConn) => Promise<R>): Promise<R>;
  /** Encerra as conexões (roteiros e troca de configuração em desenvolvimento). */
  end(): Promise<void>;
}

const result = (r: { rows?: unknown[]; rowCount?: number | null } | unknown[]): PgResult => {
  // comando múltiplo devolve uma lista de resultados: vale o último
  const one = Array.isArray(r) ? (r[r.length - 1] as { rows?: unknown[]; rowCount?: number | null }) : r;
  const rows = (one?.rows ?? []) as Record<string, any>[];
  return { rows, rowCount: one?.rowCount ?? rows.length };
};

/** URL do banco: a Vercel cria `DATABASE_URL` (e `POSTGRES_URL`) ao conectar um Postgres ao projeto. */
export function postgresUrl(): string {
  return (process.env.DATABASE_URL || process.env.POSTGRES_URL || "").trim();
}

/**
 * Do endereço do banco, só o que não é segredo: a região do provedor (ex.: `sa-east-1`) e se a conexão passa pelo
 * agrupador de conexões dele. Serve ao diagnóstico da instalação — banco longe da região das funções deixa cada tela
 * lenta, porque uma tela faz várias consultas em sequência.
 */
export function postgresEndpoint(url: string = postgresUrl()): { region: string | null; pooled: boolean } {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    // sem endereço (ou endereço inválido): nada a informar
  }
  const region =
    host.match(/\.([a-z0-9-]+)\.(?:aws|azure|gcp)\.neon\.tech$/)?.[1] ?? // Neon: <id>[-pooler].<região>.<nuvem>.neon.tech
    host.match(/(?:^|[.-])((?:us|eu|sa|ap|ca|me|af|il|mx)-(?:[a-z]+-)+\d)(?=[.-]|$)/)?.[1] ?? // demais: região no padrão da AWS em qualquer ponto
    null;
  return { region, pooled: /(^|[.-])pooler([.-]|$)/.test(host) };
}

/**
 * Modo SSL explícito na conexão. O `pg` 8 trata `sslmode=prefer|require|verify-ca` exatamente como `verify-full`
 * (confere o certificado e o nome do servidor), mas avisa em todo processo novo — o aviso aparecia como “erro” no
 * painel da Vercel — que, na próxima versão principal, esses modos passarão à semântica do libpq, mais fraca: `require`
 * deixará de conferir o certificado. Escrever `verify-full` mantém a proteção de hoje, igual, e não a deixa cair numa
 * atualização do cliente. Quem pediu outro modo (`disable`, `no-verify`) ou a compatibilidade com o libpq
 * (`uselibpqcompat=true`) fica como está; o resto do endereço não muda (nenhuma releitura da URL nem da senha).
 */
export function withExplicitSslMode(connectionString: string): string {
  if (/[?&]uselibpqcompat=true(?=&|#|$)/.test(connectionString)) return connectionString;
  return connectionString.replace(/([?&])sslmode=(?:prefer|require|verify-ca)(?=&|#|$)/g, "$1sslmode=verify-full");
}

/** Tempo parada depois do qual o conjunto fecha uma conexão (ms). */
const IDLE_TIMEOUT_MS = 5_000;

/**
 * Conjunto de conexões do `pg`. Poucas conexões por instância e descarte rápido das ociosas: em funções da Vercel as
 * instâncias são suspensas entre requisições (`attachDatabasePool` fecha as ociosas antes da suspensão) e o banco
 * recomendado (Neon) já tem o seu próprio agrupador de conexões no endereço padrão.
 */
export function pgDriver(connectionString: string): PgDriver {
  const pool = new Pool({
    connectionString: withExplicitSslMode(connectionString),
    max: Math.max(1, Number(process.env.PG_POOL_MAX ?? 5)),
    idleTimeoutMillis: IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: 15_000,
    allowExitOnIdle: true,
  });
  // conexão ociosa derrubada pelo servidor não pode virar exceção solta do processo
  pool.on("error", (e) => console.error("[postgres] conexão ociosa encerrada", e.message));
  if (process.env.VERCEL) attachDatabasePool(pool);
  return driverOnPool(pool);
}

/** O que o driver usa do conjunto de conexões: o `Pool` do `pg` (nos testes, um conjunto simulado). */
export interface PoolLike {
  connect(): Promise<PoolClient>;
  end(): Promise<void>;
}

/**
 * Como o driver tolera o banco parado (achado da rodada final, 13/12). O banco recomendado (Neon) para quando fica sem
 * uso e, ao voltar, costuma responder em 1 a 2 s, mas às vezes demora mais: na prévia, 10,9 s depois de 30 min parado.
 * Numa dessas, a ativação de um convite recebeu "O banco de dados não respondeu agora", e a segunda tentativa funcionou.
 *  - A conexão que não abre por falha passageira é tentada de novo depois de uma pausa. É seguro: nada chegou ao banco.
 *    Acesso recusado e cota esgotada não são repetidos. Erro de consulta também não: a consulta pode ter sido executada.
 *  - A conexão que voltou ao conjunto e ficou parada além do limite, pelo relógio, é descartada em vez de reaproveitada:
 *    a função foi suspensa com ela aberta, e o banco pode tê-la encerrado.
 */
export interface ConnectPolicy {
  /** Tentativas de abrir a conexão. */
  attempts: number;
  /** Pausa antes da nova tentativa (ms). */
  retryPauseMs: number;
  /** Conexão parada há mais que isto, pelo relógio, é descartada em vez de reaproveitada (ms). */
  staleAfterMs: number;
}

export const CONNECT_POLICY: ConnectPolicy = { attempts: 2, retryPauseMs: 1_000, staleAfterMs: IDLE_TIMEOUT_MS };

/** Limite de conexões paradas descartadas numa mesma espera (o conjunto tem poucas; evita laço sem fim). */
const MAX_STALE_DISCARDS = 16;

/** O driver sobre um conjunto de conexões. */
export function driverOnPool(pool: PoolLike, policy: ConnectPolicy = CONNECT_POLICY): PgDriver {
  const releasedAt = new WeakMap<PoolClient, number>();

  /** Conexão pronta para uso e a devolução dela (`discard`: fecha em vez de voltar para o conjunto). */
  async function acquire(): Promise<{ client: PoolClient; release: (discard: boolean) => void }> {
    for (let attempt = 1, discarded = 0; ; ) {
      let client: PoolClient;
      try {
        client = await pool.connect();
      } catch (e) {
        const outage = dbOutageOf(e);
        if (attempt >= policy.attempts || outage?.kind === "credentials" || outage?.kind === "quota") throw e;
        console.warn(`[postgres] a conexão não abriu (tentativa ${attempt} de ${policy.attempts}), nova tentativa em ${policy.retryPauseMs} ms:`, outage?.detail ?? String((e as Error)?.message ?? e));
        attempt++;
        await new Promise((resolve) => setTimeout(resolve, policy.retryPauseMs));
        continue;
      }
      const idleSince = releasedAt.get(client);
      if (idleSince !== undefined && Date.now() - idleSince > policy.staleAfterMs && discarded < MAX_STALE_DISCARDS) {
        releasedAt.delete(client);
        client.release(true);
        discarded++;
        continue;
      }
      // queda da conexão durante o uso: a consulta em andamento já recebe o erro, e o evento, sem ouvinte, derrubaria o
      // processo (o conjunto só escuta as conexões paradas)
      const onError = (e: Error) => console.error("[postgres] conexão encerrada durante o uso", e.message);
      client.on("error", onError);
      let released = false;
      return {
        client,
        release(discard) {
          if (released) return;
          released = true;
          client.removeListener("error", onError);
          if (discard) releasedAt.delete(client);
          else releasedAt.set(client, Date.now());
          client.release(discard);
        },
      };
    }
  }

  const conn = (client: PoolClient): PgConn => ({
    query: async (text, params) => result(await client.query(text, params as unknown[] | undefined)),
    exec: async (sql) => {
      await client.query(sql);
    },
  });

  /** Um comando numa conexão do conjunto, como o `pool.query` do `pg`: a conexão que deu erro não volta para ele. */
  async function once<R>(fn: (c: PgConn) => Promise<R>): Promise<R> {
    const { client, release } = await acquire();
    try {
      const out = await fn(conn(client));
      release(false);
      return out;
    } catch (e) {
      release(true);
      throw e;
    }
  }

  return {
    query: (text, params) => once((c) => c.query(text, params)),
    exec: (sql) => once((c) => c.exec(sql)),
    async withConnection(fn) {
      const { client, release } = await acquire();
      let broken = false;
      try {
        return await fn(conn(client));
      } catch (e) {
        // erro de transporte no meio da conversa, ou o servidor encerrando a conexão (57P01 a 57P05, como quando o banco
        // para): a conexão não volta para o conjunto
        broken = typeof (e as { code?: unknown })?.code === "string" && /^(E[A-Z]+|08|57P0[1-5])/.test(String((e as { code: string }).code));
        throw e;
      } finally {
        release(broken);
      }
    },
    end: () => pool.end(),
  };
}
