import crypto from "node:crypto";
import { detId, isConflict, listAll, sha256 } from "@/lib/db";
import type { Doc, Store } from "@/lib/db/types";
import { unscoped } from "@/lib/db/scoped-store";
import { nowIso } from "@/lib/dates";
import { BusinessError, assert } from "@/lib/core/errors";
import { requireAction, type Ctx } from "@/lib/core/ctx";
import { audit } from "@/lib/core/audit";
import { isFeatureOn } from "@/lib/core/settings";
import { enqueue, registerJob } from "@/lib/core/jobs";
import { openSecret, sealSecret, secretKeySource } from "@/lib/auth/secret-box";
import { canDo } from "@/lib/permissions";
import { generateVapidKeys, sendWebPush, validSubscription, type PushSubscriptionData, type VapidKeys } from "./web-push";

/**
 * App do gestor no celular (37.05) — aparelhos, PIN, avisos. Regras do titular (18/12/2026):
 *  - mesmo login e mesmas permissões: o celular só abre o ERP com a sessão normal; usar o app exige a permissão
 *    `mobile.use`, que não entra sozinha em nenhum perfil; dentro do app valem as permissões de sempre;
 *  - aprovar pelo celular pede a senha (ou o PIN do aparelho) de novo e fica na auditoria com o aparelho (approvals.ts);
 *  - o aviso no celular não leva dado pessoal: só o tipo do aviso; o detalhe só aparece dentro do app, com login;
 *  - o administrador (`mobile.devices`) desconecta um celular perdido: a sessão daquele aparelho é encerrada e os
 *    avisos param;
 *  - a chave dos avisos (VAPID) é gerada pelo próprio sistema e guardada cifrada no cofre (`fiscal_secrets`, como a
 *    credencial do Pix); ninguém vê a parte secreta;
 *  - tudo começa desligado (`feature.appGestor`, `feature.avisosCelular`).
 * Nunca vão para tela, log ou auditoria: a chave do aparelho (cookie), o endereço/chaves de inscrição dos avisos, o PIN.
 */

export const MOBILE_FEATURE = "appGestor";
export const PUSH_FEATURE = "avisosCelular";
/** cookie httpOnly com a chave do aparelho (o banco guarda só o hash) */
export const DEVICE_COOKIE = "ic_device";
export const PIN_MAX_FAILURES = 5;
export const REAUTH_MAX_FAILURES = 5;
export const REAUTH_WINDOW_MIN = 15;

export async function mobileOn(store: Store, companyId: string, branchId: string | null = null) {
  return isFeatureOn(store, companyId, branchId, MOBILE_FEATURE, false);
}

export async function pushOn(store: Store, companyId: string, branchId: string | null = null) {
  return (await mobileOn(store, companyId, branchId)) && (await isFeatureOn(store, companyId, branchId, PUSH_FEATURE, false));
}

async function requireMobile(ctx: Ctx) {
  requireAction(ctx, "mobile.use");
  if (!(await mobileOn(ctx.store, ctx.companyId, ctx.branchId))) throw new BusinessError("O app do gestor no celular está desligado nesta empresa (Administração › Parâmetros › Recursos).", "feature_off");
}

export const newDeviceKey = () => crypto.randomBytes(32).toString("hex");
const deviceId = (companyId: string, userId: string, keyHash: string) => detId("mdev", companyId, userId, keyHash);

export function platformOf(userAgent: string | null | undefined): string {
  const ua = String(userAgent ?? "");
  if (/iPhone|iPod/i.test(ua)) return "iPhone";
  if (/iPad/i.test(ua)) return "iPad";
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? "Android (celular)" : "Android (tablet)";
  return "Computador";
}

/** Campos que podem ir para a tela (nunca hash da chave, da sessão, do PIN ou a inscrição dos avisos). */
export function publicDevice(d: Doc) {
  return {
    id: d.id as string,
    userId: d.userId as string,
    userName: (d.userName ?? "") as string,
    label: (d.label ?? "") as string,
    platform: (d.platform ?? "") as string,
    status: d.status as "active" | "revoked",
    createdAt: (d.createdAt ?? null) as string | null,
    lastSeenAt: (d.lastSeenAt ?? null) as string | null,
    revokedAt: (d.revokedAt ?? null) as string | null,
    revokeReason: (d.revokeReason ?? null) as string | null,
    hasPin: Boolean(d.pinHash),
    pinLocked: (d.pinFailures ?? 0) >= PIN_MAX_FAILURES,
    pushActive: Boolean(d.pushSealed),
    pushError: (d.pushError ?? null) as string | null,
    lastPushAt: (d.lastPushAt ?? null) as string | null,
  };
}
export type PublicDevice = ReturnType<typeof publicDevice>;

/** Aparelho ativo desta pessoa nesta empresa para a chave do cookie (ou null). */
export async function deviceForKey(store: Store, companyId: string, userId: string, deviceKey: string | null | undefined): Promise<Doc | null> {
  if (!deviceKey || !/^[0-9a-f]{64}$/.test(deviceKey)) return null;
  const d = await store.get("mobile_devices", deviceId(companyId, userId, sha256(deviceKey)));
  return d && d.companyId === companyId && d.userId === userId && d.status === "active" ? d : null;
}

/**
 * Cadastra este aparelho para a pessoa (ou devolve o já cadastrado com a mesma chave). Aparelho desconectado não volta:
 * o cadastro novo usa outra chave. Auditado (sem a chave).
 */
export async function registerDevice(ctx: Ctx, input: { deviceKey: string; sessionSecret: string | null; label?: string | null; userAgent?: string | null }) {
  await requireMobile(ctx);
  assert(/^[0-9a-f]{64}$/.test(input.deviceKey), "Chave do aparelho inválida.");
  const keyHash = sha256(input.deviceKey);
  const id = deviceId(ctx.companyId, ctx.user.id, keyHash);
  const platform = platformOf(input.userAgent);
  const label = String(input.label ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || platform;
  const existing = await ctx.store.get("mobile_devices", id);
  if (existing) {
    if (existing.status !== "active") throw new BusinessError("Este celular foi desconectado. Cadastre-o de novo.", "device_revoked");
    if (existing.label !== label) await ctx.store.update("mobile_devices", id, { label });
    return ctx.store.getOrThrow("mobile_devices", id);
  }
  const data = {
    companyId: ctx.companyId, branchId: null, userId: ctx.user.id, userName: ctx.user.name, label, platform, keyHash,
    sessionHash: input.sessionSecret ? sha256(input.sessionSecret) : null, status: "active", lastSeenAt: nowIso(),
    pinHash: null, pinFailures: 0, pushSealed: null, pushEndpointHash: null, createdBy: ctx.user.id,
  };
  let doc: Doc;
  try {
    doc = await ctx.store.create("mobile_devices", data, id);
  } catch (e) {
    if (!isConflict(e)) throw e;
    return ctx.store.getOrThrow("mobile_devices", id);
  }
  await audit(ctx, { module: "admin", action: "mobile.device_register", entityType: "mobile_device", entityId: id, summary: `Celular “${label}” (${platform}) cadastrado por ${ctx.user.name} no app do gestor`, after: { label, platform } });
  return doc;
}

/** Atualiza "visto por último" e a sessão ligada ao aparelho (para desconectar a sessão certa). */
export async function touchDevice(store: Store, d: Doc, sessionSecret: string | null) {
  const sessionHash = sessionSecret ? sha256(sessionSecret) : d.sessionHash ?? null;
  const stale = !d.lastSeenAt || Date.now() - Date.parse(String(d.lastSeenAt)) > 10 * 60_000;
  if (sessionHash !== (d.sessionHash ?? null) || stale) await store.update("mobile_devices", d.id, { sessionHash, lastSeenAt: nowIso() });
}

export async function listDevices(ctx: Ctx, opts: { all?: boolean } = {}): Promise<PublicDevice[]> {
  if (opts.all) requireAction(ctx, "mobile.devices");
  else requireAction(ctx, "mobile.use");
  const filters: any[] = [["eq", "companyId", ctx.companyId]];
  if (!opts.all) filters.push(["eq", "userId", ctx.user.id]);
  const rows = await listAll(ctx.store, "mobile_devices", { filters });
  return rows.map(publicDevice).sort((a, b) => (a.status === b.status ? String(b.lastSeenAt ?? "").localeCompare(String(a.lastSeenAt ?? "")) : a.status === "active" ? -1 : 1));
}

/**
 * Desconecta um aparelho: a própria pessoa (o seu) ou quem tem `mobile.devices` (qualquer um da empresa — celular
 * perdido). Encerra a sessão ligada ao aparelho, apaga a inscrição dos avisos e bloqueia aprovações por ele. Auditado.
 */
export async function revokeDevice(ctx: Ctx, id: string, reason?: string | null) {
  const d = await ctx.store.get("mobile_devices", id);
  if (!d || d.companyId !== ctx.companyId) throw new BusinessError("Aparelho não encontrado nesta empresa.", "not_found");
  const own = d.userId === ctx.user.id;
  if (own) requireAction(ctx, "mobile.use");
  else requireAction(ctx, "mobile.devices");
  if (d.status !== "active") return { ended: 0, already: true };
  const why = String(reason ?? "").trim().slice(0, 300) || null;
  if (!own) assert(why, "Informe o motivo (ex.: celular perdido).");
  await ctx.store.update("mobile_devices", id, { status: "revoked", revokedAt: nowIso(), revokedBy: ctx.user.id, revokeReason: why, pushSealed: null, pushEndpointHash: null, pinHash: null });
  let ended = 0;
  if (d.sessionHash) {
    const base = unscoped(ctx.store);
    for (const s of await listAll(base, "sessions", { filters: [["eq", "tokenHash", d.sessionHash]] })) {
      if (s.userId !== d.userId) continue;
      await base.delete("sessions", s.id);
      ended++;
    }
  }
  await audit(ctx, {
    module: "admin", action: "mobile.device_revoke", entityType: "mobile_device", entityId: id,
    summary: `Celular “${d.label}” de ${d.userName ?? "—"} desconectado${own ? " pela própria pessoa" : ` por ${ctx.user.name}`}: sessão do aparelho encerrada (${ended}) e avisos parados`,
    reason: why, related: [`user:${d.userId}`],
  });
  return { ended, already: false };
}

// ───────────────────────────── Confirmação de identidade (senha ou PIN do aparelho)

/** Confere a senha da própria pessoa pelo mesmo caminho do login; 5 erros em 15 minutos bloqueiam por um tempo. */
export async function verifyOwnPassword(ctx: Ctx, password: string, purpose: string) {
  assert(password, "Informe a sua senha.");
  const base = unscoped(ctx.store);
  const me = await base.get("users", ctx.user.id);
  if (!me || me.status !== "active") throw new BusinessError("Usuário inativo.", "forbidden");
  const since = new Date(Date.now() - REAUTH_WINDOW_MIN * 60_000).toISOString();
  const failures = (await listAll(base, "audit_logs", { filters: [["eq", "entityType", "user"], ["eq", "entityId", me.id], ["eq", "action", "mobile.reauth_failed"]] })).filter((a) => String(a.occurredAt ?? a.createdAt ?? "") >= since).length;
  if (failures >= REAUTH_MAX_FAILURES) throw new BusinessError(`Muitas tentativas com a senha errada. Aguarde ${REAUTH_WINDOW_MIN} minutos.`, "reauth_blocked");
  const { getAuth } = await import("@/lib/auth/provider");
  const auth = getAuth();
  let probe: string | null = null;
  try {
    probe = (await auth.login(me.email, password, false)).secret;
  } catch {
    await audit(ctx, { module: "admin", action: "mobile.reauth_failed", entityType: "user", entityId: me.id, summary: `Senha incorreta ao confirmar “${purpose}” pelo celular`, result: "failure" });
    throw new BusinessError("Senha incorreta.", "invalid_password");
  } finally {
    if (probe) await auth.logout(probe).catch(() => undefined);
  }
}

function weakPin(pin: string) {
  if (/^(\d)\1{5}$/.test(pin)) return true;
  return "0123456789".includes(pin) || "9876543210".includes(pin);
}

/** Cria (ou troca) o PIN de 6 dígitos deste aparelho — pede a senha. O PIN só vale neste aparelho. */
export async function setDevicePin(ctx: Ctx, d: Doc, pin: string, password: string) {
  await requireMobile(ctx);
  assert(d.userId === ctx.user.id && d.companyId === ctx.companyId && d.status === "active", "Aparelho inválido.");
  assert(/^\d{6}$/.test(pin), "O PIN tem 6 números.");
  assert(!weakPin(pin), "PIN fácil demais (números repetidos ou em sequência). Escolha outro.");
  await verifyOwnPassword(ctx, password, "criar o PIN do celular");
  const { hashPassword } = await import("@/lib/auth/provider");
  await ctx.store.update("mobile_devices", d.id, { pinHash: hashPassword(pin), pinFailures: 0, pinSetAt: nowIso() });
  await audit(ctx, { module: "admin", action: "mobile.pin_set", entityType: "mobile_device", entityId: d.id, summary: `PIN do celular “${d.label}” ${d.pinHash ? "trocado" : "criado"} por ${ctx.user.name}` });
}

/**
 * Pede a identidade de novo antes de uma decisão pelo celular: o PIN do aparelho (5 erros bloqueiam o PIN; volta a
 * valer depois de confirmar com a senha) ou a senha. Devolve o meio usado (vai para a auditoria).
 */
export async function reauthenticate(ctx: Ctx, d: Doc, input: { password?: string | null; pin?: string | null }, purpose: string): Promise<"pin" | "senha"> {
  const pin = String(input.pin ?? "").trim();
  if (pin) {
    if (!d.pinHash) throw new BusinessError("Este celular não tem PIN. Use a senha.", "no_pin");
    if ((d.pinFailures ?? 0) >= PIN_MAX_FAILURES) throw new BusinessError("PIN bloqueado por tentativas erradas. Use a senha.", "pin_locked");
    const { verifyPassword } = await import("@/lib/auth/provider");
    if (!verifyPassword(pin, d.pinHash)) {
      const n = (d.pinFailures ?? 0) + 1;
      await ctx.store.update("mobile_devices", d.id, { pinFailures: n });
      await audit(ctx, { module: "admin", action: "mobile.pin_failed", entityType: "mobile_device", entityId: d.id, summary: `PIN incorreto no celular “${d.label}” ao confirmar “${purpose}” (${n} de ${PIN_MAX_FAILURES})`, result: "failure" });
      throw new BusinessError(n >= PIN_MAX_FAILURES ? "PIN incorreto. O PIN foi bloqueado: use a senha." : "PIN incorreto.", "invalid_pin");
    }
    if (d.pinFailures) await ctx.store.update("mobile_devices", d.id, { pinFailures: 0 });
    return "pin";
  }
  await verifyOwnPassword(ctx, String(input.password ?? ""), purpose);
  if (d.pinFailures) await ctx.store.update("mobile_devices", d.id, { pinFailures: 0 });
  return "senha";
}

// ───────────────────────────── Chave dos avisos (VAPID) no cofre

const vapidSecretId = (companyId: string) => detId("fiscalsecret", `${companyId}|*|push_vapid`);

interface VapidRecord {
  keys: VapidKeys;
  subject: string;
}

async function readVapid(store: Store, companyId: string): Promise<VapidRecord | null | "unreadable"> {
  const d = await store.get("fiscal_secrets", vapidSecretId(companyId));
  if (!d || d.companyId !== companyId) return null;
  const plain = openSecret(d.sealed);
  if (!plain) return "unreadable";
  try {
    const v = JSON.parse(plain);
    return v?.keys?.publicKey && v?.keys?.privateJwk?.d ? { keys: v.keys, subject: String(v.subject ?? "") } : "unreadable";
  } catch {
    return "unreadable";
  }
}

export async function loadVapid(store: Store, companyId: string): Promise<VapidRecord | null> {
  const v = await readVapid(store, companyId);
  return v && v !== "unreadable" ? v : null;
}

/**
 * Chave dos avisos da empresa: gerada pelo próprio sistema na primeira vez e guardada cifrada no cofre. Devolve só a
 * parte pública (é ela que o celular usa para se inscrever). Auditado sem o valor.
 */
export async function ensureVapidPublicKey(ctx: Ctx, origin: string): Promise<string> {
  await requireMobile(ctx);
  if (!(await pushOn(ctx.store, ctx.companyId, ctx.branchId))) throw new BusinessError("Os avisos no celular estão desligados nesta empresa.", "feature_off");
  const cur = await readVapid(ctx.store, ctx.companyId);
  if (cur && cur !== "unreadable") return cur.keys.publicKey;
  assert(secretKeySource() !== "missing", "Chave de cifra do servidor não configurada: a chave dos avisos não foi gerada.");
  const keys = generateVapidKeys();
  const subject = /^https:\/\//.test(origin) ? origin.replace(/\/$/, "") : "mailto:avisos@intercert.invalid";
  const id = vapidSecretId(ctx.companyId);
  const data = { companyId: ctx.companyId, branchId: null, scopeKey: `${ctx.companyId}|*`, kind: "push_vapid", sealed: sealSecret(JSON.stringify({ v: 1, keys, subject })), sealedAt: nowIso(), updatedBy: ctx.user.id };
  if (cur === "unreadable") {
    // a chave de cifra do servidor mudou: gera outra (os celulares precisam ativar os avisos de novo)
    await ctx.store.update("fiscal_secrets", id, data);
    for (const d of await listAll(ctx.store, "mobile_devices", { filters: [["eq", "companyId", ctx.companyId], ["eq", "status", "active"]] })) {
      if (d.pushSealed) await ctx.store.update("mobile_devices", d.id, { pushSealed: null, pushEndpointHash: null, pushError: "Os avisos precisam ser ativados de novo neste celular." });
    }
  } else {
    try {
      await ctx.store.create("fiscal_secrets", { ...data, createdBy: ctx.user.id }, id);
    } catch (e) {
      if (!isConflict(e)) throw e;
      const again = await loadVapid(ctx.store, ctx.companyId);
      if (again) return again.keys.publicKey;
      throw e;
    }
  }
  await audit(ctx, { module: "admin", action: "mobile.push_key_create", entityType: "push_key", entityId: id, summary: "Chave dos avisos no celular gerada pelo sistema e guardada no cofre (cifrada); a parte secreta não aparece em tela nem em registro" });
  return keys.publicKey;
}

// ───────────────────────────── Inscrição dos avisos

export async function savePushSubscription(ctx: Ctx, d: Doc, subscription: unknown) {
  await requireMobile(ctx);
  if (!(await pushOn(ctx.store, ctx.companyId, ctx.branchId))) throw new BusinessError("Os avisos no celular estão desligados nesta empresa.", "feature_off");
  assert(d.userId === ctx.user.id && d.companyId === ctx.companyId && d.status === "active", "Cadastre este celular antes de ativar os avisos.");
  const sub = validSubscription(subscription);
  if (!sub) throw new BusinessError("O navegador do celular devolveu uma inscrição de avisos inválida ou de um serviço não reconhecido.", "invalid_subscription");
  const endpointHash = sha256(sub.endpoint);
  // um celular recebe os avisos de UMA pessoa: outra inscrição igual nesta empresa deixa de receber
  for (const o of await listAll(ctx.store, "mobile_devices", { filters: [["eq", "companyId", ctx.companyId], ["eq", "pushEndpointHash", endpointHash]] })) {
    if (o.id !== d.id) await ctx.store.update("mobile_devices", o.id, { pushSealed: null, pushEndpointHash: null, pushError: "Os avisos deste celular passaram para outra pessoa." });
  }
  await ctx.store.update("mobile_devices", d.id, { pushSealed: sealSecret(JSON.stringify(sub)), pushEndpointHash: endpointHash, pushEnabledAt: nowIso(), pushError: null });
  await audit(ctx, { module: "admin", action: "mobile.push_on", entityType: "mobile_device", entityId: d.id, summary: `Avisos ativados no celular “${d.label}” de ${ctx.user.name}` });
}

export async function removePushSubscription(ctx: Ctx, d: Doc) {
  requireAction(ctx, "mobile.use");
  assert(d.userId === ctx.user.id && d.companyId === ctx.companyId, "Aparelho inválido.");
  if (!d.pushSealed) return;
  await ctx.store.update("mobile_devices", d.id, { pushSealed: null, pushEndpointHash: null });
  await audit(ctx, { module: "admin", action: "mobile.push_off", entityType: "mobile_device", entityId: d.id, summary: `Avisos desativados no celular “${d.label}” de ${ctx.user.name}` });
}

// ───────────────────────────── O que vai no aviso (nunca dado pessoal)

/** Texto do aviso por tipo — fixo; não usa o título nem o corpo da notificação (que podem ter nome de cliente). */
export const PUSH_TEXT: Record<string, string> = {
  purchase_review: "Compra aguardando análise",
  payable_due: "Conta a pagar perto do vencimento",
  receivable_overdue: "Conta a receber vencida",
  stock_min: "Produto abaixo do estoque mínimo",
  fiscal_rejected: "Nota fiscal com problema",
  integration_failure: "Falha numa integração",
  cash: "Aviso do caixa",
  deadline: "Prazo se aproximando",
  ticket: "Atualização de chamado",
  backup: "Aviso da cópia de segurança",
  pix_offline: "Pix de venda sem internet não conferido",
  info: "Novo aviso",
};

/** Tipos enviados ao celular quando a pessoa não escolheu (os demais só aparecem dentro do app). */
export const PUSH_DEFAULT_TYPES = ["purchase_review", "payable_due", "cash", "fiscal_rejected", "integration_failure", "pix_offline"];
export const PUSH_PREFS_KEY = "mobile_push";

export function pushPayloadFor(n: Pick<Doc, "id" | "type">) {
  return { title: "Intercert", body: `${PUSH_TEXT[n.type] ?? "Novo aviso"}. Abra o app para ver o detalhe.`, url: `/celular/avisos/${n.id}`, tag: String(n.type ?? "info") };
}

export async function pushTypesOf(store: Store, userId: string): Promise<string[]> {
  const p = await store.get("user_prefs", detId("pref", userId, PUSH_PREFS_KEY)).catch(() => null);
  return Array.isArray(p?.value?.types) ? p!.value.types.filter((t: unknown) => typeof t === "string" && t in PUSH_TEXT) : PUSH_DEFAULT_TYPES;
}

export async function savePushTypes(ctx: Ctx, types: string[]) {
  await requireMobile(ctx);
  const clean = [...new Set(types.filter((t) => t in PUSH_TEXT))];
  const id = detId("pref", ctx.user.id, PUSH_PREFS_KEY);
  const base = unscoped(ctx.store);
  const cur = await base.get("user_prefs", id);
  if (cur) await base.update("user_prefs", id, { value: { types: clean } });
  else await base.create("user_prefs", { userId: ctx.user.id, key: PUSH_PREFS_KEY, value: { types: clean } }, id);
  await audit(ctx, { module: "admin", action: "mobile.push_types", entityType: "user", entityId: ctx.user.id, summary: `${ctx.user.name} escolheu os avisos que vão para o celular (${clean.length} tipo(s))`, after: { types: clean } });
}

/**
 * Chamado depois de criar notificações (src/lib/core/notify.ts): com os avisos ligados, enfileira um envio por aparelho
 * inscrito da pessoa (tarefa durável, com retentativa). Recurso desligado: não faz nada (nem lê aparelhos).
 */
export async function queueMobilePush(store: Store, companyId: string, branchId: string | null, items: Array<{ id: string; userId: string; type: string; priority?: string | null }>) {
  if (!items.length || !companyId) return 0;
  if (!(await pushOn(store, companyId, branchId))) return 0;
  let n = 0;
  const byUser = new Map<string, typeof items>();
  for (const it of items) byUser.set(it.userId, [...(byUser.get(it.userId) ?? []), it]);
  for (const [userId, list] of byUser) {
    const devices = (await listAll(store, "mobile_devices", { filters: [["eq", "companyId", companyId], ["eq", "userId", userId], ["eq", "status", "active"]] })).filter((d) => d.pushSealed);
    if (!devices.length) continue;
    const types = await pushTypesOf(store, userId);
    for (const it of list) {
      if (!types.includes(it.type) && it.priority !== "critical") continue;
      for (const d of devices) {
        await enqueue(store, { type: "mobile.push", companyId, payload: { deviceId: d.id, notificationId: it.id }, dedupeKey: `mpush:${it.id}:${d.id}`, maxAttempts: 5 });
        n++;
      }
    }
  }
  return n;
}

function openSubscription(sealed: string | null | undefined): PushSubscriptionData | null {
  try {
    const v = JSON.parse(openSecret(sealed) ?? "null");
    return v ? validSubscription({ endpoint: v.endpoint, keys: { p256dh: v.p256dh, auth: v.auth } }) : null;
  } catch {
    return null;
  }
}

/** Envio de um aviso (tarefa "mobile.push"). Sem registro do endereço, das chaves ou do conteúdo. */
export async function deliverMobilePush(ctx: Ctx, payload: { deviceId: string; notificationId: string }) {
  const d = await ctx.store.get("mobile_devices", payload.deviceId);
  if (!d || d.companyId !== ctx.companyId || d.status !== "active" || !d.pushSealed) return { skipped: "aparelho sem avisos" };
  const n = await ctx.store.get("notifications", payload.notificationId);
  if (!n || n.companyId !== ctx.companyId || n.userId !== d.userId) return { skipped: "aviso de outra pessoa" };
  if (n.readAt || n.archivedAt) return { skipped: "já lido" };
  if (!(await pushOn(ctx.store, ctx.companyId, n.branchId ?? null))) return { skipped: "recurso desligado" };
  const vapid = await loadVapid(ctx.store, ctx.companyId);
  if (!vapid) return { skipped: "sem chave dos avisos" };
  const sub = openSubscription(d.pushSealed);
  if (!sub) {
    await ctx.store.update("mobile_devices", d.id, { pushSealed: null, pushEndpointHash: null, pushError: "Inscrição dos avisos ilegível. Ative de novo no celular." });
    return { skipped: "inscrição ilegível" };
  }
  const r = await sendWebPush(sub, pushPayloadFor(n), vapid.keys, vapid.subject, { urgency: n.priority === "high" || n.priority === "critical" ? "high" : "normal" });
  if (r.status >= 200 && r.status < 300) {
    await ctx.store.update("mobile_devices", d.id, { lastPushAt: nowIso(), pushError: null });
    return { sent: true };
  }
  if (r.gone) {
    await ctx.store.update("mobile_devices", d.id, { pushSealed: null, pushEndpointHash: null, pushFailedAt: nowIso(), pushError: "O celular deixou de aceitar avisos (permissão retirada ou app removido). Ative de novo no celular." });
    return { sent: false, gone: true };
  }
  if (r.retry) throw new Error(`Serviço de avisos respondeu ${r.status}; nova tentativa mais tarde.`);
  await ctx.store.update("mobile_devices", d.id, { pushFailedAt: nowIso(), pushError: `Serviço de avisos recusou o envio (${r.status}).` });
  return { sent: false, status: r.status };
}

registerJob("mobile.push", (ctx, payload) => deliverMobilePush(ctx, payload));

/** Pode desconectar aparelhos de outras pessoas? (tela de administração) */
export const canManageDevices = (user: Parameters<typeof canDo>[0]) => canDo(user, "mobile.devices");
