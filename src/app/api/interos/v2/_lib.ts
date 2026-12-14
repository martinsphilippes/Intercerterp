import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { getStore, isConflict, sha256 } from "@/lib/db";
import { unscoped } from "@/lib/db/scoped-store";
import type { Store } from "@/lib/db/types";
import { BusinessError } from "@/lib/core/errors";
import { nowIso } from "@/lib/dates";
import { ensureBootstrap } from "@/lib/server/bootstrap";
import { CATALOG_V2_VERSION } from "@/lib/modules/units-v2.generated";
import { authenticateInteros, reachesCompanyId, signingSecretsOf, type InterosClient, type InterosScope } from "@/lib/integrations/interos-auth";
import { retryDueEventsSoon, verifySignature } from "@/domain/licensing/events";

/** Utilitários das rotas /api/interos/v2 (docs/INTEGRATIONS/INTEROS/contrato-interos-erp-v2.md). */
export const API_VERSION = "v2";

const STATUS: Record<string, number> = {
  invalid_request: 400, signature_required: 401, signature_invalid: 401, event_id_required: 400, company_not_found: 404, not_found: 404,
  company_not_allowed: 403, event_replay_mismatch: 409, event_in_progress: 409, license_busy: 409, signing_not_configured: 503,
};

export function ok(data: unknown, init: { status?: number; headers?: Record<string, string>; requestId: string }) {
  return NextResponse.json({ data, meta: { apiVersion: API_VERSION, catalogVersion: CATALOG_V2_VERSION, requestId: init.requestId } }, { status: init.status ?? 200, headers: { "Cache-Control": "no-store", "X-Request-Id": init.requestId, ...(init.headers ?? {}) } });
}
export function fail(status: number, code: string, message: string, requestId: string, details?: unknown) {
  return NextResponse.json({ error: { code, message, details: details ?? null }, meta: { apiVersion: API_VERSION, requestId } }, { status, headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } });
}

export interface V2Request {
  client: InterosClient;
  store: Store;
  requestId: string;
}

export async function handle(req: Request, scope: InterosScope, fn: (r: V2Request) => Promise<Response>): Promise<Response> {
  const started = Date.now();
  const requestId = req.headers.get("x-request-id")?.slice(0, 80) || crypto.randomUUID();
  const auth = authenticateInteros(req.headers.get("authorization"), scope);
  if (!auth.ok) {
    logCall(req, auth.status, auth.code, null, requestId, started);
    return fail(auth.status, auth.code, auth.message, requestId);
  }
  // avisos do ERP que falharam: nova tentativa a cada consulta do Interos (fora do tempo da resposta)
  retryDueEventsSoon();
  let res: Response;
  let code: string | null = null;
  try {
    await ensureBootstrap();
    res = await fn({ client: auth.client, store: unscoped(getStore()), requestId });
  } catch (e: any) {
    if (e instanceof BusinessError) {
      code = e.code;
      res = fail(STATUS[e.code] ?? 422, e.code, e.message, requestId, e.details);
    } else {
      console.error("[interos v2] erro inesperado", e);
      code = "internal_error";
      res = fail(500, "internal_error", "Erro interno no ERP. Reenvie o mesmo evento (mesmo X-Interos-Event-Id).", requestId);
    }
  }
  logCall(req, res.status, code, auth.client.id, requestId, started);
  return res;
}

/**
 * Uma linha por chamada v2 nos logs da Vercel, como já fazem as rotas v1 (`src/lib/service/http.ts`): método, rota,
 * credencial, status, código da recusa, X-Interos-Event-Id, requestId e duração. Nunca o corpo, o token ou a
 * assinatura. É a única marca de uma recusa de autenticação ou de assinatura do lado do ERP: ela não grava nada no banco.
 */
function logCall(req: Request, status: number, code: string | null, client: string | null, requestId: string, started: number) {
  let rota = "";
  try {
    rota = new URL(req.url).pathname;
  } catch {
    /* sem rota */
  }
  const evento = req.headers.get("x-interos-event-id")?.trim().slice(0, 200) || null;
  console.info(JSON.stringify({ servico: "interos.v2", metodo: req.method, rota, cliente: client, status, codigo: code, evento, requestId, ms: Date.now() - started }));
}

/** Empresa da rota: formato válido e alcançada pela credencial (lista `empresas`: senão 403; sem lista, ligada ao Interos: senão 404). */
export async function companyParam(r: Pick<V2Request, "client" | "store">, v: string) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw new BusinessError("Identificador de empresa inválido.", "invalid_request");
  if (!(await reachesCompanyId(r.store, r.client, v))) throw unreachableCompany(r.client);
  return v;
}

/**
 * Empresa fora do alcance. Com lista: 403 company_not_allowed. Sem lista: 404 company_not_found — empresa não vinculada
 * não existe para o Interos e responde igual a uma inexistente (a mesma regra do provisionamento).
 */
export function unreachableCompany(client: InterosClient) {
  return client.companyIds
    ? new BusinessError("Esta credencial não pode operar esta empresa.", "company_not_allowed")
    : new BusinessError("Empresa não encontrada: inexistente ou não vinculada ao Interos.", "company_not_found");
}

/**
 * Escrita assinada e protegida contra repetição: confere HMAC (janela ±5 min) e o X-Interos-Event-Id.
 * O Event-Id só fica registrado DEPOIS da validação (correção 7): corpo inválido ou recusa de validação não consome o
 * evento — o Interos corrige e reenvia com o mesmo Event-Id. Mesmo Event-Id + mesmo corpo já processado → devolve a
 * resposta original; corpo diferente → 409; o mesmo evento ainda em processamento → 409 event_in_progress.
 */
export async function signedWrite(req: Request, r: V2Request, companyId: string, fn: (body: unknown, eventId: string) => Promise<{ status: number; data: unknown; headers?: Record<string, string> }>): Promise<Response> {
  const raw = await req.text();
  if (raw.length > 512 * 1024) throw new BusinessError("Corpo acima de 512 KB.", "invalid_request");
  const secrets = signingSecretsOf(r.client);
  if (!secrets.length) throw new BusinessError("Segredo de assinatura não configurado para esta credencial (campo assinatura de INTEROS_CREDENCIAIS).", "signing_not_configured");
  // troca do segredo sem parada: vale a assinatura feita com qualquer um dos segredos cadastrados
  const checks = secrets.map((secret) => verifySignature(secret, req.headers.get("x-interos-signature"), raw));
  const sig = checks.find((c) => c.ok) ?? checks[0]!;
  if (!sig.ok) throw new BusinessError(sig.reason, req.headers.get("x-interos-signature") ? "signature_invalid" : "signature_required");
  const eventId = req.headers.get("x-interos-event-id")?.trim() ?? "";
  if (!/^[A-Za-z0-9._:-]{8,200}$/.test(eventId)) throw new BusinessError("Cabeçalho X-Interos-Event-Id obrigatório (8 a 200 caracteres).", "event_id_required");
  // validação do corpo antes de registrar o evento
  let body: unknown;
  try {
    body = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    throw new BusinessError("JSON inválido.", "invalid_request");
  }
  const hash = sha256(raw);
  const id = sha256(`${r.client.id}|${eventId}`).slice(0, 32);
  const prior = await r.store.get("interos_events", id);
  if (prior) {
    if (prior.requestHash !== hash) throw new BusinessError("X-Interos-Event-Id já usado com outro conteúdo.", "event_replay_mismatch");
    if (prior.status) return ok(prior.response, { requestId: r.requestId, status: prior.status, headers: { "Idempotent-Replayed": "true" } });
    throw new BusinessError("Este evento ainda está em processamento. Repita em alguns segundos com o mesmo Event-Id.", "event_in_progress");
  }
  try {
    await r.store.create("interos_events", { clientId: r.client.id, eventId, requestHash: hash, status: 0, response: null, at: nowIso(), companyId }, id);
  } catch (e) {
    if (!isConflict(e)) throw e;
    throw new BusinessError("Este evento ainda está em processamento. Repita em alguns segundos com o mesmo Event-Id.", "event_in_progress");
  }
  let out: { status: number; data: unknown; headers?: Record<string, string> };
  try {
    out = await fn(body, eventId);
  } catch (e) {
    // recusa de validação ou falha: o evento não fica consumido (reenvio corrigido com o mesmo Event-Id é aceito)
    await r.store.delete("interos_events", id).catch(() => undefined);
    throw e;
  }
  await r.store.update("interos_events", id, { status: out.status, response: JSON.parse(JSON.stringify(out.data)) });
  return ok(out.data, { requestId: r.requestId, status: out.status, headers: { "Idempotent-Replayed": "false", ...(out.headers ?? {}) } });
}
