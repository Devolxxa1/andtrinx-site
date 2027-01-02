// =====================================================================================
// Worker glue — sentinel front door + hosted watch monitor (cron).
// This file is inlined after src/tracer/watch-rules.mjs by scripts/build-sentinel-worker.mjs.
// =====================================================================================

const DEFAULT_ORIGIN = "https://and-sentinel-site.vercel.app";
const STATE_KEY = "sentinel:watch-state";
const STATE_VERSION = 1;
const VISITOR_HEADER = "X-Andtrinx-Visitor-IP";
const WORKER_ALERT_LIMIT = 50;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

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
    const kind = item && item.kind === "wallet" ? "wallet" : item && item.kind === "token" ? "token" : null;
    if (!kind) continue;
    let watch;
    if (kind === "token") {
      if (typeof item.address !== "string" || !ADDRESS_RE.test(item.address)) continue;
      const address = item.address.toLowerCase();
      watch = { id: `token_${address}`, kind: "token", label: typeof item.label === "string" ? item.label : "", address };
    } else {
      if (typeof item.wallet !== "string" || !ADDRESS_RE.test(item.wallet)) continue;
      if (typeof item.token !== "string" || !ADDRESS_RE.test(item.token)) continue;
      const wallet = item.wallet.toLowerCase();
      const token = item.token.toLowerCase();
      watch = { id: `wallet_${wallet}_${token}`, kind: "wallet", label: typeof item.label === "string" ? item.label : "", wallet, token };
    }
    if (seen.has(watch.id)) continue;
    seen.add(watch.id);
    out.push(watch);
  }
  return out;
}

function freshWatch(w) {
  return { ...w, baseline: null, lastRunAt: null, lastRunStatus: null, lastError: null, lastAlertFingerprint: null, alerts: [] };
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
      kind: def.kind,
      label: def.label,
      address: def.address,
      wallet: def.wallet,
      token: def.token,
      alerts: Array.isArray(old.alerts) ? old.alerts : [],
    };
  });
}

async function loadState(env) {
  const kv = env && env.SENTINEL_KV;
  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") {
    throw new Error("SENTINEL_KV binding is missing (create a KV namespace and bind it as SENTINEL_KV)");
  }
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
  await env.SENTINEL_KV.put(STATE_KEY, JSON.stringify(state));
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
 * One cron tick: re-run every watch, diff against the stored baseline, save state, deliver
 * pending alerts to SENTINEL_ALERT_WEBHOOK (retried next tick on failure).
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
      watch.lastError = err && err.message ? String(err.message) : String(err);
      results.push({ id: watch.id, ok: false, error: watch.lastError, changes: [], alertId: null });
    }
  }
  const delivery = await deliverPendingAlerts({ watches }, { webhookUrl, fetchFn, now });
  const next = { version: STATE_VERSION, updatedAt: now(), watches };
  await saveState(env, next);
  return { ok: true, at: next.updatedAt, results, delivery };
}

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
    return new Response(JSON.stringify({ ok: false, error: err && err.message ? String(err.message) : String(err) }), { status: 503, headers });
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
    return proxyToOrigin(request, env);
  },

  async scheduled(event, env, ctx) {
    try {
      const out = await runTick(env);
      console.log(
        "sentinel-watch tick",
        JSON.stringify({ at: out.at, results: out.results, delivery: out.delivery })
      );
    } catch (err) {
      // Missing KV binding or bad SENTINEL_WATCHES: log and let the next tick try again.
      console.error("sentinel-watch tick failed:", err && err.message ? String(err.message) : String(err));
    }
  },
};
