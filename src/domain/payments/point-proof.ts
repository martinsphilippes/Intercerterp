import crypto from "node:crypto";
import { detId, findOne, isConflict } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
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
const VERSION_ID = detId("counter", KEY);
/** o provedor guarda a referência repetida por 24 h; depois disso um novo envio poderia virar outra cobrança */
const RESEND_MS = 12 * 3600_000;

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
  /** no Pix: "mercadopago" (pago dentro do Mercado Pago) ou "external" (outro banco) */
  provider: string | null;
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
interface ProofState { version: number; terminals: ProofTerminal[]; attempts: ProofAttempt[] }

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

const load = async (store: Store): Promise<ProofState> => {
  const s = await getSetting<ProofState | null>(store, SCOPE, null, KEY, null);
  return { version: s?.version ?? 0, terminals: s?.terminals ?? [], attempts: s?.attempts ?? [] };
};

/** Leitura direto do banco: a memória curta de `settings` (15 s por servidor) esconderia uma cobrança recém-enviada. */
const fresh = (ctx: Ctx) => unscoped(ctx.store).transaction((t) => load(t));

/**
 * Toda mudança relê o estado e só grava se ninguém gravou no meio (contador de versão); senão, refaz com o estado novo.
 * Assim duas abas ou dois servidores nunca apagam a cobrança um do outro. Nenhuma chamada ao provedor acontece aqui dentro.
 */
async function mutate(ctx: Ctx, change: (s: ProofState) => Pick<ProofState, "terminals" | "attempts">): Promise<ProofState> {
  const store = unscoped(ctx.store);
  if (!(await store.get("counters", VERSION_ID))) {
    await store.create("counters", { key: KEY, value: 0 }, VERSION_ID).catch((e) => { if (!isConflict(e)) throw e; });
  }
  for (let i = 0; ; i++) {
    try {
      return await store.transaction(async (t) => {
        const s = await load(t);
        const version = s.version + 1;
        await t.increment("counters", VERSION_ID, "value", 1, { min: version, max: version });
        const c = change(s);
        const next: ProofState = { version, terminals: c.terminals.slice(0, 50), attempts: c.attempts.slice(0, KEEP) };
        await setSetting(t, SCOPE, null, KEY, next, ctx.user.id);
        return next;
      });
    } catch (e) {
      if (!isConflict(e) || i >= 7) throw e;
      await new Promise((ok) => setTimeout(ok, 20 + Math.random() * 60));
    }
  }
}

export async function pointProofState(ctx: Ctx): Promise<ProofState> {
  guard(ctx);
  return fresh(ctx);
}

/** O histórico fica na empresa da plataforma, nunca na empresa aberta na tela. */
async function platformCtx(ctx: Ctx): Promise<Ctx> {
  const platform = await findOne(unscoped(ctx.store), "companies", [["eq", "isPlatform", true]]);
  assert(platform, "Não há empresa da plataforma cadastrada: sem ela a prova não fica no histórico.");
  return ctxForCompany(ctx, (platform as Doc).id);
}
async function log(ctx: Ctx, action: string, summary: string, entityId: string | null = null) {
  await audit(await platformCtx(ctx), { module: "admin", action: `point_proof.${action}`, entityType: "point_proof", entityId, summary });
}

export async function refreshProofTerminals(ctx: Ctx): Promise<ProofTerminal[]> {
  guard(ctx);
  const r = await call("GET", "/terminals/v1/list?limit=50&offset=0").catch((e) => { throw friendly(e); });
  const terminals = ((r?.data?.terminals ?? []) as any[]).filter((t) => t?.id).map((t) => ({ id: String(t.id), mode: String(t.operating_mode ?? "") }));
  await mutate(ctx, (s) => ({ ...s, terminals }));
  await log(ctx, "terminals", `Prova da maquininha: ${terminals.length} encontrada(s) na conta`);
  return terminals;
}

/** PDV = a maquininha recebe o valor do sistema; STANDALONE = uso normal, digitando nela. */
export async function setProofTerminalMode(ctx: Ctx, terminalId: string, mode: "PDV" | "STANDALONE") {
  guard(ctx);
  assert(mode === "PDV" || mode === "STANDALONE", "Modo inválido.");
  assert((await fresh(ctx)).terminals.some((t) => t.id === terminalId), "Maquininha não encontrada: busque de novo.");
  await call("PATCH", "/terminals/v1/setup", { body: { terminals: [{ id: terminalId, operating_mode: mode }] } }).catch((e) => { throw friendly(e); });
  await mutate(ctx, (s) => ({ ...s, terminals: s.terminals.map((t) => (t.id === terminalId ? { ...t, mode } : t)) }));
  await log(ctx, "mode", `Prova da maquininha: ${terminalId} em ${mode === "PDV" ? "modo PDV" : "modo normal"}`, terminalId);
}

export async function sendProofCharge(ctx: Ctx, input: { kind: string; amount: number; terminalId: string }): Promise<ProofAttempt> {
  guard(ctx);
  assert(pointProofOn(), "A prova está desligada: falta a credencial no servidor.", "point_proof_off");
  assert(Object.hasOwn(PROOF_KINDS, input.kind), "Escolha crédito, débito ou Pix.");
  assert(Number.isInteger(input.amount) && input.amount >= PROOF_MIN && input.amount <= PROOF_MAX, `O valor da prova vai de ${formatMoney(PROOF_MIN)} a ${formatMoney(PROOF_MAX)}.`);
  await platformCtx(ctx); // sem onde registrar o histórico, nada é enviado
  const a: ProofAttempt = {
    ref: `PROVA-${crypto.randomUUID()}`, kind: input.kind as ProofKind, amount: input.amount, terminalId: input.terminalId, status: "sending",
    orderId: null, createdAt: nowIso(), createdBy: ctx.user.name, checkedAt: null, found: null, error: null,
  };
  // gravada antes do envio: se a resposta se perder, a mesma referência é repetida e o provedor não duplica
  await mutate(ctx, (s) => {
    assert(s.terminals.some((t) => t.id === input.terminalId), "Escolha a maquininha da lista.");
    assert(!s.attempts.some(proofIsOpen), "Há uma cobrança em aberto. Termine, cancele ou encerre antes de mandar outra.", "point_proof_open");
    return { ...s, attempts: [a, ...s.attempts] };
  });
  await log(ctx, "send", `Prova da maquininha: ${PROOF_KINDS[a.kind]} de ${formatMoney(a.amount)} enviado para ${a.terminalId}`, a.ref);
  return transmit(ctx, a, true);
}

/** Repete um envio sem resposta, com a mesma referência. */
export async function resendProofCharge(ctx: Ctx, ref: string): Promise<ProofAttempt> {
  guard(ctx);
  const a = await attempt(ctx, ref);
  assert(a.status === "sending" && !a.orderId, "Esta cobrança já foi recebida pelo Mercado Pago.");
  assert(Date.now() - Date.parse(a.createdAt) < RESEND_MS, "Passou muito tempo para repetir este envio com segurança. Confira no Mercado Pago e encerre.");
  return transmit(ctx, a, false);
}

async function transmit(ctx: Ctx, a: ProofAttempt, first: boolean): Promise<ProofAttempt> {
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
    // recusa definitiva do primeiro envio encerra. Num reenvio não: o primeiro pode ter chegado, e só a pessoa encerra
    const refused = first && e instanceof MpError && e.status >= 400 && e.status < 500 && ![408, 425, 429].includes(e.status);
    await patch(ctx, a.ref, (x) => (x.orderId || x.status !== "sending" ? {} : { status: refused ? "refused" : "sending", error: explain(e) }));
    throw friendly(e);
  }
}

async function attempt(ctx: Ctx, ref: string): Promise<ProofAttempt> {
  const a = (await fresh(ctx)).attempts.find((x) => x.ref === ref);
  assert(a, "Cobrança da prova não encontrada.");
  return a as ProofAttempt;
}

async function patch(ctx: Ctx, ref: string, p: Partial<ProofAttempt> | ((a: ProofAttempt) => Partial<ProofAttempt>)): Promise<ProofAttempt> {
  const s = await mutate(ctx, (x) => ({ ...x, attempts: x.attempts.map((a) => (a.ref === ref ? { ...a, ...(typeof p === "function" ? p(a) : p) } : a)) }));
  return s.attempts.find((a) => a.ref === ref)!;
}

/** Saída para quando o sistema não consegue saber o resultado: a pessoa confere no Mercado Pago e encerra aqui. */
export async function closeProofCharge(ctx: Ctx, ref: string): Promise<ProofAttempt> {
  guard(ctx);
  const a = await attempt(ctx, ref);
  assert(proofIsOpen(a), "Esta cobrança já terminou.");
  await log(ctx, "close", `Prova da maquininha: ${PROOF_KINDS[a.kind]} de ${formatMoney(a.amount)} encerrada à mão, conferida no Mercado Pago`, ref);
  return patch(ctx, ref, (x) => (proofIsOpen(x) ? { status: "closed" } : {}));
}

export async function checkProofCharge(ctx: Ctx, ref: string): Promise<ProofAttempt> {
  guard(ctx);
  const a = await attempt(ctx, ref);
  assert(a.orderId, "O envio ainda não foi confirmado: use “Repetir o envio”.");
  let order: any;
  try {
    order = await call("GET", `/v1/orders/${encodeURIComponent(a.orderId!)}`);
  } catch (e) {
    await patch(ctx, ref, { error: explain(e) });
    throw friendly(e);
  }
  // a situação é gravada antes de buscar o pagamento: se só essa busca falhar, a cobrança paga continua podendo ser devolvida
  const status = String(order?.status ?? a.status);
  await patch(ctx, ref, { status, checkedAt: nowIso(), error: null });
  if (status !== a.status) await log(ctx, "check", `Prova da maquininha: ${PROOF_KINDS[a.kind]} de ${formatMoney(a.amount)} — situação ${proofStatusLabel(status)}`, ref);
  const id = String(order?.transactions?.payments?.[0]?.reference_id ?? "");
  if (!id) return attempt(ctx, ref);
  try {
    if (!/^\d{1,30}$/.test(id)) throw new BusinessError("O número do pagamento veio num formato diferente do esperado.");
    const payment = await call("GET", `/v1/payments/${id}`);
    return await patch(ctx, ref, { found: extractProof(order, payment) });
  } catch (e) {
    return patch(ctx, ref, (x) => ({ found: x.found ?? extractProof(order, null), error: `Não consegui ler os detalhes do pagamento. ${explain(e)}`.slice(0, 300) }));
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
  processed: "Paga", canceled: "Cancelada", failed: "Não aprovada", expired: "Vencida", closed: "Encerrada à mão", refunded: "Devolvida",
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
    terminalId: text(order?.config?.point?.terminal_id), acquirer: text(payment?.acquirer), provider: text(p.provider, 40), brand: text(payment?.payment_method_id ?? p.payment_method?.id, 40),
    lastDigits: digits && /^\d{4}$/.test(digits) ? digits : null, installments: Number(payment?.installments ?? p.payment_method?.installments) || null,
    paymentId: text(payment?.id ?? p.reference_id, 40), paymentStatus: text(payment?.status, 40),
    paid: cents(p.paid_amount ?? payment?.transaction_amount), net: cents(payment?.transaction_details?.net_received_amount), fieldNames: names.slice(0, 40),
  };
}

/** O que a nota precisa para este pagamento: cartão = código da autorização; Pix = endToEndId; e o terminal. */
export function proofVerdict(a: ProofAttempt): { ok: boolean; missing: string[]; inconclusive: boolean } | null {
  if (!a.found || !["processed", "refunded"].includes(a.status)) return null;
  if (a.found.paymentStatus == null) return null; // detalhes do pagamento não lidos: ainda não dá para julgar
  const missing: string[] = [];
  if (a.kind === "qr" ? !a.found.endToEndId : !a.found.authorizationCode) missing.push(a.kind === "qr" ? "código único do Pix (endToEndId)" : "código da autorização");
  if (!a.found.terminalId) missing.push("terminal");
  // Pix pago pelo próprio Mercado Pago pode não passar pelo Banco Central: não prova nada, precisa de outro banco
  const inconclusive = a.kind === "qr" && !a.found.endToEndId && (a.found.provider ? a.found.provider === "mercadopago" : a.found.brand != null && a.found.brand !== "pix");
  return { ok: !missing.length, missing, inconclusive };
}
