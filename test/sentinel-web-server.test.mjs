import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  createSentinelDemoServer,
  loadSentinelConfig,
  SENTINEL_PUBLIC_LIMIT_DEFAULTS,
  SENTINEL_SAVED_SAMPLES,
} from "../src/sentinel-web-server.mjs";
import { verifyAttestation } from "../src/tracer/attest.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const ADDR_A = "0x" + "11".repeat(20);
const ADDR_B = "0x" + "22".repeat(20);
const ADDR_C = "0x" + "33".repeat(20);
const ADDR_MIXED = "0x" + "AB".repeat(20);
const ADDR_MIXED_LOWER = ADDR_MIXED.toLowerCase();

function fakeTrace(task, subject, subjectType = "token") {
  return {
    schema: "andtrinx.trace/v0.1",
    traceId: "trace-" + subject.slice(-4),
    task,
    subject,
    subjectType,
    status: "completed",
    createdAt: "2026-12-26T00:00:00.000Z",
    agent: { name: "Andtrinx Sentinel", version: "0.1.0" },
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

async function withServer(options, fn) {
  const server = createSentinelDemoServer({ rootDir: ROOT, ...options });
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

function postJson(url, body, headers = {}) {
  return getJson(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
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

// ---- page + config ----------------------------------------------------------

test("local mode: Sentinel page is standalone, self-contained and Sentinel-only", async () => {
  await withServer({}, async ({ base }) => {
    const page = await fetch(base + "/");
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /^text\/html; charset=utf-8/);
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.equal(page.headers.get("x-content-type-options"), "nosniff");
    assert.equal(page.headers.get("referrer-policy"), "no-referrer");
    assert.equal(page.headers.get("x-frame-options"), "DENY");
    const csp = page.headers.get("content-security-policy");
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'unsafe-inline'/);
    assert.match(csp, /style-src 'unsafe-inline'/);
    assert.match(csp, /font-src data:/);
    assert.match(csp, /img-src data:/);
    assert.match(csp, /connect-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);

    const html = await page.text();
    assert.match(html, /<title>Andtrinx Sentinel/);
    for (const id of [
      "tab-btn-token",
      "tab-btn-wallet",
      "pane-token",
      "pane-wallet",
      "sentinel-token-form",
      "sentinel-token-address",
      "sentinel-wallet-form",
      "sentinel-wallet-address",
      "sentinel-wallet-token",
      "coverage",
      "saved",
      "notes",
      "theme-toggle",
      "demo-banner",
      "result",
    ]) {
      assert.match(html, new RegExp(`id="${id}"`), `page contains #${id}`);
    }

    // Self-contained: embedded fonts + emblem data URIs, no external stylesheet/script/font/image.
    assert.match(html, /@font-face\s*\{\s*font-family:\s*"Inter";\s*src:\s*url\(data:font\/woff2;base64,/);
    assert.match(html, /--emblem:\s*url\("data:image\/svg\+xml;base64,/);
    // The Sentinel mark (film logo) is on the page: header, hero and footer.
    assert.equal((html.match(/class="brand-logo"/g) || []).length, 2, "header + footer logo");
    assert.match(html, /class="hero-logo"/);
    assert.match(html, /class="hero-name">SENTINEL</);
    assert.equal((html.match(/(?:src|href)\s*=\s*"https?:/g) || []).length, 0, "no external src/href tags");
    assert.equal(/@import|url\(\s*["']?https?:/.test(html), false, "no external CSS imports or urls");
    assert.equal(/<script[^>]+\bsrc=/.test(html), false, "no external scripts");
    const urls = [...new Set([...html.matchAll(/https?:\/\/[^\s'"<>)]+/g)].map((m) => m[0]))].sort();
    assert.deepEqual(urls, ["https://robinhoodchain.blockscout.com"]);

    // Standalone: nothing from the Tracer demo.
    assert.equal(/tracer/i.test(html), false, "no Tracer mentions in the Sentinel page");
    for (const leftover of ["/api/inspect", "/api/burns", "/api/verify", "tab-btn-inspect", "tab-btn-sentinel"]) {
      assert.equal(html.includes(leftover), false, `page does not mention ${leftover}`);
    }

    // Honest scope wording on the page itself.
    assert.match(html, /Not an audit/);
    assert.match(html, /not a safety verdict/i);
    assert.match(html, /What Sentinel does not see/);
    assert.match(html, /Watch mode \(below\) re-checks a saved watch on a schedule/);
    assert.match(html, /not real-time monitoring/);
    assert.match(html, /Checks run on the monitor's schedule \(every few minutes\), not in real time/);
    assert.match(html, /Standard events and owner\(\) only/);
    assert.match(html, /Answers 13 questions/);

    // /index.html serves the same page.
    const alias = await fetch(base + "/index.html");
    assert.equal(alias.status, 200);
    assert.equal(await alias.text(), html);

    const health = await getJson(base + "/api/health");
    assert.equal(health.res.status, 200);
    assert.equal(health.body.ok, true);
    assert.equal(health.body.service, "andtrinx-sentinel");
    assert.equal(health.body.version, "0.1.0");
    assert.equal(health.body.mode, "local");
    assert.ok(health.body.time);

    const usage = await getJson(base + "/api/usage");
    assert.equal(usage.res.status, 200);
    assert.equal(usage.body.mode, "local");
    assert.equal(usage.body.limits, null);
    assert.deepEqual(usage.body.queue, { active: 0, waiting: 0, maxQueue: 0 });

    // Tracer endpoints are not part of this server, and there is no other tool surface.
    assert.equal((await getJson(base + "/api/inspect?address=" + ADDR_A)).res.status, 404);
    assert.equal((await postJson(base + "/api/verify", { txHash: "0x" + "ab".repeat(32) })).res.status, 404);
    assert.equal((await postJson(base + "/api/burns", { address: ADDR_A })).res.status, 404);
    assert.equal((await getJson(base + "/api/nope")).res.status, 404);
  });
});

test("config: Sentinel defaults, --public mode and SENTINEL_* env overrides", () => {
  const local = loadSentinelConfig({}, []);
  assert.equal(local.publicMode, false);
  assert.equal(local.host, "127.0.0.1");
  assert.equal(local.port, 8791);
  assert.equal(local.trustProxy, false);
  assert.equal(local.allowedTokens, null);
  assert.equal(local.limits.heavyPerIp, 0);
  assert.equal(local.limits.dailyScanCap, 0);
  assert.equal(local.limits.maxQueue, 0);
  assert.equal(local.limits.cacheTtlMs, 30_000);

  const pub = loadSentinelConfig({}, ["--public"]);
  assert.equal(pub.publicMode, true);
  assert.equal(pub.host, "0.0.0.0");
  assert.deepEqual({ ...pub.limits }, { ...SENTINEL_PUBLIC_LIMIT_DEFAULTS });
  assert.equal(SENTINEL_PUBLIC_LIMIT_DEFAULTS.dailyScanCap, 60);
  assert.equal(SENTINEL_PUBLIC_LIMIT_DEFAULTS.heavyPerIp, 3);
  assert.equal(SENTINEL_PUBLIC_LIMIT_DEFAULTS.maxQueue, 4);
  assert.equal(SENTINEL_PUBLIC_LIMIT_DEFAULTS.cacheTtlMs, 600_000);

  const env = loadSentinelConfig(
    {
      SENTINEL_DEMO_MODE: "public",
      HOST: "127.0.0.1",
      PORT: "9001",
      TRUST_PROXY: "1",
      SENTINEL_SCANS_PER_IP: "5",
      SENTINEL_SCAN_WINDOW_MIN: "30",
      SENTINEL_DAILY_SCAN_CAP: "80",
      SENTINEL_MAX_QUEUE: "2",
      SENTINEL_QUEUE_WAIT_SEC: "90",
      SENTINEL_CACHE_TTL_SEC: "300",
      SENTINEL_ALLOWED_TOKENS: `${ADDR_B}, ${ADDR_A} ${ADDR_B}`,
    },
    []
  );
  assert.equal(env.publicMode, true);
  assert.equal(env.host, "127.0.0.1");
  assert.equal(env.port, 9001);
  assert.equal(env.trustProxy, true);
  assert.deepEqual(env.allowedTokens, [ADDR_B, ADDR_A]);
  assert.deepEqual(
    { ...env.limits },
    {
      heavyPerIp: 5,
      heavyWindowMs: 30 * 60_000,
      dailyScanCap: 80,
      maxQueue: 2,
      queueWaitMs: 90_000,
      cacheTtlMs: 300_000,
    }
  );

  assert.throws(() => loadSentinelConfig({ SENTINEL_DEMO_MODE: "public", SENTINEL_DAILY_SCAN_CAP: "abc" }, []), /SENTINEL_DAILY_SCAN_CAP/);
  assert.throws(() => loadSentinelConfig({ SENTINEL_ALLOWED_TOKENS: "not-an-address" }, []), /SENTINEL_ALLOWED_TOKENS/);
  assert.throws(() => loadSentinelConfig({ PORT: "70000" }, []), /PORT/);
  assert.throws(() => loadSentinelConfig({ SENTINEL_DEMO_MODE: "public", SENTINEL_SCAN_WINDOW_MIN: "0" }, []), /SENTINEL_SCAN_WINDOW_MIN/);
});

// ---- saved samples -----------------------------------------------------------

test("saved samples: the two real signed Sentinel Traces are listed and served unchanged", async () => {
  assert.deepEqual(
    SENTINEL_SAVED_SAMPLES.map((s) => s.id),
    ["memoria-sentinel-token", "memoria-sentinel-approvals"]
  );
  await withServer({}, async ({ base }) => {
    const list = await getJson(base + "/api/samples");
    assert.equal(list.res.status, 200);
    assert.deepEqual(
      list.body.samples.map((s) => s.id),
      ["memoria-sentinel-token", "memoria-sentinel-approvals"]
    );
    for (const sample of list.body.samples) {
      assert.ok(sample.task && sample.subject && sample.createdAt && sample.summary, `sample metadata for ${sample.id}`);
      assert.equal(sample.agent, "Andtrinx Sentinel");
      assert.equal(sample.subjectType, sample.task === "wallet_approvals" ? "wallet" : "token");
    }
    assert.deepEqual(
      list.body.samples.map((s) => [s.id, s.task]),
      [
        ["memoria-sentinel-token", "token_security_check"],
        ["memoria-sentinel-approvals", "wallet_approvals"],
      ]
    );

    const rawToken = JSON.parse(await readFile(new URL("../traces/sentinel-memoria-token-check.json", import.meta.url), "utf8"));
    const token = await getJson(base + "/api/samples/memoria-sentinel-token");
    assert.equal(token.res.status, 200);
    assert.deepEqual(token.body, rawToken);
    assert.equal(token.body.task, "token_security_check");
    assert.equal(token.body.claims.length, 13);
    assert.equal(token.body.claims.find((c) => c.id === "mint_events_observed").status, "confirmed");
    assert.equal(token.body.claims.find((c) => c.id === "verified_source_available").status, "confirmed");
    assert.equal(token.body.claims.find((c) => c.id === "source_mint_function").status, "failed");
    assert.equal(verifyAttestation(token.body).valid, true);

    const rawWallet = JSON.parse(
      await readFile(new URL("../traces/sentinel-memoria-wallet-approvals.json", import.meta.url), "utf8")
    );
    const wallet = await getJson(base + "/api/samples/memoria-sentinel-approvals");
    assert.equal(wallet.res.status, 200);
    assert.deepEqual(wallet.body, rawWallet);
    assert.equal(wallet.body.task, "wallet_approvals");
    assert.equal(wallet.body.subjectType, "wallet");
    assert.equal(wallet.body.claims.length, 4);
    assert.equal(verifyAttestation(wallet.body).valid, true);

    // Tracer sample ids are not served here.
    assert.equal((await getJson(base + "/api/samples/memoria-inspect")).res.status, 404);
    assert.equal((await getJson(base + "/api/samples/" + encodeURIComponent("../package.json"))).res.status, 404);
  });
});

// ---- jobs --------------------------------------------------------------------

test("local mode: input validation, token + wallet jobs, polling and cached reuse", async () => {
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
      // validation: JSON body and address checks happen before any scan or quota use
      assert.equal((await postJson(base + "/api/sentinel/token", "{not json")).res.status, 400);
      assert.equal((await postJson(base + "/api/sentinel/token", {})).res.status, 400);
      assert.equal((await postJson(base + "/api/sentinel/token", { address: "nope" })).res.status, 400);
      assert.equal((await postJson(base + "/api/sentinel/token", { address: 123 })).res.status, 400);
      assert.equal((await postJson(base + "/api/sentinel/wallet", {})).res.status, 400);
      assert.equal((await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_A })).res.status, 400);
      assert.equal((await postJson(base + "/api/sentinel/wallet", { token: ADDR_A })).res.status, 400);
      assert.equal((await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_A, token: "nope" })).res.status, 400);
      const tooBig = await postJson(base + "/api/sentinel/token", { address: ADDR_A, pad: "x".repeat(20_000) });
      assert.equal(tooBig.res.status, 413);
      assert.equal(tokenCalls.length, 0);
      assert.equal(walletCalls.length, 0);

      const started = await postJson(base + "/api/sentinel/token", { address: ADDR_MIXED });
      assert.equal(started.res.status, 202);
      assert.ok(started.body.id);
      assert.equal(started.body.task, "token_security_check");
      assert.ok(["queued", "running"].includes(started.body.status));
      assert.equal(started.body.trace, undefined);
      assert.equal(started.res.headers.get("location"), "/api/sentinel/jobs/" + started.body.id);
      const done = await pollSentinelJob(base, started.body.id);
      assert.equal(done.status, "done");
      assert.ok(done.startedAt && done.finishedAt);
      assert.equal(done.trace.task, "token_security_check");
      assert.equal(done.trace.subject, ADDR_MIXED_LOWER);
      assert.equal(tokenCalls.length, 1);
      assert.deepEqual(tokenCalls[0], { token: ADDR_MIXED_LOWER, opts: { sign: true } });

      // repeat (lower-case): the finished job is returned with no second scan
      const again = await postJson(base + "/api/sentinel/token", { address: ADDR_MIXED_LOWER });
      assert.equal(again.res.status, 200);
      assert.equal(again.body.id, started.body.id);
      assert.equal(again.body.status, "done");
      assert.equal(again.body.trace.task, "token_security_check");
      assert.equal(tokenCalls.length, 1);

      const walletStarted = await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_MIXED, token: ADDR_B });
      assert.equal(walletStarted.res.status, 202);
      assert.equal(walletStarted.body.task, "wallet_approvals");
      const walletDone = await pollSentinelJob(base, walletStarted.body.id);
      assert.equal(walletDone.status, "done");
      assert.equal(walletDone.trace.task, "wallet_approvals");
      assert.equal(walletDone.trace.subjectType, "wallet");
      assert.equal(walletDone.trace.subject, ADDR_MIXED_LOWER);
      assert.deepEqual(walletCalls, [{ input: { wallet: ADDR_MIXED_LOWER, token: ADDR_B }, opts: { sign: true } }]);

      const walletAgain = await postJson(base + "/api/sentinel/wallet", {
        wallet: ADDR_MIXED_LOWER,
        token: ADDR_B.toUpperCase().replace("0X", "0x"),
      });
      assert.equal(walletAgain.res.status, 200);
      assert.equal(walletAgain.body.id, walletStarted.body.id);
      assert.equal(walletCalls.length, 1);

      // a different token for the same wallet is a different check
      const other = await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_MIXED, token: ADDR_C });
      assert.equal(other.res.status, 202);
      assert.notEqual(other.body.id, walletStarted.body.id);
      assert.equal((await pollSentinelJob(base, other.body.id)).status, "done");
      assert.equal(walletCalls.length, 2);
      assert.deepEqual(walletCalls[1].input, { wallet: ADDR_MIXED_LOWER, token: ADDR_C });

      assert.equal((await getJson(base + "/api/sentinel/jobs/doesnotexist")).res.status, 404);
      assert.equal((await getJson(base + "/api/sentinel/token")).res.status, 404);
      assert.equal((await postJson(base + "/api/sentinel/jobs/" + started.body.id, {})).res.status, 404);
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
      assert.ok(errored.finishedAt);

      // the failed job stays pollable by id, but it is not cached and does not block a retry
      assert.equal((await getJson(base + "/api/sentinel/jobs/" + first.body.id)).body.status, "error");
      fail = false;
      const retry = await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_A, token: ADDR_B });
      assert.equal(retry.res.status, 202);
      assert.notEqual(retry.body.id, first.body.id);
      const done = await pollSentinelJob(base, retry.body.id);
      assert.equal(done.status, "done");
      assert.equal(done.trace.task, "wallet_approvals");
      assert.equal(calls, 2);
    }
  );
});

test("public mode: quota, allowlist, queue, in-flight join, cache TTL and window reset", async () => {
  let clock = Date.UTC(2026, 11, 27, 12, 0, 0);
  const gate = deferred();
  let tokenCalls = 0;
  let walletCalls = 0;
  await withServer(
    {
      publicMode: true,
      allowedTokens: [ADDR_A, ADDR_B],
      now: () => clock,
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
      let usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.mode, "public");
      assert.equal(usage.body.you.liveScansRemaining, 2);
      assert.equal(usage.body.limits.dailyScansRemaining, 10);
      assert.equal(usage.body.limits.liveScansPerVisitor, 2);
      assert.equal(usage.body.limits.dailyScanCap, 10);
      assert.equal(usage.body.limits.oneScanAtATime, true);
      assert.equal(usage.body.limits.queueLength, 1);
      assert.equal(usage.body.limits.cacheTtlSeconds, 60);
      assert.deepEqual(usage.body.limits.allowedTokens, [ADDR_A, ADDR_B]);
      assert.equal(usage.body.limits.dailyResetsAt, "2026-12-28T00:00:00.000Z");

      // token check occupies the single check slot (1 of 2 visitor checks, 1 of 10 daily)
      const first = await postJson(base + "/api/sentinel/token", { address: ADDR_A });
      assert.equal(first.res.status, 202);
      await poll(async () => (await getJson(base + "/api/usage")).body.queue.active === 1);
      usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.you.liveScansRemaining, 1);
      assert.equal(usage.body.limits.dailyScansRemaining, 9);

      // identical request joins the running job: same id, no extra quota, no extra scan
      const join = await postJson(base + "/api/sentinel/token", { address: ADDR_A });
      assert.equal(join.res.status, 202);
      assert.equal(join.body.id, first.body.id);
      assert.equal(tokenCalls, 1);
      usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.you.liveScansRemaining, 1);
      assert.equal(usage.body.limits.dailyScansRemaining, 9);

      // wallet check waits in the queue behind the token check (last visitor unit)
      const wallet = await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_A, token: ADDR_B });
      assert.equal(wallet.res.status, 202);
      usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.you.liveScansRemaining, 0);
      assert.equal(usage.body.queue.waiting, 1);
      assert.equal(usage.body.limits.dailyScansRemaining, 8);

      // visitor quota exhausted: another distinct check is refused with 429
      const refused = await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_B, token: ADDR_B });
      assert.equal(refused.res.status, 429);
      assert.match(refused.body.error, /2 live checks per visitor/);
      assert.ok(Number(refused.res.headers.get("retry-after")) >= 1);
      assert.equal(walletCalls, 0);

      gate.resolve();
      const done = await pollSentinelJob(base, first.body.id);
      assert.equal(done.status, "done");
      assert.equal(done.trace.subject, ADDR_A);
      const walletDone = await pollSentinelJob(base, wallet.body.id);
      assert.equal(walletDone.status, "done");
      assert.equal(walletDone.trace.task, "wallet_approvals");
      assert.equal(walletCalls, 1);
      usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.queue.active, 0);
      assert.equal(usage.body.queue.waiting, 0);

      // a completed job is reused for the cache TTL without quota, even at zero visitor quota
      const cached = await postJson(base + "/api/sentinel/token", { address: ADDR_A });
      assert.equal(cached.res.status, 200);
      assert.equal(cached.body.status, "done");
      assert.equal(cached.body.id, first.body.id);
      assert.equal(cached.body.trace.task, "token_security_check");
      assert.equal(tokenCalls, 1);
      assert.equal((await getJson(base + "/api/usage")).body.you.liveScansRemaining, 0);

      // after the cache TTL and the visitor window pass, the same check runs again in a new job
      clock += 61_000;
      usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.you.liveScansRemaining, 2);
      const fresh = await postJson(base + "/api/sentinel/token", { address: ADDR_A });
      assert.equal(fresh.res.status, 202);
      assert.notEqual(fresh.body.id, first.body.id);
      assert.equal((await pollSentinelJob(base, fresh.body.id)).status, "done");
      assert.equal(tokenCalls, 2);
      usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.you.liveScansRemaining, 1);
      assert.equal(usage.body.limits.dailyScansRemaining, 7);
    }
  );
});

test("public mode: a full queue refuses immediately (503) and refunds quota", async () => {
  const gate = deferred();
  let calls = 0;
  await withServer(
    {
      publicMode: true,
      limits: {
        heavyPerIp: 3,
        heavyWindowMs: 60_000,
        dailyScanCap: 10,
        maxQueue: 1,
        queueWaitMs: 5_000,
        cacheTtlMs: 60_000,
      },
      sentinelTokenFn: async (token) => {
        calls++;
        if (token === ADDR_A) await gate.promise;
        return fakeTrace("token_security_check", token);
      },
    },
    async ({ base }) => {
      const first = await postJson(base + "/api/sentinel/token", { address: ADDR_A });
      assert.equal(first.res.status, 202);
      await poll(async () => (await getJson(base + "/api/usage")).body.queue.active === 1);

      const queued = await postJson(base + "/api/sentinel/token", { address: ADDR_B });
      assert.equal(queued.res.status, 202);
      let usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.queue.waiting, 1);
      assert.equal(usage.body.you.liveScansRemaining, 1);
      assert.equal(usage.body.limits.dailyScansRemaining, 8);

      // third distinct check cannot even wait: refused at once, and its quota is given back
      const refused = await postJson(base + "/api/sentinel/token", { address: ADDR_C });
      assert.equal(refused.res.status, 503);
      assert.match(refused.body.error, /queue is full/);
      assert.equal(refused.res.headers.get("retry-after"), "60");
      usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.you.liveScansRemaining, 1);
      assert.equal(usage.body.limits.dailyScansRemaining, 8);
      assert.equal(calls, 1, "only the running check has started; the queued one is still waiting");
      assert.equal(usage.body.queue.active, 1);
      assert.equal(usage.body.queue.waiting, 1);

      gate.resolve();
      assert.equal((await pollSentinelJob(base, first.body.id)).status, "done");
      assert.equal((await pollSentinelJob(base, queued.body.id)).status, "done");
      usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.you.liveScansRemaining, 1);
      assert.equal(usage.body.limits.dailyScansRemaining, 8);

      // the refused check can now run with the quota it kept
      const retry = await postJson(base + "/api/sentinel/token", { address: ADDR_C });
      assert.equal(retry.res.status, 202);
      assert.equal((await pollSentinelJob(base, retry.body.id)).status, "done");
      usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.you.liveScansRemaining, 0);
      assert.equal(usage.body.limits.dailyScansRemaining, 7);
    }
  );
});

test("public mode: a job that never starts (wait timeout) reports error and refunds quota", async () => {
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

      // fills the single queue slot; 40ms is not enough for it to start while the first check runs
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

test("public mode: daily cap blocks new checks, cached results stay free, and the cap resets at 00:00 UTC", async () => {
  let clock = Date.UTC(2026, 11, 27, 23, 50, 0);
  let calls = 0;
  await withServer(
    {
      publicMode: true,
      now: () => clock,
      limits: {
        heavyPerIp: 0,
        heavyWindowMs: 60_000,
        dailyScanCap: 2,
        maxQueue: 2,
        queueWaitMs: 1_000,
        cacheTtlMs: 60_000,
      },
      sentinelTokenFn: async (token) => {
        calls++;
        return fakeTrace("token_security_check", token);
      },
      sentinelWalletFn: async (input) => {
        calls++;
        return fakeTrace("wallet_approvals", input.wallet, "wallet");
      },
    },
    async ({ base }) => {
      const first = await postJson(base + "/api/sentinel/token", { address: ADDR_A });
      assert.equal(first.res.status, 202);
      const firstDone = await pollSentinelJob(base, first.body.id);
      assert.equal(firstDone.status, "done");

      let usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.limits.dailyScansRemaining, 1);
      assert.equal(usage.body.limits.dailyResetsAt, "2026-12-28T00:00:00.000Z");
      // per-visitor cap is disabled (0) in this test; the UI reads 0 as "unlimited"
      assert.equal(usage.body.you.liveScansRemaining, 0);
      assert.equal(usage.body.you.liveScansResetAt, null);

      const second = await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_A, token: ADDR_B });
      assert.equal(second.res.status, 202);
      assert.equal((await pollSentinelJob(base, second.body.id)).status, "done");
      usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.limits.dailyScansRemaining, 0);

      // cap reached: a new check is refused with 429, including the wallet check
      const blocked = await postJson(base + "/api/sentinel/token", { address: ADDR_C });
      assert.equal(blocked.res.status, 429);
      assert.match(blocked.body.error, /daily live-check budget is used up \(2 checks per UTC day/);
      const blockedWallet = await postJson(base + "/api/sentinel/wallet", { wallet: ADDR_B, token: ADDR_B });
      assert.equal(blockedWallet.res.status, 429);
      assert.ok(Number(blocked.res.headers.get("retry-after")) >= 1);

      // a finished check inside the cache TTL is still available (no quota)
      const cached = await postJson(base + "/api/sentinel/token", { address: ADDR_A });
      assert.equal(cached.res.status, 200);
      assert.equal(cached.body.id, first.body.id);

      // next UTC day: the daily budget resets
      clock = Date.UTC(2026, 11, 28, 0, 0, 1);
      usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.limits.dailyScansRemaining, 2);
      const nextDay = await postJson(base + "/api/sentinel/token", { address: ADDR_C });
      assert.equal(nextDay.res.status, 202);
      assert.equal((await pollSentinelJob(base, nextDay.body.id)).status, "done");
      usage = await getJson(base + "/api/usage");
      assert.equal(usage.body.limits.dailyScansRemaining, 1);
    }
  );
});

test("public mode: TRUST_PROXY uses the forwarded visitor IP; without it the header is ignored", async () => {
  const limits = {
    heavyPerIp: 1,
    heavyWindowMs: 60_000,
    dailyScanCap: 20,
    maxQueue: 2,
    queueWaitMs: 1_000,
    cacheTtlMs: 60_000,
  };
  const tokenFn = async (token) => fakeTrace("token_security_check", token);

  await withServer({ publicMode: true, trustProxy: true, limits, sentinelTokenFn: tokenFn }, async ({ base }) => {
    const visitorA = { "x-andtrinx-visitor-ip": "203.0.113.7" };
    const visitorB = { "x-andtrinx-visitor-ip": "203.0.113.8" };
    const first = await postJson(base + "/api/sentinel/token", { address: ADDR_A }, visitorA);
    assert.equal(first.res.status, 202);
    assert.equal((await pollSentinelJob(base, first.body.id)).status, "done");
    // same visitor, different token: refused (1 live check per visitor)
    const second = await postJson(base + "/api/sentinel/token", { address: ADDR_B }, visitorA);
    assert.equal(second.res.status, 429);
    // another visitor behind the proxy has their own quota
    const other = await postJson(base + "/api/sentinel/token", { address: ADDR_B }, visitorB);
    assert.equal(other.res.status, 202);
    assert.equal((await pollSentinelJob(base, other.body.id)).status, "done");
  });

  await withServer({ publicMode: true, trustProxy: false, limits, sentinelTokenFn: tokenFn }, async ({ base }) => {
    const first = await postJson(base + "/api/sentinel/token", { address: ADDR_A }, { "x-andtrinx-visitor-ip": "203.0.113.7" });
    assert.equal(first.res.status, 202);
    assert.equal((await pollSentinelJob(base, first.body.id)).status, "done");
    // header is not trusted without TRUST_PROXY: the same socket IP is still the visitor
    const second = await postJson(base + "/api/sentinel/token", { address: ADDR_B }, { "x-andtrinx-visitor-ip": "203.0.113.8" });
    assert.equal(second.res.status, 429);
  });
});

// ---- PWA / push assets (same-origin service worker, manifest, icons) ----

test("local mode: serves /sw.js, manifest and icons with safe headers; CSP allows the worker and manifest", async () => {
  await withServer({}, async ({ base }) => {
    const page = await fetch(base + "/");
    const csp = page.headers.get("content-security-policy");
    assert.match(csp, /worker-src 'self'/);
    assert.match(csp, /manifest-src 'self'/);
    assert.match(csp, /connect-src 'self'/);

    const sw = await fetch(base + "/sw.js");
    assert.equal(sw.status, 200);
    assert.match(sw.headers.get("content-type"), /^application\/javascript; charset=utf-8/);
    assert.equal(sw.headers.get("cache-control"), "no-cache");
    assert.equal(sw.headers.get("x-content-type-options"), "nosniff");
    assert.equal(sw.headers.get("service-worker-allowed"), "/");
    const swText = await sw.text();
    assert.match(swText, /addEventListener\("push"/);
    assert.match(swText, /showNotification/);
    assert.match(swText, /notificationclick/);

    const head = await fetch(base + "/sw.js", { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");

    const manifestRes = await fetch(base + "/manifest.webmanifest");
    assert.equal(manifestRes.status, 200);
    assert.match(manifestRes.headers.get("content-type"), /^application\/manifest\+json; charset=utf-8/);
    assert.equal(manifestRes.headers.get("cache-control"), "no-cache");
    const manifest = await manifestRes.json();
    assert.equal(manifest.short_name, "Sentinel");
    assert.equal(manifest.start_url, "/");
    assert.equal(manifest.display, "standalone");
    assert.deepEqual(manifest.icons.map((i) => i.src), ["/icon-192.png", "/icon-512.png"]);

    for (const [path, sig] of [
      ["/icon-192.png", "89504e47"],
      ["/icon-512.png", "89504e47"],
      ["/apple-touch-icon.png", "89504e47"],
    ]) {
      const res = await fetch(base + path);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get("content-type"), "image/png");
      assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString("hex"), sig, path);
    }

    // The page links the manifest and apple-touch-icon; manifest icon URLs match what the server serves.
    const html = await page.text();
    assert.match(html, /<link rel="manifest" href="\/manifest.webmanifest"\s*\/?>/);
    assert.match(html, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png"\s*\/?>/);
  });
});

test("local mode: /api/push/* is a JSON 404 here (push endpoints live on the sentinel-monitor Worker)", async () => {
  await withServer({}, async ({ base }) => {
    for (const [method, path] of [
      ["GET", "/api/push/config"],
      ["POST", "/api/push/register"],
      ["GET", "/api/push/watches"],
      ["POST", "/api/push/test"],
      ["POST", "/api/push/unsubscribe"],
    ]) {
      const res = await fetch(base + path, { method, headers: method === "POST" ? { "content-type": "application/json" } : {}, body: method === "POST" ? "{}" : undefined });
      assert.equal(res.status, 404, `${method} ${path}`);
      const body = await res.json();
      assert.equal(body.ok, false);
      assert.match(body.error, /device alerts are not enabled on this origin/);
    }
  });
});
