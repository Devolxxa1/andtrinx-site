import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { cpSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createVercelHandler, vercelEnv, appFromEnv } from "../api/index.js";
import { buildVercelPublic, appFromEnvValue } from "../scripts/build-vercel-site.mjs";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");

function start(handler) {
  const server = createServer(handler);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function call(base, path, { method = "GET", body, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-JSON (HTML)
  }
  return { res, json, text };
}

test("ANDRINX_APP selects the Sentinel app; nothing else changes", () => {
  assert.equal(appFromEnv({ ANDRINX_APP: "sentinel" }), "sentinel");
  assert.equal(appFromEnv({ ANDRINX_APP: " SENTINEL " }), "sentinel");
  assert.equal(appFromEnv({ ANDRINX_APP: "tracer" }), "tracer");
  assert.equal(appFromEnv({}), "site");
  assert.equal(appFromEnvValue("sentinel"), "sentinel");
  assert.equal(appFromEnvValue(" TRACER "), "tracer");
  assert.equal(appFromEnvValue(undefined), "site");
});

test("vercelEnv gives Sentinel its Vercel defaults and keeps explicit values", () => {
  const out = vercelEnv({ VERCEL: "1", ANDRINX_APP: "sentinel" });
  assert.equal(out.SENTINEL_DEMO_MODE, "public");
  assert.equal(out.TRUST_PROXY, "1");
  assert.equal(out.DEMO_MODE, undefined);
  assert.equal(out.SITE_MODE, undefined);
  assert.equal(out.SITE_CONTENT_FILE, undefined);

  const custom = vercelEnv({ VERCEL: "1", ANDRINX_APP: "sentinel", SENTINEL_DEMO_MODE: "local", TRUST_PROXY: "0" });
  assert.equal(custom.SENTINEL_DEMO_MODE, "local");
  assert.equal(custom.TRUST_PROXY, "0");

  // Outside Vercel nothing is injected (local runs keep their own env).
  const local = vercelEnv({ ANDRINX_APP: "sentinel" });
  assert.equal(local.SENTINEL_DEMO_MODE, undefined);
  assert.equal(local.TRUST_PROXY, undefined);
});

test("Vercel handler runs Sentinel's own demo when ANDRINX_APP=sentinel (no Tracer routes)", async () => {
  const server = await start(createVercelHandler({ VERCEL: "1", ANDRINX_APP: "sentinel" }));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;

    const health = await call(base, "/api/health");
    assert.equal(health.res.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.service, "andtrinx-sentinel");
    assert.equal(health.json.mode, "public");

    const usage = await call(base, "/api/usage");
    assert.equal(usage.res.status, 200);
    assert.equal(usage.json.mode, "public");
    assert.ok(usage.json.limits);

    // Only the two Sentinel saved Traces are bundled in the function (vercel.json includeFiles: traces/**, web/**).
    const samples = await call(base, "/api/samples");
    assert.equal(samples.res.status, 200);
    assert.equal(samples.json.samples.length, 2);
    const one = await call(base, "/api/samples/memoria-sentinel-token");
    assert.equal(one.res.status, 200);
    assert.equal(one.json.task, "token_security_check");

    // Sentinel page is served by the function with its own strict CSP (inline script/style only).
    const page = await call(base, "/");
    assert.equal(page.res.status, 200);
    assert.match(page.text, /Andtrinx Sentinel/);
    const csp = page.res.headers.get("content-security-policy") || "";
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'unsafe-inline'/);

    // Tracer routes and samples do not exist on the Sentinel app.
    for (const path of ["/api/inspect", "/api/burns", "/api/samples/memoria-inspect"]) {
      const res = await call(base, path);
      assert.equal(res.res.status, 404, path);
    }
    assert.equal((await call(base, "/api/verify", { method: "POST", body: {} })).res.status, 404);

    // Validation and unknown routes behave like the standalone Sentinel server.
    const bad = await call(base, "/api/sentinel/token", { method: "POST", body: { address: "0x1234" } });
    assert.equal(bad.res.status, 400);
    const unknown = await call(base, "/api/nope");
    assert.equal(unknown.res.status, 404);
    assert.equal(unknown.json.error, "not found");
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("Vercel handler reports a bad Sentinel configuration as JSON instead of crashing", async () => {
  const server = await start(
    createVercelHandler({ VERCEL: "1", ANDRINX_APP: "sentinel", SENTINEL_CACHE_TTL_SEC: "not-a-number" })
  );
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await call(base, "/api/health");
    assert.equal(res.res.status, 500);
    assert.equal(res.json.ok, false);
    assert.match(res.json.error, /^Sentinel configuration error: SENTINEL_CACHE_TTL_SEC must be an integer/);
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("buildVercelPublic with app=sentinel writes robots.txt + the PWA files (no page, no site assets)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "andtrinx-vercel-sentinel-"));
  try {
    // Minimal source tree for the PWA files the Sentinel static build copies to public/.
    const src = join(dir, "web", "sentinel");
    const sources = {
      "sw.js": "self.addEventListener('push', function () {});",
      "manifest.webmanifest": '{"name":"Andtrinx Sentinel"}',
      "icon-192.png": "png192",
      "icon-512.png": "png512",
      "apple-touch-icon.png": "png180",
    };
    await mkdir(src, { recursive: true });
    for (const [name, body] of Object.entries(sources)) await writeFile(join(src, name), body);
    const sentinel = buildVercelPublic({ root: dir, app: "sentinel" });
    assert.equal(sentinel.app, "sentinel");
    assert.equal(sentinel.assets, 5);
    assert.equal(await readFile(join(dir, "public", "robots.txt"), "utf8"), "User-agent: *\nAllow: /\n");
    for (const [name, body] of Object.entries(sources)) {
      assert.equal(await readFile(join(dir, "public", name), "utf8"), body, `public/${name}`);
    }
    assert.equal(existsSync(join(dir, "public", "index.html")), false);
    assert.equal(existsSync(join(dir, "public", "site")), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the real Sentinel PWA sources exist and the static build copies them", async () => {
  const dir = await mkdtemp(join(tmpdir(), "andtrinx-vercel-sentinel-real-"));
  try {
    cpSync(join(root, "web", "sentinel"), join(dir, "web", "sentinel"), { recursive: true });
    const sentinel = buildVercelPublic({ root: dir, app: "sentinel" });
    assert.deepEqual(sentinel.pwa, ["sw.js", "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png"]);
    const sw = await readFile(join(dir, "public", "sw.js"), "utf8");
    assert.match(sw, /addEventListener\("push"/);
    assert.match(sw, /showNotification/);
    const manifest = JSON.parse(await readFile(join(dir, "public", "manifest.webmanifest"), "utf8"));
    assert.equal(manifest.short_name, "Sentinel");
    assert.equal(manifest.icons.length, 2);
    assert.equal((await readFile(join(dir, "public", "icon-192.png"))).subarray(0, 4).toString("hex"), "89504e47");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
