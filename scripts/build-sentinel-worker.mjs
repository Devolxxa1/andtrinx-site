#!/usr/bin/env node
// Builds deploy/cloudflare-worker-sentinel-monitor.js: the hosted Sentinel watch monitor as ONE
// self-contained Cloudflare Worker file (no imports, no npm packages, no bundler).
//
// Sources:
//   src/tracer/webpush.mjs                   Web Push encryption + VAPID (pure WebCrypto, shared)
//   src/tracer/watch-rules.mjs               pure change-detection rules (shared with the CLI)
//   src/tracer/sentinel-worker.template.js   Worker glue: cron ticks, KV state, /api/watch, /api/push/*, front door
//
// Usage: node scripts/build-sentinel-worker.mjs   (or npm run build:sentinel-worker)
// Tests import buildSentinelWorker().

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const OUT_REL = "deploy/cloudflare-worker-sentinel-monitor.js";

const HEADER = `// Andtrinx Sentinel - hosted watch monitor Worker (Cloudflare Workers, free plan OK).
//
// GENERATED FILE - do not edit by hand. Source:
//   src/tracer/watch-rules.mjs + src/tracer/sentinel-worker.template.js
// Rebuild: npm run build:sentinel-worker
//
// What it does (one Worker, own name: sentinel-monitor):
//   1. Cron Trigger -> env watches (SENTINEL_WATCHES) and every device watch stored in KV are
//      re-checked through the Sentinel API, diffed against their baselines, and a change receipt
//      is recorded when a rule fires. Env watches POST to SENTINEL_ALERT_WEBHOOK; device watches
//      get a Web Push notification on that device (failed pushes retry on the next tick).
//   2. HTTP API (used by the Sentinel page):
//        GET  /api/push/config        { enabled, publicKey }   (no KV needed)
//        POST /api/push/register      { subscription }         -> { deviceId, deviceSecret }
//        GET  /api/push/watches       (device headers)         -> watch list + alert history
//        POST /api/push/watches       { add | remove }         -> add/remove a watch
//        POST /api/push/test          (device headers)         -> send a test notification
//        POST /api/push/unsubscribe   { delete? }              -> stop notifications / delete device
//        GET  /api/watch              env-configured watches + webhook delivery status
//   3. Every other request is forwarded to the Sentinel Vercel origin (front door).
//
// Deploy (dashboard only, no CLI/npm):
//   dash.cloudflare.com -> Workers & Pages -> Create -> Worker -> name it \`sentinel-monitor\`
//   -> Deploy -> Edit code -> paste this whole file -> Deploy.
//   -> Storage & Databases -> KV -> create namespace \`sentinel-watch\`
//   -> Worker -> Settings -> Bindings -> KV namespace: variable name SENTINEL_KV -> \`sentinel-watch\`
//   -> Settings -> Variables and Secrets:
//        VAPID_PUBLIC_KEY       from \`npm run vapid-keys\` (plain text)
//        VAPID_PRIVATE_KEY      from \`npm run vapid-keys\` (secret!)
//        VAPID_SUBJECT          mailto:you@example.com (plain text)
//        SENTINEL_WATCHES       (optional) [{"kind":"token","address":"0x...","label":"MEMORIA"}]
//        SENTINEL_ALERT_WEBHOOK (optional) https://discord.com/api/webhooks/... for the whole feed
//        SENTINEL_ORIGIN        (optional) defaults to https://and-sentinel-site.vercel.app
//   -> Settings -> Triggers -> Cron Triggers -> Add: e.g. \`*\/15 * * * *\` (every 15 minutes;
//      every 5 minutes is the fastest sensible setting, every minute is allowed but wasteful).
//   Device watches: first tick stores the baseline (no alert); later ticks alert only on changes.
//   Open the Sentinel page through a Worker/origin that reaches this Worker's /api/push/* paths
//   (same-origin), tap "Watch + alert my device", allow notifications, add watches.
//
// Not an audit, not a safety verdict: every alert is a change receipt with evidence.
`;

/** Compose the Worker source from the three source files. */
export function buildSentinelWorker({ root } = {}) {
  const rootDir = resolve(root ?? join(dirname(fileURLToPath(import.meta.url)), ".."));
  const push = readFileSync(join(rootDir, "src/tracer/webpush.mjs"), "utf8");
  const rules = readFileSync(join(rootDir, "src/tracer/watch-rules.mjs"), "utf8");
  const glue = readFileSync(join(rootDir, "src/tracer/sentinel-worker.template.js"), "utf8");
  for (const [name, text] of [
    ["webpush.mjs", push],
    ["watch-rules.mjs", rules],
    ["sentinel-worker.template.js", glue],
  ]) {
    if (/^\s*import\s/m.test(text) || /\brequire\s*\(/.test(text) || /["']node:/.test(text)) {
      throw new Error(`${name} must stay dependency-free (found an import/require/node: specifier)`);
    }
  }
  const banner = (title) => `\n\n// =====================================================================================\n// ${title}\n// =====================================================================================\n\n`;
  const body = `${push.trim()}${banner("Watch rules (src/tracer/watch-rules.mjs)")}${rules.trim()}${banner("Worker glue (src/tracer/sentinel-worker.template.js)")}${glue.trim()}\n`;
  const out = `${HEADER}\n${body}`;
  if (/^\s*import\s/m.test(body) || /\brequire\s*\(/.test(body)) {
    throw new Error("built Worker must be a single self-contained module");
  }
  return { source: out, outPath: join(rootDir, OUT_REL) };
}

/** Build and write the Worker file. Returns { outPath, bytes }. */
export function writeSentinelWorker({ root } = {}) {
  const { source, outPath } = buildSentinelWorker({ root });
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, source);
  return { outPath, bytes: Buffer.byteLength(source), source };
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const out = writeSentinelWorker();
  console.log(`wrote ${out.outPath} (${out.bytes} bytes)`);
}
