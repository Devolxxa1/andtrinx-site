// Andtrinx Sentinel - Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID), pure WebCrypto.
//
// No imports, no Node built-ins: shared by the Cloudflare Worker (sentinel-monitor) and tests.
// Requires globalThis.crypto.subtle (Cloudflare Workers and Node >= 20 both have it).
//
// Payload limit: one aes128gcm record, so keep the JSON payload under ~3800 bytes (the monitor
// truncates alert text before calling this). Nothing here talks to the Sentinel API.

const te = new TextEncoder();

export function b64urlEncode(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  for (let i = 0; i < view.length; i++) bin += String.fromCharCode(view[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function b64urlDecode(text) {
  const s = String(text || "").trim().replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw new Error("not base64url");
  const padded = s + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concat(...parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function hmacSha256(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, dataBytes));
}

function splitPublicKey(raw) {
  if (raw.length !== 65 || raw[0] !== 0x04) throw new Error("expected a 65-byte uncompressed P-256 public key");
  return { x: b64urlEncode(raw.slice(1, 33)), y: b64urlEncode(raw.slice(33, 65)) };
}

/** Validate a browser PushSubscription JSON: https endpoint + p256dh (65 bytes) + auth (16 bytes). */
export function validSubscription(sub) {
  if (!sub || typeof sub !== "object") return false;
  if (typeof sub.endpoint !== "string") return false;
  let url;
  try {
    url = new URL(sub.endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (!sub.keys || typeof sub.keys.p256dh !== "string" || typeof sub.keys.auth !== "string") return false;
  try {
    return b64urlDecode(sub.keys.p256dh).length === 65 && b64urlDecode(sub.keys.auth).length === 16;
  } catch {
    return false;
  }
}

/**
 * Encrypt one push message for a browser subscription (RFC 8291, content-coding aes128gcm).
 * Returns { body, salt, localPublicKey } - `body` is what gets POSTed to the push endpoint.
 * `salt` and `ephemeralKeyPair` ({privateKey, publicKey}) are injectable for deterministic tests.
 */
export async function encryptPushPayload({ payload, userPublicKey, userAuthSecret, salt, ephemeralKeyPair }) {
  const plaintext = typeof payload === "string" ? te.encode(payload) : payload;
  if (!plaintext || !plaintext.length) throw new Error("push payload is empty");
  const uaPubRaw = b64urlDecode(userPublicKey);
  const { x, y } = splitPublicKey(uaPubRaw);
  const authSecret = b64urlDecode(userAuthSecret);
  if (authSecret.length !== 16) throw new Error("push auth secret must be 16 bytes");

  const uaKey = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x, y, ext: true }, { name: "ECDH", namedCurve: "P-256" }, false, []);

  let privateKey = ephemeralKeyPair && ephemeralKeyPair.privateKey;
  let publicKey = ephemeralKeyPair && ephemeralKeyPair.publicKey;
  if (!privateKey || !publicKey) {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    privateKey = pair.privateKey;
    publicKey = pair.publicKey;
  }
  const asPubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", publicKey));
  if (asPubRaw.length !== 65) throw new Error("ephemeral public key must be 65 bytes");

  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, privateKey, 256));

  // RFC 8291 section 3.3: combine the ECDH secret with the receiver's auth secret.
  const prkKey = await hmacSha256(authSecret, shared);
  const keyInfo = concat(te.encode("WebPush: info\0"), uaPubRaw, asPubRaw, new Uint8Array([1]));
  const ikm = await hmacSha256(prkKey, keyInfo);

  const saltBytes = salt ?? crypto.getRandomValues(new Uint8Array(16));
  if (saltBytes.length !== 16) throw new Error("salt must be 16 bytes");
  const prk = await hmacSha256(saltBytes, ikm);
  const cek = (await hmacSha256(prk, concat(te.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmacSha256(prk, concat(te.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);

  const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  // Single (last) record: delimiter 0x02 tells the browser this is the end of the message.
  const record = concat(plaintext, new Uint8Array([2]));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, record));

  // aes128gcm header: salt(16) | record size(4, big-endian = 4096) | key id length(1 = 65) | key id (sender public key)
  const header = concat(saltBytes, new Uint8Array([0x00, 0x00, 0x10, 0x00]), new Uint8Array([asPubRaw.length]), asPubRaw);
  return { body: concat(header, ciphertext), salt: saltBytes, localPublicKey: asPubRaw };
}

/**
 * Decrypt an aes128gcm push body with the receiver's private key (verification / tests; the
 * Worker never calls this). `receiverPrivateKey` is a CryptoKey from crypto.subtle.
 */
export async function decryptPushPayload({ body, receiverPrivateKey, userPublicKey, userAuthSecret }) {
  if (!(body instanceof Uint8Array) || body.length < 16 + 4 + 1 + 65 + 17) throw new Error("push body is too short");
  const salt = body.slice(0, 16);
  const idlen = body[20];
  if (idlen !== 65) throw new Error("unexpected key id length");
  const asPubRaw = body.slice(21, 21 + idlen);
  const ciphertext = body.slice(21 + idlen);
  const { x, y } = splitPublicKey(asPubRaw);
  const asKey = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x, y, ext: true }, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: asKey }, receiverPrivateKey, 256));
  const uaPubRaw = b64urlDecode(userPublicKey);
  const authSecret = b64urlDecode(userAuthSecret);
  const prkKey = await hmacSha256(authSecret, shared);
  const ikm = await hmacSha256(prkKey, concat(te.encode("WebPush: info\0"), uaPubRaw, asPubRaw, new Uint8Array([1])));
  const prk = await hmacSha256(salt, ikm);
  const cek = (await hmacSha256(prk, concat(te.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmacSha256(prk, concat(te.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);
  const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["decrypt"]);
  const record = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, ciphertext));
  if (record[record.length - 1] !== 0x02) throw new Error("unexpected record delimiter (expected a single final record)");
  return new TextDecoder().decode(record.slice(0, -1));
}

/**
 * VAPID Authorization header value (RFC 8292): "vapid t=<ES256 JWT>, k=<public key>".
 * Keys are the raw P-256 values: public = 65-byte uncompressed point, private = 32-byte scalar
 * (what `npm run vapid-keys` prints as VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY).
 */
export async function createVapidAuth({ audience, publicKey, privateKey, subject, now = Date.now(), expSeconds = 12 * 3600 }) {
  const pubRaw = b64urlDecode(publicKey);
  const { x, y } = splitPublicKey(pubRaw);
  const dRaw = b64urlDecode(privateKey);
  if (dRaw.length !== 32) throw new Error("VAPID private key must be 32 bytes");
  if (!subject || !/^(mailto:|https:)/.test(subject)) throw new Error("VAPID subject must be a mailto: or https: URL");
  if (!audience || !/^https:\/\//.test(audience)) throw new Error("VAPID audience must be an https origin");
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x, y, d: b64urlEncode(dRaw), ext: true },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  const exp = Math.floor(now / 1000) + Math.min(Math.max(1, expSeconds), 24 * 3600);
  const header = b64urlEncode(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64urlEncode(te.encode(JSON.stringify({ aud: audience, exp, sub: subject })));
  const signingInput = `${header}.${claims}`;
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(signingInput)));
  const jwt = `${signingInput}.${b64urlEncode(signature)}`;
  return `vapid t=${jwt}, k=${b64urlEncode(pubRaw)}`;
}

/**
 * Send one Web Push message. Returns { ok, status?, gone?, error? }; `gone` is true on 404/410
 * (the subscription is dead and should be dropped by the caller).
 */
export async function sendWebPush(subscription, payload, vapid, { fetchFn = globalThis.fetch, ttl = 600, now = Date.now(), topic } = {}) {
  if (!validSubscription(subscription)) return { ok: false, status: null, gone: false, error: "invalid push subscription" };
  if (!vapid || !vapid.publicKey || !vapid.privateKey || !vapid.subject) {
    return { ok: false, status: null, gone: false, error: "VAPID keys are not configured" };
  }
  const endpoint = subscription.endpoint;
  let auth;
  let encrypted;
  try {
    auth = await createVapidAuth({ audience: new URL(endpoint).origin, publicKey: vapid.publicKey, privateKey: vapid.privateKey, subject: vapid.subject, now });
    encrypted = await encryptPushPayload({ payload, userPublicKey: subscription.keys.p256dh, userAuthSecret: subscription.keys.auth });
  } catch (err) {
    return { ok: false, status: null, gone: false, error: err && err.message ? String(err.message) : String(err) };
  }
  const headers = {
    TTL: String(ttl),
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
    Authorization: auth,
    Urgency: "normal",
  };
  if (topic) headers.Topic = String(topic).slice(0, 32);
  try {
    const res = await fetchFn(endpoint, { method: "POST", headers, body: encrypted.body });
    if (res && res.ok) return { ok: true, status: res.status, gone: false };
    const status = res ? res.status : null;
    return {
      ok: false,
      status,
      gone: status === 404 || status === 410,
      error: `push service returned HTTP ${status ?? "error"}`,
    };
  } catch (err) {
    return { ok: false, status: null, gone: false, error: err && err.message ? String(err.message) : String(err) };
  }
}
