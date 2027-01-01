#!/usr/bin/env node
// Andtrinx main website server (zero dependencies) — the ecosystem front door + admin.
//
//   npm run web:site          -> local  http://127.0.0.1:8790  (admin at /admin)
//   npm run web:site:public   -> hosted defaults (HOST 0.0.0.0, trusts the Worker visitor IP header)
//
// This serves the immersive ANDTRINX homepage (web/site/) and a small JSON API. It is NOT the
// Tracer demo (src/web-server.mjs, port 8787) and NOT the Sentinel demo (src/sentinel-web-server.mjs,
// port 8791): it only links out to them and returns 404 for their endpoints.
//
// Public API:
//   GET  /api/health              -> { ok, service: "andtrinx-site", version, mode, time }
//   GET  /api/content             -> editable site content + updatedAt (no secrets)
// Admin API (cookie session, enabled only when SITE_ADMIN_PASSWORD is set):
//   POST /api/admin/login         { username, password }   -> sets HttpOnly SameSite=Strict cookie
//   POST /api/admin/logout                                 -> clears + revokes the session
//   GET  /api/admin/session       -> { configured, authenticated, storage }
//   GET  /api/admin/content       -> { content, updatedAt, storage, meta }
//   PUT  /api/admin/content       -> validate + save (site/content.json; also commits to GitHub when
//                                    SITE_GITHUB_TOKEN is set so edits survive free-host restarts)
//
// Storage: content is kept in site/content.json. On a free Render instance the disk resets on
// restart/redeploy, so durable edits need SITE_GITHUB_TOKEN (fine-grained token, Contents: read+write
// on the repo). Without it the admin shows a clear warning and Export JSON is the backup.
//
// Serverless hosting (Vercel): api/[...path].js wraps this same handler; static files come from
// public/ (built by scripts/build-vercel-site.mjs, see vercel.json). On Vercel the repo is read-only,
// so the wrapper points SITE_CONTENT_FILE at /tmp and SITE_GITHUB_TOKEN keeps edits durable. Because
// several function instances can be warm at once, set SITE_SESSION_SECRET (32+ characters) so admin
// cookies verify on every instance, and /api/content refreshes from GitHub when its copy is stale.

import { createServer } from "node:http";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isIP } from "node:net";
import {
  CAPABILITY_STATUS_LABELS,
  CONTENT_SCHEMA,
  SITE_STATUSES,
  SITE_STATUS_LABELS,
  SITE_VERSION,
  contentLimits,
  defaultContent,
  loadContentLenient,
  patchContent,
} from "./site-content.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = join(__dirname, "..");
const DEFAULT_PORT = 8790;
const COOKIE_NAME = "andtrinx_admin";
const MAX_JSON_BYTES = 32_768;
const MAX_LOGIN_BYTES = 2_048;
const DOMAIN = "andtrinx-site-admin-v1";

const CONTENT_SECURITY_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const PAGE_HEADERS = Object.freeze({
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy": CONTENT_SECURITY_POLICY,
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
});

/** Files this server will serve. Fixed allow-list: no path traversal, no directory listing. */
const STATIC_FILES = Object.freeze({
  "/": { file: "web/site/index.html", type: "text/html; charset=utf-8", cache: "no-store" },
  "/index.html": { file: "web/site/index.html", type: "text/html; charset=utf-8", cache: "no-store" },
  "/admin": { file: "web/site/admin.html", type: "text/html; charset=utf-8", cache: "no-store" },
  "/admin/": { file: "web/site/admin.html", type: "text/html; charset=utf-8", cache: "no-store" },
  "/site/fonts.css": { file: "web/site/fonts.css", type: "text/css; charset=utf-8", cache: "public, max-age=86400" },
  "/site/site.css": { file: "web/site/site.css", type: "text/css; charset=utf-8", cache: "no-cache" },
  "/site/scene.js": { file: "web/site/scene.js", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/site/app.js": { file: "web/site/app.js", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/site/admin.css": { file: "web/site/admin.css", type: "text/css; charset=utf-8", cache: "no-cache" },
  "/site/admin.js": { file: "web/site/admin.js", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/site/brand/andtrinx-logo.png": {
    file: "web/site/brand/andtrinx-logo.png",
    type: "image/png",
    cache: "public, max-age=600",
  },
  "/site/brand/tracer-icon.png": {
    file: "web/site/brand/tracer-icon.png",
    type: "image/png",
    cache: "public, max-age=600",
  },
});

const ROBOTS_TXT = "User-agent: *\nAllow: /\nDisallow: /admin\n";

// ---- configuration ---------------------------------------------------------

function envInt(env, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name];
  if (raw === undefined || String(raw).trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max} (got ${JSON.stringify(raw)}).`);
  }
  return value;
}

function truthy(value) {
  const s = String(value ?? "").trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes";
}

/** Reads environment + CLI flags into the options accepted by createSiteServer. */
export function loadSiteConfig(env = process.env, argv = []) {
  const publicMode = argv.includes("--public") || String(env.SITE_MODE || "").toLowerCase() === "public";
  const host = env.HOST || (publicMode ? "0.0.0.0" : "127.0.0.1");
  const port = envInt(env, "PORT", DEFAULT_PORT, { min: 0, max: 65535 });
  const trustProxy = truthy(env.TRUST_PROXY);
  const adminUser = String(env.SITE_ADMIN_USER || "admin").trim() || "admin";
  const adminPassword = String(env.SITE_ADMIN_PASSWORD || "");
  if (adminUser.length > 64) throw new Error("SITE_ADMIN_USER must be at most 64 characters.");
  if (adminPassword && adminPassword.length < 10) {
    throw new Error("SITE_ADMIN_PASSWORD must be at least 10 characters (use a long passphrase you do not reuse).");
  }
  const sessionHours = envInt(env, "SITE_SESSION_HOURS", 12, { min: 1, max: 168 });
  const sessionSecret = String(env.SITE_SESSION_SECRET || "");
  if (sessionSecret && sessionSecret.length < 32) {
    throw new Error("SITE_SESSION_SECRET must be at least 32 characters.");
  }
  const contentFile = env.SITE_CONTENT_FILE
    ? resolve(String(env.SITE_CONTENT_FILE))
    : join(DEFAULT_ROOT, "site", "content.json");

  let github = null;
  const token = String(env.SITE_GITHUB_TOKEN || "").trim();
  if (token) {
    const repo = String(env.SITE_GITHUB_REPO || "Devolxxa1/andtrinx-tracer").trim();
    const branch = String(env.SITE_GITHUB_BRANCH || "main").trim();
    const path = String(env.SITE_GITHUB_PATH || "site/content.json").trim().replace(/^\/+/, "");
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      throw new Error("SITE_GITHUB_REPO must look like owner/name.");
    }
    if (!/^[A-Za-z0-9_./-]+$/.test(path) || path.includes("..") || path.startsWith("/")) {
      throw new Error("SITE_GITHUB_PATH must be a relative path inside the repository.");
    }
    if (!/^[A-Za-z0-9_./-]+$/.test(branch)) throw new Error("SITE_GITHUB_BRANCH is not a valid branch name.");
    github = { token, repo, branch, path };
  }

  return {
    publicMode,
    host,
    port,
    trustProxy,
    adminUser,
    adminPassword,
    sessionHours,
    sessionSecret,
    contentFile,
    github,
  };
}

// ---- helpers ---------------------------------------------------------------

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest();
}

function safeEqualText(a, b) {
  return timingSafeEqual(sha256(a), sha256(b));
}

function parseCookies(header) {
  const out = {};
  if (typeof header !== "string" || !header) return out;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name && !(name in out)) out[name] = value;
  }
  return out;
}

function clientIp(req, trustProxy) {
  if (trustProxy) {
    const forwardedVisitor = String(req.headers["x-andtrinx-visitor-ip"] || "").trim();
    if (isIP(forwardedVisitor)) return forwardedVisitor;
    const xff = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    if (isIP(xff)) return xff;
  }
  return req.socket?.remoteAddress || "unknown";
}

function requestIsHttps(req, trustProxy) {
  if (trustProxy) {
    const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
    if (proto === "https") return true;
  }
  return Boolean(req.socket?.encrypted);
}

// ---- server ----------------------------------------------------------------

/**
 * Create the Andtrinx site HTTP server. Synchronous; call `server.listen(port, host)` yourself
 * (tests use port 0). Options override the loaded config for tests.
 */
export function createSiteServer(options = {}) {
  const rootDir = options.rootDir || DEFAULT_ROOT;
  const publicMode = Boolean(options.publicMode);
  const trustProxy = Boolean(options.trustProxy);
  const adminUser = String(options.adminUser ?? "admin");
  const adminPassword = String(options.adminPassword ?? "");
  const adminConfigured = adminPassword.length > 0;
  const sessionHours = Number(options.sessionHours) > 0 ? Number(options.sessionHours) : 12;
  const sessionMs = sessionHours * 3_600_000;
  const contentFile = options.contentFile
    ? resolve(String(options.contentFile))
    : join(rootDir, "site", "content.json");
  const github = options.github ?? null;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const loginMaxFailures = Number.isInteger(options.loginMaxFailures) ? options.loginMaxFailures : 6;
  const loginWindowMs = Number.isInteger(options.loginWindowMs) ? options.loginWindowMs : 15 * 60_000;

  const sessionSecret = String(options.sessionSecret ?? "");
  const sessionKey = sessionSecret
    ? createHash("sha256").update(sessionSecret, "utf8").digest()
    : randomBytes(32);
  const revokedNonces = new Map(); // nonce -> expiresAt (ms)
  const loginFailures = new Map(); // ip -> { fails: number[], blockedUntil?: number }
  let contentState = loadStoredContent();
  let saving = false;
  // When GitHub sync is configured, the repository copy is the durable source of truth: on every
  // start (a free Render instance wipes its disk on restart) the latest committed content is read
  // back from GitHub. Content endpoints wait for this one small request; if it fails or the file is
  // not there yet, the local disk copy / shipped defaults are used.
  let lastHydratedAt = 0;
  let hydrationInFlight = null;
  // GitHub copy is re-read when stale (15 s) so several serverless instances agree after an admin save.
  function ensureHydrated(maxAgeMs) {
    if (!github) return Promise.resolve();
    if (lastHydratedAt > 0 && now() - lastHydratedAt < maxAgeMs) return Promise.resolve();
    if (!hydrationInFlight) {
      hydrationInFlight = hydrateFromGithub().finally(() => {
        hydrationInFlight = null;
        lastHydratedAt = now();
      });
    }
    return hydrationInFlight;
  }
  const hydration = ensureHydrated(0);

  function loadStoredContent() {
    const defaults = defaultContent();
    if (!existsSync(contentFile)) return { content: defaults, updatedAt: null, loadErrors: [] };
    try {
      const raw = JSON.parse(readFileSync(contentFile, "utf8"));
      const { content, errors } = loadContentLenient(raw);
      const updatedAt =
        raw && typeof raw.updatedAt === "string" && !Number.isNaN(Date.parse(raw.updatedAt)) ? raw.updatedAt : null;
      return { content, updatedAt, loadErrors: errors };
    } catch (err) {
      return { content: defaults, updatedAt: null, loadErrors: [`Could not read content file: ${err.message}`] };
    }
  }

  // ---- sessions ----

  function signSessionPayload(payload) {
    return createHmac("sha256", sessionKey).update(`${DOMAIN}|${payload}`).digest("base64url");
  }

  function issueSession() {
    const expSec = Math.floor((now() + sessionMs) / 1000);
    const nonce = randomBytes(12).toString("base64url");
    const payload = `v1.${expSec}.${nonce}`;
    return `${payload}.${signSessionPayload(payload)}`;
  }

  function verifySession(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
    if (!token) return null;
    const parts = token.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") return null;
    const [version, expRaw, nonce, sig] = parts;
    const payload = `${version}.${expRaw}.${nonce}`;
    const expected = signSessionPayload(payload);
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    const expSec = Number(expRaw);
    if (!Number.isInteger(expSec) || expSec * 1000 <= now()) return null;
    if (revokedNonces.has(nonce)) return null;
    return { token, expSec, nonce };
  }

  function pruneRevoked() {
    for (const [nonce, expSec] of revokedNonces) {
      if (expSec * 1000 <= now()) revokedNonces.delete(nonce);
    }
    for (const [ip, entry] of loginFailures) {
      entry.fails = entry.fails.filter((t) => t > now() - loginWindowMs);
      if (entry.fails.length === 0 && (!entry.blockedUntil || entry.blockedUntil <= now())) loginFailures.delete(ip);
    }
  }

  function cookieHeader(req, value, maxAgeSeconds) {
    const bits = [
      `${COOKIE_NAME}=${value}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Strict",
      `Max-Age=${maxAgeSeconds}`,
    ];
    if (requestIsHttps(req, trustProxy) || options.secureCookies === true) bits.push("Secure");
    return bits.join("; ");
  }

  // ---- storage ----

  function storageInfo() {
    if (github) {
      return {
        durable: true,
        mode: "github",
        github: { repo: github.repo, branch: github.branch, path: github.path },
        note: `Saved to this server and committed to GitHub (${github.repo}, ${github.branch}). A deploy from the repo keeps the content.`,
      };
    }
    return {
      durable: false,
      mode: "local",
      github: null,
      note: "Saved to this server's disk only (site/content.json). A free hosted instance resets its disk on restart or redeploy — set SITE_GITHUB_TOKEN for durable saves, and use Export JSON as a backup.",
    };
  }

  function githubHeaders() {
    return {
      authorization: `Bearer ${github.token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "andtrinx-site-admin",
    };
  }

  function githubContentsUrl() {
    const encodedPath = github.path.split("/").map(encodeURIComponent).join("/");
    return `https://api.github.com/repos/${github.repo}/contents/${encodedPath}`;
  }

  async function hydrateFromGithub() {
    if (!github || typeof fetchImpl !== "function") return;
    try {
      const res = await fetchImpl(`${githubContentsUrl()}?ref=${encodeURIComponent(github.branch)}`, {
        headers: githubHeaders(),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return; // 404 = nothing committed yet; other errors → keep local copy/defaults
      const data = await res.json();
      if (!data || typeof data.content !== "string") return;
      const raw = JSON.parse(Buffer.from(data.content.replace(/\s+/g, ""), "base64").toString("utf8"));
      const { content, errors } = loadContentLenient(raw);
      if (errors.length) return; // never publish a hand-broken file from the repo
      const updatedAt =
        raw && typeof raw.updatedAt === "string" && !Number.isNaN(Date.parse(raw.updatedAt)) ? raw.updatedAt : null;
      contentState = { content, updatedAt, loadErrors: [] };
    } catch {
      // Network/parse failure: keep whatever is on local disk (or the shipped defaults).
    }
  }

  async function syncGithub(text) {
    if (!github) return { configured: false };
    const apiUrl = githubContentsUrl();
    const headers = githubHeaders();
    try {
      let sha;
      const getRes = await fetchImpl(`${apiUrl}?ref=${encodeURIComponent(github.branch)}`, {
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (getRes.status === 200) {
        const data = await getRes.json();
        if (data && typeof data.sha === "string") sha = data.sha;
      } else if (getRes.status !== 404) {
        return { configured: true, ok: false, error: `GitHub read failed (HTTP ${getRes.status}).` };
      }
      const putRes = await fetchImpl(apiUrl, {
        method: "PUT",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          message: "Site admin: update site content",
          content: Buffer.from(text, "utf8").toString("base64"),
          branch: github.branch,
          ...(sha ? { sha } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!putRes.ok) {
        let detail = "";
        try {
          const body = await putRes.json();
          if (body && typeof body.message === "string") detail = `: ${body.message}`;
        } catch {
          // ignore body parse errors
        }
        return { configured: true, ok: false, error: `GitHub save failed (HTTP ${putRes.status})${detail}` };
      }
      const data = await putRes.json().catch(() => ({}));
      const commit = data && data.commit && typeof data.commit.sha === "string" ? data.commit.sha.slice(0, 10) : null;
      return { configured: true, ok: true, commit };
    } catch (err) {
      return { configured: true, ok: false, error: `GitHub save failed: ${err?.message || "network error"}` };
    }
  }

  async function persistContent(content) {
    const updatedAt = new Date(now()).toISOString();
    const document = { schema: CONTENT_SCHEMA, updatedAt, ...content };
    const text = `${JSON.stringify(document, null, 2)}\n`;

    let local = { ok: true };
    try {
      mkdirSync(dirname(contentFile), { recursive: true });
      const tmp = `${contentFile}.${process.pid}.tmp`;
      writeFileSync(tmp, text, "utf8");
      renameSync(tmp, contentFile);
    } catch (err) {
      local = { ok: false, error: `Could not write the content file: ${err?.message || "disk error"}` };
    }

    const githubResult = await syncGithub(text);
    const ok = local.ok || githubResult.ok === true;
    if (ok) {
      contentState = { content, updatedAt, loadErrors: [] };
      lastHydratedAt = now();
    }
    return { ok, updatedAt, local, github: githubResult };
  }

  // ---- HTTP plumbing ----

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

  class HttpError extends Error {
    constructor(status, message, extra = {}) {
      super(message);
      this.status = status;
      this.extra = extra;
    }
  }

  function readJsonBody(req, maxBytes) {
    return new Promise((resolvePromise, rejectPromise) => {
      const contentType = String(req.headers["content-type"] || "").toLowerCase();
      if (!contentType.startsWith("application/json")) {
        req.resume();
        rejectPromise(new HttpError(415, "Send application/json."));
        return;
      }
      const chunks = [];
      let size = 0;
      let tooLarge = false;
      req.on("data", (chunk) => {
        if (tooLarge) return;
        size += chunk.length;
        if (size > maxBytes) {
          tooLarge = true;
          rejectPromise(new HttpError(413, `Request body is too large (limit ${maxBytes} bytes).`));
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (tooLarge) return;
        try {
          const text = Buffer.concat(chunks).toString("utf8");
          const parsed = text.trim() ? JSON.parse(text) : {};
          if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
            rejectPromise(new HttpError(400, "Request body must be a JSON object."));
            return;
          }
          resolvePromise(parsed);
        } catch {
          rejectPromise(new HttpError(400, "Request body is not valid JSON."));
        }
      });
      req.on("error", () => rejectPromise(new HttpError(400, "Could not read the request body.")));
    });
  }

  function requireAdminJsonHeader(req) {
    const marker = String(req.headers["x-requested-with"] || "").toLowerCase();
    if (marker !== DOMAIN) throw new HttpError(403, "Admin requests must come from the admin page.");
  }

  function requireAdmin(req) {
    if (!adminConfigured) {
      throw new HttpError(
        503,
        "Admin is disabled on this server. Set SITE_ADMIN_PASSWORD (at least 10 characters) and restart to enable it.",
      );
    }
    const session = verifySession(req);
    if (!session) throw new HttpError(401, "Sign in to continue.");
    return session;
  }

  function serveStatic(req, res, entry, pathname) {
    let body;
    try {
      body = readFileSync(join(rootDir, entry.file));
    } catch {
      sendJson(res, 404, { error: "Not found." });
      return;
    }
    res.writeHead(200, {
      ...PAGE_HEADERS,
      "content-type": entry.type,
      "cache-control": entry.cache,
      "content-length": String(body.length),
    });
    if (req.method === "HEAD") res.end();
    else res.end(body);
  }

  // ---- request handler ----

  async function handle(req, res) {
    const url = new URL(req.url || "/", "http://localhost");
    const pathname = url.pathname;
    const method = String(req.method || "GET").toUpperCase();

    // Static pages and assets (GET/HEAD only).
    const staticEntry = Object.hasOwn(STATIC_FILES, pathname) ? STATIC_FILES[pathname] : null;
    if (staticEntry) {
      if (method !== "GET" && method !== "HEAD") {
        sendJson(res, 405, { error: "Method not allowed." }, { allow: "GET, HEAD" });
        return;
      }
      serveStatic(req, res, staticEntry, pathname);
      return;
    }
    if (pathname === "/robots.txt") {
      if (method !== "GET" && method !== "HEAD") {
        sendJson(res, 405, { error: "Method not allowed." }, { allow: "GET, HEAD" });
        return;
      }
      const body = Buffer.from(ROBOTS_TXT, "utf8");
      res.writeHead(200, {
        ...PAGE_HEADERS,
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "public, max-age=3600",
        "content-length": String(body.length),
      });
      if (method === "HEAD") res.end();
      else res.end(body);
      return;
    }
    if (pathname === "/favicon.ico") {
      // The page declares its own inline SVG icon; this silences the automatic /favicon.ico probe.
      res.writeHead(204, { ...PAGE_HEADERS, "cache-control": "public, max-age=86400" });
      res.end();
      return;
    }

    if (pathname === "/api/health" && method === "GET") {
      sendJson(res, 200, {
        ok: true,
        service: "andtrinx-site",
        version: SITE_VERSION,
        mode: publicMode ? "public" : "local",
        time: new Date(now()).toISOString(),
      });
      return;
    }

    if (pathname === "/api/content" && method === "GET") {
      await ensureHydrated(15_000);
      sendJson(res, 200, {
        ok: true,
        schema: CONTENT_SCHEMA,
        content: contentState.content,
        updatedAt: contentState.updatedAt,
      });
      return;
    }

    if (pathname === "/api/admin/session" && method === "GET") {
      const session = adminConfigured ? verifySession(req) : null;
      sendJson(res, 200, {
        ok: true,
        configured: adminConfigured,
        authenticated: Boolean(session),
        user: session ? adminUser : null,
        storage: adminConfigured && session ? storageInfo() : null,
      });
      return;
    }

    if (pathname === "/api/admin/login" && method === "POST") {
      if (!adminConfigured) {
        throw new HttpError(
          503,
          "Admin is disabled on this server. Set SITE_ADMIN_PASSWORD (at least 10 characters) and restart to enable it.",
        );
      }
      requireAdminJsonHeader(req);
      pruneRevoked();
      const ip = clientIp(req, trustProxy);
      const limitEntry = loginFailures.get(ip) || { fails: [] };
      limitEntry.fails = limitEntry.fails.filter((t) => t > now() - loginWindowMs);
      if (limitEntry.fails.length >= loginMaxFailures) {
        const retryAfterSeconds = Math.max(1, Math.ceil((limitEntry.fails[0] + loginWindowMs - now()) / 1000));
        throw new HttpError(429, "Too many sign-in attempts. Try again later.", {
          retryAfterSeconds,
          headers: { "retry-after": String(retryAfterSeconds) },
        });
      }
      const body = await readJsonBody(req, MAX_LOGIN_BYTES);
      const username = typeof body.username === "string" ? body.username.trim() : "";
      const password = typeof body.password === "string" ? body.password : "";
      const userOk = safeEqualText(username, adminUser);
      const passOk = safeEqualText(password, adminPassword);
      if (!userOk || !passOk) {
        limitEntry.fails.push(now());
        loginFailures.set(ip, limitEntry);
        throw new HttpError(401, "Wrong username or password.");
      }
      loginFailures.delete(ip);
      const token = issueSession();
      sendJson(
        res,
        200,
        { ok: true, user: adminUser, storage: storageInfo() },
        { "set-cookie": cookieHeader(req, token, Math.floor(sessionMs / 1000)) },
      );
      return;
    }

    if (pathname === "/api/admin/logout" && method === "POST") {
      requireAdminJsonHeader(req);
      const session = adminConfigured ? verifySession(req) : null;
      if (session) revokedNonces.set(session.nonce, session.expSec);
      sendJson(res, 200, { ok: true }, { "set-cookie": cookieHeader(req, "", 0) });
      return;
    }

    if (pathname === "/api/admin/content" && method === "GET") {
      requireAdmin(req);
      await ensureHydrated(15_000);
      sendJson(res, 200, {
        ok: true,
        content: contentState.content,
        updatedAt: contentState.updatedAt,
        storage: storageInfo(),
        meta: {
          statuses: [...SITE_STATUSES],
          roadmapLabels: { ...SITE_STATUS_LABELS },
          capabilityLabels: { ...CAPABILITY_STATUS_LABELS },
          limits: contentLimits(),
          saveHeader: DOMAIN,
        },
      });
      return;
    }

    if (pathname === "/api/admin/content" && (method === "PUT" || method === "PATCH")) {
      const session = requireAdmin(req);
      requireAdminJsonHeader(req);
      await ensureHydrated(15_000);
      if (saving) throw new HttpError(409, "A save is already in progress. Try again in a moment.");
      const body = await readJsonBody(req, MAX_JSON_BYTES);
      const result = patchContent(contentState.content, body);
      if (!result.ok) {
        throw new HttpError(400, "Some fields need fixing.", { errors: result.errors });
      }
      // Re-check after the awaits above so two requests that arrive together cannot both save.
      if (saving) throw new HttpError(409, "A save is already in progress. Try again in a moment.");
      saving = true;
      try {
        const saved = await persistContent(result.content);
        if (!saved.ok) {
          const reasons = [saved.local.error, saved.github.error].filter(Boolean).join(" ");
          throw new HttpError(500, `Could not save the content. ${reasons}`.trim(), { saved });
        }
        sendJson(res, 200, {
          ok: true,
          content: contentState.content,
          updatedAt: contentState.updatedAt,
          saved: { local: saved.local, github: saved.github },
          storage: storageInfo(),
          user: adminUser,
        });
      } finally {
        saving = false;
      }
      return;
    }

    // Everything else — including every Tracer / Sentinel endpoint — is not part of this site.
    if (pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: "Not found." });
      return;
    }
    const plain = "Not found.";
    res.writeHead(404, {
      ...PAGE_HEADERS,
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(method === "HEAD" ? undefined : plain);
  }

  const server = createServer((req, res) => {
    Promise.resolve()
      .then(() => handle(req, res))
      .catch((err) => {
        if (res.headersSent) {
          try {
            res.end();
          } catch {
            // ignore
          }
          return;
        }
        if (err instanceof HttpError) {
          const payload = { error: err.message };
          if (Array.isArray(err.extra?.errors)) payload.errors = err.extra.errors;
          if (err.extra?.saved) payload.saved = err.extra.saved;
          if (err.extra?.retryAfterSeconds) payload.retryAfterSeconds = err.extra.retryAfterSeconds;
          sendJson(res, err.status, payload, err.extra?.headers || {});
          return;
        }
        sendJson(res, 500, { error: "Internal server error." });
      });
  });

  // Useful for tests and graceful shutdown.
  server.site = {
    contentFile,
    getContent: () => contentState.content,
    getUpdatedAt: () => contentState.updatedAt,
    adminConfigured,
  };
  return server;
}

// ---- entry point (only when executed directly) -----------------------------

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const config = loadSiteConfig(process.env, process.argv.slice(2));
    const server = createSiteServer(config);
    server.listen(config.port, config.host, () => {
      console.log(`Andtrinx site [${config.publicMode ? "public" : "local"}]: http://${config.host}:${config.port}`);
      console.log(`Admin: http://${config.host}:${config.port}/admin`);
      console.log(
        config.adminPassword
          ? `Admin sign-in: enabled (user "${config.adminUser}", ${config.sessionHours} h sessions).`
          : "Admin sign-in: DISABLED — set SITE_ADMIN_PASSWORD (10+ characters) and restart to enable /admin."
      );
      console.log(
        config.github
          ? `Content storage: disk + GitHub (${config.github.repo}@${config.github.branch}:${config.github.path}).`
          : `Content storage: ${config.contentFile} (disk only — set SITE_GITHUB_TOKEN for durable hosted saves).`
      );
    });
  } catch (err) {
    console.error(`Configuration error: ${err.message}`);
    process.exit(1);
  }
}
