#!/usr/bin/env node
// Builds deploy/cloudflare-worker-sentinel-monitor.js: the hosted Sentinel watch monitor as ONE
// self-contained Cloudflare Worker file (no imports, no npm packages, no bundler).
//
// Sources:
//   src/tracer/watch-rules.mjs               pure change-detection rules (shared with the CLI)
//   src/tracer/sentinel-worker.template.js   Worker glue: cron tick, KV state, /api/watch, front door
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
// What it does (two jobs in one Worker, own name: sentinel-monitor):
//   1. Cron Trigger -> runs every watch in SENTINEL_WATCHES through the Sentinel API, compares the
//      fresh signed Trace with the baseline stored in KV, records a change receipt when a rule
//      fires, and POSTs it to SENTINEL_ALERT_WEBHOOK (failed deliveries retry on the next tick).
//   2. GET /api/watch -> the watch list with last run, baseline time and alert history.
//      Every other request is forwarded to the Sentinel Vercel origin (front door).
//
// Deploy (dashboard only, no CLI/npm):
//   dash.cloudflare.com -> Workers & Pages -> Create -> Worker -> name it \`sentinel-monitor\`
//   -> Deploy -> Edit code -> paste this whole file -> Deploy.
//   -> Storage & Databases -> KV -> create namespace \`sentinel-watch\`
//   -> Worker -> Settings -> Bindings -> KV namespace: variable name SENTINEL_KV -> \`sentinel-watch\`
//   -> Settings -> Variables and Secrets (plain text):
//        SENTINEL_WATCHES       [{"kind":"token","address":"0x...","label":"MEMORIA"}]
//                               or [{"kind":"wallet","wallet":"0x...","token":"0x...","label":"my wallet"}]
//        SENTINEL_ALERT_WEBHOOK https://discord.com/api/webhooks/...   (or any URL accepting JSON POST)
//        SENTINEL_ORIGIN        (optional) defaults to https://and-sentinel-site.vercel.app
//   -> Settings -> Triggers -> Cron Triggers -> Add: e.g. \`*/15 * * * *\` (every 15 minutes)
//   First tick stores the baseline (no alert); later ticks alert only on changes.
//
// Not an audit, not a safety verdict: every alert is a change receipt with evidence.
`;

/** Compose the Worker source from the two source files. */
export function buildSentinelWorker({ root } = {}) {
  const rootDir = resolve(root ?? join(dirname(fileURLToPath(import.meta.url)), ".."));
  const rules = readFileSync(join(rootDir, "src/tracer/watch-rules.mjs"), "utf8");
  const glue = readFileSync(join(rootDir, "src/tracer/sentinel-worker.template.js"), "utf8");
  for (const [name, text] of [
    ["watch-rules.mjs", rules],
    ["sentinel-worker.template.js", glue],
  ]) {
    if (/^\s*import\s/m.test(text) || /\brequire\s*\(/.test(text) || /["']node:/.test(text)) {
      throw new Error(`${name} must stay dependency-free (found an import/require/node: specifier)`);
    }
  }
  const body = `${rules.trim()}\n\n// =====================================================================================\n// Worker glue (src/tracer/sentinel-worker.template.js)\n// =====================================================================================\n\n${glue.trim()}\n`;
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
