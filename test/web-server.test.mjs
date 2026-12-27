import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createDemoServer, loadConfig, PUBLIC_LIMIT_DEFAULTS } from "../src/web-server.mjs";
import { verifyAttestation } from "../src/tracer/attest.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const ADDR_A = "0x" + "11".repeat(20);
const ADDR_B = "0x" + "22".repeat(20);
const ADDR_C = "0x" + "33".repeat(20);
const ADDR_MIXED = "0x" + "AB".repeat(20);
const ADDR_MIXED_LOWER = ADDR_MIXED.toLowerCase();
const TX_MIXED = "0x" + "CD".repeat(32);
const TX_MIXED_LOWER = TX_MIXED.toLowerCase();
const TX_OTHER = "0x" + "ef".repeat(32);

function fakeTrace(task, subject, subjectType = "token") {
  return {
    schema: "andtrinx.trace/v0.1",
    traceId: "trace-" + subject.slice(-4),
    task,
    subject,
    subjectType,
    status: "completed",
    createdAt: "2026-12-25T00:00:00.000Z",
    agent: { name: "Andtrinx Tracer", version: "0.1.0" },
    summary: { confirmed: 1, failed: 0, unverifiable: 0, pending: 0 },
    claims: [{ id: "claim", question: "Q?", status: "confirmed", answer: "Yes." }],
    limitations: [],
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function poll(fn, timeoutMs = 2000) {
  const startedAt = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - startedAt > timeoutMs) throw new Error("poll timed out");
    await sleep(10);
  }
}

async function pollSentinelJob(base, id, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { res, body } = await getJson(base + "/api/sentinel/jobs/" + encodeURIComponent(id));
    assert.equal(res.status, 200);
    if (body.status === "done" || body.status === "error") return body;
    if (Date.now() > deadline) throw new Error("sentinel job poll timed out");
    await sleep(10);
  }
}

async function withServer(options, fn) {
  const server = createDemoServer({ rootDir: ROOT, ...options });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  try {
    await fn({ base: `http://127.0.0.1:${port}` });
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
  }
}

async function getJson(url, init) {
  const res = await fetch(url, init);
  return { res, body: await res.json() };
}

function postJson(url, body) {
  return getJson(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

// ---- configuration ---------------------------------------------------------

test("loadConfig: local defaults, --public flag, env overrides and validation", () => {
  const local = loadConfig({}, []);
  assert.equal(local.publicMode, false);
  assert.equal(local.host, "127.0.0.1");
  assert.equal(local.port, 8787);
  assert.equal(local.trustProxy, false);
  assert.equal(local.allowedTokens, null);
  assert.equal(local.limits.heavyPerIp, 0);
  assert.equal(local.limits.dailyScanCap, 0);
  assert.equal(local.limits.cacheTtlMs, 30_000);

  const pub = loadConfig({}, ["--public"]);
  assert.equal(pub.publicMode, true);
  assert.equal(pub.host, "0.0.0.0");
  assert.equal(pub.limits.heavyPerIp, PUBLIC_LIMIT_DEFAULTS.heavyPerIp);
  assert.equal(pub.limits.dailyScanCap, PUBLIC_LIMIT_DEFAULTS.dailyScanCap);
  assert.equal(pub.limits.verifyPerIp, PUBLIC_LIMIT_DEFAULTS.verifyPerIp);
  assert.equal(pub.limits.cacheTtlMs, PUBLIC_LIMIT_DEFAULTS.cacheTtlMs);

  const env = loadConfig(
    {
      DEMO_MODE: "public",
      PORT: "9000",
      TRUST_PROXY: "1",
      HEAVY_PER_IP: "7",
      DAILY_SCAN_CAP: "0",
      QUEUE_WAIT_SEC: "30",
      DEMO_ALLOWED_TOKENS: ` ${ADDR_MIXED}, ${ADDR_A} `,
    },
    []
  );
  assert.equal(env.publicMode, true);
  assert.equal(env.port, 9000);
  assert.equal(env.trustProxy, true);
  assert.equal(env.limits.heavyPerIp, 7);
  assert.equal(env.limits.dailyScanCap, 0);
  assert.equal(env.limits.queueWaitMs, 30_000);
  assert.deepEqual(env.allowedTokens, [ADDR_MIXED_LOWER, ADDR_A]);

  assert.throws(() => loadConfig({ DEMO_MODE: "public", HEAVY_PER_IP: "-1" }, []), /HEAVY_PER_IP/);
  assert.throws(() => loadConfig({ DEMO_MODE: "public", DAILY_SCAN_CAP: "many" }, []), /DAILY_SCAN_CAP/);
  assert.throws(() => loadConfig({ DEMO_ALLOWED_TOKENS: "not-an-address" }, []), /DEMO_ALLOWED_TOKENS/);
});

// ---- local mode ------------------------------------------------------------

test("local mode: page, health, validation, caching and verify wiring work without limits", async () => {
  const inspectCalls = [];
  const burnCalls = [];
  const verifyCalls = [];
  await withServer(
    {
      inspectFn: async (token) => {
        inspectCalls.push(token);
        return fakeTrace("inspect_token", token);
      },
      burnsFn: async (token, opts) => {
        burnCalls.push({ token, opts });
        return fakeTrace("audit_burns", token);
      },
      verifyFn: async (input) => {
        verifyCalls.push(input);
        return fakeTrace("verify_native_transfer", input.txHash, "transaction");
      },
    },
    async ({ base }) => {
      const page = await fetch(base + "/");
      assert.equal(page.status, 200);
      assert.match(await page.text(), /ANDTRINX/);

      const health = await getJson(base + "/api/health");
      assert.equal(health.body.ok, true);
      assert.equal(health.body.mode, "local");

      const usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.mode, "local");
      assert.equal(usage.body.limits, null);

      assert.equal((await getJson(base + "/api/inspect?address=nope")).res.status, 400);
      assert.equal((await getJson(base + "/api/inspect")).res.status, 400);

      // cached by lower-cased address; a mixed-case repeat hits the same cache entry
      const first = await getJson(base + "/api/inspect?address=" + ADDR_MIXED);
      assert.equal(first.res.status, 200);
      assert.equal(first.body.subject, ADDR_MIXED_LOWER);
      const second = await getJson(base + "/api/inspect?address=" + ADDR_MIXED_LOWER);
      assert.equal(second.res.status, 200);
      assert.equal(inspectCalls.length, 1);

      // no visitor limit in local mode
      for (let i = 0; i < 4; i++) {
        const address = "0x" + (i + 10).toString(16).padStart(40, "0");
        assert.equal((await getJson(base + "/api/inspect?address=" + address)).res.status, 200);
      }
      assert.equal(inspectCalls.length, 5);

      // burns: threshold validation + wiring
      assert.equal((await getJson(base + "/api/burns?address=" + ADDR_A + "&minBurnedPct=abc")).res.status, 400);
      assert.equal((await getJson(base + "/api/burns?address=" + ADDR_A + "&minBurnedPct=101")).res.status, 400);
      const burn = await getJson(base + "/api/burns?address=" + ADDR_A + "&minBurnedPct=1");
      assert.equal(burn.res.status, 200);
      assert.equal(burnCalls.length, 1);
      assert.equal(burnCalls[0].token, ADDR_A);
      assert.equal(burnCalls[0].opts.minBurnedPct, "1");

      // verify: JSON body validation + normalized wiring
      assert.equal((await postJson(base + "/api/verify", "{not json")).res.status, 400);
      assert.equal((await postJson(base + "/api/verify", {})).res.status, 400);
      assert.equal((await postJson(base + "/api/verify", { txHash: TX_MIXED, recipient: "0xnope" })).res.status, 400);
      assert.equal((await postJson(base + "/api/verify", { txHash: TX_MIXED, token: "0xnope" })).res.status, 400);
      assert.equal((await postJson(base + "/api/verify", { txHash: TX_MIXED, minAmount: "abc" })).res.status, 400);
      const verified = await postJson(base + "/api/verify", {
        txHash: TX_MIXED,
        recipient: ADDR_MIXED,
        minAmount: " 0.05 ",
      });
      assert.equal(verified.res.status, 200);
      assert.equal(verified.body.subject, TX_MIXED_LOWER);
      assert.deepEqual(verifyCalls, [
        { txHash: TX_MIXED_LOWER, recipient: ADDR_MIXED_LOWER, token: undefined, minAmount: "0.05" },
      ]);

      assert.equal((await getJson(base + "/api/nope")).res.status, 404);
    }
  );
});

// ---- public mode: visitor limits -------------------------------------------

test("public mode: per-visitor live scan limit, Retry-After, cache hits use no quota", async () => {
  let t = Date.UTC(2026, 11, 25, 12, 0, 0);
  let calls = 0;
  await withServer(
    {
      publicMode: true,
      now: () => t,
      limits: {
        heavyPerIp: 2,
        heavyWindowMs: 60_000,
        dailyScanCap: 100,
        maxQueue: 6,
        queueWaitMs: 5_000,
        cacheTtlMs: 60_000,
      },
      inspectFn: async (token) => {
        calls++;
        return fakeTrace("inspect_token", token);
      },
    },
    async ({ base }) => {
      const first = await getJson(base + "/api/inspect?address=" + ADDR_A);
      assert.equal(first.res.status, 200);

      let usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.mode, "public");
      assert.equal(usage.body.limits.liveScansPerVisitor, 2);
      assert.equal(usage.body.you.liveScansRemaining, 1);
      assert.equal(usage.body.you.liveScansResetAt, new Date(t + 60_000).toISOString());
      assert.equal(usage.body.limits.dailyScansRemaining, 99);

      // cached result for the same token: no extra scan, no extra quota
      const cached = await getJson(base + "/api/inspect?address=" + ADDR_A);
      assert.equal(cached.res.status, 200);
      assert.equal(calls, 1);
      assert.equal((await getJson(base + "/api/usage")).body.you.liveScansRemaining, 1);

      const second = await getJson(base + "/api/inspect?address=" + ADDR_B);
      assert.equal(second.res.status, 200);

      const refused = await getJson(base + "/api/inspect?address=" + ADDR_C);
      assert.equal(refused.res.status, 429);
      assert.match(refused.body.error, /2 live scans per visitor/);
      assert.match(refused.body.error, /saved results/);
      assert.ok(Number(refused.res.headers.get("retry-after")) >= 1);
      assert.equal(calls, 2);

      usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.you.liveScansRemaining, 0);
      assert.equal(usage.body.limits.dailyScansRemaining, 98);

      // next window: the visitor's quota resets
      t += 60_000;
      const later = await getJson(base + "/api/inspect?address=" + ADDR_C);
      assert.equal(later.res.status, 200);
      assert.equal(calls, 3);
    }
  );
});

test("public mode: concurrent requests share one in-flight scan and use one quota unit", async () => {
  const gate = deferred();
  let calls = 0;
  await withServer(
    {
      publicMode: true,
      limits: {
        heavyPerIp: 1,
        heavyWindowMs: 60_000,
        dailyScanCap: 10,
        maxQueue: 3,
        queueWaitMs: 5_000,
        cacheTtlMs: 60_000,
      },
      inspectFn: async (token) => {
        calls++;
        await gate.promise;
        return fakeTrace("inspect_token", token);
      },
    },
    async ({ base }) => {
      const first = getJson(base + "/api/inspect?address=" + ADDR_A);
      const second = getJson(base + "/api/inspect?address=" + ADDR_A);
      await poll(() => calls === 1);
      await sleep(30); // let the second request join the in-flight scan
      gate.resolve();
      const [a, b] = await Promise.all([first, second]);
      assert.equal(a.res.status, 200);
      assert.equal(b.res.status, 200);
      assert.equal(calls, 1);

      const usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.you.liveScansRemaining, 0);
      assert.equal(usage.body.limits.dailyScansRemaining, 9);
    }
  );
});

// ---- public mode: queue ----------------------------------------------------

test("public mode: one live scan at a time; a full queue returns 503 and refunds the quota", async () => {
  const gates = { [ADDR_A]: deferred(), [ADDR_B]: deferred() };
  const started = [];
  let active = 0;
  let maxActive = 0;
  await withServer(
    {
      publicMode: true,
      limits: {
        heavyPerIp: 5,
        heavyWindowMs: 60_000,
        dailyScanCap: 10,
        maxQueue: 1,
        queueWaitMs: 5_000,
        cacheTtlMs: 60_000,
      },
      inspectFn: async (token) => {
        active++;
        maxActive = Math.max(maxActive, active);
        started.push(token);
        try {
          await gates[token].promise;
          return fakeTrace("inspect_token", token);
        } finally {
          active--;
        }
      },
    },
    async ({ base }) => {
      const first = getJson(base + "/api/inspect?address=" + ADDR_A);
      await poll(async () => (await getJson(base + "/api/usage")).body.queue.active === 1);

      const second = getJson(base + "/api/inspect?address=" + ADDR_B);
      await poll(async () => (await getJson(base + "/api/usage")).body.queue.waiting === 1);

      const busy = await getJson(base + "/api/inspect?address=" + ADDR_C);
      assert.equal(busy.res.status, 503);
      assert.match(busy.body.error, /busy right now/);
      assert.equal(busy.res.headers.get("retry-after"), "60");

      gates[ADDR_A].resolve();
      assert.equal((await first).res.status, 200);
      await poll(() => started.length === 2);
      gates[ADDR_B].resolve();
      assert.equal((await second).res.status, 200);
      assert.deepEqual(started, [ADDR_A, ADDR_B]);

      // C never ran: its visitor ticket and daily unit were refunded
      let usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.limits.dailyScansRemaining, 8);
      assert.equal(usage.body.you.liveScansRemaining, 3);
      assert.equal(usage.body.queue.active, 0);
      assert.equal(usage.body.queue.waiting, 0);

      gates[ADDR_C] = deferred();
      gates[ADDR_C].resolve();
      const third = await getJson(base + "/api/inspect?address=" + ADDR_C);
      assert.equal(third.res.status, 200);
      assert.equal(maxActive, 1);

      usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.limits.dailyScansRemaining, 7);
    }
  );
});

test("public mode: a request whose queue wait times out gets 503 and its quota back", async () => {
  const gate = deferred();
  let started = false;
  await withServer(
    {
      publicMode: true,
      limits: {
        heavyPerIp: 3,
        heavyWindowMs: 60_000,
        dailyScanCap: 10,
        maxQueue: 1,
        queueWaitMs: 40,
        cacheTtlMs: 60_000,
      },
      inspectFn: async (token) => {
        if (token === ADDR_A) {
          started = true;
          await gate.promise;
        }
        return fakeTrace("inspect_token", token);
      },
    },
    async ({ base }) => {
      const first = getJson(base + "/api/inspect?address=" + ADDR_A);
      await poll(() => started);
      const timedOut = await getJson(base + "/api/inspect?address=" + ADDR_B);
      assert.equal(timedOut.res.status, 503);
      assert.match(timedOut.body.error, /wait timed out/);

      gate.resolve();
      assert.equal((await first).res.status, 200);

      // the refunded visitor ticket can be used right away
      const retry = await getJson(base + "/api/inspect?address=" + ADDR_B);
      assert.equal(retry.res.status, 200);
      const usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.you.liveScansRemaining, 1); // 3 - A - B
      assert.equal(usage.body.limits.dailyScansRemaining, 8);
    }
  );
});

// ---- public mode: daily cap, allowlist, trust proxy, verify ----------------

test("public mode: daily scan cap applies across visitors, refunds refusals, resets at 00:00 UTC", async () => {
  let t = Date.UTC(2026, 11, 25, 23, 50, 0);
  await withServer(
    {
      publicMode: true,
      trustProxy: true,
      now: () => t,
      limits: {
        heavyPerIp: 5,
        heavyWindowMs: 60_000,
        dailyScanCap: 1,
        maxQueue: 2,
        queueWaitMs: 2_000,
        cacheTtlMs: 60_000,
      },
      inspectFn: async (token) => fakeTrace("inspect_token", token),
    },
    async ({ base }) => {
      const from = (ip) => ({ headers: { "x-forwarded-for": ip } });

      const first = await getJson(base + "/api/inspect?address=" + ADDR_A, from("203.0.113.1"));
      assert.equal(first.res.status, 200);

      const refused = await getJson(base + "/api/inspect?address=" + ADDR_B, from("203.0.113.2"));
      assert.equal(refused.res.status, 429);
      assert.match(refused.body.error, /daily live-scan budget/);
      const retryAfter = Number(refused.res.headers.get("retry-after"));
      assert.ok(retryAfter >= 590 && retryAfter <= 610, `retry-after should point at UTC midnight, got ${retryAfter}`);

      const usage1 = await getJson(base + "/api/usage", from("203.0.113.1"));
      assert.equal(usage1.body.limits.dailyScansRemaining, 0);
      assert.equal(usage1.body.you.liveScansRemaining, 4);
      // visitor 2's per-visitor quota was refunded when the daily cap refused the scan
      const usage2 = await getJson(base + "/api/usage", from("203.0.113.2"));
      assert.equal(usage2.body.you.liveScansRemaining, 5);

      // 00:00 UTC resets the daily budget
      t = Date.UTC(2026, 11, 26, 0, 0, 1);
      const afterMidnight = await getJson(base + "/api/inspect?address=" + ADDR_B, from("203.0.113.2"));
      assert.equal(afterMidnight.res.status, 200);
      const usage3 = await getJson(base + "/api/usage", from("203.0.113.1"));
      assert.equal(usage3.body.limits.dailyScansRemaining, 0);
    }
  );
});

test("public mode: front-proxy visitor header sets the per-visitor bucket when trustProxy is on", async () => {
  await withServer(
    {
      publicMode: true,
      trustProxy: true,
      limits: {
        heavyPerIp: 1,
        heavyWindowMs: 60_000,
        dailyScanCap: 10,
        maxQueue: 2,
        queueWaitMs: 2_000,
        cacheTtlMs: 60_000,
      },
      inspectFn: async (token) => fakeTrace("inspect_token", token),
    },
    async ({ base }) => {
      // Every request arrives from the same front-proxy IP; the visitor header tells visitors apart.
      const edge = (visitor, forwarded = "198.51.100.9") => ({
        headers: { "x-andtrinx-visitor-ip": visitor, "x-forwarded-for": forwarded },
      });

      const scanA = await getJson(base + "/api/inspect?address=" + ADDR_A, edge("203.0.113.10"));
      assert.equal(scanA.res.status, 200);

      // Visitor B shares the proxy IP but gets a fresh bucket.
      const usageB = await getJson(base + "/api/usage", edge("203.0.113.20"));
      assert.equal(usageB.body.you.liveScansRemaining, 1);
      const scanB = await getJson(base + "/api/inspect?address=" + ADDR_B, edge("203.0.113.20"));
      assert.equal(scanB.res.status, 200);

      // Visitor A is out of quota (ADDR_C is uncached).
      const refusedA = await getJson(base + "/api/inspect?address=" + ADDR_C, edge("203.0.113.10"));
      assert.equal(refusedA.res.status, 429);
      const usageA = await getJson(base + "/api/usage", edge("203.0.113.10"));
      assert.equal(usageA.body.you.liveScansRemaining, 0);
      assert.equal(usageA.body.limits.dailyScansRemaining, 8);

      // A malformed visitor header is ignored and X-Forwarded-For is used instead.
      const garbage = await getJson(base + "/api/usage", {
        headers: { "x-andtrinx-visitor-ip": "not-an-ip", "x-forwarded-for": "198.51.100.77" },
      });
      assert.equal(garbage.body.you.liveScansRemaining, 1);
    }
  );
});

test("public mode: allowedTokens restricts live scans to listed tokens", async () => {
  await withServer(
    {
      publicMode: true,
      allowedTokens: [ADDR_A],
      limits: {
        heavyPerIp: 5,
        heavyWindowMs: 60_000,
        dailyScanCap: 10,
        maxQueue: 2,
        queueWaitMs: 1_000,
        cacheTtlMs: 60_000,
      },
      inspectFn: async (token) => fakeTrace("inspect_token", token),
      burnsFn: async (token) => fakeTrace("audit_burns", token),
      verifyFn: async (input) => fakeTrace("verify_native_transfer", input.txHash, "transaction"),
    },
    async ({ base }) => {
      const deniedInspect = await getJson(base + "/api/inspect?address=" + ADDR_B);
      assert.equal(deniedInspect.res.status, 403);
      assert.match(deniedInspect.body.error, /not enabled/);

      const deniedBurn = await getJson(base + "/api/burns?address=" + ADDR_B);
      assert.equal(deniedBurn.res.status, 403);

      // listed tokens are accepted regardless of address case
      const allowedInspect = await getJson(base + "/api/inspect?address=0x" + ADDR_A.slice(2).toUpperCase());
      assert.equal(allowedInspect.res.status, 200);

      const usage = await getJson(base + "/api/usage");
      assert.deepEqual(usage.body.limits.allowedTokens, [ADDR_A]);
      assert.equal(usage.body.you.liveScansRemaining, 4); // the 403 did not use quota
    }
  );
});

test("public mode: payment verification has its own visitor limit and caches results", async () => {
  let verifyCalls = 0;
  await withServer(
    {
      publicMode: true,
      limits: {
        heavyPerIp: 0,
        verifyPerIp: 1,
        verifyWindowMs: 60_000,
        dailyScanCap: 0,
        maxQueue: 0,
        queueWaitMs: 1_000,
        cacheTtlMs: 60_000,
      },
      verifyFn: async (input) => {
        verifyCalls++;
        return fakeTrace("verify_native_transfer", input.txHash, "transaction");
      },
    },
    async ({ base }) => {
      const first = await postJson(base + "/api/verify", { txHash: TX_MIXED, recipient: ADDR_A, minAmount: "0.05" });
      assert.equal(first.res.status, 200);
      assert.equal(first.body.subject, TX_MIXED_LOWER);

      // identical verification: cache hit, no quota used
      const cached = await postJson(base + "/api/verify", { txHash: TX_MIXED_LOWER, recipient: ADDR_A, minAmount: "0.05" });
      assert.equal(cached.res.status, 200);
      assert.equal(verifyCalls, 1);

      const refused = await postJson(base + "/api/verify", { txHash: TX_OTHER });
      assert.equal(refused.res.status, 429);
      assert.match(refused.body.error, /1 payment verifications per visitor/);
      assert.ok(Number(refused.res.headers.get("retry-after")) >= 1);
      assert.equal(verifyCalls, 1);

      const usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.you.verificationsRemaining, 0);
      assert.equal(usage.body.you.liveScansRemaining, 0); // per-visitor scan limit disabled (0 = unlimited)
    }
  );
});

// ---- saved samples ---------------------------------------------------------

test("saved samples: list and serve the real signed Traces unchanged", async () => {
  await withServer({}, async ({ base }) => {
    const list = await getJson(base + "/api/samples");
    assert.equal(list.res.status, 200);
    assert.deepEqual(
      list.body.samples.map((s) => s.id),
      [
        "memoria-inspect",
        "memoria-burns",
        "nomad-inspect",
        "nomad-burns",
        "native-verify",
        "erc20-verify",
        "memoria-sentinel-token",
        "memoria-sentinel-approvals",
      ]
    );
    for (const sample of list.body.samples) {
      assert.ok(sample.task && sample.subject && sample.createdAt && sample.summary, `sample metadata for ${sample.id}`);
    }
    const sentinelSamples = list.body.samples.filter((s) => s.id.includes("sentinel"));
    assert.deepEqual(
      sentinelSamples.map((s) => [s.id, s.task, s.agent]),
      [
        ["memoria-sentinel-token", "token_security_check", "Andtrinx Sentinel"],
        ["memoria-sentinel-approvals", "wallet_approvals", "Andtrinx Sentinel"],
      ]
    );

    const sentinelToken = await getJson(base + "/api/samples/memoria-sentinel-token");
    assert.equal(sentinelToken.res.status, 200);
    assert.equal(sentinelToken.body.task, "token_security_check");
    assert.equal(sentinelToken.body.claims.find((c) => c.id === "mint_events_observed").status, "confirmed");
    assert.equal(verifyAttestation(sentinelToken.body).valid, true);

    const sentinelWallet = await getJson(base + "/api/samples/memoria-sentinel-approvals");
    assert.equal(sentinelWallet.res.status, 200);
    assert.equal(sentinelWallet.body.task, "wallet_approvals");
    assert.equal(sentinelWallet.body.subjectType, "wallet");
    assert.equal(verifyAttestation(sentinelWallet.body).valid, true);

    const burn = await getJson(base + "/api/samples/memoria-burns");
    assert.equal(burn.res.status, 200);
    assert.equal(burn.body.task, "audit_burns");
    assert.equal(burn.body.claims.find((c) => c.id === "burned_supply").status, "confirmed");
    assert.equal(verifyAttestation(burn.body).valid, true);

    const native = await getJson(base + "/api/samples/native-verify");
    assert.equal(native.res.status, 200);
    assert.equal(native.body.task, "verify_native_transfer");
    assert.equal(verifyAttestation(native.body).valid, true);

    const unknown = await getJson(base + "/api/samples/nope");
    assert.equal(unknown.res.status, 404);
    const traversal = await getJson(base + "/api/samples/" + encodeURIComponent("../package.json"));
    assert.equal(traversal.res.status, 404);
  });
});

// ---- Sentinel jobs -----------------------------------------------------------

test("local mode: Sentinel page surface, input validation, job wiring and cached reuse", async () => {
  const tokenCalls = [];
  const walletCalls = [];
  await withServer(
    {
      sentinelTokenFn: async (token, opts) => {
        tokenCalls.push({ token, opts });
        return fakeTrace("token_security_check", token);
      },
      sentinelWalletFn: async (input, opts) => {
        walletCalls.push({ input, opts });
        return fakeTrace("wallet_approvals", input.wallet, "wallet");
      },
    },
    async ({ base }) => {
      const page = await fetch(base + "/");
      assert.equal(page.status, 200);
      const html = await page.text();
      for (const id of ["tab-btn-sentinel", "pane-sentinel", "sentinel-token-form", "sentinel-wallet-form"]) {
        assert.match(html, new RegExp(`id="${id}"`), `page contains ${id}`);
      }

      // validation: JSON body and address checks happen before any scan or quota use
      assert.equal((await postJson(base + "/api/sentinel/token", "{not json")).res.status, 400);
      assert.equal((await postJson(base + "/api/sentinel/token", {})).res.status, 400);
      assert.equal((await postJson(base + "/api/sentinel/token", { address: "nope" })).res.status, 400);
      assert.equal((await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_A })).res.status, 400);
      assert.equal((await postJson(base + "/api/sentinel/wallet", { token: ADDR_A })).res.status, 400);
      assert.equal((await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_A, token: "nope" })).res.status, 400);

      const started = await postJson(base + "/api/sentinel/token", { address: ADDR_MIXED });
      assert.equal(started.res.status, 202);
      assert.ok(started.body.id);
      assert.equal(started.body.task, "token_security_check");
      assert.equal(started.res.headers.get("location"), "/api/sentinel/jobs/" + started.body.id);
      const done = await pollSentinelJob(base, started.body.id);
      assert.equal(done.status, "done");
      assert.equal(done.trace.task, "token_security_check");
      assert.equal(done.trace.subject, ADDR_MIXED_LOWER);
      assert.equal(tokenCalls.length, 1);
      assert.deepEqual(tokenCalls[0], { token: ADDR_MIXED_LOWER, opts: { sign: true } });

      // repeat (lower-case): cached finished job returned with no second scan
      const again = await postJson(base + "/api/sentinel/token", { address: ADDR_MIXED_LOWER });
      assert.equal(again.res.status, 200);
      assert.equal(again.body.id, started.body.id);
      assert.equal(again.body.status, "done");
      assert.equal(again.body.trace.task, "token_security_check");
      assert.equal(tokenCalls.length, 1);

      const walletStarted = await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_MIXED, token: ADDR_B });
      assert.equal(walletStarted.res.status, 202);
      const walletDone = await pollSentinelJob(base, walletStarted.body.id);
      assert.equal(walletDone.status, "done");
      assert.equal(walletDone.trace.task, "wallet_approvals");
      assert.equal(walletDone.trace.subjectType, "wallet");
      assert.equal(walletDone.trace.subject, ADDR_MIXED_LOWER);
      assert.deepEqual(walletCalls, [
        { input: { wallet: ADDR_MIXED_LOWER, token: ADDR_B }, opts: { sign: true } },
      ]);

      assert.equal((await getJson(base + "/api/sentinel/jobs/doesnotexist")).res.status, 404);
    }
  );
});

test("Sentinel job: a scan error is reported on the job and the same request can be retried", async () => {
  let fail = true;
  let calls = 0;
  await withServer(
    {
      sentinelWalletFn: async (input) => {
        calls++;
        if (fail) throw new Error("RPC unavailable");
        return fakeTrace("wallet_approvals", input.wallet, "wallet");
      },
    },
    async ({ base }) => {
      const first = await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_A, token: ADDR_B });
      assert.equal(first.res.status, 202);
      const errored = await pollSentinelJob(base, first.body.id);
      assert.equal(errored.status, "error");
      assert.match(errored.error, /RPC unavailable/);
      assert.equal(errored.trace, undefined);

      fail = false;
      const retry = await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_A, token: ADDR_B });
      assert.equal(retry.res.status, 202);
      assert.notEqual(retry.body.id, first.body.id);
      const done = await pollSentinelJob(base, retry.body.id);
      assert.equal(done.status, "done");
      assert.equal(calls, 2);
    }
  );
});

test("public mode: Sentinel jobs share the live-scan quota, cache, allowlist and in-flight joins", async () => {
  const gate = deferred();
  let tokenCalls = 0;
  let walletCalls = 0;
  await withServer(
    {
      publicMode: true,
      allowedTokens: [ADDR_A, ADDR_B],
      limits: {
        heavyPerIp: 2,
        heavyWindowMs: 60_000,
        dailyScanCap: 10,
        maxQueue: 1,
        queueWaitMs: 5_000,
        cacheTtlMs: 60_000,
      },
      sentinelTokenFn: async (token) => {
        tokenCalls++;
        if (token === ADDR_A) await gate.promise;
        return fakeTrace("token_security_check", token);
      },
      sentinelWalletFn: async (input) => {
        walletCalls++;
        return fakeTrace("wallet_approvals", input.wallet, "wallet");
      },
    },
    async ({ base }) => {
      // allowlist applies to the token address; a refused request uses no quota
      const denied = await postJson(base + "/api/sentinel/token", { address: ADDR_C });
      assert.equal(denied.res.status, 403);
      assert.match(denied.body.error, /not enabled/);
      const deniedWallet = await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_A, token: ADDR_C });
      assert.equal(deniedWallet.res.status, 403);
      assert.equal((await getJson(base + "/api/usage")).body.you.liveScansRemaining, 2);

      // token check occupies the single scan slot (1 of 2 visitor scans, 1 of 10 daily)
      const first = await postJson(base + "/api/sentinel/token", { address: ADDR_A });
      assert.equal(first.res.status, 202);
      await poll(async () => (await getJson(base + "/api/usage")).body.queue.active === 1);
      let usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.you.liveScansRemaining, 1);
      assert.equal(usage.body.limits.dailyScansRemaining, 9);

      // identical request joins the running job: same id, no extra quota, no extra scan
      const join = await postJson(base + "/api/sentinel/token", { address: ADDR_A });
      assert.equal(join.res.status, 202);
      assert.equal(join.body.id, first.body.id);
      assert.equal(tokenCalls, 1);
      assert.equal((await getJson(base + "/api/usage")).body.you.liveScansRemaining, 1);

      // wallet check waits in the queue behind the token scan (last visitor unit)
      const wallet = await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_A, token: ADDR_B });
      assert.equal(wallet.res.status, 202);
      assert.equal((await getJson(base + "/api/usage")).body.you.liveScansRemaining, 0);

      // visitor quota exhausted: another distinct scan is refused with 429
      const refused = await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_B, token: ADDR_B });
      assert.equal(refused.res.status, 429);
      assert.match(refused.body.error, /2 live scans per visitor/);
      assert.ok(Number(refused.res.headers.get("retry-after")) >= 1);

      gate.resolve();
      const done = await pollSentinelJob(base, first.body.id);
      assert.equal(done.status, "done");
      assert.equal(done.trace.subject, ADDR_A);
      const walletDone = await pollSentinelJob(base, wallet.body.id);
      assert.equal(walletDone.status, "done");
      assert.equal(walletDone.trace.task, "wallet_approvals");
      assert.equal(walletCalls, 1);

      // a completed job is reused for the cache TTL without quota, even at zero visitor quota
      const cached = await postJson(base + "/api/sentinel/token", { address: ADDR_A });
      assert.equal(cached.res.status, 200);
      assert.equal(cached.body.status, "done");
      assert.equal(cached.body.id, first.body.id);
      assert.equal(cached.body.trace.task, "token_security_check");
      assert.equal(tokenCalls, 1);
    }
  );
});

test("public mode: a Sentinel job that never starts (wait timeout) reports error and refunds quota", async () => {
  const gate = deferred();
  await withServer(
    {
      publicMode: true,
      limits: {
        heavyPerIp: 3,
        heavyWindowMs: 60_000,
        dailyScanCap: 10,
        maxQueue: 1,
        queueWaitMs: 40,
        cacheTtlMs: 60_000,
      },
      sentinelTokenFn: async (token) => {
        if (token === ADDR_A) await gate.promise;
        return fakeTrace("token_security_check", token);
      },
    },
    async ({ base }) => {
      const first = await postJson(base + "/api/sentinel/token", { address: ADDR_A });
      assert.equal(first.res.status, 202);
      await poll(async () => (await getJson(base + "/api/usage")).body.queue.active === 1);

      // fills the single queue slot; 40ms is not enough for it to start while the first scan runs
      const queued = await postJson(base + "/api/sentinel/token", { address: ADDR_B });
      assert.equal(queued.res.status, 202);
      const errored = await pollSentinelJob(base, queued.body.id);
      assert.equal(errored.status, "error");
      assert.match(errored.error, /wait timed out/);
      assert.equal(errored.trace, undefined);

      // the never-started job gave its visitor and daily quota back: 3 - 1 = 2, 10 - 1 = 9
      let usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.you.liveScansRemaining, 2);
      assert.equal(usage.body.limits.dailyScansRemaining, 9);
      assert.equal(usage.body.queue.waiting, 0);

      gate.resolve();
      assert.equal((await pollSentinelJob(base, first.body.id)).status, "done");

      // the failed job was not cached: the same request now runs and succeeds
      const retry = await postJson(base + "/api/sentinel/token", { address: ADDR_B });
      assert.equal(retry.res.status, 202);
      assert.equal((await pollSentinelJob(base, retry.body.id)).status, "done");
      usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.you.liveScansRemaining, 1);
      assert.equal(usage.body.limits.dailyScansRemaining, 8);
    }
  );
});
