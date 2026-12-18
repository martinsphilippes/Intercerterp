import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/bootstrap", () => ({ ensureBootstrap: async () => undefined }));
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { freshStore } from "./helpers";
import "@/domain/jobs-registry";
import type { Ctx } from "@/lib/core/ctx";
import type { MemoryStore } from "@/lib/db/memory-store";
import { listAll } from "@/lib/db";
import { FEATURE_DEFAULTS, setSetting } from "@/lib/core/settings";
import { runDueJobs } from "@/lib/core/jobs";
import { notify } from "@/lib/core/notify";
import { getAuth } from "@/lib/auth/provider";
import { today } from "@/lib/dates";
import { seedBase, DEMO_PASSWORD, type DemoRefs } from "@/domain/seed/base";
import { createTitle } from "@/domain/finance";
import { PARAM_MAP } from "@/app/(app)/administracao/parametros/catalog";
import { SPECIAL_ACTIONS, ROLE_TEMPLATES } from "@/lib/permissions";
import { ACTIONS_NOT_SYNCED, templateSyncPlan } from "@/lib/auth/role-sync";
import { MODULES_CATALOG } from "@/lib/modules/catalog";
import { modulesForPath } from "@/lib/modules/surfaces";
import { NAV } from "@/components/shell/nav";
import { COLLECTION_MAP } from "@/lib/db/schema";
import {
  deviceForKey, ensureVapidPublicKey, listDevices, loadVapid, newDeviceKey, pushPayloadFor, queueMobilePush, registerDevice, revokeDevice, savePushSubscription, savePushTypes, setDevicePin,
} from "@/domain/mobile/devices";
import { decideFromPhone, pendingApprovals } from "@/domain/mobile/approvals";
import { mobilePanel } from "@/domain/mobile/panel";
import { allowedPushEndpoint, encryptPushPayload, validSubscription } from "@/domain/mobile/web-push";

/**
 * Etapa 7, grupo 7 — App do gestor no celular (37.05): painel, aprovações e avisos. Regras do titular: mesmo login e
 * mesmas permissões (nada entra sozinho nos perfis); aprovar pede a senha ou o PIN de novo e fica na auditoria com o
 * aparelho; o aviso não leva dado pessoal; o administrador desconecta um celular perdido; a chave dos avisos (VAPID) é
 * gerada pelo sistema e guardada no cofre; tudo começa desligado. O serviço de avisos do celular é falso (fetch).
 */

const ROOT = path.resolve(__dirname, "..");
const PASS = DEMO_PASSWORD;
const FCM = "https://fcm.googleapis.com/fcm/send/aparelho-de-teste-123";

/** "Celular": par de chaves e segredo de autenticação do navegador, como o PushManager entrega. */
function phone(endpoint = FCM) {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, auth, sub: { endpoint, expirationTime: null, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } } };
}

/** O que o celular faz ao receber: decifra (RFC 8291) — escrito à parte, para conferir o lado do servidor. */
function decryptOnPhone(body: Buffer, ecdh: crypto.ECDH, auth: Buffer): string {
  const salt = body.subarray(0, 16);
  expect(body.readUInt32BE(16)).toBe(4096);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  const h = (k: Buffer, d: Buffer) => crypto.createHmac("sha256", k).update(d).digest();
  const uaPublic = ecdh.getPublicKey();
  const prkKey = h(auth, ecdh.computeSecret(asPublic));
  const ikm = h(prkKey, Buffer.concat([Buffer.from("WebPush: info\0", "latin1"), uaPublic, asPublic, Buffer.from([1])]));
  const prk = h(salt, ikm);
  const cek = h(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "latin1")).subarray(0, 16);
  const nonce = h(prk, Buffer.from("Content-Encoding: nonce\0\x01", "latin1")).subarray(0, 12);
  const d = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  let end = plain.length - 1;
  while (end >= 0 && plain[end] === 0) end--;
  expect(plain[end]).toBe(2);
  return plain.subarray(0, end).toString("utf8");
}

/** Confere o token VAPID (ES256) com a chave pública que foi para o celular. */
function verifyVapid(authorization: string, aud: string) {
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(authorization);
  expect(m).toBeTruthy();
  const [h, p, s] = m![1].split(".");
  const pub = Buffer.from(m![2], "base64url");
  const key = crypto.createPublicKey({ key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") }, format: "jwk" });
  expect(crypto.verify("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"))).toBe(true);
  const claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
  expect(claims.aud).toBe(aud);
  expect(claims.exp * 1000).toBeGreaterThan(Date.now());
  return { claims, publicKey: m![2] };
}

describe("etapa 7, grupo 7 — app do gestor no celular (37.05)", () => {
  let store: MemoryStore;
  let refs: DemoRefs;
  let admin: Ctx;
  let manager: Ctx;
  let cashier: Ctx;
  let sent: Array<{ url: string; headers: Headers; body: Buffer }>;
  let pushStatus: number;
  let logs: string[];
  const on = (key: string, v = true) => setSetting(store, refs.company.id, null, `feature.${key}`, v);
  const withActions = (c: Ctx, ...a: string[]): Ctx => ({ ...c, user: { ...c.user, actions: [...((c.user.actions as string[]) ?? []), ...a] as any } });
  const payable = (idemKey: string, amount = 12_345) =>
    createTitle(admin, { kind: "payable", partyName: "Fornecedor Celular", description: "Boleto do mês", originType: "manual", installments: [{ dueDate: today(), amount }], idemKey, branchId: refs.branches.matriz.id } as any);

  beforeEach(async () => {
    sent = [];
    pushStatus = 201;
    logs = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init: RequestInit = {}) => {
        sent.push({ url: String(url), headers: new Headers(init.headers as any), body: Buffer.from(init.body as Uint8Array) });
        return new Response(null, { status: pushStatus });
      }),
    );
    for (const k of ["log", "info", "warn", "error"] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void logs.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")));
    store = freshStore();
    refs = await seedBase(store);
    admin = await refs.ctxFor("admin", "matriz");
    manager = await refs.ctxFor("manager", "matriz");
    cashier = await refs.ctxFor("cashier", "matriz");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("tudo começa desligado; permissões próprias que não entram sozinhas nos perfis; telas atrás do recurso e da permissão", async () => {
    for (const k of ["appGestor", "avisosCelular"]) {
      expect((FEATURE_DEFAULTS as Record<string, boolean>)[k]).toBe(false);
      expect(PARAM_MAP[`feature.${k}`]?.default).toBe(false);
    }
    const keys = SPECIAL_ACTIONS.map((a) => a.key as string);
    for (const a of ["mobile.use", "mobile.devices"]) {
      expect(keys).toContain(a);
      expect(ACTIONS_NOT_SYNCED).toContain(a);
    }
    for (const t of ROLE_TEMPLATES) {
      const old = (t.actions as string[]).filter((a) => !ACTIONS_NOT_SYNCED.includes(a));
      const plan = templateSyncPlan({ id: "r", system: true, key: t.key, actions: old, templateActions: old });
      for (const a of ["mobile.use", "mobile.devices"]) expect(plan?.missing ?? []).not.toContain(a);
    }
    // perfil gravado sem a permissão nova (o Gerente de hoje): nada do app funciona
    expect(manager.user.actions ?? []).not.toContain("mobile.use");
    await on("appGestor");
    await expect(registerDevice(manager, { deviceKey: newDeviceKey(), sessionSecret: null })).rejects.toThrow();
    await expect(listDevices(manager)).rejects.toThrow();
    // recurso desligado: nem quem tem a permissão usa; nenhum aviso é enfileirado
    await on("appGestor", false);
    await expect(registerDevice(admin, { deviceKey: newDeviceKey(), sessionSecret: null })).rejects.toMatchObject({ code: "feature_off" });
    await expect(decideFromPhone(admin, null, { kind: "payable", id: "x", decision: "approve", password: PASS })).rejects.toMatchObject({ code: "feature_off" });
    expect(await queueMobilePush(store, refs.company.id, null, [{ id: "n1", userId: admin.user.id, type: "purchase_review", priority: "critical" }])).toBe(0);
    expect(await notify(store, { companyId: refs.company.id, type: "purchase_review", title: "Compra para revisar", audience: { userIds: [admin.user.id] } })).toBe(1);
    expect(await listAll(store, "jobs", { filters: [["eq", "type", "mobile.push"]] })).toHaveLength(0);
    // telas: catálogo, menu e proteção
    expect(COLLECTION_MAP["mobile_devices"]).toBeTruthy();
    const painel = MODULES_CATALOG.find((m) => m.key === "plataforma.painel")!;
    expect(painel.surfaces.features).toEqual(expect.arrayContaining(["appGestor", "avisosCelular"]));
    expect(painel.surfaces.permissions).toEqual(expect.arrayContaining(["mobile.use", "mobile.devices"]));
    expect(painel.surfaces.jobs).toContain("mobile.push");
    for (const r of ["/celular", "/celular/aprovacoes", "/celular/avisos/x", "/celular/aparelho", "/administracao/celulares"]) expect(modulesForPath(r)?.modules, r).toContain("plataforma.painel");
    const nav = NAV.flatMap((g) => g.items.map((i) => `${i.href}|${i.feature ?? ""}|${i.action ?? ""}`));
    expect(nav).toContain("/celular|appGestor|mobile.use");
    expect(nav).toContain("/administracao/celulares|appGestor|mobile.devices");
    const src = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");
    expect(src("src/app/(app)/celular/session.ts")).toMatch(/requireFeaturePage\(s, "appGestor"\)[\s\S]*canDo\(s\.user, "mobile\.use"\)/);
    for (const f of ["page.tsx", "aprovacoes/page.tsx", "aprovacoes/[kind]/[id]/page.tsx", "avisos/page.tsx", "avisos/[id]/page.tsx", "aparelho/page.tsx"]) expect(src(`src/app/(app)/celular/${f}`), f).toContain("mobileSession()");
    const adminPage = src("src/app/(app)/administracao/celulares/page.tsx");
    expect(adminPage).toContain('requireFeaturePage(s, "appGestor")');
    expect(adminPage).toContain('canDo(s.user, "mobile.devices")');
  });

  it("mesmas permissões: o painel do celular mostra só o que o perfil já vê no computador", async () => {
    await on("appGestor");
    await payable("mob-painel-1");
    const mods = { purchases: true, payables: true };
    const branchIds = [refs.branches.matriz.id as string];
    const pAdmin = await mobilePanel(admin, { branchIds, consolidated: false, modules: mods });
    expect(pAdmin.sales).toBeTruthy();
    expect(pAdmin.openCash).not.toBeNull();
    expect(pAdmin.finance?.payableToday.count).toBeGreaterThanOrEqual(1);
    expect(pAdmin.approvals.total).toBeGreaterThanOrEqual(1);
    // o caixa vê vendas e caixa, mas não o financeiro nem aprovações (não tem essas permissões no computador)
    const pCash = await mobilePanel(withActions(cashier, "mobile.use"), { branchIds, consolidated: false, modules: mods });
    expect(pCash.sales).toBeTruthy();
    expect(pCash.openCash).not.toBeNull();
    expect(pCash.finance).toBeNull();
    expect(pCash.approvals.total).toBe(0);
    // módulo de contas a pagar fora do contrato: a aprovação não aparece nem para o administrador
    expect((await pendingApprovals(admin, { purchases: true, payables: false })).filter((a) => a.kind === "payable")).toHaveLength(0);
  });

  it("aprovar pelo celular exige o aparelho cadastrado e a senha (ou o PIN) de novo; fica na auditoria com o aparelho", async () => {
    await on("appGestor");
    const t = (await payable("mob-pay-1")) as any;
    expect(t.approvalStatus).toBe("pending");
    expect((await pendingApprovals(admin, { purchases: true, payables: true })).map((a) => a.id)).toContain(t.id);
    // sem aparelho cadastrado: recusado
    await expect(decideFromPhone(admin, null, { kind: "payable", id: t.id, decision: "approve", password: PASS })).rejects.toMatchObject({ code: "device_required" });
    const d = await registerDevice(admin, { deviceKey: newDeviceKey(), sessionSecret: null, label: "Celular da Ana", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" });
    expect(d.platform).toBe("iPhone");
    // sem senha ou com a senha errada: recusado, e a tentativa errada fica registrada
    await expect(decideFromPhone(admin, d, { kind: "payable", id: t.id, decision: "approve" })).rejects.toThrow(/senha/i);
    await expect(decideFromPhone(admin, d, { kind: "payable", id: t.id, decision: "approve", password: "senha-errada" })).rejects.toMatchObject({ code: "invalid_password" });
    expect((await store.get("titles", t.id))!.approvalStatus).toBe("pending");
    expect(await listAll(store, "audit_logs", { filters: [["eq", "action", "mobile.reauth_failed"]] })).toHaveLength(1);
    // com a senha: aprova pelo fluxo de sempre; a conferência da senha não deixa sessão aberta
    const sessions = (await listAll(store, "sessions", {})).length;
    await decideFromPhone(admin, d, { kind: "payable", id: t.id, decision: "approve", password: PASS });
    expect((await listAll(store, "sessions", {})).length).toBe(sessions);
    expect((await store.get("titles", t.id))!.approvalStatus).toBe("approved");
    expect(await listAll(store, "audit_logs", { filters: [["eq", "action", "payable.approve"], ["eq", "entityId", t.id]] })).toHaveLength(1);
    const a = (await listAll(store, "audit_logs", { filters: [["eq", "action", "mobile.approval"]] }))[0];
    expect(a.after).toMatchObject({ kind: "payable", decision: "approve", deviceId: d.id, deviceLabel: "Celular da Ana", platform: "iPhone", confirmedWith: "senha" });
    expect(a.related).toContain(`mobile_device:${d.id}`);
    expect(JSON.stringify(await listAll(store, "audit_logs", {}))).not.toContain(PASS);
    // PIN de 6 números, só deste aparelho; criar pede a senha; PIN fácil é recusado
    await expect(setDevicePin(admin, d, "123456", PASS)).rejects.toThrow(/fácil/);
    await expect(setDevicePin(admin, d, "583914", "senha-errada")).rejects.toThrow(/Senha incorreta/);
    await setDevicePin(admin, d, "583914", PASS);
    let dev = (await store.get("mobile_devices", d.id))!;
    expect(dev.pinHash).toBeTruthy();
    expect(JSON.stringify(dev)).not.toContain("583914");
    const t2 = (await payable("mob-pay-2")) as any;
    await expect(decideFromPhone(admin, dev, { kind: "payable", id: t2.id, decision: "approve", pin: "111222" })).rejects.toMatchObject({ code: "invalid_pin" });
    dev = (await store.get("mobile_devices", d.id))!;
    await decideFromPhone(admin, dev, { kind: "payable", id: t2.id, decision: "approve", pin: "583914" });
    const a2 = (await listAll(store, "audit_logs", { filters: [["eq", "action", "mobile.approval"], ["eq", "entityId", t2.id]] }))[0];
    expect(a2.after.confirmedWith).toBe("pin");
    // 5 PINs errados bloqueiam o PIN; volta a valer a senha (que desbloqueia)
    const t3 = (await payable("mob-pay-3")) as any;
    for (let i = 0; i < 5; i++) {
      dev = (await store.get("mobile_devices", d.id))!;
      await expect(decideFromPhone(admin, dev, { kind: "payable", id: t3.id, decision: "approve", pin: "000111" })).rejects.toMatchObject({ code: "invalid_pin" });
    }
    dev = (await store.get("mobile_devices", d.id))!;
    await expect(decideFromPhone(admin, dev, { kind: "payable", id: t3.id, decision: "approve", pin: "583914" })).rejects.toMatchObject({ code: "pin_locked" });
    await decideFromPhone(admin, dev, { kind: "payable", id: t3.id, decision: "approve", password: PASS });
    expect((await store.get("mobile_devices", d.id))!.pinFailures).toBe(0);
    // mesmas permissões: quem não autoriza contas a pagar no computador também não autoriza pelo celular (nem chega a pedir a senha)
    const cashierM = withActions(cashier, "mobile.use");
    const dc = await registerDevice(cashierM, { deviceKey: newDeviceKey(), sessionSecret: null, label: "Celular da Carla" });
    const t4 = (await payable("mob-pay-4")) as any;
    await expect(decideFromPhone(cashierM, dc, { kind: "payable", id: t4.id, decision: "approve", password: PASS })).rejects.toThrow();
    expect((await store.get("titles", t4.id))!.approvalStatus).toBe("pending");
    // o aparelho de outra pessoa não serve
    await expect(decideFromPhone(cashierM, d, { kind: "payable", id: t4.id, decision: "approve", password: PASS })).rejects.toMatchObject({ code: "device_required" });
  });

  it("o aviso no celular não leva nome nem CPF do cliente: vai cifrado, só com o tipo; o detalhe fica dentro do app", async () => {
    await on("appGestor");
    await on("avisosCelular");
    const d = await registerDevice(admin, { deviceKey: newDeviceKey(), sessionSecret: null, label: "Celular da Ana", userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile" });
    const pub = await ensureVapidPublicKey(admin, "https://erp.test");
    const ph = phone();
    await savePushSubscription(admin, d, ph.sub);
    const title = "Compra para o cliente João da Silva (CPF 123.456.789-09)";
    expect(await notify(store, { companyId: refs.company.id, type: "purchase_review", occurrenceKey: "mob-n1", priority: "high", title, body: "João da Silva, CPF 123.456.789-09, telefone (11) 99999-0000", link: "/compras/aprovacoes", audience: { userIds: [admin.user.id] } })).toBe(1);
    await runDueJobs(store, { types: ["mobile.push"] });
    expect(sent).toHaveLength(1);
    const req = sent[0];
    expect(req.url).toBe(FCM);
    expect(req.headers.get("content-encoding")).toBe("aes128gcm");
    expect(req.headers.get("urgency")).toBe("high");
    expect(req.body.toString("latin1")).not.toMatch(/Jo.o|Silva|123\.456|99999/);
    const msg = JSON.parse(decryptOnPhone(req.body, ph.ecdh, ph.auth));
    const n = (await listAll(store, "notifications", { filters: [["eq", "userId", admin.user.id]] })).find((x) => x.title === title)!;
    expect(msg).toEqual({ title: "Intercert", body: "Compra aguardando análise. Abra o app para ver o detalhe.", url: `/celular/avisos/${n.id}`, tag: "purchase_review" });
    expect(JSON.stringify(msg)).not.toMatch(/Jo.o|Silva|123\.456|99999/);
    expect(pushPayloadFor({ id: "x", type: "tipo-desconhecido" }).body).toBe("Novo aviso. Abra o app para ver o detalhe.");
    // o servidor se identifica ao serviço do celular com a chave da empresa (VAPID)
    expect(verifyVapid(req.headers.get("authorization")!, "https://fcm.googleapis.com").publicKey).toBe(pub);
    expect((await store.get("mobile_devices", d.id))!.lastPushAt).toBeTruthy();
    // endereço e chaves do celular não ficam em claro no banco, na auditoria, nas tarefas nem no registro do servidor
    const dump = JSON.stringify(await listAll(store, "mobile_devices", {})) + JSON.stringify(await listAll(store, "audit_logs", {})) + JSON.stringify(await listAll(store, "jobs", {})) + logs.join("\n");
    for (const secret of [FCM, ph.sub.keys.auth, ph.sub.keys.p256dh]) expect(dump).not.toContain(secret);
    // tipo que a pessoa não escolheu: não vai para o celular (só aparece dentro do app); aviso já lido: não envia
    await savePushTypes(admin, ["payable_due"]);
    expect(await notify(store, { companyId: refs.company.id, type: "purchase_review", occurrenceKey: "mob-n2", title: "Outra compra", audience: { userIds: [admin.user.id] } })).toBe(1);
    await runDueJobs(store, { types: ["mobile.push"] });
    expect(sent).toHaveLength(1);
    // o celular tirou a permissão (serviço responde 410): a inscrição é apagada e os envios param
    await savePushTypes(admin, ["purchase_review"]);
    pushStatus = 410;
    expect(await notify(store, { companyId: refs.company.id, type: "purchase_review", occurrenceKey: "mob-n3", title: "Mais uma compra", audience: { userIds: [admin.user.id] } })).toBe(1);
    await runDueJobs(store, { types: ["mobile.push"] });
    expect(sent).toHaveLength(2);
    const dev = (await store.get("mobile_devices", d.id))!;
    expect(dev.pushSealed).toBeNull();
    expect(dev.pushError).toMatch(/deixou de aceitar/);
    // inscrição de serviço desconhecido (ex.: endereço interno): recusada — o servidor só envia para serviços de aviso
    await expect(savePushSubscription(admin, dev, phone("https://169.254.169.254/latest/meta-data").sub)).rejects.toMatchObject({ code: "invalid_subscription" });
  });

  it("cifra conforme a norma (exemplo da RFC 8291) e só para serviços de aviso conhecidos", () => {
    const out = encryptPushPayload(
      { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
      Buffer.from("When I grow up, I want to be a watermelon"),
      Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"),
      Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url"),
    );
    expect(out.toString("base64url")).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
    for (const bad of ["http://fcm.googleapis.com/x", "https://169.254.169.254/latest", "https://localhost/push", "https://evil.example.com/fcm.googleapis.com", "https://fcm.googleapis.com.evil.example.com/x", "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "nada"]) {
      expect(allowedPushEndpoint(bad), bad).toBe(false);
    }
    for (const ok of [FCM, "https://web.push.apple.com/QGuQ", "https://updates.push.services.mozilla.com/wpush/v2/abc", "https://wns2-par02p.notify.windows.com/w/?token=abc"]) expect(allowedPushEndpoint(ok), ok).toBe(true);
    const keys = phone().sub.keys;
    expect(validSubscription({ endpoint: FCM, keys })).toMatchObject({ endpoint: FCM });
    expect(validSubscription({ endpoint: "https://evil.example.com/x", keys })).toBeNull();
    expect(validSubscription({ endpoint: FCM, keys: { p256dh: "curta", auth: keys.auth } })).toBeNull();
  });

  it("a chave dos avisos (VAPID) é gerada pelo sistema e guardada cifrada no cofre; ninguém vê a parte secreta", async () => {
    await on("appGestor");
    await expect(ensureVapidPublicKey(admin, "https://erp.test")).rejects.toMatchObject({ code: "feature_off" });
    await on("avisosCelular");
    await expect(ensureVapidPublicKey(manager, "https://erp.test")).rejects.toThrow();
    const pub = await ensureVapidPublicKey(admin, "https://erp.test");
    expect(Buffer.from(pub, "base64url")).toHaveLength(65);
    expect(await ensureVapidPublicKey(admin, "https://erp.test")).toBe(pub);
    const row = (await listAll(store, "fiscal_secrets", { filters: [["eq", "companyId", refs.company.id], ["eq", "kind", "push_vapid"]] }))[0];
    expect(row).toBeTruthy();
    expect(String(row.sealed)).toMatch(/^v1\./);
    const v = (await loadVapid(store, refs.company.id))!;
    expect(v.keys.publicKey).toBe(pub);
    expect(v.subject).toBe("https://erp.test");
    const everything = JSON.stringify(await listAll(store, "fiscal_secrets", {})) + JSON.stringify(await listAll(store, "audit_logs", {})) + JSON.stringify(await listAll(store, "integration_logs", {})) + logs.join("\n");
    expect(everything).not.toContain(v.keys.privateJwk.d);
    const created = await listAll(store, "audit_logs", { filters: [["eq", "action", "mobile.push_key_create"]] });
    expect(created).toHaveLength(1);
    expect(created[0].summary).toMatch(/cofre/);
    // cada empresa tem a sua chave
    const other = await listAll(store, "fiscal_secrets", { filters: [["eq", "kind", "push_vapid"]] });
    expect(other.every((r) => r.companyId === refs.company.id)).toBe(true);
  });

  it("o administrador desconecta um celular perdido: a sessão dele cai, os avisos param e ele não aprova mais", async () => {
    await on("appGestor");
    await on("avisosCelular");
    const managerM = withActions(manager, "mobile.use");
    const login = await getAuth().login("gerente@demo.intercert.local", PASS, false);
    const key = newDeviceKey();
    const d = await registerDevice(managerM, { deviceKey: key, sessionSecret: login.secret, label: "Celular do Gustavo", userAgent: "Mozilla/5.0 (Linux; Android 14) Mobile" });
    await ensureVapidPublicKey(managerM, "https://erp.test");
    await savePushSubscription(managerM, d, phone().sub);
    expect(await getAuth().verify(login.secret)).toBeTruthy();
    expect((await listDevices(managerM)).map((x) => x.id)).toEqual([d.id]);
    expect(JSON.stringify(await listDevices(managerM))).not.toMatch(/keyHash|sessionHash|pushSealed|pinHash/);
    // sem a permissão "Celulares": não vê os aparelhos dos outros nem desconecta
    const cashierM = withActions(cashier, "mobile.use");
    await expect(listDevices(cashierM, { all: true })).rejects.toThrow();
    await expect(revokeDevice(cashierM, d.id, "perdido")).rejects.toThrow();
    // o administrador vê todos e desconecta — com motivo
    expect((await listDevices(admin, { all: true })).map((x) => x.id)).toContain(d.id);
    await expect(revokeDevice(admin, d.id, "")).rejects.toThrow(/motivo/);
    expect(await revokeDevice(admin, d.id, "Celular perdido")).toMatchObject({ ended: 1, already: false });
    expect(await getAuth().verify(login.secret)).toBeNull();
    const after = (await store.get("mobile_devices", d.id))!;
    expect(after).toMatchObject({ status: "revoked", pushSealed: null, pinHash: null, revokeReason: "Celular perdido", revokedBy: admin.user.id });
    expect(await deviceForKey(store, refs.company.id, manager.user.id, key)).toBeNull();
    await expect(registerDevice(managerM, { deviceKey: key, sessionSecret: null })).rejects.toMatchObject({ code: "device_revoked" });
    expect(await queueMobilePush(store, refs.company.id, null, [{ id: "n1", userId: manager.user.id, type: "purchase_review", priority: "critical" }])).toBe(0);
    await expect(decideFromPhone(managerM, after, { kind: "payable", id: "x", decision: "approve", password: PASS })).rejects.toMatchObject({ code: "device_required" });
    const a = (await listAll(store, "audit_logs", { filters: [["eq", "action", "mobile.device_revoke"]] }))[0];
    expect(a.reason).toBe("Celular perdido");
    expect(a.summary).toMatch(/Gustavo/);
    expect(JSON.stringify(a)).not.toContain(login.secret);
    expect(JSON.stringify(a)).not.toContain(key);
    expect(await listAll(store, "audit_logs", { filters: [["eq", "action", "mobile.device_register"]] })).toHaveLength(1);
    // a própria pessoa também pode desconectar o seu (sem motivo); desconectar de novo não faz nada
    const own = await registerDevice(managerM, { deviceKey: newDeviceKey(), sessionSecret: null, label: "Celular novo" });
    expect(await revokeDevice(managerM, own.id, null)).toMatchObject({ already: false });
    expect(await revokeDevice(managerM, own.id, null)).toMatchObject({ already: true });
  });
});
