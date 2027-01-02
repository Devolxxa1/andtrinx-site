// =====================================================================================
// Worker glue — sentinel front door + hosted watch monitor + per-device Web Push alerts.
// This file is inlined after src/tracer/webpush.mjs and src/tracer/watch-rules.mjs by
// scripts/build-sentinel-worker.mjs.
// =====================================================================================

const DEFAULT_ORIGIN = "https://and-sentinel-site.vercel.app";
const STATE_KEY = "sentinel:watch-state";
const STATE_VERSION = 1;
const DEVICES_KEY = "sentinel:devices";
const DEVICES_VERSION = 1;
const VISITOR_HEADER = "X-Andtrinx-Visitor-IP";
const WORKER_ALERT_LIMIT = 50;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const MAX_DEVICES = 5000;
const MAX_DEVICE_WATCHES = 25;
const MAX_PUSH_PER_DEVICE_TICK = 10;
const PUSH_PAYLOAD_LIMIT = 3600;
const PUSH_ALERT_LIMIT = 20;
const DEVICE_ID_HEADER = "x-sentinel-device-id";
const DEVICE_SECRET_HEADER = "x-sentinel-device-secret";

/** Normalise one watch definition ({kind:"token",address,label?} or {kind:"wallet",wallet,token,label?}). */
function normalizeWatch(item) {
  if (!item || typeof item !== "object") return null;
  const label = typeof item.label === "string" ? item.label.slice(0, 80) : "";
  if (item.kind === "token") {
    if (typeof item.address !== "string" || !ADDRESS_RE.test(item.address)) return null;
    const address = item.address.toLowerCase();
    return { id: `token_${address}`, kind: "token", label, address };
  }
  if (item.kind === "wallet") {
    if (typeof item.wallet !== "string" || !ADDRESS_RE.test(item.wallet)) return null;
    if (typeof item.token !== "string" || !ADDRESS_RE.test(item.token)) return null;
    const wallet = item.wallet.toLowerCase();
    const token = item.token.toLowerCase();
    return { id: `wallet_${wallet}_${token}`, kind: "wallet", label, wallet, token };
  }
  return null;
}

function parseWatches(env) {
  let list;
  try {
    list = JSON.parse(env.SENTINEL_WATCHES);
  } catch {
    throw new Error("SENTINEL_WATCHES is not valid JSON");
  }
  if (!Array.isArray(list)) throw new Error("SENTINEL_WATCHES must be a JSON array");
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const watch = normalizeWatch(item);
    if (!watch || seen.has(watch.id)) continue;
    seen.add(watch.id);
    out.push(watch);
  }
  return out;
}

function freshWatch(w) {
  return { ...w, baseline: null, lastRunAt: null, lastRunStatus: null, lastError: null, lastAlertFingerprint: null, alerts: [] };
}

function watchDef(w) {
  const base = { id: w.id, kind: w.kind, label: w.label || "" };
  if (w.kind === "wallet") return { ...base, wallet: w.wallet, token: w.token };
  return { ...base, address: w.address };
}

function requireKv(env) {
  const kv = env && env.SENTINEL_KV;
  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") {
    throw new Error("SENTINEL_KV binding is missing (create a KV namespace and bind it as SENTINEL_KV)");
  }
  return kv;
}

// Sync the configured watch list (env) with stored state: existing watches keep their
// baseline, alert history and delivery state; new ones start empty; removed ones are dropped.
// An empty/absent SENTINEL_WATCHES keeps whatever is stored (so a typo cannot wipe baselines).
function syncWatches(env, state) {
  const raw = env && env.SENTINEL_WATCHES;
  if (raw === undefined || raw === null || String(raw).trim() === "") return state.watches ?? [];
  const stored = new Map((state.watches ?? []).map((w) => [w.id, w]));
  return parseWatches(env).map((def) => {
    const old = stored.get(def.id);
    if (!old) return freshWatch(def);
    return {
      ...old,
      ...def,
      alerts: Array.isArray(old.alerts) ? old.alerts : [],
    };
  });
}

async function loadState(env) {
  const kv = requireKv(env);
  const raw = await kv.get(STATE_KEY);
  let state = null;
  if (raw) {
    try {
      state = JSON.parse(raw);
    } catch {
      state = null;
    }
  }
  if (!state || typeof state !== "object" || !Array.isArray(state.watches)) {
    state = { version: STATE_VERSION, updatedAt: null, watches: [] };
  }
  return state;
}

async function saveState(env, state) {
  await requireKv(env).put(STATE_KEY, JSON.stringify(state));
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errMessage(err) {
  return err && err.message ? String(err.message) : String(err);
}

function randomHex(bytes) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let out = "";
  for (let i = 0; i < buf.length; i++) out += buf[i].toString(16).padStart(2, "0");
  return out;
}

async function fetchJson(fetchFn, url, init) {
  const res = await fetchFn(url, init);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, ok: !!res.ok, json };
}

/**
 * Run one Sentinel check through the Vercel origin's public job API and return its Trace.
 * POST /api/sentinel/token|wallet -> job (202, or 200 when a finished cached job exists);
 * GET /api/sentinel/jobs/:id -> poll until done|error.
 */
export async function runCheck(origin, watch, { fetchFn = globalThis.fetch, sleep = sleepMs, pollMs = 5000, maxPollMs = 240000 } = {}) {
  const base = String(origin || DEFAULT_ORIGIN).replace(/\/+$/, "");
  const path = watch.kind === "wallet" ? "/api/sentinel/wallet" : "/api/sentinel/token";
  const body = watch.kind === "wallet" ? { wallet: watch.wallet, token: watch.token } : { address: watch.address };
  const first = await fetchJson(fetchFn, base + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (!first.ok && first.status !== 202) throw new Error(`Sentinel API ${path} returned HTTP ${first.status}`);
  let job = first.json;
  if (!job || typeof job !== "object") throw new Error("Sentinel API returned no job");
  if (job.status === "done" && job.trace) return job.trace;
  if (!job.id) throw new Error("Sentinel API returned a job without an id");
  const started = Date.now();
  while (Date.now() - started <= maxPollMs) {
    await sleep(pollMs);
    const poll = await fetchJson(fetchFn, `${base}/api/sentinel/jobs/${encodeURIComponent(job.id)}`, {
      headers: { accept: "application/json" },
    });
    if (!poll.ok) throw new Error(`Sentinel job poll returned HTTP ${poll.status}`);
    job = poll.json;
    if (job && job.status === "done" && job.trace) return job.trace;
    if (job && job.status === "error") throw new Error(job.error || "Sentinel job failed");
  }
  throw new Error(`Sentinel job did not finish within ${Math.round(maxPollMs / 1000)} s`);
}

/** Compare a fresh Trace with the watch's baseline, record an alert if a rule fired and the change is new. */
export function applyTraceToWatch(watch, trace, at = new Date().toISOString()) {
  watch.alerts = Array.isArray(watch.alerts) ? watch.alerts : [];
  // A baseline only diffs against a Trace of the same task; anything else is a fresh baseline.
  const isFirst = !watch.baseline || watch.baseline.task !== trace.task;
  const diff = isFirst ? { changes: [], statusChanges: [] } : diffTraces(watch.baseline, trace);
  let alert = null;
  if (diff.changes.length > 0) {
    const fingerprint = fingerprintChanges(watch, diff.changes);
    if (fingerprint !== watch.lastAlertFingerprint) {
      alert = buildAlert(watch, trace, diff.changes, at);
      watch.lastAlertFingerprint = fingerprint;
      watch.alerts = [...watch.alerts, alert].slice(-WORKER_ALERT_LIMIT);
    }
  }
  watch.baseline = snapshotFromTrace(trace);
  watch.lastRunAt = at;
  watch.lastRunStatus = "ok";
  watch.lastError = null;
  return { isFirst, changes: diff.changes, statusChanges: diff.statusChanges, alert };
}

/**
 * One env-configured tick: re-run every watch in SENTINEL_WATCHES, diff against the stored
 * baseline, save state, deliver pending alerts to SENTINEL_ALERT_WEBHOOK (retried next tick on failure).
 */
export async function runTick(env, { fetchFn = globalThis.fetch, now = () => new Date().toISOString(), sleep = sleepMs, pollMs = 5000, maxPollMs = 240000 } = {}) {
  const origin = (env && env.SENTINEL_ORIGIN) || DEFAULT_ORIGIN;
  const webhookUrl = (env && env.SENTINEL_ALERT_WEBHOOK) || "";
  const state = await loadState(env);
  const watches = syncWatches(env, state);
  const results = [];
  for (const watch of watches) {
    const at = now();
    try {
      const trace = await runCheck(origin, watch, { fetchFn, sleep, pollMs, maxPollMs });
      const applied = applyTraceToWatch(watch, trace, at);
      results.push({
        id: watch.id,
        ok: true,
        first: applied.isFirst,
        changes: applied.changes,
        statusChanges: applied.statusChanges,
        alertId: applied.alert ? applied.alert.id : null,
        traceId: trace.traceId ?? null,
      });
    } catch (err) {
      watch.lastRunAt = at;
      watch.lastRunStatus = "error";
      watch.lastError = errMessage(err);
      results.push({ id: watch.id, ok: false, error: watch.lastError, changes: [], alertId: null });
    }
  }
  const delivery = await deliverPendingAlerts({ watches }, { webhookUrl, fetchFn, now });
  const next = { version: STATE_VERSION, updatedAt: now(), watches };
  await saveState(env, next);
  return { ok: true, at: next.updatedAt, results, delivery };
}

// ---------- per-device push state (KV) ----------

async function loadDevices(env) {
  const kv = requireKv(env);
  const raw = await kv.get(DEVICES_KEY);
  let doc = null;
  if (raw) {
    try {
      doc = JSON.parse(raw);
    } catch {
      doc = null;
    }
  }
  if (!doc || typeof doc !== "object" || typeof doc.devices !== "object" || doc.devices === null || Array.isArray(doc.devices)) {
    doc = { version: DEVICES_VERSION, updatedAt: null, devices: {} };
  }
  return doc;
}

async function saveDevices(env, doc) {
  doc.version = DEVICES_VERSION;
  doc.updatedAt = new Date().toISOString();
  await requireKv(env).put(DEVICES_KEY, JSON.stringify(doc));
}

function deviceWatchesView(device) {
  return (device.watches ?? []).map((w) => ({
    id: w.id,
    kind: w.kind,
    label: w.label || null,
    subject: subjectOf(w),
    baselineAt: (w.baseline && (w.baseline.finalizedAt || w.baseline.createdAt)) || null,
    lastRunAt: w.lastRunAt ?? null,
    lastRunStatus: w.lastRunStatus ?? null,
    lastError: w.lastError ?? null,
    alerts: (w.alerts ?? []).slice(-PUSH_ALERT_LIMIT).reverse().map((a) => ({
      id: a.id,
      at: a.at,
      traceId: a.traceId ?? null,
      changes: a.changes,
      text: a.text,
      pushed: a.pushed === true,
      pushedAt: a.pushedAt ?? null,
      pushError: a.pushError ?? null,
    })),
  }));
}

function pushVapid(env) {
  return {
    publicKey: env && env.VAPID_PUBLIC_KEY ? String(env.VAPID_PUBLIC_KEY) : "",
    privateKey: env && env.VAPID_PRIVATE_KEY ? String(env.VAPID_PRIVATE_KEY) : "",
    subject: env && env.VAPID_SUBJECT ? String(env.VAPID_SUBJECT) : "",
  };
}

function vapidReady(vapid) {
  return !!(vapid.publicKey && vapid.privateKey && vapid.subject);
}

/** JSON payload for one device notification, kept small enough for a single aes128gcm record. */
export function buildPushPayload(watch, alert) {
  const title = `Sentinel watch: ${watch.label || subjectOf(watch)}`;
  let body = String(alert.text || "A watched subject changed.");
  const payload = { title, body, alertId: alert.id ?? null, at: alert.at ?? null, traceId: alert.traceId ?? null, url: "/#watch" };
  let json = JSON.stringify(payload);
  while (json.length > PUSH_PAYLOAD_LIMIT && body.length > 120) {
    body = body.slice(0, Math.max(120, Math.floor(body.length * 0.8))).trimEnd() + "…";
    payload.body = body;
    json = JSON.stringify(payload);
  }
  return json;
}

/**
 * Per-device tick: scan each unique subject once, diff every device's watch against its own
 * baseline, record alerts, and send Web Push notifications to each device's subscription.
 * Failed pushes are retried on the next tick; 404/410 drops the dead subscription.
 */
export async function runPushTick(env, { fetchFn = globalThis.fetch, now = () => new Date().toISOString(), sleep = sleepMs, pollMs = 5000, maxPollMs = 240000, sendPush = sendWebPush } = {}) {
  const origin = (env && env.SENTINEL_ORIGIN) || DEFAULT_ORIGIN;
  const doc = await loadDevices(env);
  const devices = Object.values(doc.devices).filter((d) => d && d.subscription);
  const unique = new Map();
  for (const d of devices) {
    for (const w of d.watches ?? []) {
      if (!unique.has(w.id)) unique.set(w.id, w);
    }
  }
  const scanAt = now();
  const scans = new Map();
  for (const [id, w] of unique) {
    try {
      scans.set(id, { ok: true, trace: await runCheck(origin, w, { fetchFn, sleep, pollMs, maxPollMs }), at: scanAt });
    } catch (err) {
      scans.set(id, { ok: false, error: errMessage(err), at: scanAt });
    }
  }
  const vapid = pushVapid(env);
  const ready = vapidReady(vapid);
  const summary = {
    devices: devices.length,
    subjects: unique.size,
    scansOk: 0,
    scansFailed: 0,
    alerts: 0,
    pushes: { attempted: 0, sent: 0, failed: 0, gone: 0, skipped: !ready },
  };
  const results = [];
  for (const id of scans.keys()) {
    if (scans.get(id).ok) summary.scansOk++;
    else summary.scansFailed++;
  }
  for (const device of devices) {
    const at = now();
    let pushesThisTick = 0;
    for (const watch of device.watches ?? []) {
      watch.alerts = Array.isArray(watch.alerts) ? watch.alerts : [];
      const seen = scans.get(watch.id);
      if (!seen || !seen.ok) {
        watch.lastRunAt = at;
        watch.lastRunStatus = "error";
        watch.lastError = (seen && seen.error) || "no scan result";
        results.push({ device: device.id, watch: watch.id, ok: false, error: watch.lastError });
        continue;
      }
      const applied = applyTraceToWatch(watch, seen.trace, at);
      if (applied.alert) summary.alerts++;
      results.push({
        device: device.id,
        watch: watch.id,
        ok: true,
        first: applied.isFirst,
        changes: applied.changes.length,
        alertId: applied.alert ? applied.alert.id : null,
      });
    }
    // Deliver pending notifications for this device (new alerts + earlier failures).
    if (!device.subscription) continue;
    let subscriptionGone = false;
    for (const watch of device.watches ?? []) {
      for (const alert of watch.alerts ?? []) {
        if (alert.pushed === true || alert.pushGone === true) continue;
        alert.pushed = false;
        if (!ready) {
          alert.pushError = "VAPID keys are not configured";
          continue;
        }
        if (pushesThisTick >= MAX_PUSH_PER_DEVICE_TICK) {
          alert.pushError = "queued for the next tick";
          continue;
        }
        pushesThisTick++;
        summary.pushes.attempted++;
        const res = await sendPush(device.subscription, buildPushPayload(watch, alert), vapid, { fetchFn });
        alert.pushAttempts = (alert.pushAttempts ?? 0) + 1;
        if (res && res.ok) {
          alert.pushed = true;
          alert.pushedAt = now();
          alert.pushError = null;
          summary.pushes.sent++;
        } else {
          alert.pushError = (res && res.error) || "push failed";
          summary.pushes.failed++;
          if (res && res.gone) {
            summary.pushes.gone++;
            subscriptionGone = true;
            device.subscription = null;
            device.subscriptionGoneAt = now();
            alert.pushGone = true;
            break;
          }
        }
      }
      if (subscriptionGone) break;
    }
    if (subscriptionGone) {
      // Do not retry notifications for a dead subscription; the device must re-subscribe.
      for (const watch of device.watches ?? []) {
        for (const alert of watch.alerts ?? []) {
          if (alert.pushed !== true && alert.pushGone !== true) {
            alert.pushGone = true;
            alert.pushError = "push subscription is no longer valid";
          }
        }
      }
    }
  }
  await saveDevices(env, doc);
  return { ok: true, at: doc.updatedAt, summary, results };
}

// ---------- HTTP API for push devices ----------

function jsonRes(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function readJson(request) {
  const text = await request.text();
  if (!text || text.length > 20000) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function authenticate(doc, request) {
  const id = request.headers.get(DEVICE_ID_HEADER);
  const secret = request.headers.get(DEVICE_SECRET_HEADER);
  if (!id || !secret) return { device: null, error: "missing device credentials" };
  const device = doc.devices[id];
  if (!device || typeof device.secret !== "string" || device.secret !== secret) return { device: null, error: "unknown or invalid device credentials" };
  return { device, error: null };
}

async function pushApi(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  if (method === "GET" && path === "/api/push/config") {
    const vapid = pushVapid(env);
    return jsonRes(200, { ok: true, enabled: vapidReady(vapid), publicKey: vapidReady(vapid) ? vapid.publicKey : null });
  }

  let doc;
  try {
    doc = await loadDevices(env);
  } catch (err) {
    return jsonRes(503, { ok: false, error: errMessage(err) });
  }

  if (method === "POST" && path === "/api/push/register") {
    const body = await readJson(request);
    const sub = body && body.subscription;
    if (!validSubscription(sub)) return jsonRes(400, { ok: false, error: "invalid push subscription" });
    const cleanSub = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } };
    // Re-attach a browser subscription to an existing device (re-enabling alerts after a 404/410
    // or a browser subscription rotation): keeps the watches and the device credentials.
    if (body.deviceId && body.deviceSecret) {
      const existing = doc.devices[String(body.deviceId)];
      if (existing && typeof existing.secret === "string" && existing.secret === String(body.deviceSecret)) {
        existing.subscription = cleanSub;
        delete existing.subscriptionGoneAt;
        existing.updatedAt = new Date().toISOString();
        await saveDevices(env, doc);
        return jsonRes(200, {
          ok: true,
          deviceId: existing.id,
          deviceSecret: existing.secret,
          publicKey: env.VAPID_PUBLIC_KEY || null,
          reattached: true,
        });
      }
    }
    if (Object.keys(doc.devices).length >= MAX_DEVICES) {
      return jsonRes(503, { ok: false, error: "device capacity reached. Try again later." });
    }
    const id = `d_${randomHex(8)}`;
    const secret = randomHex(24);
    const at = new Date().toISOString();
    doc.devices[id] = {
      id,
      secret,
      createdAt: at,
      subscription: cleanSub,
      watches: [],
    };
    await saveDevices(env, doc);
    return jsonRes(201, { ok: true, deviceId: id, deviceSecret: secret, publicKey: env.VAPID_PUBLIC_KEY || null });
  }

  const authedPaths = ["/api/push/watches", "/api/push/test", "/api/push/unsubscribe"];
  if (!authedPaths.includes(path)) return jsonRes(404, { ok: false, error: "unknown push endpoint" });
  const auth = authenticate(doc, request);
  if (!auth.device) return jsonRes(401, { ok: false, error: auth.error });
  const device = auth.device;

  if (method === "GET" && path === "/api/push/watches") {
    return jsonRes(200, {
      ok: true,
      deviceId: device.id,
      pushEnabled: !!device.subscription,
      watches: deviceWatchesView(device),
    });
  }

  if (method === "POST" && path === "/api/push/watches") {
    const body = await readJson(request);
    if (!body) return jsonRes(400, { ok: false, error: "invalid JSON body" });
    device.watches = Array.isArray(device.watches) ? device.watches : [];

    if (body.remove === true) {
      device.watches = [];
      await saveDevices(env, doc);
      return jsonRes(200, { ok: true, removed: "all", watches: deviceWatchesView(device) });
    }
    if (typeof body.remove === "string") {
      const before = device.watches.length;
      device.watches = device.watches.filter((w) => w.id !== body.remove);
      await saveDevices(env, doc);
      return jsonRes(200, { ok: true, removed: before - device.watches.length, watches: deviceWatchesView(device) });
    }
    if (body.add !== undefined) {
      const def = normalizeWatch(body.add);
      if (!def) return jsonRes(400, { ok: false, error: "invalid watch: send {kind:\"token\",address} or {kind:\"wallet\",wallet,token}" });
      const existing = device.watches.find((w) => w.id === def.id);
      if (existing) {
        if (def.label) existing.label = def.label;
        await saveDevices(env, doc);
        return jsonRes(200, { ok: true, added: false, watchId: existing.id, watches: deviceWatchesView(device) });
      }
      if (device.watches.length >= MAX_DEVICE_WATCHES) {
        return jsonRes(400, { ok: false, error: `watch limit reached (${MAX_DEVICE_WATCHES} per device)` });
      }
      device.watches.push(freshWatch(def));
      await saveDevices(env, doc);
      return jsonRes(200, { ok: true, added: true, watchId: def.id, watches: deviceWatchesView(device) });
    }
    return jsonRes(400, { ok: false, error: "send {add}, {remove: watchId} or {remove: true}" });
  }

  if (method === "POST" && path === "/api/push/test") {
    const vapid = pushVapid(env);
    if (!vapidReady(vapid)) return jsonRes(503, { ok: false, error: "VAPID keys are not configured on the Worker" });
    if (!device.subscription) return jsonRes(400, { ok: false, error: "this device has no push subscription; enable alerts again" });
    const payload = JSON.stringify({
      title: "Sentinel watch test",
      body: "This device will get a notification when a watched token or wallet changes. Not an audit or safety verdict.",
      test: true,
      url: "/#watch",
    });
    const res = await sendWebPush(device.subscription, payload, vapid, { fetchFn: globalThis.fetch });
    if (res.ok) return jsonRes(200, { ok: true, sent: true });
    if (res.gone) {
      device.subscription = null;
      await saveDevices(env, doc);
    }
    return jsonRes(502, { ok: false, error: res.error || "push failed", gone: !!res.gone });
  }

  if (method === "POST" && path === "/api/push/unsubscribe") {
    const body = await readJson(request);
    if (body && body.delete === true) {
      delete doc.devices[device.id];
      await saveDevices(env, doc);
      return jsonRes(200, { ok: true, deleted: true });
    }
    device.subscription = null;
    await saveDevices(env, doc);
    return jsonRes(200, { ok: true, pushEnabled: false, watches: deviceWatchesView(device) });
  }

  return jsonRes(404, { ok: false, error: "unknown push endpoint" });
}

// ---------- status + front door ----------

async function watchStatusResponse(env) {
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
  try {
    const state = await loadState(env);
    const watches = (state.watches ?? []).map((w) => ({
      id: w.id,
      kind: w.kind,
      label: w.label || null,
      subject: subjectOf(w),
      baselineAt: (w.baseline && (w.baseline.finalizedAt || w.baseline.createdAt)) || null,
      lastRunAt: w.lastRunAt ?? null,
      lastRunStatus: w.lastRunStatus ?? null,
      lastError: w.lastError ?? null,
      alerts: (w.alerts ?? []).map((a) => ({
        id: a.id,
        at: a.at,
        traceId: a.traceId ?? null,
        changes: a.changes,
        text: a.text,
        delivered: a.delivered === true,
        deliveredAt: a.deliveredAt ?? null,
        attempts: a.attempts ?? 0,
      })),
    }));
    return new Response(JSON.stringify({ ok: true, updatedAt: state.updatedAt ?? null, watches }), { status: 200, headers });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: errMessage(err) }), { status: 503, headers });
  }
}

async function proxyToOrigin(request, env) {
  const origin = (env && env.SENTINEL_ORIGIN) || DEFAULT_ORIGIN;
  const incoming = new URL(request.url);
  const target = new URL(incoming.pathname + incoming.search, origin);
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete(VISITOR_HEADER);
  const visitor = request.headers.get("CF-Connecting-IP");
  if (visitor) {
    headers.set(VISITOR_HEADER, visitor);
    headers.set("X-Forwarded-For", visitor);
  }
  const init = { method: request.method, headers, redirect: "manual" };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = await request.arrayBuffer();
  let upstream;
  try {
    upstream = await fetch(target.toString(), init);
  } catch (err) {
    const message = err && err.message ? err.message : "unknown error";
    return new Response(`Andtrinx Sentinel front door could not reach the Vercel origin: ${message}\n`, {
      status: 502,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  const outHeaders = new Headers(upstream.headers);
  outHeaders.set("cache-control", "no-store");
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: outHeaders });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/api/watch") return watchStatusResponse(env);
    if (url.pathname.startsWith("/api/push/")) {
      try {
        return await pushApi(request, env, url);
      } catch (err) {
        return jsonRes(500, { ok: false, error: errMessage(err) });
      }
    }
    return proxyToOrigin(request, env);
  },

  async scheduled(event, env, ctx) {
    try {
      const out = await runTick(env);
      console.log("sentinel-watch tick", JSON.stringify({ at: out.at, results: out.results, delivery: out.delivery }));
    } catch (err) {
      // Missing KV binding or bad SENTINEL_WATCHES: log and let the next tick try again.
      console.error("sentinel-watch tick failed:", errMessage(err));
    }
    try {
      const out = await runPushTick(env);
      console.log("sentinel-push tick", JSON.stringify({ at: out.at, summary: out.summary }));
    } catch (err) {
      console.error("sentinel-push tick failed:", errMessage(err));
    }
  },
};
