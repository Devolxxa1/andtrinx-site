import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVercelHandler, vercelEnv } from "../api/[...path].js";

const PASSWORD = "correct-horse-battery-vercel";

function start(handler) {
  const server = createServer(handler);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function call(base, path, { method = "GET", cookie = "", body, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    // non-JSON
  }
  return { res, json };
}

test("vercelEnv fills serverless defaults only when not explicitly set", () => {
  const out = vercelEnv({ VERCEL: "1" });
  assert.equal(out.SITE_MODE, "public");
  assert.equal(out.TRUST_PROXY, "1");
  assert.equal(out.SITE_CONTENT_FILE, "/tmp/andtrinx-site-content.json");

  const custom = vercelEnv({ VERCEL: "1", SITE_MODE: "local", TRUST_PROXY: "0", SITE_CONTENT_FILE: "/var/tmp/c.json" });
  assert.equal(custom.SITE_MODE, "local");
  assert.equal(custom.TRUST_PROXY, "0");
  assert.equal(custom.SITE_CONTENT_FILE, "/var/tmp/c.json");

  const local = vercelEnv({});
  assert.equal(local.SITE_MODE, undefined);
  assert.equal(local.SITE_CONTENT_FILE, undefined);
});

test("Vercel handler serves health and content, and a session cookie works on another instance", async () => {
  const dir = await mkdtemp(join(tmpdir(), "andtrinx-vercel-"));
  const env = {
    VERCEL: "1",
    SITE_CONTENT_FILE: join(dir, "content.json"),
    SITE_ADMIN_PASSWORD: PASSWORD,
    SITE_SESSION_SECRET: "s".repeat(40),
  };
  // Two separate handlers = two warm serverless instances sharing only the env.
  const serverA = await start(createVercelHandler(env));
  const serverB = await start(createVercelHandler(env));
  try {
    const baseA = `http://127.0.0.1:${serverA.address().port}`;
    const baseB = `http://127.0.0.1:${serverB.address().port}`;

    const health = await call(baseA, "/api/health");
    assert.equal(health.res.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.service, "andtrinx-site");
    assert.equal(health.json.mode, "public");

    const content = await call(baseA, "/api/content");
    assert.equal(content.res.status, 200);
    assert.equal(content.json.ok, true);
    assert.ok(content.json.content && content.json.content.countdown);

    const login = await call(baseA, "/api/admin/login", {
      method: "POST",
      headers: { "x-requested-with": "andtrinx-site-admin-v1" },
      body: { username: "admin", password: PASSWORD },
    });
    assert.equal(login.res.status, 200);
    const cookie = (login.res.headers.get("set-cookie") || "").split(";")[0];
    assert.match(cookie, /^andtrinx_admin=v1\./);

    // Same cookie is accepted by the other instance because SITE_SESSION_SECRET is shared.
    const sessionOnB = await call(baseB, "/api/admin/session", { cookie });
    assert.equal(sessionOnB.res.status, 200);
    assert.equal(sessionOnB.json.authenticated, true);

    const unknown = await call(baseA, "/api/nope");
    assert.equal(unknown.res.status, 404);
  } finally {
    serverA.close();
    serverB.close();
    await Promise.all([once(serverA, "close"), once(serverB, "close")]);
    await rm(dir, { recursive: true, force: true });
  }
});

test("Vercel handler reports a bad configuration as JSON instead of crashing", async () => {
  const handler = createVercelHandler({ VERCEL: "1", SITE_SESSION_SECRET: "too-short" });
  const server = await start(handler);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await call(base, "/api/health");
    assert.equal(res.res.status, 500);
    assert.equal(res.json.ok, false);
    assert.match(res.json.error, /Site configuration error: SITE_SESSION_SECRET must be at least 32/);
  } finally {
    server.close();
    await once(server, "close");
  }
});
