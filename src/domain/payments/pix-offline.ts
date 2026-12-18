import { detId, isConflict, listAll } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { formatDateTime, nowIso } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { BusinessError, assert } from "@/lib/core/errors";
import type { Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { enqueue, registerJob } from "@/lib/core/jobs";
import { notify, resolveOccurrence, type NotifyInput } from "@/lib/core/notify";
import { canDo } from "@/lib/permissions";
import { registerRoutine } from "../scheduler";
import { PIX_FEATURE, pixOn, storeReceivedPix } from "./pix-integrated";

/**
 * Pix de venda feita sem internet (pedido do titular, 18/12/2026). Além de aparecer na conciliação Pix como "manual",
 * se em 24 horas o Pix não casar com um recebimento, o gerente é avisado: no painel do gestor, na Central de
 * notificações e no celular (sem dado de cliente). Recebimento = um Pix aprovado do mesmo valor no Mercado Pago da loja
 * perto do horário da venda (cada Pix casa com uma venda só) ou o lançamento da venda conciliado com o extrato do banco.
 * O aviso se resolve sozinho quando casa, quando a venda é cancelada ou quando quem confere o Pix marca "conferido"
 * (com observação, na auditoria). Só com o Pix integrado ligado — é ele que registra o Pix da venda sem internet.
 */

export const OFFLINE_PIX_WINDOW_H = 24;
export type OfflinePixStatus = "pending" | "alerted" | "matched" | "confirmed" | "cancelled";
export const OFFLINE_PIX_LABEL: Record<OfflinePixStatus, string> = {
  pending: "Aguardando (24 h)",
  alerted: "Sem recebimento em 24 h",
  matched: "Conciliado com o extrato",
  confirmed: "Conferido",
  cancelled: "Venda cancelada",
};

const occKey = (checkId: string) => `pix_offline:${checkId}`;
const entryIdOf = (saleId: string, seq: number) => detId("entry", `salepay:${saleId}:${seq}`);

/** Quem é avisado e pode marcar "conferido": o gerente do Pix ou quem concilia o Pix. */
export const canHandleOfflinePix = (user: Parameters<typeof canDo>[0]) => canDo(user, "pix.manual_confirm") || canDo(user, "pix.reconcile");

/**
 * Registra a conferência de 24 h de cada Pix sem confirmação do provedor de uma venda feita sem internet. Chamado depois
 * da venda sincronizada (pix-manual.ts) e, como rede de segurança, pela conferência diária. Repetir não tem efeito.
 */
export async function trackOfflinePix(store: Store, companyId: string, saleId: string, userId: string | null = null) {
  const sale = await store.get("sales", saleId);
  if (!sale || sale.companyId !== companyId) return 0;
  const pays = (await listAll(store, "sale_payments", { filters: [["eq", "saleId", saleId]] })).filter((p) => p.methodKind === "pix" && !p.intentId && !["cancelled", "refunded"].includes(p.status));
  const occurredAt = String(sale.completedAt ?? sale.createdAt ?? nowIso());
  const dueAt = new Date(Date.parse(occurredAt) + OFFLINE_PIX_WINDOW_H * 3600_000).toISOString();
  let n = 0;
  for (const p of pays) {
    const id = detId("pixoff", p.id);
    try {
      await store.create("pix_offline_checks", {
        companyId, branchId: sale.branchId ?? null, saleId, salePaymentId: p.id, seq: p.seq ?? null, saleNumber: String(sale.number ?? ""),
        amount: p.amount, occurredAt, dueAt, status: "pending", createdBy: userId,
      }, id);
    } catch (e) {
      if (!isConflict(e)) throw e;
      continue;
    }
    await enqueue(store, { type: "pix.offline_check", companyId, payload: { checkId: id }, dedupeKey: `pixoff:${id}`, runAt: Date.parse(dueAt) > Date.now() ? dueAt : nowIso(), maxAttempts: 5 });
    n++;
  }
  return n;
}

/** Casou com um recebimento (lançamento conciliado com o extrato) ou a venda/pagamento deixou de valer? */
async function outcomeOf(store: Store, c: Doc): Promise<"bank" | "cancelled" | null> {
  const [p, sale] = await Promise.all([store.get("sale_payments", c.salePaymentId), store.get("sales", c.saleId)]);
  if (!p || !sale || sale.status === "cancelled" || ["cancelled", "refunded"].includes(p.status)) return "cancelled";
  const e = await store.get("account_entries", entryIdOf(c.saleId, Number(p.seq ?? c.seq ?? 0)));
  if (!e) return null;
  if (e.reversedBy) return "cancelled";
  return e.reconciled === true ? "bank" : null;
}

/** Tarefa "pix.offline_check" (no vencimento das 24 h) e conferência diária das pendentes. */
export async function checkOfflinePix(store: Store, companyId: string, checkId: string, now = Date.now()) {
  return runCheck(store, companyId, checkId, now, {});
}

/** Janela, em horas, em torno do horário da venda para procurar o Pix no Mercado Pago da loja (o relógio do caixa varia). */
export const OFFLINE_PIX_MATCH_WINDOW_H = 2;
/** Depois do aviso, a conferência diária ainda procura no Mercado Pago por estes dias (depois, só o extrato). */
const PROVIDER_RECHECK_DAYS = 7;

type CheckOpts = { retryOnProviderError?: boolean; early?: boolean };
type ProviderMatch = "matched" | "not_found" | "no_provider" | "error" | "skipped";

async function runCheck(store: Store, companyId: string, checkId: string, now: number, opts: CheckOpts) {
  const c = await store.get("pix_offline_checks", checkId);
  if (!c || c.companyId !== companyId) return { skipped: "não encontrado" };
  if (c.status !== "pending" && c.status !== "alerted") return { status: c.status };
  const out = await outcomeOf(store, c);
  if (out) {
    await store.update("pix_offline_checks", c.id, out === "bank" ? { status: "matched", matchedVia: "bank", matchedAt: nowIso() } : { status: "cancelled", matchedAt: nowIso() });
    if (c.status === "alerted") await resolveOccurrence(store, occKey(c.id));
    return { status: out === "bank" ? "matched" : "cancelled" };
  }
  const due = Date.parse(c.dueAt) <= now;
  if (c.status === "pending" && !due && !opts.early) return { status: "pending" };
  if (!(await pixOn(store, companyId, c.branchId ?? null, PIX_FEATURE))) return c.status === "alerted" ? { status: "alerted" } : { skipped: "recurso desligado" };
  const tooOld = !opts.early && c.status === "alerted" && now - Date.parse(c.occurredAt) > PROVIDER_RECHECK_DAYS * 86400_000;
  const mp: ProviderMatch = tooOld ? "skipped" : await matchOnProvider(store, companyId, c);
  if (mp === "matched") {
    if (c.status === "alerted") await resolveOccurrence(store, occKey(c.id));
    return { status: "matched", via: "provider" };
  }
  if (c.status === "alerted") return { status: "alerted" };
  if (!due) return { status: "pending" };
  // provedor fora do ar no vencimento: a tarefa tenta de novo mais tarde (se continuar assim, a conferência diária avisa)
  if (mp === "error" && opts.retryOnProviderError) throw new Error("Consulta ao Mercado Pago da loja falhou: nova tentativa mais tarde.");
  const why =
    mp === "not_found" ? "não há Pix aprovado desse valor no Mercado Pago da loja perto do horário da venda, e o lançamento da venda não foi conciliado com o extrato do banco"
    : mp === "error" ? "a consulta ao Mercado Pago da loja falhou, e o lançamento da venda não foi conciliado com o extrato do banco"
    : "o lançamento da venda não foi conciliado com o extrato do banco";
  const what = mp === "no_provider" ? "Confira no extrato: se o dinheiro entrou, concilie ou marque como conferido em Financeiro › Pix." : "Confira no Mercado Pago da loja ou no extrato: se o dinheiro entrou, concilie ou marque como conferido em Financeiro › Pix.";
  const base: Omit<NotifyInput, "audience"> = {
    companyId, branchId: c.branchId ?? null, type: "pix_offline", priority: "high",
    title: `Pix de venda sem internet sem recebimento em 24 h — venda nº ${c.saleNumber}`,
    body: `Pix de ${formatMoney(c.amount)} registrado no caixa sem internet em ${formatDateTime(c.occurredAt)} ainda não casou com um recebimento (${why}). ${what}`,
    link: "/financeiro/pix", originType: "pix_offline_check", originId: c.id, occurrenceKey: occKey(c.id),
  };
  // o gerente do Pix e quem concilia o Pix (a mesma pessoa recebe um aviso só)
  const notified = (await notify(store, { ...base, audience: { action: "pix.manual_confirm" } })) + (await notify(store, { ...base, audience: { action: "pix.reconcile" } }));
  await store.update("pix_offline_checks", c.id, { status: "alerted", alertedAt: nowIso(), notified });
  return { status: "alerted", notified };
}

const txCode = (x: unknown) => String(x ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");

/**
 * Procura no Mercado Pago da loja (credencial do cofre) um Pix aprovado do mesmo valor perto do horário da venda — o
 * comprovante informado no caixa, se bater com o código da transação, tem preferência; depois, o mais perto no horário —
 * e o reserva para esta venda. Cada Pix do provedor casa com uma venda só e nunca com um Pix já usado pelo ERP
 * (cobrança do caixa ou de título). Nada do pagador é lido nem gravado.
 */
async function matchOnProvider(store: Store, companyId: string, c: Doc): Promise<ProviderMatch> {
  const t = Date.parse(c.occurredAt);
  const win = OFFLINE_PIX_MATCH_WINDOW_H * 3600_000;
  let list: Awaited<ReturnType<typeof storeReceivedPix>>;
  try {
    list = await storeReceivedPix(store, companyId, c.branchId ?? null, { from: new Date(t - win).toISOString(), to: new Date(t + win).toISOString() });
  } catch (e) {
    const http = /Mercado Pago (\d{3})/.exec(e instanceof Error ? e.message : "")?.[1];
    console.error(`[pix_offline] consulta ao Mercado Pago da loja falhou${http ? ` (HTTP ${http})` : ""}`);
    return "error";
  }
  if (!list) return "no_provider";
  const typed = txCode((await store.get("sale_payments", c.salePaymentId))?.providerRef);
  const cands = list
    .filter((p) => p.amount === c.amount)
    .map((p) => ({ p, ref: typed.length >= 6 && p.refs.includes(typed), dist: Math.abs((Date.parse(p.at) || t) - t) }))
    .sort((a, b) => Number(b.ref) - Number(a.ref) || a.dist - b.dist);
  for (const { p } of cands) {
    if (await usedByErp(store, companyId, p.providerId)) continue;
    if (!(await claimProviderPix(store, companyId, p.providerId, c.id))) continue;
    await store.update("pix_offline_checks", c.id, { status: "matched", matchedVia: "provider", matchedAt: nowIso(), providerPaymentId: p.providerId });
    return "matched";
  }
  return "not_found";
}

/** Pix do provedor já usado pelo ERP (cobrança Pix do caixa ou de título): não é o Pix da venda feita sem internet. */
async function usedByErp(store: Store, companyId: string, providerId: string) {
  for (const coll of ["payment_intents", "pix_charges"] as const) {
    if ((await listAll(store, coll, { filters: [["eq", "companyId", companyId], ["eq", "providerId", providerId]] })).length) return true;
  }
  return false;
}

/** Reserva do Pix do provedor para esta conferência — chave única por Pix: o mesmo Pix nunca casa com duas vendas. */
async function claimProviderPix(store: Store, companyId: string, providerId: string, checkId: string) {
  const id = detId("pixoffuse", companyId, providerId);
  try {
    await store.create("operations", { companyId, type: "pix_offline_match", status: "done", entityType: "pix_offline_check", entityId: checkId, result: { providerId } }, id);
    return true;
  } catch (e) {
    if (!isConflict(e)) throw e;
    return (await store.get("operations", id))?.entityId === checkId; // a mesma conferência de novo (ex.: falhou depois de reservar)
  }
}

/** Conferência diária: registra o que faltou (rede de segurança) e confere as pendentes e as já avisadas. */
export async function recheckOfflinePix(store: Store, companyId: string, now = Date.now()) {
  // venda sem internet cujo registro da conferência falhou na sincronização: a auditoria do Pix manual mostra quais são
  const since = new Date(now - 3 * 86400_000).toISOString();
  const logs = await listAll(store, "audit_logs", { filters: [["eq", "companyId", companyId], ["gte", "occurredAt", since], ["eq", "action", "pix.manual_confirm"]] });
  let tracked = 0;
  for (const l of logs) if (l.entityType === "sale" && l.entityId && l.after?.offline === true) tracked += await trackOfflinePix(store, companyId, l.entityId);
  const open = await listAll(store, "pix_offline_checks", { filters: [["eq", "companyId", companyId], ["eq", "status", ["pending", "alerted"]]] });
  const out: Record<string, number> = {};
  for (const c of open) {
    const r = await checkOfflinePix(store, companyId, c.id, now);
    const k = "status" in r ? String(r.status) : "skipped";
    out[k] = (out[k] ?? 0) + 1;
  }
  return { tracked, checked: open.length, ...out };
}

/** "Conferido": quem confere o Pix viu o dinheiro no extrato (observação obrigatória, auditoria). */
export async function confirmOfflinePix(ctx: Ctx, checkId: string, note: string | null | undefined) {
  if (!canHandleOfflinePix(ctx.user)) throw new BusinessError("Sem permissão para conferir o Pix.", "forbidden");
  if (!(await pixOn(ctx.store, ctx.companyId, ctx.branchId, PIX_FEATURE))) throw new BusinessError("Pix integrado desligado em Administração › Parâmetros › Recursos.", "feature_off");
  const c = await ctx.store.get("pix_offline_checks", checkId);
  if (!c || c.companyId !== ctx.companyId) throw new BusinessError("Pix não encontrado nesta empresa.", "not_found");
  if (ctx.branchId && c.branchId && c.branchId !== ctx.branchId) throw new BusinessError("Pix de outra filial: selecione a filial da venda.", "forbidden");
  if (c.status !== "pending" && c.status !== "alerted") throw new BusinessError("Este Pix já foi resolvido.", "already");
  const why = String(note ?? "").trim().slice(0, 300);
  assert(why, "Informe a observação (ex.: conferido no extrato de 19/12).");
  await ctx.store.update("pix_offline_checks", c.id, { status: "confirmed", matchedVia: "manual", matchedAt: nowIso(), confirmedBy: ctx.user.id, confirmedByName: ctx.user.name, note: why });
  await resolveOccurrence(ctx.store, occKey(c.id));
  await audit(ctx, {
    module: "finance", action: "pix.offline_confirm", entityType: "sale", entityId: c.saleId,
    summary: `Pix de ${formatMoney(c.amount)} da venda nº ${c.saleNumber} (feita sem internet) marcado como conferido por ${ctx.user.name}`,
    reason: why, related: [`sale:${c.saleId}`, `pix_offline_check:${c.id}`],
  });
}

export interface OfflinePixRow {
  id: string;
  saleId: string;
  saleNumber: string;
  amount: number;
  occurredAt: string;
  dueAt: string;
  status: OfflinePixStatus;
  note: string | null;
  confirmedByName: string | null;
  /** como casou: extrato do banco, Mercado Pago da loja (com o número do pagamento lá) ou conferido à mão */
  matchedVia: "bank" | "provider" | "manual" | null;
  providerPaymentId: string | null;
}

/** Como o Pix casou (tela Financeiro › Pix). */
export const OFFLINE_PIX_VIA_LABEL: Record<"bank" | "provider" | "manual", string> = { bank: "Conciliado com o extrato", provider: "Recebido no Mercado Pago da loja", manual: "Conferido à mão" };

/** Lista da tela Financeiro › Pix (as abertas primeiro). */
export async function listOfflinePix(ctx: Ctx, opts: { sinceDays?: number } = {}): Promise<OfflinePixRow[]> {
  if (!canHandleOfflinePix(ctx.user)) return [];
  const since = new Date(Date.now() - (opts.sinceDays ?? 60) * 86400_000).toISOString();
  const [open, recent] = await Promise.all([
    listAll(ctx.store, "pix_offline_checks", { filters: [["eq", "companyId", ctx.companyId], ["eq", "status", ["pending", "alerted"]]] }),
    listAll(ctx.store, "pix_offline_checks", { filters: [["eq", "companyId", ctx.companyId], ["eq", "status", ["matched", "confirmed", "cancelled"]], ["gte", "occurredAt", since]] }),
  ]);
  const rows = [...open, ...recent].filter((c) => !ctx.branchId || !c.branchId || c.branchId === ctx.branchId);
  const rank: Record<string, number> = { alerted: 0, pending: 1, confirmed: 2, matched: 3, cancelled: 4 };
  return rows
    .map((c) => ({ id: c.id, saleId: c.saleId, saleNumber: String(c.saleNumber ?? ""), amount: c.amount, occurredAt: c.occurredAt, dueAt: c.dueAt, status: c.status as OfflinePixStatus, note: c.note ?? null, confirmedByName: c.confirmedByName ?? null, matchedVia: (c.matchedVia ?? null) as OfflinePixRow["matchedVia"], providerPaymentId: c.providerPaymentId ?? null }))
    .sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || String(b.occurredAt).localeCompare(String(a.occurredAt)));
}

/** Para o painel do gestor e o app do celular: Pix de venda sem internet que passaram das 24 h sem recebimento. */
export async function offlinePixOpen(store: Store, companyId: string, branchIds: string[] | null) {
  const rows = (await listAll(store, "pix_offline_checks", { filters: [["eq", "companyId", companyId], ["eq", "status", "alerted"]] })).filter((c) => !branchIds || !c.branchId || branchIds.includes(c.branchId));
  let count = 0;
  let amount = 0;
  for (const c of rows) {
    if (await outcomeOf(store, c)) continue; // já casou depois do aviso (a conferência diária atualiza a situação)
    count++;
    amount += c.amount ?? 0;
  }
  return { count, amount };
}

/**
 * "Procurar agora" (Financeiro › Pix): confere já — antes das 24 h, se preciso — os Pix em aberto no Mercado Pago da
 * loja e no extrato. Antes das 24 h não avisa ninguém. Quem confere o Pix; fica na auditoria.
 */
export async function recheckOfflinePixNow(ctx: Ctx) {
  if (!canHandleOfflinePix(ctx.user)) throw new BusinessError("Sem permissão para conferir o Pix.", "forbidden");
  if (!(await pixOn(ctx.store, ctx.companyId, ctx.branchId, PIX_FEATURE))) throw new BusinessError("Pix integrado desligado em Administração › Parâmetros › Recursos.", "feature_off");
  const open = (await listAll(ctx.store, "pix_offline_checks", { filters: [["eq", "companyId", ctx.companyId], ["eq", "status", ["pending", "alerted"]]] }))
    .filter((c) => !ctx.branchId || !c.branchId || c.branchId === ctx.branchId)
    .sort((a, b) => String(a.occurredAt).localeCompare(String(b.occurredAt)))
    .slice(0, 30);
  let matched = 0;
  for (const c of open) {
    const r = await runCheck(ctx.store, ctx.companyId, c.id, Date.now(), { early: true });
    if ("status" in r && r.status === "matched") matched++;
  }
  await audit(ctx, {
    module: "finance", action: "pix.offline_recheck", entityType: "pix_offline", entityId: nowIso().slice(0, 10),
    summary: `Pix de venda sem internet: ${open.length} em aberto procurado(s) agora no Mercado Pago da loja e no extrato — ${matched} casou(aram)`,
    after: { checked: open.length, matched },
  });
  return { checked: open.length, matched };
}

registerJob("pix.offline_check", (ctx, payload) => runCheck(ctx.store, ctx.companyId, String(payload.checkId ?? ""), Date.now(), { retryOnProviderError: true }));
registerRoutine("pix.offline_recheck", (store, companyId) => recheckOfflinePix(store, companyId));
