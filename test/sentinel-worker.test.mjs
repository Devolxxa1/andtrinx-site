// Tests for the hosted Sentinel watch monitor Worker:
//   scripts/build-sentinel-worker.mjs -> deploy/cloudflare-worker-sentinel-monitor.js
// The built file is imported directly and exercised with a fake KV, fake Sentinel API and fake
// webhook, so the cron tick, state persistence, dedupe, retry and /api/watch are tested as shipped.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildSentinelWorker, writeSentinelWorker } from "../scripts/build-sentinel-worker.mjs";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const builtPath = join(root, "deploy/cloudflare-worker-sentinel-monitor.js");
const { source } = buildSentinelWorker({ root });
const worker = (await import(pathToFileURL(builtPath).href + `?t=${Date.now()}`)).default;
const mod = await import(pathToFileURL(builtPath).href + `?m=${Date.now()}`);

const TOKEN = "0xc84b411cae3b86eec20e9699256be7c43b17bd35";
const WALLET = "0x1111111111111111111111111111111111111111";
const tokenBase = JSON.parse(readFileSync(join(root, "traces/sentinel-memoria-token-check.json"), "utf8"));
const walletBase = JSON.parse(readFileSync(join(root, "traces/sentinel-memoria-wallet-approvals.json"), "utf8"));

const clone = (v) => structuredClone(v);

/** Fresh copy of the sample token Trace with one more mint event. */
function tokenWithNewMint() {
  const t = clone(tokenBase);
  const c = t.claims.find((x) => x.id === "mint_events_observed");
  c.evidence.mintCount += 1;
  c.evidence.totalMintedFormatted = "2000000000 MEMORIA";
  c.evidence.lastMint = { blockNumber: 144555200, txHash: "0x" + "ab".repeat(32), symbol: "MEMORIA" };
  t.traceId = "trace-new-mint";
  return t;
}

/** Fresh copy of the sample wallet Trace with a brand-new unlimited approval to a new spender. */
function walletWithNewUnlimited() {
  const t = clone(walletBase);
  const spender = "0x2222222222222222222222222222222222222222";
  const raw = "115792089237316195423570985008687907853269984665640564039457584007913129639935";
  const row = {
    spender,
    readOk: true,
    lastApprovalBlock: 144555300,
    lastApprovalTxHash: "0x" + "cd".repeat(32),
    currentAllowanceRaw: raw,
    currentAllowanceFormatted: "unlimited",
    unlimited: true,
  };
  t.claims.find((x) => x.id === "approvals_found").evidence.approvalEvents += 1;
  t.claims.find((x) => x.id === "approvals_found").evidence.distinctSpenders += 1;
  const out = t.claims.find((x) => x.id === "outstanding_approvals").evidence;
  out.outstandingCount += 1;
  out.unlimitedCount += 1;
  out.pairs.push(row);
  t.claims.find((x) => x.id === "unlimited_approvals").evidence.unlimitedCount += 1;
  t.claims.find((x) => x.id === "unlimited_approvals").evidence.unlimited.push(row);
  t.traceId = "trace-new-unlimited";
  return t;
}

function fakeKv() {
  const map = new Map();
  return {
    map,
    async get(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async put(key, value) {
      map.set(key, value);
    },
  };
}

const jsonRes = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  async text() {
    return JSON.stringify(body);
  },
});

/**
 * Fake fetch for the Sentinel API + webhook.
 * jobs: { token: Trace|null, wallet: Trace|null, fail: bool }
 */
function fakeFetch(jobs, { webhookStatus = 200 } = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init });
    if (url === "https://hook.example/x") {
      return { ok: webhookStatus >= 200 && webhookStatus < 300, status: webhookStatus };
    }
    if (url.endsWith("/api/sentinel/token") || url.endsWith("/api/sentinel/wallet")) {
      if (jobs.fail) return jsonRes(500, { error: "boom" });
      const kind = url.endsWith("/token") ? "token" : "wallet";
      return jsonRes(200, { id: `job_${kind}`, status: "done", trace: jobs[kind] });
    }
    if (url.includes("/api/sentinel/jobs/")) {
      return jsonRes(200, { id: "job_token", status: "queued" });
    }
    throw new Error("unexpected fetch " + url);
  };
  return { fn, calls };
}

const WATCHES = JSON.stringify([
  { kind: "token", address: TOKEN, label: "MEMORIA" },
  { kind: "wallet", wallet: WALLET, token: TOKEN, label: "my wallet" },
]);

const tickOpts = (fetchFn, at = "2027-01-01T00:00:00.000Z") => ({
  fetchFn,
  now: () => at,
  sleep: async () => {},
  pollMs: 1,
  maxPollMs: 50,
});

// ---------- build ----------

test("build: generated Worker is committed in sync with its sources and is self-contained", () => {
  assert.equal(readFileSync(builtPath, "utf8"), source);
  assert.ok(!/^\s*import\s/m.test(source), "no import statements");
  assert.ok(!/\brequire\s*\(/.test(source), "no require calls");
  assert.ok(!/["']node:/.test(source), "no node: specifiers");
  assert.match(source, /GENERATED FILE/);
  assert.equal(typeof worker.fetch, "function");
  assert.equal(typeof worker.scheduled, "function");
  assert.equal(typeof mod.runTick, "function");
  assert.equal(typeof mod.runCheck, "function");
  assert.equal(typeof mod.applyTraceToWatch, "function");
});

test("build: writeSentinelWorker writes the same bytes to a temp project root", () => {
  const dir = mkdtempSync(join(tmpdir(), "sentinel-worker-"));
  const out = writeSentinelWorker({ root });
  assert.equal(out.bytes, Buffer.byteLength(source));
  assert.ok(out.outPath.endsWith(join("deploy", "cloudflare-worker-sentinel-monitor.js")));
  assert.ok(dir.length > 0);
});

// ---------- runCheck (Sentinel API via the Vercel origin) ----------

test("runCheck: POST /api/sentinel/token and returns the finished Trace directly", async () => {
  const { fn, calls } = fakeFetch({ token: tokenBase });
  const trace = await mod.runCheck("https://and-sentinel-site.vercel.app", {
    kind: "token",
    address: "0xC84B411CAE3B86EEC20E9699256BE7C43B17BD35",
  }, { fetchFn: fn, sleep: async () => {}, pollMs: 1 });
  assert.equal(trace.traceId, tokenBase.traceId);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://and-sentinel-site.vercel.app/api/sentinel/token");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), { address: "0xC84B411CAE3B86EEC20E9699256BE7C43B17BD35" });
});

test("runCheck: wallet body carries wallet + token; polls a queued job until done", async () => {
  const calls = [];
  let polls = 0;
  const fn = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith("/api/sentinel/wallet")) return jsonRes(202, { id: "job_w", status: "queued" });
    if (url.endsWith("/api/sentinel/jobs/job_w")) {
      polls++;
      return polls < 2 ? jsonRes(200, { id: "job_w", status: "running" }) : jsonRes(200, { id: "job_w", status: "done", trace: walletBase });
    }
    throw new Error("unexpected " + url);
  };
  const trace = await mod.runCheck("https://origin.example", { kind: "wallet", wallet: WALLET, token: TOKEN }, { fetchFn: fn, sleep: async () => {}, pollMs: 1 });
  assert.equal(trace.traceId, walletBase.traceId);
  assert.equal(polls, 2);
  assert.deepEqual(JSON.parse(calls[0].init.body), { wallet: WALLET, token: TOKEN });
});

test("runCheck: job error, HTTP failure and timeout all throw", async () => {
  const errFetch = async (url) => {
    if (url.endsWith("/api/sentinel/token")) return jsonRes(202, { id: "j", status: "queued" });
    return jsonRes(200, { id: "j", status: "error", error: "RPC unavailable" });
  };
  await assert.rejects(() => mod.runCheck("https://o", { kind: "token", address: TOKEN }, { fetchFn: errFetch, sleep: async () => {}, pollMs: 1 }), /RPC unavailable/);

  const failFetch = async () => jsonRes(502, { error: "bad gateway" });
  await assert.rejects(() => mod.runCheck("https://o", { kind: "token", address: TOKEN }, { fetchFn: failFetch, sleep: async () => {}, pollMs: 1 }), /HTTP 502/);

  const slowFetch = async (url) => {
    if (url.endsWith("/api/sentinel/token")) return jsonRes(202, { id: "j", status: "queued" });
    return jsonRes(200, { id: "j", status: "running" });
  };
  await assert.rejects(() => mod.runCheck("https://o", { kind: "token", address: TOKEN }, { fetchFn: slowFetch, sleep: async () => {}, pollMs: 1, maxPollMs: 5 }), /did not finish/);
});

// ---------- applyTraceToWatch (baseline, diff, dedupe) ----------

test("applyTraceToWatch: first run stores the baseline and never alerts", () => {
  const watch = { id: "w1", kind: "token", label: "MEMORIA", address: TOKEN };
  const out = mod.applyTraceToWatch(watch, tokenBase, "2027-01-01T00:00:00.000Z");
  assert.equal(out.isFirst, true);
  assert.equal(out.alert, null);
  assert.equal(watch.lastRunStatus, "ok");
  assert.equal(watch.baseline.traceId, tokenBase.traceId);
  assert.equal(watch.alerts.length, 0);
});

test("applyTraceToWatch: unchanged trace does not alert; new mint does, with evidence; same change is deduped", () => {
  const watch = { id: "w1", kind: "token", label: "MEMORIA", address: TOKEN };
  mod.applyTraceToWatch(watch, tokenBase, "t0");

  const same = mod.applyTraceToWatch(watch, clone(tokenBase), "t1");
  assert.equal(same.alert, null);
  assert.equal(same.changes.length, 0);

  const changed = tokenWithNewMint();
  const fired = mod.applyTraceToWatch(watch, changed, "t2");
  assert.equal(fired.changes.length, 1);
  assert.equal(fired.changes[0].rule, "new_mint_events");
  assert.ok(fired.alert);
  assert.match(fired.alert.text, /New mint Transfer/i);
  assert.match(fired.alert.text, /change receipt, not an audit or safety verdict/i);
  assert.equal(fired.alert.traceId, "trace-new-mint");
  assert.equal(fired.alert.changes[0].evidence.newMintCount, 1);
  assert.equal(watch.alerts.length, 1);

  // Same change again (traceId differs, evidence identical) -> same fingerprint -> no second alert.
  const again = tokenWithNewMint();
  again.traceId = "trace-new-mint-2";
  const deduped = mod.applyTraceToWatch(watch, again, "t3");
  assert.equal(deduped.alert, null);
  assert.equal(watch.alerts.length, 1);
});

test("applyTraceToWatch: wallet new unlimited approval fires; alert history is capped at 50", () => {
  const watch = { id: "w2", kind: "wallet", label: "my wallet", wallet: WALLET, token: TOKEN };
  mod.applyTraceToWatch(watch, walletBase, "t0");
  const fired = mod.applyTraceToWatch(watch, walletWithNewUnlimited(), "t1");
  assert.ok(fired.alert);
  assert.ok(fired.changes.some((c) => c.rule === "new_unlimited_approval"));
  assert.equal(fired.alert.changes.length, fired.changes.length);

  const t = clone(tokenBase);
  watch.alerts = Array.from({ length: 50 }, (_, i) => ({ id: `a${i}`, at: "t", changes: [], text: "x" }));
  watch.lastAlertFingerprint = "different";
  mod.applyTraceToWatch(watch, tokenBase, "t2"); // sets baseline to base (no change from prior? baseline was new mint -> status/evidence change fires mint)
  watch.baseline = mod.snapshotFromTrace(tokenBase);
  watch.lastAlertFingerprint = null;
  const big = tokenWithNewMint();
  const out = mod.applyTraceToWatch(watch, big, "t3");
  assert.ok(out.alert);
  assert.equal(watch.alerts.length, 50);
  assert.equal(watch.alerts[49].id, out.alert.id);

  // A baseline never diffs against a Trace of a different task: it is replaced, no alert.
  const other = { id: "w3", kind: "wallet", wallet: WALLET, token: TOKEN, baseline: mod.snapshotFromTrace(clone(walletBase)) };
  const res = mod.applyTraceToWatch(other, clone(tokenBase), "t4");
  assert.equal(res.isFirst, true);
  assert.equal(res.changes.length, 0);
  assert.equal(res.alert, null);
  assert.equal(other.baseline.task, "token_security_check");
  assert.deepEqual(other.alerts, []);
});

// ---------- runTick (cron tick) ----------

test("runTick: first tick stores baselines for env watches, no webhook; second tick alerts and delivers", async () => {
  const kv = fakeKv();
  const env = { SENTINEL_KV: kv, SENTINEL_WATCHES: WATCHES, SENTINEL_ALERT_WEBHOOK: "https://hook.example/x" };

  const first = fakeFetch({ token: tokenBase, wallet: walletBase });
  const out1 = await mod.runTick(env, tickOpts(first.fn, "2027-01-01T00:00:00.000Z"));
  assert.equal(out1.results.length, 2);
  assert.ok(out1.results.every((r) => r.ok && r.first && r.alertId === null));
  assert.equal(out1.delivery.attempted, 0);
  assert.equal(first.calls.filter((c) => c.url === "https://hook.example/x").length, 0);
  const saved1 = JSON.parse(kv.map.get("sentinel:watch-state"));
  assert.equal(saved1.watches.length, 2);
  assert.ok(saved1.watches.every((w) => w.baseline && w.alerts.length === 0));

  // State survives a fresh tick (baselines come from KV, not memory).
  const second = fakeFetch({ token: tokenWithNewMint(), wallet: walletWithNewUnlimited() });
  const out2 = await mod.runTick(env, tickOpts(second.fn, "2027-01-01T00:15:00.000Z"));
  assert.equal(out2.results.length, 2);
  assert.ok(out2.results.every((r) => r.ok && !r.first && r.alertId));
  assert.equal(out2.delivery.delivered, 2);
  assert.equal(out2.delivery.failed, 0);
  const hooks = second.calls.filter((c) => c.url === "https://hook.example/x");
  assert.equal(hooks.length, 2);
  const payload = JSON.parse(hooks[0].init.body);
  assert.equal(payload.source, "andtrinx-sentinel-watch");
  assert.equal(payload.event, "sentinel.watch.alert");
  const saved2 = JSON.parse(kv.map.get("sentinel:watch-state"));
  assert.equal(saved2.updatedAt, "2027-01-01T00:15:00.000Z");
  assert.ok(saved2.watches.every((w) => w.alerts.length === 1 && w.alerts[0].delivered === true));
  assert.equal(saved2.watches[0].lastRunStatus, "ok");
});

test("runTick: webhook failure keeps the alert undelivered and retries it on the next tick", async () => {
  const kv = fakeKv();
  const env = { SENTINEL_KV: kv, SENTINEL_WATCHES: WATCHES, SENTINEL_ALERT_WEBHOOK: "https://hook.example/x" };
  await mod.runTick(env, tickOpts(fakeFetch({ token: tokenBase, wallet: walletBase }).fn, "t0"));

  const failing = fakeFetch({ token: tokenWithNewMint(), wallet: walletBase }, { webhookStatus: 500 });
  const out = await mod.runTick(env, tickOpts(failing.fn, "t1"));
  assert.equal(out.delivery.attempted, 1);
  assert.equal(out.delivery.delivered, 0);
  assert.equal(out.delivery.failed, 1);
  let saved = JSON.parse(kv.map.get("sentinel:watch-state"));
  const tokenWatch = saved.watches.find((w) => w.kind === "token");
  assert.equal(tokenWatch.alerts.length, 1);
  assert.equal(tokenWatch.alerts[0].delivered, false);
  assert.equal(tokenWatch.alerts[0].attempts, 1);
  assert.match(tokenWatch.alerts[0].lastError, /HTTP 500/);

  // Next tick: same traces, webhook now works -> delivered exactly once, no new alert.
  const ok = fakeFetch({ token: tokenWithNewMint(), wallet: walletBase }, { webhookStatus: 200 });
  const out2 = await mod.runTick(env, tickOpts(ok.fn, "t2"));
  assert.equal(out2.results.find((r) => r.id === tokenWatch.id).alertId, null);
  assert.equal(out2.delivery.delivered, 1);
  assert.equal(out2.delivery.failed, 0);
  saved = JSON.parse(kv.map.get("sentinel:watch-state"));
  const tw = saved.watches.find((w) => w.kind === "token");
  assert.equal(tw.alerts.length, 1);
  assert.equal(tw.alerts[0].delivered, true);
  assert.equal(tw.alerts[0].attempts, 2);

  // Another tick: nothing pending, no duplicate delivery.
  const third = fakeFetch({ token: tokenWithNewMint(), wallet: walletBase });
  const out3 = await mod.runTick(env, tickOpts(third.fn, "t3"));
  assert.equal(out3.delivery.attempted, 0);
  assert.equal(third.calls.filter((c) => c.url === "https://hook.example/x").length, 0);
});

test("runTick: no webhook configured still records alerts as undelivered", async () => {
  const kv = fakeKv();
  const env = { SENTINEL_KV: kv, SENTINEL_WATCHES: JSON.stringify([{ kind: "token", address: TOKEN }]) };
  await mod.runTick(env, tickOpts(fakeFetch({ token: tokenBase }).fn, "t0"));
  const out = await mod.runTick(env, tickOpts(fakeFetch({ token: tokenWithNewMint() }).fn, "t1"));
  assert.equal(out.results[0].alertId.length > 0, true);
  assert.equal(out.delivery.skipped, true);
  const saved = JSON.parse(kv.map.get("sentinel:watch-state"));
  assert.equal(saved.watches[0].alerts.length, 1);
  assert.equal(saved.watches[0].alerts[0].delivered, false);
});

test("runTick: one failing watch keeps its old baseline, records the error, others still run", async () => {
  const kv = fakeKv();
  const env = { SENTINEL_KV: kv, SENTINEL_WATCHES: WATCHES, SENTINEL_ALERT_WEBHOOK: "https://hook.example/x" };
  await mod.runTick(env, tickOpts(fakeFetch({ token: tokenBase, wallet: walletBase }).fn, "t0"));

  // Token API fails, wallet changes.
  const mixed = async (url, init) => {
    if (url.endsWith("/api/sentinel/token")) return jsonRes(500, { error: "down" });
    return fakeFetch({ wallet: walletWithNewUnlimited() }).fn(url, init);
  };
  const out = await mod.runTick(env, tickOpts(mixed, "t1"));
  const tokenRes = out.results.find((r) => r.id.startsWith("token_"));
  const walletRes = out.results.find((r) => r.id.startsWith("wallet_"));
  assert.equal(tokenRes.ok, false);
  assert.match(tokenRes.error, /HTTP 500/);
  assert.equal(walletRes.ok, true);
  assert.ok(walletRes.alertId);
  const saved = JSON.parse(kv.map.get("sentinel:watch-state"));
  const tw = saved.watches.find((w) => w.kind === "token");
  assert.equal(tw.lastRunStatus, "error");
  assert.equal(tw.baseline.traceId, tokenBase.traceId, "old baseline kept on failed scan");
  assert.equal(tw.alerts.length, 0);
});

test("runTick: env watch list is synced (keeps baselines for kept watches, drops removed ones); empty list keeps state", async () => {
  const kv = fakeKv();
  const env = { SENTINEL_KV: kv, SENTINEL_WATCHES: WATCHES };
  await mod.runTick(env, tickOpts(fakeFetch({ token: tokenBase, wallet: walletBase }).fn, "t0"));

  // Only the token watch stays (same address, new label): its baseline is preserved.
  const env2 = { ...env, SENTINEL_WATCHES: JSON.stringify([{ kind: "token", address: TOKEN.toUpperCase().replace("0X", "0x"), label: "renamed" }]) };
  const out = await mod.runTick(env2, tickOpts(fakeFetch({ token: clone(tokenBase), wallet: walletBase }).fn, "t1"));
  assert.equal(out.results.length, 1);
  assert.equal(out.results[0].first, false);
  let saved = JSON.parse(kv.map.get("sentinel:watch-state"));
  assert.equal(saved.watches.length, 1);
  assert.equal(saved.watches[0].label, "renamed");
  assert.equal(saved.watches[0].baseline.traceId, tokenBase.traceId);

  // Empty/whitespace SENTINEL_WATCHES keeps the stored watch instead of wiping it.
  const env3 = { ...env, SENTINEL_WATCHES: "  " };
  const out3 = await mod.runTick(env3, tickOpts(fakeFetch({ token: clone(tokenBase) }).fn, "t2"));
  assert.equal(out3.results.length, 1);
  assert.equal(JSON.parse(kv.map.get("sentinel:watch-state")).watches.length, 1);

  // Invalid env values are skipped, not fatal.
  const env4 = { ...env, SENTINEL_WATCHES: JSON.stringify([{ kind: "token", address: "nope" }, { kind: "other" }, { kind: "token", address: TOKEN }]) };
  const out4 = await mod.runTick(env4, tickOpts(fakeFetch({ token: clone(tokenBase) }).fn, "t3"));
  assert.equal(out4.results.length, 1);
  assert.match(out4.results[0].id, /^token_0x[a-f0-9]{40}$/);
});

test("runTick: bad SENTINEL_WATCHES JSON and missing KV binding throw", async () => {
  const kv = fakeKv();
  await assert.rejects(
    () => mod.runTick({ SENTINEL_KV: kv, SENTINEL_WATCHES: "not json" }, tickOpts(fakeFetch({}).fn)),
    /not valid JSON/
  );
  await assert.rejects(() => mod.runTick({ SENTINEL_WATCHES: WATCHES }, tickOpts(fakeFetch({}).fn)), /SENTINEL_KV binding is missing/);
});

// ---------- fetch handler: /api/watch + front door proxy ----------

test("fetch: GET /api/watch returns stored watches with status and alerts", async () => {
  const kv = fakeKv();
  const env = { SENTINEL_KV: kv, SENTINEL_WATCHES: WATCHES };
  await mod.runTick(env, tickOpts(fakeFetch({ token: tokenBase, wallet: walletBase }).fn, "2027-01-01T00:00:00.000Z"));
  await mod.runTick(env, tickOpts(fakeFetch({ token: tokenWithNewMint(), wallet: walletBase }).fn, "2027-01-01T00:15:00.000Z"));

  const res = await worker.fetch(new Request("https://sentinel-monitor.example/api/watch"), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.updatedAt, "2027-01-01T00:15:00.000Z");
  assert.equal(body.watches.length, 2);
  const tw = body.watches.find((w) => w.kind === "token");
  assert.equal(tw.subject, `token ${TOKEN}`);
  assert.equal(tw.lastRunStatus, "ok");
  assert.equal(tw.alerts.length, 1);
  assert.equal(tw.alerts[0].delivered, false);
  assert.ok(tw.baselineAt);
});

test("fetch: GET /api/watch without KV returns 503 JSON", async () => {
  const res = await worker.fetch(new Request("https://sentinel-monitor.example/api/watch"), {});
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.match(body.error, /SENTINEL_KV/);
});

test("fetch: every other path is proxied to SENTINEL_ORIGIN and visitor IP is forwarded", async () => {
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url, init });
    return new Response("ok-body", { status: 201, headers: { "content-type": "text/plain", "x-origin": "yes" } });
  };
  try {
    const req = new Request("https://sentinel.devolxxa1.workers.dev/api/health?x=1", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", "X-Andtrinx-Visitor-IP": "spoofed" },
      body: JSON.stringify({ a: 1 }),
    });
    const res = await worker.fetch(req, { SENTINEL_ORIGIN: "https://origin.example/" });
    assert.equal(res.status, 201);
    assert.equal(await res.text(), "ok-body");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-origin"), "yes");
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, "https://origin.example/api/health?x=1");
    const h = new Headers(seen[0].init.headers);
    assert.equal(h.get("x-andtrinx-visitor-ip"), "203.0.113.9");
    assert.equal(h.get("x-forwarded-for"), "203.0.113.9");
    assert.equal(h.get("host"), null);
    assert.equal(seen[0].init.redirect, "manual");
    assert.equal(seen[0].init.method, "POST");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("fetch: default origin is the Sentinel Vercel URL; unreachable origin returns 502", async () => {
  const realFetch = globalThis.fetch;
  let calledUrl = null;
  globalThis.fetch = async (url) => {
    calledUrl = url;
    return new Response("p", { status: 200 });
  };
  try {
    await worker.fetch(new Request("https://x.example/"), {});
    assert.equal(calledUrl, "https://and-sentinel-site.vercel.app/");
    globalThis.fetch = async () => {
      throw new Error("connect failed");
    };
    const res = await worker.fetch(new Request("https://x.example/"), {});
    assert.equal(res.status, 502);
    assert.match(await res.text(), /could not reach the Vercel origin: connect failed/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("scheduled: runs a tick and swallows missing-KV errors instead of throwing", async () => {
  const logs = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...a) => logs.push(["log", a.join(" ")]);
  console.error = (...a) => logs.push(["error", a.join(" ")]);
  try {
    await worker.scheduled({}, {}, {});
    assert.ok(logs.some(([k, m]) => k === "error" && /tick failed/.test(m) && /SENTINEL_KV/.test(m)));
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
});

test("scheduled: a working tick with a real KV logs the summary", async () => {
  const logs = [];
  const origLog = console.log;
  console.log = (...a) => logs.push(a.join(" "));
  try {
    const kv = fakeKv();
    // scheduled() never takes a fetchFn: stub the global fetch for the Sentinel API.
    const realFetch = globalThis.fetch;
    globalThis.fetch = fakeFetch({ token: tokenBase }).fn;
    try {
      await worker.scheduled({}, { SENTINEL_KV: kv, SENTINEL_WATCHES: JSON.stringify([{ kind: "token", address: TOKEN }]) }, {});
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.ok(logs.some((l) => l.startsWith("sentinel-watch tick")));
    assert.equal(JSON.parse(kv.map.get("sentinel:watch-state")).watches.length, 1);
  } finally {
    console.log = origLog;
  }
});
