#!/usr/bin/env node
// Andtrinx Sentinel standalone web demo server (zero dependencies).
// A separate app from the Tracer demo: its own file, its own page (web/sentinel/index.html),
// its own limits and its own hosting. It never serves Tracer tools and Tracer never serves it.
//
//   npm run web:sentinel         -> local demo  http://127.0.0.1:8791  (no scan limits)
//   npm run web:sentinel:public  -> limited public demo (queue, quotas, daily cap, cache)
//
// Read-only JSON endpoints:
//   POST /api/sentinel/token       { address }        -> job (202, or 200 if a finished cached job exists)
//   POST /api/sentinel/wallet      { wallet, token }  -> job (202, or 200 if a finished cached job exists)
//   GET  /api/sentinel/jobs/:id                       -> job status, + trace when done
//   GET  /api/samples                                 -> list of saved signed Sentinel Traces
//   GET  /api/samples/:id                             -> one saved Trace, unchanged (still signed)
//   GET  /api/usage                                   -> demo mode, limits and this visitor's remaining quota
//   GET  /api/health
//
// Sentinel checks can take minutes (a token check walks four full event histories), too long for
// one HTTP request behind free proxies. Each check therefore runs as an in-memory server job with
// an id the page polls; one check runs at a time so the free public RPC is not hammered.

import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { isAddress } from "./chain.mjs";
import { checkTokenSecurity, checkWalletApprovals, SENTINEL } from "./tracer/sentinel.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = join(__dirname, "..");
const INDEX_FILE = join("web", "sentinel", "index.html");
const MAX_BODY_BYTES = 16_384;
const DEFAULT_PORT = 8791;

/** Limits applied when `SENTINEL_DEMO_MODE=public` (or `--public`). A limit of 0 disables that cap. */
export const SENTINEL_PUBLIC_LIMIT_DEFAULTS = Object.freeze({
  heavyPerIp: 3, // live checks per visitor per window
  heavyWindowMs: 15 * 60_000,
  dailyScanCap: 60, // live checks across all visitors per UTC day (a token check is 4 full-history scans)
  maxQueue: 4, // live checks allowed to wait behind the one running check
  queueWaitMs: 120_000, // give up waiting after this long
  cacheTtlMs: 10 * 60_000, // completed checks are reused for this long (no quota used)
});

const LOCAL_LIMIT_DEFAULTS = Object.freeze({
  heavyPerIp: 0,
  heavyWindowMs: 15 * 60_000,
  dailyScanCap: 0,
  maxQueue: 0,
  queueWaitMs: 0,
  cacheTtlMs: 30_000,
});

/** Real signed Sentinel Traces shipped in the repo, offered in the UI as instant results. */
export const SENTINEL_SAVED_SAMPLES = Object.freeze([
  {
    id: "memoria-sentinel-token",
    file: "sentinel-memoria-token-check.json",
    title: "MEMORIA — Sentinel token check",
    description: "Token check: bytecode, mints from 0x0, owner() status, ownership and pause events, plus verified-source checks. Not an audit",
  },
  {
    id: "memoria-sentinel-approvals",
    file: "sentinel-memoria-wallet-approvals.json",
    title: "MEMORIA — Sentinel wallet approvals",
    description: "Wallet approvals: one wallet's ERC-20 approvals — outstanding and unlimited allowances",
  },
]);

/** Response headers for the self-contained demo page. No external scripts, styles, fonts or trackers. */
export const PAGE_SECURITY_HEADERS = Object.freeze({
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy":
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
});

/** Service-worker / PWA files served at the site root (same origin), next to the page. */
export const SENTINEL_PWA_FILES = Object.freeze({
  "/sw.js": { file: "sw.js", type: "application/javascript; charset=utf-8", cache: "no-cache", serviceWorker: true },
  "/manifest.webmanifest": { file: "manifest.webmanifest", type: "application/manifest+json; charset=utf-8", cache: "no-cache" },
  "/icon-192.png": { file: "icon-192.png", type: "image/png", cache: "public, max-age=86400" },
  "/icon-512.png": { file: "icon-512.png", type: "image/png", cache: "public, max-age=86400" },
  "/apple-touch-icon.png": { file: "apple-touch-icon.png", type: "image/png", cache: "public, max-age=86400" },
});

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
    if (!isAddress(part)) throw new Error(`SENTINEL_ALLOWED_TOKENS contains an invalid address: ${part}`);
  }
  return [...new Set(parts.map((a) => a.toLowerCase()))];
}

/** Reads environment + CLI flags into the options accepted by createSentinelDemoServer. */
export function loadSentinelConfig(env = process.env, argv = []) {
  const publicMode =
    argv.includes("--public") || String(env.SENTINEL_DEMO_MODE || "").toLowerCase() === "public";
  const host = env.HOST || (publicMode ? "0.0.0.0" : "127.0.0.1");
  const port = envInt(env, "PORT", DEFAULT_PORT, { min: 0, max: 65535 });
  const trustProxy = env.TRUST_PROXY === "1" || String(env.TRUST_PROXY || "").toLowerCase() === "true";
  const allowedTokens = parseAllowedTokens(env.SENTINEL_ALLOWED_TOKENS);

  const limits = publicMode
    ? {
        heavyPerIp: envInt(env, "SENTINEL_SCANS_PER_IP", SENTINEL_PUBLIC_LIMIT_DEFAULTS.heavyPerIp),
        heavyWindowMs:
          envInt(env, "SENTINEL_SCAN_WINDOW_MIN", SENTINEL_PUBLIC_LIMIT_DEFAULTS.heavyWindowMs / 60_000, { min: 1 }) *
          60_000,
        dailyScanCap: envInt(env, "SENTINEL_DAILY_SCAN_CAP", SENTINEL_PUBLIC_LIMIT_DEFAULTS.dailyScanCap),
        maxQueue: envInt(env, "SENTINEL_MAX_QUEUE", SENTINEL_PUBLIC_LIMIT_DEFAULTS.maxQueue),
        queueWaitMs:
          envInt(env, "SENTINEL_QUEUE_WAIT_SEC", SENTINEL_PUBLIC_LIMIT_DEFAULTS.queueWaitMs / 1000, { min: 1 }) * 1000,
        cacheTtlMs:
          envInt(env, "SENTINEL_CACHE_TTL_SEC", SENTINEL_PUBLIC_LIMIT_DEFAULTS.cacheTtlMs / 1000, { min: 1 }) * 1000,
      }
    : {
        ...LOCAL_LIMIT_DEFAULTS,
        cacheTtlMs: envInt(env, "SENTINEL_CACHE_TTL_SEC", LOCAL_LIMIT_DEFAULTS.cacheTtlMs / 1000, { min: 1 }) * 1000,
      };

  return Object.freeze({ publicMode, host, port, trustProxy, allowedTokens, limits });
}

// ---- small building blocks (pure, injectable clock) -------------------------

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
 * Serial queue for live checks. Cached and in-flight jobs never enter it; one check runs at a
 * time so the free public RPC is not hammered. Rejections carry `notStarted: true` when the
 * task never ran (queue full or wait timeout), so the caller can refund the quota.
 */
const QUEUE_FULL_MESSAGE =
  "The public Sentinel demo is busy right now: one check runs at a time to protect the free RPC, and the queue is full. Try again in a few minutes — saved results are always available.";

function createScanQueue({ maxConcurrency, maxQueue }) {
  let active = 0;
  const waiting = []; // job objects: { start, cancel }
  function stats() {
    return { active, waiting: waiting.length, maxQueue };
  }
  /** False when a new task would be refused outright (one running, queue already full). */
  function canAccept() {
    return active < maxConcurrency || waiting.length < maxQueue;
  }
  function run(task, { waitMs } = {}) {
    return new Promise((resolvePromise, rejectPromise) => {
      let settled = false;
      let started = false;
      let timer = null;
      const queueWasFull = QUEUE_FULL_MESSAGE;
      const waitTimedOut =
        "The public Sentinel demo is busy right now: the queue wait timed out. Try again in a few minutes — saved results are always available.";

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
  return { run, stats, canAccept };
}

// ---- server ----------------------------------------------------------------

/**
 * Build the standalone Sentinel demo HTTP server. Nothing is started until the caller calls `.listen()`.
 * Options: { rootDir?, publicMode?, trustProxy?, allowedTokens?, limits?, now?,
 *            sentinelTokenFn?, sentinelWalletFn? }.
 */
export function createSentinelDemoServer(options = {}) {
  const rootDir = options.rootDir ?? DEFAULT_ROOT;
  const publicMode = Boolean(options.publicMode);
  const trustProxy = Boolean(options.trustProxy);
  const now = options.now ?? (() => Date.now());
  const allowedTokens = options.allowedTokens ? new Set([...options.allowedTokens].map((a) => a.toLowerCase())) : null;
  const limits = { ...(publicMode ? SENTINEL_PUBLIC_LIMIT_DEFAULTS : LOCAL_LIMIT_DEFAULTS), ...(options.limits ?? {}) };
  const sentinelTokenFn = options.sentinelTokenFn ?? checkTokenSecurity;
  const sentinelWalletFn = options.sentinelWalletFn ?? checkWalletApprovals;

  const heavyLimiter = createWindowLimiter({ limit: limits.heavyPerIp, windowMs: limits.heavyWindowMs, now });
  const daily = createDailyCounter({ cap: limits.dailyScanCap, now });
  const queue = createScanQueue({ maxConcurrency: 1, maxQueue: limits.maxQueue });
  const sampleCache = new Map();

  // In-memory jobs the page polls. Finished jobs stay pollable for 15 minutes; a finished job is
  // reused for identical requests during the cache TTL (no quota). Nothing is written to disk.
  const jobs = new Map(); // jobId -> job
  const jobsByKey = new Map(); // cache key -> queued / running / recently finished job
  const JOB_KEEP_MS = 15 * 60_000;
  const JOBS_MAX = 200;

  function clientIp(req) {
    if (trustProxy) {
      // A fronting proxy we control (see deploy/cloudflare-worker-sentinel.js) forwards the real
      // visitor IP in this header, because the host's own X-Forwarded-For then only sees the
      // proxy's IP. Only trusted in TRUST_PROXY mode. A direct visitor to the origin can send
      // this header too, so the per-visitor cap stays best-effort; the daily cap is still
      // enforced globally.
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
    return "This token is not enabled for the public demo's live checks. Saved results are available.";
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
    const dailyState = daily.peek();
    return {
      mode: "public",
      limits: {
        liveScansPerVisitor: limits.heavyPerIp,
        liveScanWindowMinutes: limits.heavyWindowMs / 60_000,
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
      },
      queue: queueStats,
    };
  }

  function publicJob(job) {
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

  function pruneJobs() {
    const t = now();
    for (const [id, job] of jobs) {
      if (job.finishedAt > 0 && t - job.finishedAt >= JOB_KEEP_MS) {
        jobs.delete(id);
        if (jobsByKey.get(job.key) === job) jobsByKey.delete(job.key);
      }
    }
    while (jobs.size >= JOBS_MAX) {
      let oldestId = null;
      let oldestAt = Infinity;
      for (const [id, job] of jobs) {
        if (job.finishedAt > 0 && job.finishedAt < oldestAt) {
          oldestAt = job.finishedAt;
          oldestId = id;
        }
      }
      if (oldestId === null) break;
      const oldest = jobs.get(oldestId);
      jobs.delete(oldestId);
      if (jobsByKey.get(oldest.key) === oldest) jobsByKey.delete(oldest.key);
    }
  }

  /**
   * Start or join a Sentinel check job. Same quota, daily cap, serial queue and cache rules for
   * both checks; the request returns immediately (202) and the caller polls
   * GET /api/sentinel/jobs/:id, so a multi-minute check never holds one HTTP request open
   * through free proxies. Completed jobs are reused (no quota) for the cache TTL.
   */
  function startJob(req, res, { task, key, run }) {
    const t = now();
    const existing = jobsByKey.get(key);
    if (existing) {
      const joinable =
        existing.status === "queued" ||
        existing.status === "running" ||
        (existing.status === "done" && t - existing.finishedAt < limits.cacheTtlMs);
      if (joinable && jobs.get(existing.id) === existing) {
        sendJson(res, existing.status === "done" ? 200 : 202, publicJob(existing));
        return;
      }
      jobsByKey.delete(key);
    }

    const ip = clientIp(req);
    if (publicMode) {
      const ticket = heavyLimiter.consume(ip);
      if (!ticket.allowed) {
        const retryAfterSeconds = Math.max(1, Math.ceil((ticket.resetAt - t) / 1000));
        const minutes = Math.ceil(retryAfterSeconds / 60);
        throw httpError(
          429,
          `Public demo limit: ${limits.heavyPerIp} live checks per visitor every ${Math.round(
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
          `The public demo's daily live-check budget is used up (${limits.dailyScanCap} checks per UTC day to protect the free RPC). It resets at 00:00 UTC — saved results are still available.`,
          { retryAfterSeconds }
        );
      }
      // A check that could not even wait for the single scan slot is refused outright, and the
      // quota it just took is given back. (Visitor and daily limits are reported first.)
      if (!queue.canAccept()) {
        heavyLimiter.refund(ip);
        daily.refund();
        throw httpError(503, QUEUE_FULL_MESSAGE, { retryAfterSeconds: 60 });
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
    jobs.set(job.id, job);
    jobsByKey.set(key, job);
    pruneJobs();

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
        job.error = err?.message ?? "check failed";
        job.retryAfterSeconds = err?.retryAfterSeconds ?? 0;
        job.finishedAt = now();
        if (jobsByKey.get(key) === job) jobsByKey.delete(key);
        if (publicMode && err?.notStarted) {
          // The check never ran (queue full or wait timeout): give the quota back.
          heavyLimiter.refund(ip);
          daily.refund();
        }
      }
    );
    sendJson(res, 202, publicJob(job), { location: `/api/sentinel/jobs/${job.id}` });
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
        res.writeHead(200, PAGE_SECURITY_HEADERS);
        res.end(html);
        return;
      }

      // Service worker, web manifest and PWA icons (same origin; used for device push alerts).
      if ((req.method === "GET" || req.method === "HEAD") && Object.prototype.hasOwnProperty.call(SENTINEL_PWA_FILES, url.pathname)) {
        const spec = SENTINEL_PWA_FILES[url.pathname];
        const body = await readFile(join(rootDir, "web", "sentinel", spec.file));
        const headers = {
          "content-type": spec.type,
          "cache-control": spec.cache,
          "x-content-type-options": "nosniff",
        };
        if (spec.serviceWorker) headers["service-worker-allowed"] = "/";
        res.writeHead(200, headers);
        res.end(req.method === "HEAD" ? undefined : body);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          service: "andtrinx-sentinel",
          version: SENTINEL.version,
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
          SENTINEL_SAVED_SAMPLES.map(async (sample) => {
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
        const sample = SENTINEL_SAVED_SAMPLES.find((s) => s.id === id);
        if (!sample) {
          sendJson(res, 404, { error: "unknown sample" });
          return;
        }
        sendJson(res, 200, await readSample(sample));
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
          startJob(req, res, {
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
        startJob(req, res, {
          task: "wallet_approvals",
          key: `wallet|${walletL}|${tokenL}`,
          run: () => sentinelWalletFn({ wallet: walletL, token: tokenL }, { sign: true }),
        });
        return;
      }

      if (req.method === "GET" && url.pathname.startsWith("/api/sentinel/jobs/")) {
        const id = decodeURIComponent(url.pathname.slice("/api/sentinel/jobs/".length));
        const job = id ? jobs.get(id) : null;
        if (!job) {
          sendJson(res, 404, { error: "unknown or expired job" });
          return;
        }
        sendJson(res, 200, publicJob(job));
        return;
      }

      if (url.pathname.startsWith("/api/push/")) {
        // Per-device push endpoints live on the sentinel-monitor Cloudflare Worker, not here.
        sendJson(res, 404, {
          ok: false,
          error: "device alerts are not enabled on this origin (the sentinel-monitor Worker is not in front of it)",
        });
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
      if (!err?.status) console.error("[sentinel-web]", err?.message || err);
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
    const config = loadSentinelConfig(process.env, process.argv.slice(2));
    const server = createSentinelDemoServer(config);
    server.listen(config.port, config.host, () => {
      const mode = config.publicMode ? "public (limited live checks)" : "local (no check limits)";
      console.log(`Andtrinx Sentinel web demo [${mode}]: http://${config.host}:${config.port}`);
      console.log(
        config.publicMode
          ? `Limits: ${config.limits.heavyPerIp} live checks/visitor per ${config.limits.heavyWindowMs / 60_000} min | ` +
              `${config.limits.dailyScanCap} live checks/day | queue ${config.limits.maxQueue} | ` +
              `cache ${config.limits.cacheTtlMs / 60_000} min. Read-only, no wallet, not an audit.`
          : "Read-only. No wallet. Not an audit. Press Ctrl+C to stop."
      );
    });
  } catch (err) {
    console.error(`Configuration error: ${err.message}`);
    process.exit(1);
  }
}
