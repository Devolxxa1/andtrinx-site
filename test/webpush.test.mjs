// Tests for src/tracer/webpush.mjs: RFC 8291 aes128gcm encryption (verified by decrypting),
// RFC 8292 VAPID JWT (verified with the public key), subscription validation, sendWebPush.

import test from "node:test";
import assert from "node:assert/strict";
import {
  b64urlEncode,
  b64urlDecode,
  validSubscription,
  encryptPushPayload,
  decryptPushPayload,
  createVapidAuth,
  sendWebPush,
} from "../src/tracer/webpush.mjs";
import { generateVapidKeys } from "../scripts/gen-vapid-keys.mjs";

const subtle = globalThis.crypto.subtle;

async function makeReceiver() {
  const pair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pubRaw = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  const auth = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return {
    privateKey: pair.privateKey,
    publicKey: b64urlEncode(pubRaw),
    authSecret: b64urlEncode(auth),
    p256dhRaw: pubRaw,
    authRaw: auth,
  };
}

test("b64url: round-trip and rejects non-base64 characters", () => {
  const bytes = new Uint8Array([0, 1, 250, 251, 252, 253, 254, 255, 62, 63]);
  const enc = b64urlEncode(bytes);
  assert.equal(/[+/=]/.test(enc), false);
  assert.deepEqual(Array.from(b64urlDecode(enc)), Array.from(bytes));
  assert.throws(() => b64urlDecode("not base64!!"));
});

test("validSubscription: accepts a real browser-shaped subscription, rejects bad inputs", async () => {
  const r = await makeReceiver();
  const good = { endpoint: "https://fcm.googleapis.com/fcm/send/abc123", keys: { p256dh: r.publicKey, auth: r.authSecret } };
  assert.equal(validSubscription(good), true);
  assert.equal(validSubscription({ ...good, endpoint: "http://push.example/abc" }), false, "must be https");
  assert.equal(validSubscription({ ...good, endpoint: "not a url" }), false);
  assert.equal(validSubscription({ ...good, keys: { p256dh: "short", auth: r.authSecret } }), false);
  assert.equal(validSubscription({ ...good, keys: { p256dh: r.publicKey, auth: b64urlEncode(new Uint8Array(15)) } }), false);
  assert.equal(validSubscription(null), false);
  assert.equal(validSubscription({ endpoint: good.endpoint }), false);
});

test("encryptPushPayload: aes128gcm body decrypts back to the exact payload", async () => {
  const r = await makeReceiver();
  const payload = JSON.stringify({ title: "Sentinel watch: MEMORIA", body: "1 new mint Transfer from 0x0", alertId: "a_123" });
  const out = await encryptPushPayload({ payload, userPublicKey: r.publicKey, userAuthSecret: r.authSecret });
  assert.ok(out.body instanceof Uint8Array);
  assert.equal(out.localPublicKey.length, 65);
  assert.equal(out.localPublicKey[0], 4);
  assert.equal(out.body[20], 65, "key id length");
  assert.equal(out.body.length, 16 + 4 + 1 + 65 + Buffer.byteLength(payload) + 1 + 16, "header + plaintext + delimiter + GCM tag");
  const back = await decryptPushPayload({ body: out.body, receiverPrivateKey: r.privateKey, userPublicKey: r.publicKey, userAuthSecret: r.authSecret });
  assert.equal(back, payload);
});

test("encryptPushPayload: random salt/ephemeral key per call; wrong receiver or auth secret cannot decrypt", async () => {
  const a = await makeReceiver();
  const b = await makeReceiver();
  const out1 = await encryptPushPayload({ payload: "hello", userPublicKey: a.publicKey, userAuthSecret: a.authSecret });
  const out2 = await encryptPushPayload({ payload: "hello", userPublicKey: a.publicKey, userAuthSecret: a.authSecret });
  assert.notDeepEqual(out1.salt, out2.salt);
  assert.notDeepEqual(out1.localPublicKey, out2.localPublicKey);
  await assert.rejects(() =>
    decryptPushPayload({ body: out1.body, receiverPrivateKey: b.privateKey, userPublicKey: a.publicKey, userAuthSecret: a.authSecret })
  );
  await assert.rejects(() =>
    decryptPushPayload({ body: out1.body, receiverPrivateKey: a.privateKey, userPublicKey: a.publicKey, userAuthSecret: b.authSecret })
  );
  await assert.rejects(() => encryptPushPayload({ payload: "", userPublicKey: a.publicKey, userAuthSecret: a.authSecret }), /empty/);
  await assert.rejects(() => encryptPushPayload({ payload: "x", userPublicKey: b64urlEncode(new Uint8Array(64)), userAuthSecret: a.authSecret }), /65-byte/);
});

test("generateVapidKeys + createVapidAuth: JWT is ES256, verifies with the public key, carries aud/exp/sub", async () => {
  const keys = generateVapidKeys();
  assert.equal(b64urlDecode(keys.publicKey).length, 65);
  assert.equal(b64urlDecode(keys.publicKey)[0], 4);
  assert.equal(b64urlDecode(keys.privateKey).length, 32);

  const now = Date.UTC(2027, 0, 1);
  const header = await createVapidAuth({
    audience: "https://fcm.googleapis.com",
    publicKey: keys.publicKey,
    privateKey: keys.privateKey,
    subject: "mailto:alerts@example.com",
    now,
  });
  assert.match(header, /^vapid t=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+, k=[A-Za-z0-9_-]+$/);
  const m = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(m[2], keys.publicKey, "k= is the raw public key");
  const [h, p, s] = m[1].split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url").toString()), { typ: "JWT", alg: "ES256" });
  const claims = JSON.parse(Buffer.from(p, "base64url").toString());
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  assert.equal(claims.sub, "mailto:alerts@example.com");
  assert.equal(claims.exp, Math.floor(now / 1000) + 12 * 3600);
  assert.equal(b64urlDecode(s).length, 64, "raw r||s ES256 signature");

  // Verify with WebCrypto using the JWK built from the raw public key.
  const pub = b64urlDecode(keys.publicKey);
  const key = await subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x: b64urlEncode(pub.slice(1, 33)), y: b64urlEncode(pub.slice(33, 65)), ext: true },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"]
  );
  const ok = await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, b64urlDecode(s), new TextEncoder().encode(`${h}.${p}`));
  assert.equal(ok, true);
  const tampered = await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, b64urlDecode(s), new TextEncoder().encode(`${h}.${p}x`));
  assert.equal(tampered, false);

  await assert.rejects(() => createVapidAuth({ audience: "http://insecure", publicKey: keys.publicKey, privateKey: keys.privateKey, subject: "mailto:a@b.c" }), /https/);
  await assert.rejects(() => createVapidAuth({ audience: "https://x", publicKey: keys.publicKey, privateKey: keys.privateKey, subject: "nope" }), /mailto/);
  await assert.rejects(() => createVapidAuth({ audience: "https://x", publicKey: keys.publicKey, privateKey: b64urlEncode(new Uint8Array(16)), subject: "mailto:a@b.c" }), /32 bytes/);
});

test("createVapidAuth: exp is capped at 24 hours", async () => {
  const keys = generateVapidKeys();
  const now = 1_800_000_000_000;
  const header = await createVapidAuth({ audience: "https://up.example", publicKey: keys.publicKey, privateKey: keys.privateKey, subject: "https://example.com", now, expSeconds: 999999 });
  const claims = JSON.parse(Buffer.from(header.match(/t=([^,]+)/)[1].split(".")[1], "base64url").toString());
  assert.equal(claims.exp, Math.floor(now / 1000) + 24 * 3600);
});

test("sendWebPush: POSTs the aes128gcm body with VAPID auth to the endpoint", async () => {
  const r = await makeReceiver();
  const keys = generateVapidKeys();
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 201 };
  };
  const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/xyz", keys: { p256dh: r.publicKey, auth: r.authSecret } };
  const res = await sendWebPush(sub, '{"title":"t"}', { ...keys, subject: "mailto:a@example.com" }, { fetchFn });
  assert.deepEqual(res, { ok: true, status: 201, gone: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, sub.endpoint);
  assert.equal(calls[0].init.method, "POST");
  const headers = calls[0].init.headers;
  assert.match(headers.Authorization, /^vapid t=[^,]+, k=/);
  assert.equal(headers["Content-Encoding"], "aes128gcm");
  assert.equal(headers["Content-Type"], "application/octet-stream");
  assert.equal(headers.TTL, "600");
  assert.ok(calls[0].init.body instanceof Uint8Array);
  const back = await decryptPushPayload({ body: calls[0].init.body, receiverPrivateKey: r.privateKey, userPublicKey: r.publicKey, userAuthSecret: r.authSecret });
  assert.equal(back, '{"title":"t"}');
});

test("sendWebPush: 410/404 mark the subscription gone; other failures and bad inputs do not throw", async () => {
  const r = await makeReceiver();
  const keys = generateVapidKeys();
  const sub = { endpoint: "https://up.example/push/1", keys: { p256dh: r.publicKey, auth: r.authSecret } };
  const vapid = { ...keys, subject: "mailto:a@example.com" };

  const gone = await sendWebPush(sub, "x", vapid, { fetchFn: async () => ({ ok: false, status: 410 }) });
  assert.equal(gone.ok, false);
  assert.equal(gone.gone, true);
  assert.match(gone.error, /HTTP 410/);

  const notGone = await sendWebPush(sub, "x", vapid, { fetchFn: async () => ({ ok: false, status: 500 }) });
  assert.equal(notGone.ok, false);
  assert.equal(notGone.gone, false);

  const thrown = await sendWebPush(sub, "x", vapid, { fetchFn: async () => { throw new Error("network down"); } });
  assert.equal(thrown.ok, false);
  assert.match(thrown.error, /network down/);

  const invalid = await sendWebPush({ endpoint: "http://plain" }, "x", vapid, { fetchFn: async () => ({ ok: true, status: 201 }) });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /invalid push subscription/);

  const noKeys = await sendWebPush(sub, "x", { publicKey: "", privateKey: "", subject: "" }, { fetchFn: async () => ({ ok: true, status: 201 }) });
  assert.equal(noKeys.ok, false);
  assert.match(noKeys.error, /VAPID/);
});
