#!/usr/bin/env node
// Andtrinx local web demo server (zero dependencies).
//   npm run web   ->  http://127.0.0.1:8787
// Serves the static demo page and three read-only JSON endpoints:
//   GET  /api/inspect?address=0x...
//   GET  /api/burns?address=0x...&minBurnedPct=...
//   POST /api/verify  { txHash, recipient?, token?, minAmount? }

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { isAddress, isTxHash } from "./chain.mjs";
import { auditBurns } from "./tracer/burns.mjs";
import { inspectToken } from "./tracer/inspect.mjs";
import { TRACER_VERSION } from "./tracer/trace.mjs";
import { verifyTransfer } from "./tracer/verify.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const INDEX_PATH = join(__dirname, "..", "web", "index.html");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const CACHE_TTL_MS = 30_000;
const MAX_BODY_BYTES = 16_384;

const caches = {
  inspect: new Map(), // address -> { at, promise }
  burns: new Map(), // address|minBurnedPct -> { at, promise }
};

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(text);
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw Object.assign(new Error("request body too large"), { status: 413 });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error("request body is not valid JSON"), { status: 400 });
  }
}

function getCachedTrace(cache, key, run) {
  const hit = cache.get(key);
  // at === 0 means the request is still in flight: share it with concurrent callers.
  // Once complete, `at` is set so the 30s TTL starts at completion, not at start.
  if (hit && (hit.at === 0 || Date.now() - hit.at < CACHE_TTL_MS)) return hit.promise;
  const entry = { at: 0, promise: null };
  entry.promise = run();
  cache.set(key, entry);
  entry.promise.then(
    () => { entry.at = Date.now(); },
    () => {
      // Drop failed entries so a transient error can be retried immediately.
      if (cache.get(key) === entry) cache.delete(key);
    }
  );
  // Keep the cache small; only completed entries are eligible for eviction.
  if (cache.size > 50) {
    const oldest = [...cache.entries()]
      .filter(([, e]) => e.at > 0)
      .sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) cache.delete(oldest[0]);
  }
  return entry.promise;
}

/** Returns "" when the percentage is absent; throws an error with status 400 when it is invalid. */
function parseBurnThreshold(raw) {
  const value = (raw ?? "").trim();
  if (!value) return "";
  if (!/^\d+(\.\d{1,4})?$/.test(value) || Number(value) > 100 || Number(value) < 0) {
    throw Object.assign(new Error("minBurnedPct must be a percentage between 0 and 100 with at most 4 decimal places"), { status: 400 });
  }
  return value;
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      const html = await readFile(INDEX_PATH, "utf8");
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      });
      res.end(html);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/health") {
      sendJson(res, 200, { ok: true, service: "andtrinx-tracer", version: TRACER_VERSION, time: new Date().toISOString() });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/inspect") {
      const address = url.searchParams.get("address") || "";
      if (!isAddress(address)) {
        sendJson(res, 400, { error: "address must be a 0x-prefixed 40-hex-character EVM address" });
        return;
      }
      const trace = await getCachedTrace(caches.inspect, address.toLowerCase(), () =>
        inspectToken(address.toLowerCase(), { sign: true })
      );
      sendJson(res, 200, trace);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/burns") {
      const address = url.searchParams.get("address") || "";
      if (!isAddress(address)) {
        sendJson(res, 400, { error: "address must be a 0x-prefixed 40-hex-character EVM address" });
        return;
      }
      const minBurnedPct = parseBurnThreshold(url.searchParams.get("minBurnedPct"));
      const key = `${address.toLowerCase()}|${minBurnedPct}`;
      const trace = await getCachedTrace(caches.burns, key, () =>
        auditBurns(address.toLowerCase(), { sign: true, minBurnedPct: minBurnedPct || null })
      );
      sendJson(res, 200, trace);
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
      if (minAmount !== undefined && minAmount !== "" && !/^\d+(\.\d+)?$/.test(String(minAmount).trim())) {
        sendJson(res, 400, { error: "minAmount must be a positive decimal string" });
        return;
      }
      const trace = await verifyTransfer({
        txHash,
        recipient: recipient || undefined,
        token: token || undefined,
        minAmount: minAmount || undefined,
      });
      sendJson(res, 200, trace);
      return;
    }

    sendJson(res, 404, { error: "not found" });
  } catch (err) {
    const status = err?.status && Number.isInteger(err.status) ? err.status : 502;
    sendJson(res, status, { error: err?.message ?? "internal error" });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Andtrinx Tracer web demo: http://${HOST}:${PORT}`);
  console.log(`Read-only. No wallet. Press Ctrl+C to stop.`);
});
