// Tests for Layer 2 of the hosted Sentinel monitor: per-device watches + Web Push alerts.
// Exercises the built Worker (deploy/cloudflare-worker-sentinel-monitor.js) directly with a fake
// KV, fake Sentinel API, fake push service, and decrypts the push body with the device key.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { b64urlEncode, decryptPushPayload, validSubscription } from "../src/tracer/webpush.mjs";
import { generateVapidKeys } from "../scripts/gen-vapid-keys.mjs";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const built = pathToFileURL(join(root, "deploy/cloudflare-worker-sentinel-monitor.js")).href;
const worker = (await import(built + `?p=${Date.now()}`)).default;
const mod = await import(built + `?m=${Date.now()}`);

const TOKEN = "0xc84b411cae3b86eec20e9699256be7c43b17bd35";
const TOKEN2 = "0x9999999999999999999999999999999999999999";
const WALLET = "0x1111111111111111111111111111111111111111";
const PUSH_ENDPOINT = "https://push.example/send/device-1";
const ORIGIN = "https://sentinel-monitor.example";

const tokenBase = JSON.parse(readFileSync(join(root, "traces/sentinel-memoria-token-check.json"), "utf8"));
const walletBase = JSON.parse(readFileSync(join(root, "traces/sentinel-memoria-wallet-approvals.json"), "utf8"));
const clone = (v) => structuredClone(v);

function tokenWithNewMint(address = TOKEN, traceId = "trace-mint") {
  const t = clone(tokenBase);
  t.subject = address;
  t.traceId = traceId;
  const c = t.claims.find((x) => x.id === "mint_events_observed");
  c.evidence.mintCount += 1;
  c.evidence.totalMintedFormatted = "2000000000 MEMORIA";
  return t;
}

function walletWithNewUnlimited() {
  const t = clone(walletBase);
  const spender = "0x2222222222222222222222222222222222222222";
  const raw = "115792089237316195423570985008687907853269984665640564039457584007913129639935";
  const row = { spender, readOk: true, lastApprovalBlock: 144555300, lastApprovalTxHash: "0x" + "cd".repeat(32), currentAllowanceRaw: raw, currentAllowanceFormatted: "unlimited", unlimited: true };
  t.claims.find((x) => x.id === "approvals_found").evidence.approvalEvents += 1;
  t.claims.find((x) => x.id === "approvals_found").evidence.distinctSpenders += 1;
  const out = t.claims.find((x) => x.id === "outstanding_approvals").evidence;
  out.outstandingCount += 1;
  out.unlimitedCount += 1;
  out.pairs.push(row);
  const unl = t.claims.find((x) => x.id === "unlimited_approvals").evidence;
  unl.unlimitedCount += 1;
  unl.unlimited.push(row);
  t.traceId = "trace-unlimited";
  return t;
}

function fakeKv() {
  const map = new Map();
  return {
    map,
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async put(key, value) { map.set(key, value); },
  };
}

const jsonRes = (status, body) => ({ ok: status >= 200 && status < 300, status, async text() { return JSON.stringify(body); } });

async function makeReceiver() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    privateKey: pair.privateKey,
    subscription: { endpoint: PUSH_ENDPOINT, keys: { p256dh: b64urlEncode(pubRaw), auth: b64urlEncode(auth) } },
    userPublicKey: b64urlEncode(pubRaw),
    userAuthSecret: b64urlEncode(auth),
  };
}

const VAPID = generateVapidKeys();
const VAPID_SUBJECT = "mailto:alerts@example.com";

function baseEnv(kv, extra = {}) {
  return { SENTINEL_KV: kv, VAPID_PUBLIC_KEY: VAPID.publicKey, VAPID_PRIVATE_KEY: VAPID.privateKey, VAPID_SUBJECT, ...extra };
}

/** Fake fetch: Sentinel API jobs + push service + optional webhook. */
function fakeFetch({ token, wallet, tokenFails = false, pushStatus = 201 } = {}) {
  const calls = { sentinel: [], push: [], webhook: [] };
  const fn = async (url, init = {}) => {
    if (url.startsWith("https://push.example/")) {
      calls.push.push({ url, init });
      return { ok: pushStatus >= 200 && pushStatus < 300, status: pushStatus };
    }
    if (url === "https://hook.example/x") {
      calls.webhook.push({ url, init });
      return { ok: true, status: 204 };
    }
    if (url.endsWith("/api/sentinel/token")) {
      calls.sentinel.push({ url, init });
      if (tokenFails) return jsonRes(500, { error: "down" });
      return jsonRes(200, { id: "job_token", status: "done", trace: token });
    }
    if (url.endsWith("/api/sentinel/wallet")) {
      calls.sentinel.push({ url, init });
      return jsonRes(200, { id: "job_wallet", status: "done", trace: wallet });
    }
    throw new Error("unexpected fetch " + url);
  };
  return { fn, calls };
}

const tickOpts = (fetchFn, at = "2027-01-01T00:00:00.000Z") => ({ fetchFn, now: () => at, sleep: async () => {}, pollMs: 1, maxPollMs: 50 });

function call(env, method, path, { body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return worker.fetch(new Request(ORIGIN + path, init), env);
}

async function registerDevice(env, receiver, path = PUSH_ENDPOINT) {
  const sub = { ...receiver.subscription, endpoint: path };
  const res = await call(env, "POST", "/api/push/register", { body: { subscription: sub } });
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.match(data.deviceId, /^d_[0-9a-f]{16}$/);
  assert.match(data.deviceSecret, /^[0-9a-f]{48}$/);
  return { id: data.deviceId, secret: data.deviceSecret, headers: { "x-sentinel-device-id": data.deviceId, "x-sentinel-device-secret": data.deviceSecret } };
}

// ---------- config ----------

test("GET /api/push/config: disabled without VAPID keys, enabled with them, never needs KV", async () => {
  const off = await call({}, "GET", "/api/push/config");
  assert.equal(off.status, 200);
  assert.deepEqual(await off.json(), { ok: true, enabled: false, publicKey: null });

  const partial = await call({ VAPID_PUBLIC_KEY: VAPID.publicKey }, "GET", "/api/push/config");
  assert.equal((await partial.json()).enabled, false, "all three VAPID values are required");

  const on = await call({ VAPID_PUBLIC_KEY: VAPID.publicKey, VAPID_PRIVATE_KEY: VAPID.privateKey, VAPID_SUBJECT }, "GET", "/api/push/config");
  assert.deepEqual(await on.json(), { ok: true, enabled: true, publicKey: VAPID.publicKey });
});

// ---------- register + auth ----------

test("POST /api/push/register: validates the subscription, returns device credentials, stores the device", async () => {
  const kv = fakeKv();
  const env = baseEnv(kv);
  const r = await makeReceiver();

  for (const bad of [
    { endpoint: "http://push.example/x", keys: r.subscription.keys },
    { endpoint: "https://push.example/x", keys: { p256dh: "short", auth: r.userAuthSecret } },
    { endpoint: "https://push.example/x", keys: { p256dh: r.userPublicKey, auth: "short" } },
    {},
  ]) {
    const res = await call(env, "POST", "/api/push/register", { body: { subscription: bad } });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).ok, false);
  }
  assert.equal((await call(env, "POST", "/api/push/register", { body: null })).status, 400);

  const dev = await registerDevice(env, r);
  const doc = JSON.parse(kv.map.get("sentinel:devices"));
  assert.equal(Object.keys(doc.devices).length, 1);
  const stored = doc.devices[dev.id];
  assert.equal(stored.subscription.endpoint, PUSH_ENDPOINT);
  assert.equal(stored.secret, dev.secret);
  assert.deepEqual(stored.watches, []);

  // No KV -> 503 JSON
  const noKv = await call({}, "POST", "/api/push/register", { body: { subscription: r.subscription } });
  assert.equal(noKv.status, 503);
});

test("device auth: missing or wrong credentials are rejected with 401", async () => {
  const env = baseEnv(fakeKv());
  const r = await makeReceiver();
  const dev = await registerDevice(env, r);

  assert.equal((await call(env, "GET", "/api/push/watches")).status, 401);
  assert.equal((await call(env, "GET", "/api/push/watches", { headers: { "x-sentinel-device-id": dev.id } })).status, 401);
  assert.equal((await call(env, "GET", "/api/push/watches", { headers: { "x-sentinel-device-id": dev.id, "x-sentinel-device-secret": "0".repeat(48) } })).status, 401);
  assert.equal((await call(env, "GET", "/api/push/watches", { headers: { "x-sentinel-device-id": "d_0000000000000000", "x-sentinel-device-secret": dev.secret } })).status, 401);
  assert.equal((await call(env, "POST", "/api/push/watches", { body: { add: { kind: "token", address: TOKEN } } })).status, 401);
  assert.equal((await call(env, "POST", "/api/push/test", { body: {} })).status, 401);
  assert.equal((await call(env, "POST", "/api/push/unsubscribe", { body: { delete: true } })).status, 401);
});

// ---------- watch list per device ----------

test("POST/GET /api/push/watches: add token + wallet, dedupe, invalid rejected, remove one, remove all", async () => {
  const kv = fakeKv();
  const env = baseEnv(kv);
  const r = await makeReceiver();
  const dev = await registerDevice(env, r);

  const empty = await (await call(env, "GET", "/api/push/watches", { headers: dev.headers })).json();
  assert.deepEqual(empty, { ok: true, deviceId: dev.id, pushEnabled: true, watches: [] });

  const addToken = await (await call(env, "POST", "/api/push/watches", { headers: dev.headers, body: { add: { kind: "token", address: TOKEN.toUpperCase().replace("0X", "0x"), label: "MEMORIA" } } })).json();
  assert.equal(addToken.ok, true);
  assert.equal(addToken.added, true);
  assert.equal(addToken.watchId, `token_${TOKEN}`);
  assert.equal(addToken.watches.length, 1);
  assert.equal(addToken.watches[0].subject, `token ${TOKEN}`);
  assert.equal(addToken.watches[0].baselineAt, null);

  const again = await (await call(env, "POST", "/api/push/watches", { headers: dev.headers, body: { add: { kind: "token", address: TOKEN } } })).json();
  assert.equal(again.added, false);
  assert.equal(again.watches.length, 1, "duplicate add keeps one watch");

  const addWallet = await (await call(env, "POST", "/api/push/watches", { headers: dev.headers, body: { add: { kind: "wallet", wallet: WALLET, token: TOKEN, label: "my wallet" } } })).json();
  assert.equal(addWallet.added, true);
  assert.equal(addWallet.watches.length, 2);
  assert.equal(addWallet.watches[1].subject, `wallet ${WALLET} on token ${TOKEN}`);

  for (const bad of [{ kind: "token", address: "0x1234" }, { kind: "wallet", wallet: WALLET }, { kind: "nope" }, null]) {
    const res = await call(env, "POST", "/api/push/watches", { headers: dev.headers, body: { add: bad } });
    assert.equal(res.status, 400);
  }
  assert.equal((await call(env, "POST", "/api/push/watches", { headers: dev.headers, body: {} })).status, 400);

  const removed = await (await call(env, "POST", "/api/push/watches", { headers: dev.headers, body: { remove: `token_${TOKEN}` } })).json();
  assert.equal(removed.removed, 1);
  assert.equal(removed.watches.length, 1);
  assert.equal(removed.watches[0].kind, "wallet");

  const removedAll = await (await call(env, "POST", "/api/push/watches", { headers: dev.headers, body: { remove: true } })).json();
  assert.equal(removedAll.removed, "all");
  assert.equal(removedAll.watches.length, 0);
});

test("watch limit: 25 per device, the 26th is rejected", async () => {
  const env = baseEnv(fakeKv());
  const r = await makeReceiver();
  const dev = await registerDevice(env, r);
  for (let i = 0; i < 25; i++) {
    const address = "0x" + (i + 1).toString(16).padStart(40, "0");
    const res = await call(env, "POST", "/api/push/watches", { headers: dev.headers, body: { add: { kind: "token", address } } });
    assert.equal(res.status, 200);
  }
  const over = await call(env, "POST", "/api/push/watches", { headers: dev.headers, body: { add: { kind: "token", address: TOKEN } } });
  assert.equal(over.status, 400);
  assert.match((await over.json()).error, /watch limit reached \(25/);
});

// ---------- per-device push tick ----------

test("runPushTick: first tick stores baselines (no push), change tick pushes a decryptable notification", async () => {
  const kv = fakeKv();
  const env = baseEnv(kv);
  const r = await makeReceiver();
  const dev = await registerDevice(env, r);
  await call(env, "POST", "/api/push/watches", { headers: dev.headers, body: { add: { kind: "token", address: TOKEN, label: "MEMORIA" } } });

  const first = fakeFetch({ token: tokenBase, wallet: walletBase });
  const out1 = await mod.runPushTick(env, tickOpts(first.fn, "2027-01-01T00:00:00.000Z"));
  assert.equal(out1.summary.devices, 1);
  assert.equal(out1.summary.subjects, 1);
  assert.equal(out1.summary.scansOk, 1);
  assert.equal(out1.summary.alerts, 0);
  assert.equal(out1.summary.pushes.attempted, 0);
  assert.equal(out1.summary.pushes.skipped, false);
  assert.equal(first.calls.push.length, 0);
  assert.equal(first.calls.sentinel.length, 1);
  assert.equal(JSON.parse(first.calls.sentinel[0].init.body).address, TOKEN);

  // Same trace -> no alert, no push.
  const same = fakeFetch({ token: clone(tokenBase), wallet: walletBase });
  const out2 = await mod.runPushTick(env, tickOpts(same.fn, "2027-01-01T00:15:00.000Z"));
  assert.equal(out2.summary.alerts, 0);
  assert.equal(same.calls.push.length, 0);

  // New mint -> alert + push.
  const changed = fakeFetch({ token: tokenWithNewMint(), wallet: walletBase });
  const out3 = await mod.runPushTick(env, tickOpts(changed.fn, "2027-01-01T00:30:00.000Z"));
  assert.equal(out3.summary.alerts, 1);
  assert.equal(out3.summary.pushes.attempted, 1);
  assert.equal(out3.summary.pushes.sent, 1);
  assert.equal(changed.calls.push.length, 1);
  assert.equal(changed.calls.push[0].url, PUSH_ENDPOINT);
  const headers = changed.calls.push[0].init.headers;
  assert.match(headers.Authorization, /^vapid t=[^,]+, k=/);
  assert.equal(headers["Content-Encoding"], "aes128gcm");
  const payload = JSON.parse(await decryptPushPayload({ body: changed.calls.push[0].init.body, receiverPrivateKey: r.privateKey, userPublicKey: r.userPublicKey, userAuthSecret: r.userAuthSecret }));
  assert.equal(payload.title, "Sentinel watch: MEMORIA");
  assert.match(payload.body, /New mint Transfer/i);
  assert.match(payload.body, /not an audit or safety verdict/i);
  assert.equal(payload.traceId, "trace-mint");
  assert.equal(payload.url, "/#watch");

  // State: alert marked pushed; GET /api/push/watches shows it with push status.
  const view = await (await call(env, "GET", "/api/push/watches", { headers: dev.headers })).json();
  assert.equal(view.pushEnabled, true);
  assert.equal(view.watches[0].alerts.length, 1);
  assert.equal(view.watches[0].alerts[0].pushed, true);
  assert.ok(view.watches[0].alerts[0].pushedAt);
  assert.equal(view.watches[0].lastRunStatus, "ok");
  assert.ok(view.watches[0].baselineAt);

  // Same change again -> deduped: no new alert, no new push.
  const dedupe = fakeFetch({ token: tokenWithNewMint(TOKEN, "trace-mint-2"), wallet: walletBase });
  const out4 = await mod.runPushTick(env, tickOpts(dedupe.fn, "2027-01-01T00:45:00.000Z"));
  assert.equal(out4.summary.alerts, 0);
  assert.equal(dedupe.calls.push.length, 0);
});

test("runPushTick: failed push is retried on the next tick and delivered exactly once", async () => {
  const kv = fakeKv();
  const env = baseEnv(kv);
  const r = await makeReceiver();
  const dev = await registerDevice(env, r);
  await call(env, "POST", "/api/push/watches", { headers: dev.headers, body: { add: { kind: "token", address: TOKEN } } });
  await mod.runPushTick(env, tickOpts(fakeFetch({ token: tokenBase }).fn, "t0"));

  const failing = fakeFetch({ token: tokenWithNewMint(), pushStatus: 503 });
  const out = await mod.runPushTick(env, tickOpts(failing.fn, "t1"));
  assert.equal(out.summary.alerts, 1);
  assert.equal(out.summary.pushes.failed, 1);
  let doc = JSON.parse(kv.map.get("sentinel:devices"));
  let watch = Object.values(doc.devices)[0].watches[0];
  assert.equal(watch.alerts.length, 1);
  assert.equal(watch.alerts[0].pushed, false);
  assert.equal(watch.alerts[0].pushAttempts, 1);
  assert.match(watch.alerts[0].pushError, /HTTP 503/);
  assert.ok(Object.values(doc.devices)[0].subscription, "subscription kept after a transient failure");

  const ok = fakeFetch({ token: tokenWithNewMint(TOKEN, "trace-mint-2"), pushStatus: 201 });
  const out2 = await mod.runPushTick(env, tickOpts(ok.fn, "t2"));
  assert.equal(out2.summary.alerts, 0, "no duplicate alert");
  assert.equal(out2.summary.pushes.attempted, 1);
  assert.equal(out2.summary.pushes.sent, 1);
  doc = JSON.parse(kv.map.get("sentinel:devices"));
  watch = Object.values(doc.devices)[0].watches[0];
  assert.equal(watch.alerts.length, 1);
  assert.equal(watch.alerts[0].pushed, true);
  assert.equal(watch.alerts[0].pushAttempts, 2);

  const third = fakeFetch({ token: tokenWithNewMint(TOKEN, "trace-mint-3"), pushStatus: 201 });
  const out3 = await mod.runPushTick(env, tickOpts(third.fn, "t3"));
  assert.equal(out3.summary.pushes.attempted, 0);
  assert.equal(third.calls.push.length, 0);
});

test("runPushTick: push service 410 drops the dead subscription and stops scanning that device", async () => {
  const kv = fakeKv();
  const env = baseEnv(kv);
  const r = await makeReceiver();
  const dev = await registerDevice(env, r);
  await call(env, "POST", "/api/push/watches", { headers: dev.headers, body: { add: { kind: "token", address: TOKEN } } });
  await mod.runPushTick(env, tickOpts(fakeFetch({ token: tokenBase }).fn, "t0"));

  const gone = fakeFetch({ token: tokenWithNewMint(), pushStatus: 410 });
  const out = await mod.runPushTick(env, tickOpts(gone.fn, "t1"));
  assert.equal(out.summary.pushes.gone, 1);
  let doc = JSON.parse(kv.map.get("sentinel:devices"));
  const device = Object.values(doc.devices)[0];
  assert.equal(device.subscription, null);
  assert.equal(device.watches[0].alerts[0].pushed, false);
  assert.equal(device.watches[0].alerts[0].pushGone, true);

  const next = fakeFetch({ token: tokenWithNewMint(TOKEN, "trace-mint-2") });
  const out2 = await mod.runPushTick(env, tickOpts(next.fn, "t2"));
  assert.equal(out2.summary.devices, 0, "device without a subscription is not scanned");
  assert.equal(next.calls.sentinel.length, 0);
  assert.equal(next.calls.push.length, 0);

  // A test notification reports the missing subscription clearly.
  const testRes = await call(env, "POST", "/api/push/test", { headers: dev.headers, body: {} });
  assert.equal(testRes.status, 400);
  assert.match((await testRes.json()).error, /no push subscription/);
});

test("POST /api/push/register with device credentials re-attaches a subscription and keeps the watches", async () => {
  const kv = fakeKv();
  const env = baseEnv(kv);
  const r = await makeReceiver();
  const dev = await registerDevice(env, r);
  await call(env, "POST", "/api/push/watches", { headers: dev.headers, body: { add: { kind: "token", address: TOKEN, label: "MEMORIA" } } });
  await mod.runPushTick(env, tickOpts(fakeFetch({ token: tokenBase }).fn, "t0"));
  // Push service drops the subscription (410).
  await mod.runPushTick(env, tickOpts(fakeFetch({ token: tokenWithNewMint(), pushStatus: 410 }).fn, "t1"));
  let device = Object.values(JSON.parse(kv.map.get("sentinel:devices")).devices)[0];
  assert.equal(device.subscription, null);

  // The browser gets a new subscription and re-registers with its saved device credentials.
  const r2 = await makeReceiver();
  const NEW_ENDPOINT = "https://push.example/send/device-1-new";
  const res = await call(env, "POST", "/api/push/register", {
    body: { subscription: { ...r2.subscription, endpoint: NEW_ENDPOINT }, deviceId: dev.id, deviceSecret: dev.secret },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.reattached, true);
  assert.equal(body.deviceId, dev.id);
  assert.equal(body.deviceSecret, dev.secret);
  assert.equal(Object.keys(JSON.parse(kv.map.get("sentinel:devices")).devices).length, 1, "no second device created");
  device = JSON.parse(kv.map.get("sentinel:devices")).devices[dev.id];
  assert.equal(device.subscription.endpoint, NEW_ENDPOINT);
  assert.equal(device.subscriptionGoneAt, undefined);
  assert.equal(device.watches.length, 1, "watches kept");
  assert.ok(device.watches[0].baseline, "baseline kept");

  const view = await (await call(env, "GET", "/api/push/watches", { headers: dev.headers })).json();
  assert.equal(view.pushEnabled, true);

  // Next change is pushed to the new endpoint and decrypts with the new key.
  const secondMint = tokenWithNewMint(TOKEN, "trace-mint-after-reattach");
  secondMint.claims.find((x) => x.id === "mint_events_observed").evidence.mintCount += 1;
  const changed = fakeFetch({ token: secondMint });
  const out = await mod.runPushTick(env, tickOpts(changed.fn, "t2"));
  assert.equal(out.summary.devices, 1);
  assert.equal(out.summary.alerts, 1);
  assert.equal(out.summary.pushes.sent, 1);
  assert.equal(changed.calls.push[0].url, NEW_ENDPOINT);
  const payload = JSON.parse(await decryptPushPayload({ body: changed.calls.push[0].init.body, receiverPrivateKey: r2.privateKey, userPublicKey: r2.userPublicKey, userAuthSecret: r2.userAuthSecret }));
  assert.equal(payload.title, "Sentinel watch: MEMORIA");

  // A wrong secret cannot re-attach: it falls through to a fresh device registration.
  const r3 = await makeReceiver();
  const forged = await call(env, "POST", "/api/push/register", {
    body: { subscription: { ...r3.subscription, endpoint: "https://push.example/send/forged" }, deviceId: dev.id, deviceSecret: "0".repeat(48) },
  });
  assert.equal(forged.status, 201);
  const forgedBody = await forged.json();
  assert.notEqual(forgedBody.deviceId, dev.id);
  const original = JSON.parse(kv.map.get("sentinel:devices")).devices[dev.id];
  assert.equal(original.subscription.endpoint, NEW_ENDPOINT, "original device untouched");
});

test("runPushTick: missing VAPID keys still records alerts, skips pushes, and pushes once keys exist", async () => {
  const kv = fakeKv();
  const r = await makeReceiver();
  const dev = await registerDevice(baseEnv(kv), r);
  await call(baseEnv(kv), "POST", "/api/push/watches", { headers: dev.headers, body: { add: { kind: "token", address: TOKEN } } });
  const noKeys = { SENTINEL_KV: kv };
  await mod.runPushTick(noKeys, tickOpts(fakeFetch({ token: tokenBase }).fn, "t0"));
  const without = fakeFetch({ token: tokenWithNewMint() });
  const out = await mod.runPushTick(noKeys, tickOpts(without.fn, "t1"));
  assert.equal(out.summary.alerts, 1);
  assert.equal(out.summary.pushes.skipped, true);
  assert.equal(out.summary.pushes.attempted, 0);
  assert.equal(without.calls.push.length, 0);
  let watch = Object.values(JSON.parse(kv.map.get("sentinel:devices")).devices)[0].watches[0];
  assert.equal(watch.alerts[0].pushed, false);
  assert.match(watch.alerts[0].pushError, /VAPID/);

  const withKeys = fakeFetch({ token: tokenWithNewMint(TOKEN, "trace-mint-2") });
  const out2 = await mod.runPushTick(baseEnv(kv), tickOpts(withKeys.fn, "t2"));
  assert.equal(out2.summary.pushes.sent, 1);
  watch = Object.values(JSON.parse(kv.map.get("sentinel:devices")).devices)[0].watches[0];
  assert.equal(watch.alerts[0].pushed, true);
});

test("runPushTick: two devices watching the same token = one scan, two pushes; separate watches stay separate", async () => {
  const kv = fakeKv();
  const env = baseEnv(kv);
  const rA = await makeReceiver();
  const rB = await makeReceiver();
  const devA = await registerDevice(env, rA, "https://push.example/send/device-A");
  const devB = await registerDevice(env, rB, "https://push.example/send/device-B");
  await call(env, "POST", "/api/push/watches", { headers: devA.headers, body: { add: { kind: "token", address: TOKEN, label: "A's MEMORIA" } } });
  await call(env, "POST", "/api/push/watches", { headers: devB.headers, body: { add: { kind: "token", address: TOKEN, label: "B's MEMORIA" } } });
  await call(env, "POST", "/api/push/watches", { headers: devB.headers, body: { add: { kind: "token", address: TOKEN2, label: "other" } } });

  const token2Base = clone(tokenBase);
  token2Base.subject = TOKEN2;
  const t1 = fakeFetch({ token: tokenBase });
  await mod.runPushTick({ ...env }, tickOpts(async (url, init) => {
    if (url.endsWith("/api/sentinel/token")) {
      const address = JSON.parse(init.body).address.toLowerCase();
      return jsonRes(200, { id: "j", status: "done", trace: address === TOKEN ? tokenBase : token2Base });
    }
    return t1.fn(url, init);
  }, "t0"));

  const changed = fakeFetch({ token: tokenWithNewMint() });
  const out = await mod.runPushTick(env, tickOpts(async (url, init) => {
    if (url.endsWith("/api/sentinel/token")) {
      const address = JSON.parse(init.body).address.toLowerCase();
      // Only TOKEN changed; TOKEN2 returns its unchanged baseline.
      return jsonRes(200, { id: "j", status: "done", trace: address === TOKEN ? tokenWithNewMint() : token2Base });
    }
    return changed.fn(url, init);
  }, "t1"));
  assert.equal(out.summary.devices, 2);
  assert.equal(out.summary.subjects, 2, "two unique subjects scanned (TOKEN shared by two devices)");
  assert.equal(out.summary.alerts, 2, "one alert per device watching TOKEN");
  assert.equal(out.summary.pushes.sent, 2);
  assert.deepEqual(changed.calls.push.map((c) => c.url).sort(), ["https://push.example/send/device-A", "https://push.example/send/device-B"]);
  const payloadA = JSON.parse(await decryptPushPayload({ body: changed.calls.push.find((c) => c.url.endsWith("device-A")).init.body, receiverPrivateKey: rA.privateKey, userPublicKey: rA.userPublicKey, userAuthSecret: rA.userAuthSecret }));
  assert.equal(payloadA.title, "Sentinel watch: A's MEMORIA");
  const payloadB = JSON.parse(await decryptPushPayload({ body: changed.calls.push.find((c) => c.url.endsWith("device-B")).init.body, receiverPrivateKey: rB.privateKey, userPublicKey: rB.userPublicKey, userAuthSecret: rB.userAuthSecret }));
  assert.equal(payloadB.title, "Sentinel watch: B's MEMORIA");

  const viewB = await (await call(env, "GET", "/api/push/watches", { headers: devB.headers })).json();
  assert.equal(viewB.watches.find((w) => w.id === `token_${TOKEN2}`).alerts.length, 0);
});

test("runPushTick: wallet new-unlimited approval fires only for the wallet watch; failed scan keeps that watch's baseline", async () => {
  const kv = fakeKv();
  const env = baseEnv(kv);
  const r = await makeReceiver();
  const dev = await registerDevice(env, r);
  await call(env, "POST", "/api/push/watches", { headers: dev.headers, body: { add: { kind: "token", address: TOKEN } } });
  await call(env, "POST", "/api/push/watches", { headers: dev.headers, body: { add: { kind: "wallet", wallet: WALLET, token: TOKEN, label: "my wallet" } } });
  await mod.runPushTick(env, tickOpts(fakeFetch({ token: tokenBase, wallet: walletBase }).fn, "t0"));

  // Token API down, wallet changed.
  const mixed = fakeFetch({ token: tokenWithNewMint(), wallet: walletWithNewUnlimited(), tokenFails: true });
  const out = await mod.runPushTick(env, tickOpts(mixed.fn, "t1"));
  assert.equal(out.summary.scansOk, 1);
  assert.equal(out.summary.scansFailed, 1);
  assert.equal(out.summary.alerts, 1);
  assert.equal(out.summary.pushes.sent, 1);
  const payload = JSON.parse(await decryptPushPayload({ body: mixed.calls.push[0].init.body, receiverPrivateKey: r.privateKey, userPublicKey: r.userPublicKey, userAuthSecret: r.userAuthSecret }));
  assert.equal(payload.title, "Sentinel watch: my wallet");
  assert.match(payload.body, /unlimited/i);

  const doc = JSON.parse(kv.map.get("sentinel:devices"));
  const device = Object.values(doc.devices)[0];
  const tokenWatch = device.watches.find((w) => w.kind === "token");
  const walletWatch = device.watches.find((w) => w.kind === "wallet");
  assert.equal(tokenWatch.lastRunStatus, "error");
  assert.match(tokenWatch.lastError, /HTTP 500/);
  assert.equal(tokenWatch.baseline.traceId, tokenBase.traceId, "failed scan keeps the old baseline");
  assert.equal(tokenWatch.alerts.length, 0);
  assert.equal(walletWatch.alerts.length, 1);
  assert.equal(walletWatch.alerts[0].pushed, true);
});

test("buildPushPayload: long alert text is trimmed so the JSON stays under the payload limit", () => {
  const huge = "A".repeat(9000);
  const json = mod.buildPushPayload({ label: "X", kind: "token", address: TOKEN }, { id: "a_1", at: "t", traceId: "tr", text: huge });
  assert.ok(json.length <= 3600, `payload is ${json.length} chars`);
  const parsed = JSON.parse(json);
  assert.equal(parsed.title, "Sentinel watch: X");
  assert.ok(parsed.body.endsWith("…"));
  assert.equal(parsed.alertId, "a_1");
});

// ---------- test notification + unsubscribe ----------

test("POST /api/push/test sends a decryptable test notification; unsubscribe removes device", async () => {
  const kv = fakeKv();
  const env = baseEnv(kv);
  const r = await makeReceiver();
  const dev = await registerDevice(env, r);

  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 201 };
  };
  try {
    const res = await call(env, "POST", "/api/push/test", { headers: dev.headers, body: {} });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, sent: true });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, PUSH_ENDPOINT);
  const payload = JSON.parse(await decryptPushPayload({ body: calls[0].init.body, receiverPrivateKey: r.privateKey, userPublicKey: r.userPublicKey, userAuthSecret: r.userAuthSecret }));
  assert.equal(payload.title, "Sentinel watch test");
  assert.equal(payload.test, true);

  // Without VAPID keys -> 503
  const noKeysEnv = { SENTINEL_KV: kv };
  assert.equal((await call(noKeysEnv, "POST", "/api/push/test", { headers: dev.headers, body: {} })).status, 503);

  // Unsubscribe (soft): keeps device/watches, reports pushEnabled false.
  const soft = await (await call(env, "POST", "/api/push/unsubscribe", { headers: dev.headers, body: {} })).json();
  assert.equal(soft.ok, true);
  assert.equal(soft.pushEnabled, false);
  const afterSoft = await (await call(env, "GET", "/api/push/watches", { headers: dev.headers })).json();
  assert.equal(afterSoft.pushEnabled, false);
  assert.equal(Object.keys(JSON.parse(kv.map.get("sentinel:devices")).devices).length, 1);

  // Delete: device and credentials are gone.
  const del = await (await call(env, "POST", "/api/push/unsubscribe", { headers: dev.headers, body: { delete: true } })).json();
  assert.deepEqual(del, { ok: true, deleted: true });
  assert.equal((await call(env, "GET", "/api/push/watches", { headers: dev.headers })).status, 401);
  assert.equal((await call(env, "GET", "/api/push/watches", { headers: dev.headers })).status, 401);
  assert.equal(Object.keys(JSON.parse(kv.map.get("sentinel:devices")).devices).length, 0);
});

test("unknown /api/push/* path is a JSON 404 (not proxied to the origin)", async () => {
  const realFetch = globalThis.fetch;
  let proxied = false;
  globalThis.fetch = async () => { proxied = true; return new Response("x"); };
  try {
    const res = await worker.fetch(new Request(ORIGIN + "/api/push/nope"), baseEnv(fakeKv()));
    assert.equal(res.status, 404);
    assert.equal((await res.json()).ok, false);
    assert.equal(proxied, false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---------- scheduled handler ----------

test("scheduled: runs env tick and push tick; logs both summaries", async () => {
  const kv = fakeKv();
  const env = baseEnv(kv);
  const r = await makeReceiver();
  const dev = await registerDevice(env, r);
  await call(env, "POST", "/api/push/watches", { headers: dev.headers, body: { add: { kind: "token", address: TOKEN } } });
  const logs = [];
  const origLog = console.log;
  const origErr = console.error;
  const realFetch = globalThis.fetch;
  console.log = (...a) => logs.push(a.join(" "));
  console.error = (...a) => logs.push("ERR " + a.join(" "));
  globalThis.fetch = fakeFetch({ token: tokenBase }).fn;
  try {
    await worker.scheduled({}, env, {});
  } finally {
    console.log = origLog;
    console.error = origErr;
    globalThis.fetch = realFetch;
  }
  assert.ok(logs.some((l) => l.startsWith("sentinel-watch tick")));
  assert.ok(logs.some((l) => l.startsWith("sentinel-push tick")));
  assert.ok(!logs.some((l) => l.startsWith("ERR")));
  assert.ok(JSON.parse(kv.map.get("sentinel:devices")).devices[dev.id].watches[0].baseline);
});

test("scheduled: missing KV logs both tick failures without throwing", async () => {
  const logs = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...a) => logs.push("OUT " + a.join(" "));
  console.error = (...a) => logs.push("ERR " + a.join(" "));
  try {
    await worker.scheduled({}, {}, {});
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
  assert.ok(logs.some((l) => l.includes("sentinel-watch tick failed") && l.includes("SENTINEL_KV")));
  assert.ok(logs.some((l) => l.includes("sentinel-push tick failed") && l.includes("SENTINEL_KV")));
});
