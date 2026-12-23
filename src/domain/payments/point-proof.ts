import crypto from "node:crypto";
import { findOne } from "@/lib/db";
import type { Doc } from "@/lib/db/types";
import { unscoped } from "@/lib/db/scoped-store";
import { audit } from "@/lib/core/audit";
import { ctxForCompany, requireAction, type Ctx } from "@/lib/core/ctx";
import { assert, BusinessError, PermissionError } from "@/lib/core/errors";
import { getSetting, setSetting } from "@/lib/core/settings";
import { nowIso } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { mercadoPagoBaseUrl } from "./providers";

/**
 * PROVA TEMPORÁRIA do Mercado Pago Point (regras-assumidas §90): descobre, com pagamentos reais pequenos, se chegam ao ERP o
 * código da autorização (no Pix, o endToEndId), o terminal e a operadora. Não é a integração: não cria venda, título nem nota.
 * Sai do sistema depois da prova.
 *
 *  - Desligada enquanto a credencial própria não estiver no servidor (`PROVA_POINT_ACCESS_TOKEN`). O nome fica fora dos
 *    prefixos aceitos na Central de integrações: nenhuma empresa consegue usar esta credencial.
 *  - Do que o provedor devolve, guarda só os dados da operação. Dado do pagador ou do titular do cartão nunca é lido nem gravado.
 */
export const POINT_PROOF_ACTION = "platform.point_proof";
export const POINT_PROOF_ENV = "PROVA_POINT_ACCESS_TOKEN";
/** CNPJ do rodapé oficial do Mercado Pago (não vem na API): a prova confere com o comprovante. */
export const MERCADOPAGO_CNPJ = "10.573.521/0001-91";
export const PROOF_MIN = 100;
export const PROOF_MAX = 1000;
const SCOPE = "platform";
const KEY = "payments.pointProof";
const KEEP = 20;

export const PROOF_KINDS = { credit_card: "Crédito à vista", debit_card: "Débito", qr: "Pix" } as const;
export type ProofKind = keyof typeof PROOF_KINDS;

export interface ProofTerminal { id: string; mode: string }
export interface ProofFound {
  authorizationCode: string | null;
  endToEndId: string | null;
  /** onde o endToEndId veio na resposta (o Pix da maquininha não documenta o campo) */
  endToEndPath: string | null;
  terminalId: string | null;
  acquirer: string | null;
  brand: string | null;
  lastDigits: string | null;
  installments: number | null;
  paymentId: string | null;
  paymentStatus: string | null;
  paid: number | null;
  net: number | null;
  /** nomes (nunca valores) dos campos preenchidos que falam de NSU, autorização, transação ou operadora */
  fieldNames: string[];
}
export interface ProofAttempt {
  ref: string;
  kind: ProofKind;
  amount: number;
  terminalId: string;
  /** sending = o envio pode ou não ter chegado (repetir usa a mesma referência e não duplica) */
  status: string;
  orderId: string | null;
  createdAt: string;
  createdBy: string;
  checkedAt: string | null;
  found: ProofFound | null;
  error: string | null;
}
interface ProofState { terminals: ProofTerminal[]; attempts: ProofAttempt[] }

const token = () => process.env[POINT_PROOF_ENV]?.trim() || null;
export const pointProofOn = () => Boolean(token());

/** Situações em que a maquininha ainda pode cobrar ou o resultado ainda não é conhecido. */
const OPEN = new Set(["sending", "created", "at_terminal", "action_required", "processing"]);
export const proofIsOpen = (a: ProofAttempt) => OPEN.has(a.status);

class MpError extends Error {
  constructor(readonly status: number, readonly code: string) { super(`Mercado Pago ${status || "sem resposta"}${code ? ` (${code})` : ""}`); }
}

async function call(method: string, path: string, opts: { body?: unknown; idem?: string; headers?: Record<string, string> } = {}): Promise<any> {
  const t = token();
  if (!t) throw new BusinessError("A prova está desligada: falta a credencial no servidor.", "point_proof_off");
  let res: Response;
  let text = "";
  try {
    res = await fetch(mercadoPagoBaseUrl() + path, {
      method,
      headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json", ...(opts.idem ? { "X-Idempotency-Key": opts.idem } : {}), ...opts.headers },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      signal: AbortSignal.timeout(15000),
    });
    text = await res.text();
  } catch {
    throw new MpError(0, "");
  }
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* resposta fora do formato: vale o status */ }
  if (!res.ok) throw new MpError(res.status, String(body?.errors?.[0]?.code ?? body?.errorKey ?? body?.error ?? body?.code ?? "").replace(/[^\w.-]/g, "").slice(0, 60));
  return body;
}

const HINT: Record<string, string> = {
  "401": "A credencial não foi aceita. Confira se é a de produção e se foi colada inteira.",
  "403": "A credencial não tem permissão para esta operação.",
  "404": "O Mercado Pago não encontrou o registro.",
  "409": "O Mercado Pago recusou pela situação atual. Veja se a maquininha já tem uma cobrança aberta.",
  "0": "O Mercado Pago não respondeu. Tente de novo.",
};
const explain = (e: unknown) => (e instanceof MpError ? `${HINT[String(e.status)] ?? "O Mercado Pago recusou o pedido."} [${e.message}]` : String((e as Error)?.message ?? e)).slice(0, 300);
const friendly = (e: unknown) => (e instanceof MpError ? new BusinessError(explain(e), "point_proof_provider") : (e as Error));

function guard(ctx: Ctx) {
  if (!ctx.user.isAdmin) throw new PermissionError("Só o administrador da plataforma faz a prova da maquininha.");
  requireAction(ctx, POINT_PROOF_ACTION);
}

const load = async (ctx: Ctx): Promise<ProofState> => {
  const s = await getSetting<ProofState | null>(unscoped(ctx.store), SCOPE, null, KEY, null);
  return { terminals: s?.terminals ?? [], attempts: s?.attempts ?? [] };
};
const save = (ctx: Ctx, s: ProofState) => setSetting(unscoped(ctx.store), SCOPE, null, KEY, { terminals: s.terminals.slice(0, 50), attempts: s.attempts.slice(0, KEEP) }, ctx.user.id);

export async function pointProofState(ctx: Ctx): Promise<ProofState> {
  guard(ctx);
  return load(ctx);
}

/** O histórico fica na empresa da plataforma, nunca na empresa aberta na tela. */
async function log(ctx: Ctx, action: string, summary: string, entityId: string | null = null) {
  const platform = await findOne(unscoped(ctx.store), "companies", [["eq", "isPlatform", true]]);
  assert(platform, "Não há empresa da plataforma cadastrada: sem ela a prova não fica no histórico.");
  await audit(await ctxForCompany(ctx, (platform as Doc).id), { module: "admin", action: `point_proof.${action}`, entityType: "point_proof", entityId, summary });
}

export async function refreshProofTerminals(ctx: Ctx): Promise<ProofTerminal[]> {
  guard(ctx);
  const r = await call("GET", "/terminals/v1/list?limit=50&offset=0").catch((e) => { throw friendly(e); });
  const terminals = ((r?.data?.terminals ?? []) as any[]).filter((t) => t?.id).map((t) => ({ id: String(t.id), mode: String(t.operating_mode ?? "") }));
  await save(ctx, { ...(await load(ctx)), terminals });
  await log(ctx, "terminals", `Prova da maquininha: ${terminals.length} encontrada(s) na conta`);
  return terminals;
}

/** PDV = a maquininha recebe o valor do sistema; STANDALONE = uso normal, digitando nela. */
export async function setProofTerminalMode(ctx: Ctx, terminalId: string, mode: "PDV" | "STANDALONE") {
  guard(ctx);
  assert(mode === "PDV" || mode === "STANDALONE", "Modo inválido.");
  const s = await load(ctx);
  assert(s.terminals.some((t) => t.id === terminalId), "Maquininha não encontrada: busque de novo.");
  await call("PATCH", "/terminals/v1/setup", { body: { terminals: [{ id: terminalId, operating_mode: mode }] } }).catch((e) => { throw friendly(e); });
  await save(ctx, { ...s, terminals: s.terminals.map((t) => (t.id === terminalId ? { ...t, mode } : t)) });
  await log(ctx, "mode", `Prova da maquininha: ${terminalId} em ${mode === "PDV" ? "modo PDV" : "modo normal"}`, terminalId);
}

export async function sendProofCharge(ctx: Ctx, input: { kind: string; amount: number; terminalId: string }): Promise<ProofAttempt> {
  guard(ctx);
  assert(pointProofOn(), "A prova está desligada: falta a credencial no servidor.", "point_proof_off");
  assert(Object.hasOwn(PROOF_KINDS, input.kind), "Escolha crédito, débito ou Pix.");
  assert(Number.isInteger(input.amount) && input.amount >= PROOF_MIN && input.amount <= PROOF_MAX, `O valor da prova vai de ${formatMoney(PROOF_MIN)} a ${formatMoney(PROOF_MAX)}.`);
  const s = await load(ctx);
  assert(s.terminals.some((t) => t.id === input.terminalId), "Escolha a maquininha da lista.");
  assert(!s.attempts.some(proofIsOpen), "Há uma cobrança em aberto. Consulte, repita o envio ou cancele antes de mandar outra.", "point_proof_open");
  const a: ProofAttempt = {
    ref: `PROVA-${crypto.randomUUID()}`, kind: input.kind as ProofKind, amount: input.amount, terminalId: input.terminalId, status: "sending",
    orderId: null, createdAt: nowIso(), createdBy: ctx.user.name, checkedAt: null, found: null, error: null,
  };
  // gravada antes do envio: se a resposta se perder, a mesma referência é repetida e o provedor não duplica
  await save(ctx, { ...s, attempts: [a, ...s.attempts] });
  await log(ctx, "send", `Prova da maquininha: ${PROOF_KINDS[a.kind]} de ${formatMoney(a.amount)} enviado para ${a.terminalId}`, a.ref);
  return transmit(ctx, a);
}

/** Repete um envio sem resposta, com a mesma referência. */
export async function resendProofCharge(ctx: Ctx, ref: string): Promise<ProofAttempt> {
  guard(ctx);
  const a = await attempt(ctx, ref);
  assert(a.status === "sending" && !a.orderId, "Esta cobrança já foi recebida pelo Mercado Pago.");
  return transmit(ctx, a);
}

async function transmit(ctx: Ctx, a: ProofAttempt): Promise<ProofAttempt> {
  try {
    const o = await call("POST", "/v1/orders", {
      idem: a.ref,
      body: {
        type: "point", external_reference: a.ref, expiration_time: "PT10M", description: "Prova de integracao",
        transactions: { payments: [{ amount: (a.amount / 100).toFixed(2) }] },
        config: { point: { terminal_id: a.terminalId, print_on_terminal: "seller_ticket" }, payment_method: { default_type: a.kind } },
      },
    });
    if (!o?.id) throw new MpError(0, "sem_identificador");
    return await patch(ctx, a.ref, { orderId: String(o.id), status: String(o.status ?? "created"), error: null });
  } catch (e) {
    // recusa definitiva encerra; sem resposta, limite ou falha do provedor continua "sending" para repetir
    const refused = e instanceof MpError && e.status >= 400 && e.status < 500 && ![408, 425, 429].includes(e.status);
    await patch(ctx, a.ref, { status: refused ? "refused" : "sending", error: explain(e) });
    throw friendly(e);
  }
}

async function attempt(ctx: Ctx, ref: string): Promise<ProofAttempt> {
  const a = (await load(ctx)).attempts.find((x) => x.ref === ref);
  assert(a, "Cobrança da prova não encontrada.");
  return a as ProofAttempt;
}

async function patch(ctx: Ctx, ref: string, p: Partial<ProofAttempt>): Promise<ProofAttempt> {
  const s = await load(ctx);
  await save(ctx, { ...s, attempts: s.attempts.map((x) => (x.ref === ref ? { ...x, ...p } : x)) });
  return attempt(ctx, ref);
}

export async function checkProofCharge(ctx: Ctx, ref: string): Promise<ProofAttempt> {
  guard(ctx);
  const a = await attempt(ctx, ref);
  assert(a.orderId, "O envio ainda não foi confirmado: use “Repetir o envio”.");
  try {
    const order = await call("GET", `/v1/orders/${encodeURIComponent(a.orderId!)}`);
    const p = order?.transactions?.payments?.[0];
    let payment: any = null;
    if (p?.reference_id && /^\d{1,30}$/.test(String(p.reference_id)))
      payment = await call("GET", `/v1/payments/${p.reference_id}`).catch((e) => { if (e instanceof MpError && e.status === 404) return null; throw e; });
    const status = String(order?.status ?? a.status);
    const updated = await patch(ctx, ref, { status, checkedAt: nowIso(), error: null, found: p?.reference_id || payment ? extractProof(order, payment) : a.found });
    if (status !== a.status) await log(ctx, "check", `Prova da maquininha: ${PROOF_KINDS[a.kind]} de ${formatMoney(a.amount)} — situação ${proofStatusLabel(status)}`, ref);
    return updated;
  } catch (e) {
    await patch(ctx, ref, { error: explain(e) });
    throw friendly(e);
  }
}

export async function cancelProofCharge(ctx: Ctx, ref: string): Promise<ProofAttempt> {
  guard(ctx);
  const a = await attempt(ctx, ref);
  assert(a.orderId && proofIsOpen(a), "Só é possível cancelar uma cobrança em aberto.");
  const o = await call("POST", `/v1/orders/${encodeURIComponent(a.orderId!)}/cancel`, { idem: `cancel-${ref}`, headers: { "x-allow-cancelable-status": "at_terminal" } }).catch((e) => { throw friendly(e); });
  await log(ctx, "cancel", `Prova da maquininha: cancelamento pedido (${PROOF_KINDS[a.kind]} de ${formatMoney(a.amount)})`, ref);
  return patch(ctx, ref, { status: String(o?.status ?? a.status), error: null });
}

export async function refundProofCharge(ctx: Ctx, ref: string): Promise<ProofAttempt> {
  guard(ctx);
  const a = await attempt(ctx, ref);
  assert(a.orderId && a.status === "processed", "Só é possível devolver uma cobrança paga.");
  const o = await call("POST", `/v1/orders/${encodeURIComponent(a.orderId!)}/refund`, { idem: `refund-${ref}` }).catch((e) => { throw friendly(e); });
  await log(ctx, "refund", `Prova da maquininha: devolução pedida (${PROOF_KINDS[a.kind]} de ${formatMoney(a.amount)})`, ref);
  return patch(ctx, ref, { status: String(o?.status ?? a.status), error: null });
}

const STATUS: Record<string, string> = {
  sending: "Envio sem confirmação", refused: "Recusada no envio", created: "Enviada", at_terminal: "Na maquininha", processing: "Processando", action_required: "Conferir na maquininha",
  processed: "Paga", canceled: "Cancelada", failed: "Não aprovada", expired: "Vencida", refunded: "Devolvida",
};
export const proofStatusLabel = (s: string) => STATUS[s] ?? s;

/** endToEndId do Pix (Banco Central): E + 8 do ISPB + data e hora (12) + 11 caracteres. */
const E2E = /E\d{8}20\d{10}[A-Za-z0-9]{11}(?![A-Za-z0-9])/;
/** ramos com dados de pessoas: nunca percorridos */
const PERSONAL = /^(payer|cardholder|collector|additional_info|billing|shipping|identification|bank_info|metadata|user_id)/i;
const INTEREST = /nsu|authoriz|acquirer|e2e|end_to_end|transaction_id|bank_transfer|reference_id|terminal|pos_id|serial|cnpj/i;

/** Só os dados da operação. O endToEndId é procurado pelo formato em qualquer campo que não seja de pessoa. */
export function extractProof(order: any, payment: any): ProofFound {
  const p = order?.transactions?.payments?.[0] ?? {};
  const names: string[] = [];
  let e2e: { value: string; path: string } | null = null;
  const walk = (v: any, path: string, depth: number) => {
    if (v == null || v === "" || depth > 8) return;
    if (typeof v === "object") {
      for (const [k, x] of Object.entries(v)) if (!PERSONAL.test(k)) walk(x, Array.isArray(v) ? path : `${path}.${k}`, depth + 1);
      return;
    }
    if (INTEREST.test(path.split(".").pop()!) && !names.includes(path)) names.push(path);
    const m = e2e ? null : E2E.exec(String(v));
    if (m) e2e = { value: m[0], path };
  };
  walk(order, "order", 0);
  walk(payment, "payment", 0);
  const text = (v: unknown, max = 80) => (v == null || v === "" ? null : String(v).slice(0, max));
  const cents = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100));
  const digits = text(payment?.card?.last_four_digits ?? p.card?.last_digits, 4);
  const found = e2e as { value: string; path: string } | null;
  return {
    authorizationCode: text(payment?.authorization_code, 40), endToEndId: found?.value ?? null, endToEndPath: found?.path ?? null,
    terminalId: text(order?.config?.point?.terminal_id), acquirer: text(payment?.acquirer), brand: text(payment?.payment_method_id ?? p.payment_method?.id, 40),
    lastDigits: digits && /^\d{4}$/.test(digits) ? digits : null, installments: Number(payment?.installments ?? p.payment_method?.installments) || null,
    paymentId: text(payment?.id ?? p.reference_id, 40), paymentStatus: text(payment?.status, 40),
    paid: cents(p.paid_amount ?? payment?.transaction_amount), net: cents(payment?.transaction_details?.net_received_amount), fieldNames: names.slice(0, 40),
  };
}

/** O que a nota precisa para este pagamento: cartão = código da autorização; Pix = endToEndId; e o terminal. */
export function proofVerdict(a: ProofAttempt): { ok: boolean; missing: string[] } | null {
  if (!a.found || !["processed", "refunded"].includes(a.status)) return null;
  const missing: string[] = [];
  if (a.kind === "qr" ? !a.found.endToEndId : !a.found.authorizationCode) missing.push(a.kind === "qr" ? "código único do Pix (endToEndId)" : "código da autorização");
  if (!a.found.terminalId) missing.push("terminal");
  return { ok: !missing.length, missing };
}
