import crypto from "node:crypto";

/**
 * Aviso no celular (37.05) — Web Push sem biblioteca externa:
 *  - VAPID (RFC 8292): o servidor se identifica ao serviço de avisos do celular (Google, Apple, Mozilla, Microsoft) com
 *    um token assinado em ES256. A chave privada fica só no cofre (cifrada); a pública vai para o celular — é assim que
 *    o aviso funciona.
 *  - Conteúdo cifrado (RFC 8291, "aes128gcm"): só o celular inscrito consegue ler o aviso; o serviço de avisos não lê.
 *  - O texto do aviso nunca leva dado pessoal (ver `pushPayloadFor` em devices.ts): o detalhe só aparece dentro do app.
 */

export interface VapidKeys {
  /** chave pública no formato do navegador (ponto não comprimido de 65 bytes, base64url) */
  publicKey: string;
  privateJwk: { kty: "EC"; crv: "P-256"; x: string; y: string; d: string };
}

export interface PushSubscriptionData {
  endpoint: string;
  /** chave pública do celular (65 bytes, base64url) */
  p256dh: string;
  /** segredo de autenticação do celular (16 bytes, base64url) */
  auth: string;
}

export function generateVapidKeys(): VapidKeys {
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" }) as crypto.JsonWebKey;
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
  return { publicKey: pub.toString("base64url"), privateJwk: { kty: "EC", crv: "P-256", x: jwk.x!, y: jwk.y!, d: jwk.d! } };
}

/** Serviços de avisos aceitos: o servidor só envia para eles (o endereço vem do celular — nunca para outro destino). */
const PUSH_HOSTS = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "push.services.mozilla.com", "web.push.apple.com"];
const PUSH_HOST_SUFFIXES = [".notify.windows.com", ".push.apple.com"];

export function allowedPushEndpoint(endpoint: string): boolean {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.port || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  return PUSH_HOSTS.includes(host) || PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s));
}

export function validSubscription(sub: unknown): PushSubscriptionData | null {
  const s = sub as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  const endpoint = typeof s?.endpoint === "string" ? s.endpoint.trim() : "";
  const p256dh = typeof s?.keys?.p256dh === "string" ? s.keys.p256dh.trim() : "";
  const auth = typeof s?.keys?.auth === "string" ? s.keys.auth.trim() : "";
  if (!endpoint || endpoint.length > 1000 || !allowedPushEndpoint(endpoint)) return null;
  const k = Buffer.from(p256dh, "base64url");
  const a = Buffer.from(auth, "base64url");
  if (k.length !== 65 || k[0] !== 4 || a.length < 16) return null;
  return { endpoint, p256dh, auth };
}

const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");

/** Cabeçalho Authorization do VAPID (token ES256 válido por 12 horas para o serviço de avisos do endereço). */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, now = Date.now()): string {
  const aud = new URL(endpoint).origin;
  const unsigned = `${b64(JSON.stringify({ typ: "JWT", alg: "ES256" }))}.${b64(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }))}`;
  const key = crypto.createPrivateKey({ key: keys.privateJwk, format: "jwk" });
  const sig = crypto.sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${sig.toString("base64url")}, k=${keys.publicKey}`;
}

const hmac = (key: Buffer, data: Buffer) => crypto.createHmac("sha256", key).update(data).digest();

/**
 * Cifra o conteúdo para o celular (RFC 8291 + RFC 8188, um único registro). A chave do servidor para cada aviso é
 * descartável (gerada na hora); `asPrivate` só existe para conferir com o exemplo da própria RFC nos testes.
 */
export function encryptPushPayload(sub: Pick<PushSubscriptionData, "p256dh" | "auth">, plaintext: Buffer, salt: Buffer = crypto.randomBytes(16), asPrivate?: Buffer): Buffer {
  const uaPublic = Buffer.from(sub.p256dh, "base64url");
  const authSecret = Buffer.from(sub.auth, "base64url");
  const ecdh = crypto.createECDH("prime256v1");
  if (asPrivate) ecdh.setPrivateKey(asPrivate);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const prkKey = hmac(authSecret, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from("WebPush: info\0", "latin1"), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from("Content-Encoding: aes128gcm\0", "latin1"), Buffer.from([1])])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from("Content-Encoding: nonce\0", "latin1"), Buffer.from([1])])).subarray(0, 12);
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

export interface PushResult {
  status: number;
  /** inscrição não existe mais no serviço (celular desinstalou o app ou tirou a permissão) */
  gone: boolean;
  /** vale tentar de novo mais tarde (limite do serviço ou falha temporária) */
  retry: boolean;
}

/** Envia um aviso cifrado. Nunca registra o endereço, as chaves nem o conteúdo. */
export async function sendWebPush(sub: PushSubscriptionData, payload: Record<string, unknown>, keys: VapidKeys, subject: string, opts: { ttlSeconds?: number; urgency?: "normal" | "high"; timeoutMs?: number } = {}): Promise<PushResult> {
  if (!allowedPushEndpoint(sub.endpoint)) return { status: 0, gone: true, retry: false };
  const body = encryptPushPayload(sub, Buffer.from(JSON.stringify(payload), "utf8"));
  const res = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      TTL: String(opts.ttlSeconds ?? 24 * 3600),
      Urgency: opts.urgency ?? "normal",
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      Authorization: vapidAuthorization(sub.endpoint, keys, subject),
    },
    body: new Uint8Array(body),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
  });
  const status = res.status;
  return { status, gone: status === 404 || status === 410, retry: status === 429 || status >= 500 };
}
