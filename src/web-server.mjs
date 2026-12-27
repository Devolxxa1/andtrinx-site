#!/usr/bin/env node
// Andtrinx Tracer web demo server (zero dependencies).
//   npm run web         -> local demo  http://127.0.0.1:8787  (no scan limits)
//   npm run web:public  -> public demo (limited live scans, queue, saved results)
// Serves the static demo page and read-only JSON endpoints:
//   GET  /api/inspect?address=0x...
//   GET  /api/burns?address=0x...&minBurnedPct=...
//   POST /api/verify  { txHash, recipient?, token?, minAmount? }
//   POST /api/sentinel/token   { address }        -> 202 job (Sentinel token check; poll below)
//   POST /api/sentinel/wallet  { wallet, token }  -> 202 job (Sentinel wallet approvals; poll below)
//   GET  /api/sentinel/jobs/:id                   -> 200 job status (+ trace when done)
//   GET  /api/samples             -> list of saved real Traces (traces/*.json)
//   GET  /api/samples/:id         -> one saved Trace, unchanged (still signed)
//   GET  /api/usage               -> demo mode, limits and this visitor's remaining quota
//   GET  /api/health

import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { isAddress, isTxHash } from "./chain.mjs";
import { auditBurns } from "./tracer/burns.mjs";
import { inspectToken } from "./tracer/inspect.mjs";
import { checkTokenSecurity, checkWalletApprovals } from "./tracer/sentinel.mjs";
import { TRACER_VERSION } from "./tracer/trace.mjs";
import { verifyTransfer } from "./tracer/verify.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = join(__dirname, "..");
const INDEX_FILE = join("web", "index.html");
const MAX_BODY_BYTES = 16_384;

/** Limits applied when `DEMO_MODE=public` (or `--public`). A limit of 0 disables that cap. */
export const PUBLIC_LIMIT_DEFAULTS = Object.freeze({
  heavyPerIp: 3, // live inspect / burn scans per visitor per window
  heavyWindowMs: 15 * 60_000,
  verifyPerIp: 20, // payment verifications per visitor per window
  verifyWindowMs: 15 * 60_000,
  dailyScanCap: 200, // live inspect / burn scans across all visitors per UTC day
  maxQueue: 6, // live scans allowed to wait behind the one running scan
  queueWaitMs: 120_000, // give up waiting after this long
  cacheTtlMs: 10 * 60_000, // completed scans are reused for this long (no quota used)
});

const LOCAL_LIMIT_DEFAULTS = Object.freeze({
  heavyPerIp: 0,
  heavyWindowMs: 15 * 60_000,
  verifyPerIp: 0,
  verifyWindowMs: 15 * 60_000,
  dailyScanCap: 0,
  maxQueue: 0,
  queueWaitMs: 0,
  cacheTtlMs: 30_000,
});

/** Real saved Traces shipped in the repo, offered in the UI as instant results. */
export const SAVED_SAMPLES = Object.freeze([
  {
    id: "memoria-inspect",
    file: "memoria-trace.json",
    title: "MEMORIA — token diligence",
    description: "Inspect token: holders, Pons lock, ownership, liquidity",
  },
  {
    id: "memoria-burns",
    file: "memoria-burns-trace.json",
    title: "MEMORIA — burn audit",
    description: "Burn Tracer: full-history burn scan, reconciled with balanceOf()",
  },
  {
    id: "nomad-inspect",
    file: "nomad-trace.json",
    title: "NOMAD — token diligence",
    description: "Inspect token: holders, Pons lock, ownership, liquidity",
  },
  {
    id: "nomad-burns",
    file: "nomad-burns-trace.json",
    title: "NOMAD — burn audit",
    description: "Burn Tracer: full-history burn scan, reconciled with balanceOf()",
  },
  {
    id: "native-verify",
    file: "native-verify-trace.json",
    title: "Native ETH payment",
    description: "Verify transfer: 0.075 ETH sent, 0.05 ETH minimum",
  },
  {
    id: "erc20-verify",
    file: "erc20-verify-trace.json",
    title: "MEMORIA ERC-20 transfer",
    description: "Verify transfer: ERC-20 Transfer logs from the named token",
  },
  {
    id: "memoria-sentinel-token",
    file: "sentinel-memoria-token-check.json",
    title: "MEMORIA — Sentinel token check",
    description: "Sentinel: bytecode, mints from 0x0, owner() status, ownership and pause events. Not an audit",
  },
  {
    id: "memoria-sentinel-approvals",
    file: "sentinel-memoria-wallet-approvals.json",
    title: "MEMORIA — Sentinel wallet approvals",
    description: "Sentinel: one wallet's ERC-20 approvals — outstanding and unlimited allowances",
  },
]);

// ---- configuration ---------------------------------------------------------

function envInt(env, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name];
  if (raw === undefined || String(raw).trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max} (got ${JSON.stringify(raw)})`);
  }
  return value;
}

function parseAllowedTokens(raw) {
  const parts = String(raw ?? "")
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  for (const part of parts) {
    if (!isAddress(part)) throw new Error(`DEMO_ALLOWED_TOKENS contains an invalid address: ${part}`);
  }
  return [...new Set(parts.map((a) => a.toLowerCase()))];
}

/** Reads environment + CLI flags into the options accepted by createDemoServer. */
export function loadConfig(env = process.env, argv = []) {
  const publicMode = argv.includes("--public") || String(env.DEMO_MODE || "").toLowerCase() === "public";
  const host = env.HOST || (publicMode ? "0.0.0.0" : "127.0.0.1");
  const port = envInt(env, "PORT", 8787, { min: 0, max: 65535 });
  const trustProxy = env.TRUST_PROXY === "1" || String(env.TRUST_PROXY || "").toLowerCase() === "true";
  const allowedTokens = parseAllowedTokens(env.DEMO_ALLOWED_TOKENS);

  const limits = publicMode
    ? {
        heavyPerIp: envInt(env, "HEAVY_PER_IP", PUBLIC_LIMIT_DEFAULTS.heavyPerIp),
        heavyWindowMs: envInt(env, "HEAVY_WINDOW_MIN", PUBLIC_LIMIT_DEFAULTS.heavyWindowMs / 60_000, { min: 1 }) * 60_000,
        verifyPerIp: envInt(env, "VERIFY_PER_IP", PUBLIC_LIMIT_DEFAULTS.verifyPerIp),
        verifyWindowMs: envInt(env, "VERIFY_WINDOW_MIN", PUBLIC_LIMIT_DEFAULTS.verifyWindowMs / 60_000, { min: 1 }) * 60_000,
        dailyScanCap: envInt(env, "DAILY_SCAN_CAP", PUBLIC_LIMIT_DEFAULTS.dailyScanCap),
        maxQueue: envInt(env, "MAX_QUEUE", PUBLIC_LIMIT_DEFAULTS.maxQueue),
        queueWaitMs: envInt(env, "QUEUE_WAIT_SEC", PUBLIC_LIMIT_DEFAULTS.queueWaitMs / 1000, { min: 1 }) * 1000,
        cacheTtlMs: envInt(env, "CACHE_TTL_SEC", PUBLIC_LIMIT_DEFAULTS.cacheTtlMs / 1000, { min: 1 }) * 1000,
      }
    : {
        ...LOCAL_LIMIT_DEFAULTS,
        cacheTtlMs: envInt(env, "CACHE_TTL_SEC", LOCAL_LIMIT_DEFAULTS.cacheTtlMs / 1000, { min: 1 }) * 1000,
      };

  return Object.freeze({ publicMode, host, port, trustProxy, allowedTokens, limits });
}

// ---- small building blocks (pure, injectable clock for tests) ---------------

function httpError(status, message, { retryAfterSeconds, notStarted = false } = {}) {
  const err = new Error(message);
  err.status = status;
  if (retryAfterSeconds) err.retryAfterSeconds = retryAfterSeconds;
  if (notStarted) err.notStarted = true;
  return err;
}

/** Fixed-window per-key limiter. limit <= 0 means unlimited. */
function createWindowLimiter({ limit, windowMs, now }) {
  const hits = new Map(); // key -> { start, count }
  function prune(t) {
    if (hits.size <= 5000) return;
    for (const [key, entry] of hits) {
      if (t - entry.start >= windowMs) hits.delete(key);
    }
  }
  return {
    peek(key) {
      const t = now();
      const entry = hits.get(key);
      if (!entry || t - entry.start >= windowMs) return { remaining: limit, resetAt: t, active: false };
      return { remaining: Math.max(0, limit - entry.count), resetAt: entry.start + windowMs, active: true };
    },
    consume(key) {
      const t = now();
      if (limit <= 0) return { allowed: true, remaining: -1, resetAt: null };
      let entry = hits.get(key);
      if (!entry || t - entry.start >= windowMs) {
        entry = { start: t, count: 0 };
        hits.set(key, entry);
        prune(t);
      }
      if (entry.count >= limit) return { allowed: false, remaining: 0, resetAt: entry.start + windowMs };
      entry.count++;
      return { allowed: true, remaining: Math.max(0, limit - entry.count), resetAt: entry.start + windowMs };
    },
    refund(key) {
      if (limit <= 0) return;
      const t = now();
      const entry = hits.get(key);
      if (entry && t - entry.start < windowMs && entry.count > 0) entry.count--;
    },
  };
}

/** Global daily counter that resets at 00:00 UTC. cap <= 0 means unlimited. */
function createDailyCounter({ cap, now }) {
  let day = "";
  let count = 0;
  function sync() {
    const current = new Date(now()).toISOString().slice(0, 10);
    if (current !== day) {
      day = current;
      count = 0;
    }
  }
  function nextResetAt() {
    const d = new Date(now());
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  }
  return {
    peek() {
      sync();
      return { remaining: cap <= 0 ? -1 : Math.max(0, cap - count), resetAt: nextResetAt() };
    },
    consume() {
      sync();
      if (cap <= 0) return { allowed: true, remaining: -1 };
      if (count >= cap) return { allowed: false, remaining: 0, resetAt: nextResetAt() };
      count++;
      return { allowed: true, remaining: Math.max(0, cap - count) };
    },
    refund() {
      sync();
      if (cap > 0 && count > 0) count--;
    },
  };
}

/**
 * Serial queue for live scans. Cached results never enter it; one scan runs at a time
 * so the free public RPC is not hammered. Rejections carry `notStarted: true` when the
 * task never ran (queue full or wait timeout), so the caller can refund the quota.
 */
function createScanQueue({ maxConcurrency, maxQueue }) {
  let active = 0;
  const waiting = []; // job objects: { start, cancel }
  function stats() {
    return { active, waiting: waiting.length, maxQueue };
  }
  function run(task, { waitMs } = {}) {
    return new Promise((resolvePromise, rejectPromise) => {
      let settled = false;
      let started = false;
      let timer = null;
      const queueWasFull =
        "The public demo is busy right now: one scan runs at a time to protect the free RPC, and the queue is full. Try again in a few minutes — saved results are always available.";
      const waitTimedOut =
        "The public demo is busy right now: the queue wait timed out. Try again in a few minutes — saved results are always available.";

      function leaveQueue() {
        const index = waiting.indexOf(job);
        if (index >= 0) waiting.splice(index, 1);
      }
      function failBusy(message, retryAfterSeconds) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        leaveQueue();
        rejectPromise(httpError(503, message, { retryAfterSeconds, notStarted: true }));
      }

      const job = {
        start() {
          if (settled) return;
          started = true;
          clearTimeout(timer);
          active++;
          Promise.resolve()
            .then(task)
            .then(
              (value) => {
                settled = true;
                resolvePromise(value);
              },
              (err) => {
                settled = true;
                rejectPromise(err);
              }
            )
            .finally(() => {
              active--;
              const next = waiting.shift();
              if (next) next.start();
            });
        },
        cancel() {
          if (started || settled) return;
          settled = true;
          clearTimeout(timer);
          leaveQueue();
          rejectPromise(httpError(503, "Request cancelled.", { notStarted: true }));
        },
      };

      if (active < maxConcurrency) {
        job.start();
        return;
      }
      if (waiting.length >= maxQueue) {
        failBusy(queueWasFull, 60);
        return;
      }
      waiting.push(job);
      if (waitMs > 0) {
        timer = setTimeout(() => failBusy(waitTimedOut, 60), waitMs);
        if (typeof timer.unref === "function") timer.unref();
      }
    });
  }
  return { run, stats };
}

/** Trace cache: completed entries live for ttlMs measured from completion; in-flight entries are shared. */
function createTraceCache({ ttlMs, now, maxEntries = 60 }) {
  const map = new Map(); // key -> { at, promise, resolve, reject }
  function evict() {
    if (map.size <= maxEntries) return;
    for (const [key, entry] of map) {
      if (entry.at > 0 && now() - entry.at >= ttlMs) map.delete(key);
    }
    while (map.size > maxEntries) {
      let oldestKey = null;
      let oldestAt = Infinity;
      for (const [key, entry] of map) {
        if (entry.at > 0 && entry.at < oldestAt) {
          oldestAt = entry.at;
          oldestKey = key;
        }
      }
      if (oldestKey === null) break; // everything still in flight
      map.delete(oldestKey);
    }
  }
  return {
    lookup(key) {
      const hit = map.get(key);
      if (!hit) return null;
      if (hit.at === 0) return hit.promise; // scan in flight: join it
      if (now() - hit.at < ttlMs) return hit.promise;
      map.delete(key);
      return null;
    },
    begin(key) {
      let resolvePromise;
      let rejectPromise;
      const promise = new Promise((res, rej) => {
        resolvePromise = res;
        rejectPromise = rej;
      });
      // The owner awaits the job directly; joiners await `promise`. Mark it handled so a
      // failed scan with no joiners never becomes an unhandled rejection.
      promise.catch(() => {});
      const entry = { at: 0, promise };
      entry.resolve = (value) => {
        entry.at = now();
        resolvePromise(value);
      };
      entry.reject = (err) => {
        if (map.get(key) === entry) map.delete(key);
        rejectPromise(err);
      };
      map.set(key, entry);
      evict();
      return entry;
    },
  };
}

// ---- server ----------------------------------------------------------------

/**
 * Build the demo HTTP server. Nothing is started until the caller calls `.listen()`.
 * Options: { rootDir?, publicMode?, trustProxy?, allowedTokens?, limits?, now?,
 *            inspectFn?, burnsFn?, verifyFn?, sentinelTokenFn?, sentinelWalletFn? }.
 */
export function createDemoServer(options = {}) {
  const rootDir = options.rootDir ?? DEFAULT_ROOT;
  const publicMode = Boolean(options.publicMode);
  const trustProxy = Boolean(options.trustProxy);
  const now = options.now ?? (() => Date.now());
  const allowedTokens = options.allowedTokens ? new Set([...options.allowedTokens].map((a) => a.toLowerCase())) : null;
  const limits = { ...(publicMode ? PUBLIC_LIMIT_DEFAULTS : LOCAL_LIMIT_DEFAULTS), ...(options.limits ?? {}) };
  const inspectFn = options.inspectFn ?? inspectToken;
  const burnsFn = options.burnsFn ?? auditBurns;
  const verifyFn = options.verifyFn ?? verifyTransfer;
  const sentinelTokenFn = options.sentinelTokenFn ?? checkTokenSecurity;
  const sentinelWalletFn = options.sentinelWalletFn ?? checkWalletApprovals;

  const caches = {
    inspect: createTraceCache({ ttlMs: limits.cacheTtlMs, now }),
    burns: createTraceCache({ ttlMs: limits.cacheTtlMs, now }),
    verify: createTraceCache({ ttlMs: limits.cacheTtlMs, now }),
  };
  const heavyLimiter = createWindowLimiter({ limit: limits.heavyPerIp, windowMs: limits.heavyWindowMs, now });
  const verifyLimiter = createWindowLimiter({ limit: limits.verifyPerIp, windowMs: limits.verifyWindowMs, now });
  const daily = createDailyCounter({ cap: limits.dailyScanCap, now });
  const queue = createScanQueue({ maxConcurrency: 1, maxQueue: limits.maxQueue });
  const sampleCache = new Map();
  // Sentinel scans can take minutes (token check: four full-history walks), too long for one
  // HTTP request behind free proxies. They run as in-memory jobs the page polls; the scans
  // still go through the shared queue and count against the same heavy-scan quota and daily cap.
  const sentinelJobs = new Map(); // jobId -> job (kept for polling)
  const sentinelJobsByKey = new Map(); // cache key -> queued / running / recently finished job
  const SENTINEL_JOB_KEEP_MS = 15 * 60_000;
  const SENTINEL_JOBS_MAX = 200;

  function clientIp(req) {
    if (trustProxy) {
      // A fronting proxy we control (see deploy/cloudflare-worker.js) forwards the real visitor
      // IP in this header, because the host's own X-Forwarded-For then only sees the proxy's IP.
      // Only trusted in TRUST_PROXY mode. A direct visitor to the origin can send this header
      // too, so the per-visitor cap stays best-effort; the daily cap is still enforced globally.
      const visitor = req.headers["x-andtrinx-visitor-ip"];
      if (typeof visitor === "string" && isIP(visitor.trim())) return visitor.trim();
      const forwarded = req.headers["x-forwarded-for"];
      if (typeof forwarded === "string" && forwarded.trim()) return forwarded.split(",")[0].trim();
    }
    return req.socket.remoteAddress || "unknown";
  }

  function tokenAllowed(token) {
    return !allowedTokens || allowedTokens.has(token);
  }

  function allowlistMessage() {
    return "This token is not enabled for the public demo's live scans. Saved results are available.";
  }

  async function readSample(sample) {
    if (!sampleCache.has(sample.id)) {
      const pending = readFile(join(rootDir, "traces", sample.file), "utf8").then((text) => JSON.parse(text));
      pending.catch(() => sampleCache.delete(sample.id));
      sampleCache.set(sample.id, pending);
    }
    try {
      return await sampleCache.get(sample.id);
    } catch {
      throw httpError(500, "saved Trace is unavailable right now");
    }
  }

  function buildUsage(req) {
    const queueStats = queue.stats();
    const cacheTtlSeconds = Math.round(limits.cacheTtlMs / 1000);
    if (!publicMode) {
      return { mode: "local", limits: null, queue: queueStats, cacheTtlSeconds };
    }
    const ip = clientIp(req);
    const heavy = heavyLimiter.peek(ip);
    const verify = verifyLimiter.peek(ip);
    const dailyState = daily.peek();
    return {
      mode: "public",
      limits: {
        liveScansPerVisitor: limits.heavyPerIp,
        liveScanWindowMinutes: limits.heavyWindowMs / 60_000,
        verificationsPerVisitor: limits.verifyPerIp,
        verificationWindowMinutes: limits.verifyWindowMs / 60_000,
        dailyScanCap: limits.dailyScanCap,
        dailyScansRemaining: dailyState.remaining,
        dailyResetsAt: dailyState.remaining >= 0 ? new Date(dailyState.resetAt).toISOString() : null,
        oneScanAtATime: true,
        queueLength: limits.maxQueue,
        cacheTtlSeconds,
        allowedTokens: allowedTokens ? [...allowedTokens] : null,
      },
      you: {
        liveScansRemaining: heavy.remaining,
        liveScansResetAt: heavy.active && heavy.remaining < limits.heavyPerIp ? new Date(heavy.resetAt).toISOString() : null,
        verificationsRemaining: verify.remaining,
        verificationsResetAt:
          verify.active && verify.remaining < limits.verifyPerIp ? new Date(verify.resetAt).toISOString() : null,
      },
      queue: queueStats,
    };
  }

  /**
   * Quota + queue + cache for one live inspect/burn scan. Throws httpError with a status
   * the outer handler turns into JSON. Cache hits and joined in-flight scans use no quota.
   */
  async function serveHeavy(req, res, { cache, key, run }) {
    const cached = cache.lookup(key);
    if (cached) {
      sendJson(res, 200, await cached);
      return;
    }
    const ip = clientIp(req);
    if (publicMode) {
      const ticket = heavyLimiter.consume(ip);
      if (!ticket.allowed) {
        const retryAfterSeconds = Math.max(1, Math.ceil((ticket.resetAt - now()) / 1000));
        const minutes = Math.ceil(retryAfterSeconds / 60);
        throw httpError(
          429,
          `Public demo limit: ${limits.heavyPerIp} live scans per visitor every ${Math.round(
            limits.heavyWindowMs / 60_000
          )} minutes. Try again in about ${minutes} min — saved results are free and unlimited.`,
          { retryAfterSeconds }
        );
      }
      const dayTicket = daily.consume();
      if (!dayTicket.allowed) {
        heavyLimiter.refund(ip);
        const retryAfterSeconds = Math.max(1, Math.ceil((dayTicket.resetAt - now()) / 1000));
        throw httpError(
          429,
          `The public demo's daily live-scan budget is used up (${limits.dailyScanCap} scans per UTC day to protect the free RPC). It resets at 00:00 UTC — saved results are still available.`,
          { retryAfterSeconds }
        );
      }
    }

    const entry = cache.begin(key);
    try {
      const trace = publicMode ? await queue.run(run, { waitMs: limits.queueWaitMs }) : await run();
      entry.resolve(trace);
      sendJson(res, 200, trace);
    } catch (err) {
      entry.reject(err);
      if (publicMode && err?.notStarted) {
        // The scan never ran (queue full or wait timeout): give the quota back.
        heavyLimiter.refund(ip);
        daily.refund();
      }
      throw err;
    }
  }

  function publicSentinelJob(job) {
    const out = {
      id: job.id,
      task: job.task,
      status: job.status, // queued | running | done | error
      createdAt: new Date(job.createdAt).toISOString(),
    };
    if (job.startedAt) out.startedAt = new Date(job.startedAt).toISOString();
    if (job.finishedAt) out.finishedAt = new Date(job.finishedAt).toISOString();
    if (job.status === "done") out.trace = job.trace;
    if (job.status === "error") {
      out.error = job.error;
      if (job.retryAfterSeconds) out.retryAfterSeconds = job.retryAfterSeconds;
    }
    return out;
  }

  function pruneSentinelJobs() {
    const t = now();
    for (const [id, job] of sentinelJobs) {
      if (job.finishedAt > 0 && t - job.finishedAt >= SENTINEL_JOB_KEEP_MS) {
        sentinelJobs.delete(id);
        if (sentinelJobsByKey.get(job.key) === job) sentinelJobsByKey.delete(job.key);
      }
    }
    while (sentinelJobs.size >= SENTINEL_JOBS_MAX) {
      let oldestId = null;
      let oldestAt = Infinity;
      for (const [id, job] of sentinelJobs) {
        if (job.finishedAt > 0 && job.finishedAt < oldestAt) {
          oldestAt = job.finishedAt;
          oldestId = id;
        }
      }
      if (oldestId === null) break;
      const oldest = sentinelJobs.get(oldestId);
      sentinelJobs.delete(oldestId);
      if (sentinelJobsByKey.get(oldest.key) === oldest) sentinelJobsByKey.delete(oldest.key);
    }
  }

  /**
   * Start or join a Sentinel scan job. Same heavy-scan quota, daily cap, serial queue and
   * cache rules as the Tracer scans; the request returns immediately (202) and the caller
   * polls GET /api/sentinel/jobs/:id, so a multi-minute scan never holds one HTTP request
   * open through free proxies. Completed jobs are reused (no quota) for the cache TTL.
   */
  function startSentinelJob(req, res, { task, key, run }) {
    const t = now();
    const existing = sentinelJobsByKey.get(key);
    if (existing) {
      const joinable =
        existing.status === "queued" ||
        existing.status === "running" ||
        (existing.status === "done" && t - existing.finishedAt < limits.cacheTtlMs);
      if (joinable && sentinelJobs.get(existing.id) === existing) {
        sendJson(res, existing.status === "done" ? 200 : 202, publicSentinelJob(existing));
        return;
      }
      sentinelJobsByKey.delete(key);
    }

    const ip = clientIp(req);
    if (publicMode) {
      const ticket = heavyLimiter.consume(ip);
      if (!ticket.allowed) {
        const retryAfterSeconds = Math.max(1, Math.ceil((ticket.resetAt - t) / 1000));
        const minutes = Math.ceil(retryAfterSeconds / 60);
        throw httpError(
          429,
          `Public demo limit: ${limits.heavyPerIp} live scans per visitor every ${Math.round(
            limits.heavyWindowMs / 60_000
          )} minutes. Try again in about ${minutes} min — saved results are free and unlimited.`,
          { retryAfterSeconds }
        );
      }
      const dayTicket = daily.consume();
      if (!dayTicket.allowed) {
        heavyLimiter.refund(ip);
        const retryAfterSeconds = Math.max(1, Math.ceil((dayTicket.resetAt - t) / 1000));
        throw httpError(
          429,
          `The public demo's daily live-scan budget is used up (${limits.dailyScanCap} scans per UTC day to protect the free RPC). It resets at 00:00 UTC — saved results are still available.`,
          { retryAfterSeconds }
        );
      }
    }

    const job = {
      id: randomBytes(12).toString("hex"),
      task,
      key,
      status: "queued",
      createdAt: t,
      startedAt: 0,
      finishedAt: 0,
      trace: null,
      error: null,
      retryAfterSeconds: 0,
    };
    sentinelJobs.set(job.id, job);
    sentinelJobsByKey.set(key, job);
    pruneSentinelJobs();

    const execute = async () => {
      job.status = "running";
      job.startedAt = now();
      return run();
    };
    const work = publicMode ? queue.run(execute, { waitMs: limits.queueWaitMs }) : execute();
    Promise.resolve(work).then(
      (trace) => {
        job.status = "done";
        job.trace = trace;
        job.finishedAt = now();
      },
      (err) => {
        job.status = "error";
        job.error = err?.message ?? "scan failed";
        job.retryAfterSeconds = err?.retryAfterSeconds ?? 0;
        job.finishedAt = now();
        if (sentinelJobsByKey.get(key) === job) sentinelJobsByKey.delete(key);
        if (publicMode && err?.notStarted) {
          // The scan never ran (queue full or wait timeout): give the quota back.
          heavyLimiter.refund(ip);
          daily.refund();
        }
      }
    );
    sendJson(res, 202, publicSentinelJob(job), { location: `/api/sentinel/jobs/${job.id}` });
  }

  /** Per-visitor limit for one verification; cached verifications use no quota. */
  function takeVerifyTicket(req) {
    if (!publicMode) return;
    const ticket = verifyLimiter.consume(clientIp(req));
    if (!ticket.allowed) {
      const retryAfterSeconds = Math.max(1, Math.ceil((ticket.resetAt - now()) / 1000));
      const minutes = Math.ceil(retryAfterSeconds / 60);
      throw httpError(
        429,
        `Public demo limit: ${limits.verifyPerIp} payment verifications per visitor every ${Math.round(
          limits.verifyWindowMs / 60_000
        )} minutes. Try again in about ${minutes} min — saved results are free and unlimited.`,
        { retryAfterSeconds }
      );
    }
  }

  /** Returns "" when the percentage is absent; throws an error with status 400 when it is invalid. */
  function parseBurnThreshold(raw) {
    const value = (raw ?? "").trim();
    if (!value) return "";
    if (!/^\d+(\.\d{1,4})?$/.test(value) || Number(value) > 100 || Number(value) < 0) {
      throw httpError(400, "minBurnedPct must be a percentage between 0 and 100 with at most 4 decimal places");
    }
    return value;
  }

  async function readBody(req) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) throw httpError(413, "request body too large");
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    if (!text.trim()) return {};
    try {
      return JSON.parse(text);
    } catch {
      throw httpError(400, "request body is not valid JSON");
    }
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");

      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        const html = await readFile(join(rootDir, INDEX_FILE), "utf8");
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
          "x-frame-options": "DENY",
        });
        res.end(html);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          service: "andtrinx-tracer",
          version: TRACER_VERSION,
          mode: publicMode ? "public" : "local",
          time: new Date(now()).toISOString(),
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/usage") {
        sendJson(res, 200, buildUsage(req));
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/samples") {
        const samples = await Promise.all(
          SAVED_SAMPLES.map(async (sample) => {
            const trace = await readSample(sample);
            return {
              id: sample.id,
              title: sample.title,
              description: sample.description,
              task: trace.task,
              subject: trace.subject,
              subjectType: trace.subjectType,
              agent: trace.agent?.name ?? null,
              createdAt: trace.createdAt,
              summary: trace.summary ?? null,
            };
          })
        );
        sendJson(res, 200, { samples });
        return;
      }

      if (req.method === "GET" && url.pathname.startsWith("/api/samples/")) {
        const id = decodeURIComponent(url.pathname.slice("/api/samples/".length));
        const sample = SAVED_SAMPLES.find((s) => s.id === id);
        if (!sample) {
          sendJson(res, 404, { error: "unknown sample" });
          return;
        }
        sendJson(res, 200, await readSample(sample));
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/inspect") {
        const address = url.searchParams.get("address") || "";
        if (!isAddress(address)) {
          sendJson(res, 400, { error: "address must be a 0x-prefixed 40-hex-character EVM address" });
          return;
        }
        const token = address.toLowerCase();
        if (!tokenAllowed(token)) {
          sendJson(res, 403, { error: allowlistMessage() });
          return;
        }
        await serveHeavy(req, res, {
          cache: caches.inspect,
          key: token,
          run: () => inspectFn(token, { sign: true }),
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/burns") {
        const address = url.searchParams.get("address") || "";
        if (!isAddress(address)) {
          sendJson(res, 400, { error: "address must be a 0x-prefixed 40-hex-character EVM address" });
          return;
        }
        const token = address.toLowerCase();
        if (!tokenAllowed(token)) {
          sendJson(res, 403, { error: allowlistMessage() });
          return;
        }
        const minBurnedPct = parseBurnThreshold(url.searchParams.get("minBurnedPct"));
        await serveHeavy(req, res, {
          cache: caches.burns,
          key: `${token}|${minBurnedPct}`,
          run: () => burnsFn(token, { sign: true, minBurnedPct: minBurnedPct || null }),
        });
        return;
      }

      if (
        req.method === "POST" &&
        (url.pathname === "/api/sentinel/token" || url.pathname === "/api/sentinel/wallet")
      ) {
        const body = await readBody(req);
        if (url.pathname === "/api/sentinel/token") {
          const address = typeof body?.address === "string" ? body.address.trim() : "";
          if (!isAddress(address)) {
            sendJson(res, 400, { error: "address must be a 0x-prefixed 40-hex-character EVM address" });
            return;
          }
          const token = address.toLowerCase();
          if (!tokenAllowed(token)) {
            sendJson(res, 403, { error: allowlistMessage() });
            return;
          }
          startSentinelJob(req, res, {
            task: "token_security_check",
            key: `token|${token}`,
            run: () => sentinelTokenFn(token, { sign: true }),
          });
          return;
        }
        const wallet = typeof body?.wallet === "string" ? body.wallet.trim() : "";
        const tokenRaw = typeof body?.token === "string" ? body.token.trim() : "";
        if (!isAddress(wallet)) {
          sendJson(res, 400, { error: "wallet must be a 0x-prefixed 40-hex-character EVM address" });
          return;
        }
        if (!isAddress(tokenRaw)) {
          sendJson(res, 400, { error: "token must be a 0x-prefixed 40-hex-character EVM address" });
          return;
        }
        const walletL = wallet.toLowerCase();
        const tokenL = tokenRaw.toLowerCase();
        if (!tokenAllowed(tokenL)) {
          sendJson(res, 403, { error: allowlistMessage() });
          return;
        }
        startSentinelJob(req, res, {
          task: "wallet_approvals",
          key: `wallet|${walletL}|${tokenL}`,
          run: () => sentinelWalletFn({ wallet: walletL, token: tokenL }, { sign: true }),
        });
        return;
      }

      if (req.method === "GET" && url.pathname.startsWith("/api/sentinel/jobs/")) {
        const id = decodeURIComponent(url.pathname.slice("/api/sentinel/jobs/".length));
        const job = id ? sentinelJobs.get(id) : null;
        if (!job) {
          sendJson(res, 404, { error: "unknown or expired job" });
          return;
        }
        sendJson(res, 200, publicSentinelJob(job));
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/verify") {
        const body = await readBody(req);
        const { txHash, recipient, token, minAmount } = body ?? {};
        if (!isTxHash(txHash)) {
          sendJson(res, 400, { error: "txHash must be a 0x-prefixed 64-hex-character transaction hash" });
          return;
        }
        if (recipient !== undefined && recipient !== "" && !isAddress(recipient)) {
          sendJson(res, 400, { error: "recipient must be a 0x-prefixed 40-hex-character EVM address" });
          return;
        }
        if (token !== undefined && token !== "" && !isAddress(token)) {
          sendJson(res, 400, { error: "token must be a 0x-prefixed 40-hex-character EVM address" });
          return;
        }
        const minAmountText = minAmount === undefined || minAmount === null ? "" : String(minAmount).trim();
        if (minAmountText !== "" && !/^\d+(\.\d+)?$/.test(minAmountText)) {
          sendJson(res, 400, { error: "minAmount must be a positive decimal string" });
          return;
        }
        const input = {
          txHash: txHash.toLowerCase(),
          recipient: recipient ? recipient.toLowerCase() : undefined,
          token: token ? token.toLowerCase() : undefined,
          minAmount: minAmountText || undefined,
        };
        const key = [input.txHash, input.recipient ?? "", input.token ?? "", input.minAmount ?? ""].join("|");
        const cached = caches.verify.lookup(key);
        if (cached) {
          sendJson(res, 200, await cached);
          return;
        }
        takeVerifyTicket(req);
        const entry = caches.verify.begin(key);
        try {
          const trace = await verifyFn(input);
          entry.resolve(trace);
          sendJson(res, 200, trace);
        } catch (err) {
          entry.reject(err);
          throw err;
        }
        return;
      }

      sendJson(res, 404, { error: "not found" });
    } catch (err) {
      if (res.headersSent) {
        try {
          res.end();
        } catch {
          // socket already gone
        }
        return;
      }
      const status = Number.isInteger(err?.status) ? err.status : 502;
      if (!err?.status) console.error("[web]", err?.message || err);
      const extraHeaders = {};
      const body = { error: err?.message ?? "internal error" };
      if (err?.retryAfterSeconds) {
        extraHeaders["retry-after"] = String(err.retryAfterSeconds);
        body.retryAfterSeconds = err.retryAfterSeconds;
      }
      sendJson(res, status, body, extraHeaders);
    }
  });

  return server;
}

function sendJson(res, status, body, extraHeaders = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    ...extraHeaders,
  });
  res.end(text);
}

// ---- entry point (only when executed directly) -----------------------------

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const config = loadConfig(process.env, process.argv.slice(2));
    const server = createDemoServer(config);
    server.listen(config.port, config.host, () => {
      const mode = config.publicMode ? "public (limited live scans)" : "local (no scan limits)";
      console.log(`Andtrinx Tracer web demo [${mode}]: http://${config.host}:${config.port}`);
      console.log(
        config.publicMode
          ? `Limits: ${config.limits.heavyPerIp} live scans/visitor per ${config.limits.heavyWindowMs / 60_000} min | ` +
              `${config.limits.verifyPerIp} payment checks/visitor | ${config.limits.dailyScanCap} live scans/day | ` +
              `queue ${config.limits.maxQueue} | cache ${config.limits.cacheTtlMs / 60_000} min. Read-only, no wallet.`
          : "Read-only. No wallet. Press Ctrl+C to stop."
      );
    });
  } catch (err) {
    console.error(`Configuration error: ${err.message}`);
    process.exit(1);
  }
}
