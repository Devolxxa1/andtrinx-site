// Vercel serverless entry for the ANDTRINX main site API (/api/*).
//
// The site itself is the same zero-dependency server as self-hosted Render/local use
// (src/site-server.mjs). Static pages and assets are served by Vercel's static CDN from
// `public/` (built by scripts/build-vercel-site.mjs); only /api/* reaches this function.
//
// Vercel gives Node.js functions plain http.IncomingMessage / http.ServerResponse objects, so the
// existing handler is reused unchanged by emitting 'request' on a cached (non-listening) server.
// Body parsing is disabled so the server's own JSON reader still works.
//
// Serverless differences handled here:
//   - the repo is read-only, so SITE_CONTENT_FILE defaults to /tmp (per warm instance);
//     SITE_GITHUB_TOKEN makes admin saves durable and lets cold instances reload the latest content
//   - SITE_MODE=public and TRUST_PROXY=1 are the right defaults behind Vercel's proxy
//   - set SITE_SESSION_SECRET (32+ chars) in the Vercel project so admin cookies verify on every
//     warm function instance (without it each instance signs with its own random key)

import { createSiteServer, loadSiteConfig } from "../src/site-server.mjs";

export const config = { api: { bodyParser: false } };
export const maxDuration = 30;

/** Environment defaults for Vercel; anything explicitly set in the project wins. */
export function vercelEnv(env = process.env) {
  const out = { ...env };
  if (out.VERCEL || out.VERCEL_ENV) {
    if (!out.SITE_MODE) out.SITE_MODE = "public";
    if (!out.TRUST_PROXY) out.TRUST_PROXY = "1";
    if (!out.SITE_CONTENT_FILE) out.SITE_CONTENT_FILE = "/tmp/andtrinx-site-content.json";
  }
  return out;
}

/** Build the (req, res) handler. Exported for tests; Vercel uses the default export below. */
export function createVercelHandler(env = process.env) {
  let server = null;
  let initError = null;
  try {
    server = createSiteServer(loadSiteConfig(vercelEnv(env), []));
  } catch (err) {
    initError = err;
  }
  return function siteHandler(req, res) {
    if (initError) {
      res.writeHead(500, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      res.end(JSON.stringify({ ok: false, error: `Site configuration error: ${initError.message}` }));
      return;
    }
    server.emit("request", req, res);
  };
}

let defaultHandler = null;

export default function handler(req, res) {
  if (!defaultHandler) defaultHandler = createVercelHandler(process.env);
  defaultHandler(req, res);
}
