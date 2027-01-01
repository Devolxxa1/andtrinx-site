// Vercel serverless entry for the two public apps in this repo.
//
// One repo, two Vercel projects, same code:
//   - main site  (default; project `andtrinx-site`) -> src/site-server.mjs   at /api/*, /, /admin
//   - Tracer demo   (project `andtrinx-tracer`,   env ANDRINX_APP=tracer)   -> src/web-server.mjs         at /api/*
//   - Sentinel demo (project `andtrinx-sentinel`, env ANDRINX_APP=sentinel) -> src/sentinel-web-server.mjs at /api/*
//
// Static files come from Vercel's static CDN (`public/`, built by scripts/build-vercel-site.mjs).
// Vercel gives Node.js functions plain http.IncomingMessage / http.ServerResponse objects, so the
// existing handlers are reused unchanged by emitting 'request' on a cached (non-listening) server.
// Body parsing is disabled so the servers' own JSON readers still work.
//
// Serverless differences handled here:
//   - the repo is read-only. The site's SITE_CONTENT_FILE defaults to /tmp (per warm instance) and
//     SITE_GITHUB_TOKEN makes admin saves durable; Tracer only reads the bundled `traces/` samples
//     (included in the function by vercel.json `includeFiles`).
//   - public mode is the right default behind Vercel's proxy. The site uses SITE_MODE=public; Tracer
//     uses DEMO_MODE=public and TRUST_PROXY=1.
//   - `ANDRINX_APP=tracer` selects the Tracer app. It must be set as a project env var on the
//     `andtrinx-tracer` Vercel project only; unset means the main site, so the site project needs no
//     change.
//   - Tracer's scan queue, daily counter, cache and per-visitor limits are in-memory per warm
//     function instance (multiple instances may run at once). The reveal config has no caps; the
//     "one live scan at a time" queue applies per instance.

import { createDemoServer, loadConfig as loadTracerConfig } from "../src/web-server.mjs";
import { createSentinelDemoServer, loadSentinelConfig } from "../src/sentinel-web-server.mjs";
import { createSiteServer, loadSiteConfig } from "../src/site-server.mjs";

export const config = { api: { bodyParser: false } };
export const maxDuration = 300;

/** Which app this Vercel deployment runs: "tracer", "sentinel", or "site" (default). */
export function appFromEnv(env = process.env) {
  const value = String(env.ANDRINX_APP || "site").trim().toLowerCase();
  if (value === "tracer") return "tracer";
  if (value === "sentinel") return "sentinel";
  return "site";
}

/** Environment defaults for Vercel; anything explicitly set in the project wins. */
export function vercelEnv(env = process.env) {
  const out = { ...env };
  if (out.VERCEL || out.VERCEL_ENV) {
    if (appFromEnv(out) === "tracer") {
      if (!out.DEMO_MODE) out.DEMO_MODE = "public";
      if (!out.TRUST_PROXY) out.TRUST_PROXY = "1";
    } else if (appFromEnv(out) === "sentinel") {
      if (!out.SENTINEL_DEMO_MODE) out.SENTINEL_DEMO_MODE = "public";
      if (!out.TRUST_PROXY) out.TRUST_PROXY = "1";
    } else {
      if (!out.SITE_MODE) out.SITE_MODE = "public";
      if (!out.TRUST_PROXY) out.TRUST_PROXY = "1";
      if (!out.SITE_CONTENT_FILE) out.SITE_CONTENT_FILE = "/tmp/andtrinx-site-content.json";
    }
  }
  return out;
}

/** Wrap a server builder as a (req, res) function; configuration errors become JSON instead of a crash. */
function wrapServer(init, label) {
  let server = null;
  let initError = null;
  try {
    server = init();
  } catch (err) {
    initError = err;
  }
  return function handler(req, res) {
    if (initError) {
      res.writeHead(500, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      res.end(JSON.stringify({ ok: false, error: `${label} configuration error: ${initError.message}` }));
      return;
    }
    server.emit("request", req, res);
  };
}

/** Build the (req, res) handler. Exported for tests; Vercel uses the default export below. */
export function createVercelHandler(env = process.env) {
  const effective = vercelEnv(env);
  if (appFromEnv(effective) === "tracer") {
    return wrapServer(() => createDemoServer(loadTracerConfig(effective, [])), "Tracer");
  }
  if (appFromEnv(effective) === "sentinel") {
    return wrapServer(() => createSentinelDemoServer(loadSentinelConfig(effective, [])), "Sentinel");
  }
  return wrapServer(() => createSiteServer(loadSiteConfig(effective, [])), "Site");
}

let defaultHandler = null;

export default function handler(req, res) {
  if (!defaultHandler) defaultHandler = createVercelHandler(process.env);
  defaultHandler(req, res);
}
