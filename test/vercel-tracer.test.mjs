import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVercelHandler, vercelEnv, appFromEnv } from "../api/index.js";
import { buildVercelPublic, appFromEnvValue } from "../scripts/build-vercel-site.mjs";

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

test("ANDRINX_APP selects the Tracer app; unset means the main site", () => {
  assert.equal(appFromEnv({}), "site");
  assert.equal(appFromEnv({ ANDRINX_APP: "site" }), "site");
  assert.equal(appFromEnv({ ANDRINX_APP: "tracer" }), "tracer");
  assert.equal(appFromEnv({ ANDRINX_APP: " TRACER " }), "tracer");
});

test("vercelEnv gives Tracer its Vercel defaults and keeps explicit values", () => {
  const out = vercelEnv({ VERCEL: "1", ANDRINX_APP: "tracer" });
  assert.equal(out.DEMO_MODE, "public");
  assert.equal(out.TRUST_PROXY, "1");
  assert.equal(out.SITE_MODE, undefined);
  assert.equal(out.SITE_CONTENT_FILE, undefined);

  const custom = vercelEnv({ VERCEL: "1", ANDRINX_APP: "tracer", DEMO_MODE: "local", TRUST_PROXY: "0" });
  assert.equal(custom.DEMO_MODE, "local");
  assert.equal(custom.TRUST_PROXY, "0");

  // Outside Vercel nothing is injected (local runs keep their own env).
  const local = vercelEnv({ ANDRINX_APP: "tracer" });
  assert.equal(local.DEMO_MODE, undefined);
  assert.equal(local.TRUST_PROXY, undefined);
});

test("Vercel handler runs the Tracer app when ANDRINX_APP=tracer", async () => {
  const server = await start(createVercelHandler({ VERCEL: "1", ANDRINX_APP: "tracer" }));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;

    const health = await call(base, "/api/health");
    assert.equal(health.res.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.service, "andtrinx-tracer");
    assert.equal(health.json.mode, "public");

    const usage = await call(base, "/api/usage");
    assert.equal(usage.res.status, 200);
    assert.equal(usage.json.mode, "public");
    assert.ok(usage.json.limits);

    // Saved Traces are bundled in the function (vercel.json includeFiles: traces/**).
    const samples = await call(base, "/api/samples");
    assert.equal(samples.res.status, 200);
    assert.equal(samples.json.samples.length, 6);
    const one = await call(base, "/api/samples/memoria-inspect");
    assert.equal(one.res.status, 200);
    assert.ok(one.json.task);

    // Tracer page is served by the function with its own CSP (inline script/style allowed).
    const page = await call(base, "/");
    assert.equal(page.res.status, 200);
    assert.match(page.text, /Andtrinx Tracer/);
    assert.match(page.res.headers.get("content-security-policy") || "", /script-src 'self' 'unsafe-inline'/);

    // Validation and unknown routes behave like the standalone server.
    const badVerify = await call(base, "/api/verify", { method: "POST", body: { txHash: "0x1234" } });
    assert.equal(badVerify.res.status, 400);
    const unknown = await call(base, "/api/nope");
    assert.equal(unknown.res.status, 404);
    assert.equal(unknown.json.error, "not found");
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("Vercel handler reports a bad Tracer configuration as JSON instead of crashing", async () => {
  const server = await start(
    createVercelHandler({ VERCEL: "1", ANDRINX_APP: "tracer", CACHE_TTL_SEC: "not-a-number" })
  );
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await call(base, "/api/health");
    assert.equal(res.res.status, 500);
    assert.equal(res.json.ok, false);
    assert.match(res.json.error, /^Tracer configuration error: CACHE_TTL_SEC must be an integer/);
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("buildVercelPublic builds the right public/ for each app", async () => {
  assert.equal(appFromEnvValue(undefined), "site");
  assert.equal(appFromEnvValue("tracer"), "tracer");

  const dir = await mkdtemp(join(tmpdir(), "andtrinx-vercel-build-"));
  try {
    // Minimal source tree matching the real repo layout.
    await mkdir(join(dir, "web", "site", "brand"), { recursive: true });
    for (const name of ["fonts.css", "site.css", "scene.js", "app.js", "admin.css", "admin.js"]) {
      await writeFile(join(dir, "web", "site", name), "/* " + name + " */\n");
    }
    for (const name of ["andtrinx-logo.png", "tracer-icon.png"]) {
      await writeFile(join(dir, "web", "site", "brand", name), "png");
    }
    await writeFile(join(dir, "web", "site", "index.html"), "<!doctype html><title>site</title>");
    await writeFile(join(dir, "web", "site", "admin.html"), "<!doctype html><title>admin</title>");

    const site = buildVercelPublic({ root: dir, app: "site" });
    assert.equal(site.assets, 8);
    assert.equal(await readFile(join(dir, "public", "robots.txt"), "utf8"), "User-agent: *\nAllow: /\nDisallow: /admin\n");
    assert.ok(existsSync(join(dir, "public", "site", "site.css")));
    assert.ok(existsSync(join(dir, "public", "site", "brand", "andtrinx-logo.png")));
    // Pages are served by api/index.js (own CSP headers), not copied as static HTML.
    assert.equal(existsSync(join(dir, "public", "index.html")), false);
    assert.equal(existsSync(join(dir, "public", "admin.html")), false);

    const tracer = buildVercelPublic({ root: dir, app: "tracer" });
    assert.equal(tracer.assets, 0);
    assert.equal(await readFile(join(dir, "public", "robots.txt"), "utf8"), "User-agent: *\nAllow: /\n");
    assert.equal(existsSync(join(dir, "public", "index.html")), false);
    assert.equal(existsSync(join(dir, "public", "site")), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
