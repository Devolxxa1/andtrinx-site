import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CAPABILITY_STATUS_LABELS,
  CONTENT_SCHEMA,
  SITE_STATUSES,
  SITE_STATUS_LABELS,
  SITE_VERSION,
  contentLimits,
  defaultContent,
  loadContentLenient,
  patchContent,
  validateContent,
} from "../src/site-content.mjs";
import { createSiteServer, loadSiteConfig } from "../src/site-server.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PASSWORD = "correct-horse-battery-test";
const ADMIN_HEADER = { "x-requested-with": "andtrinx-site-admin-v1" };
const STRICT_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

// ---- helpers ---------------------------------------------------------------

async function withSite(options, fn) {
  const { setup, ...rest } = options || {};
  const dir = await mkdtemp(join(tmpdir(), "andtrinx-site-"));
  let contentFile = join(dir, "content.json");
  try {
    if (typeof setup === "function") {
      const result = await setup({ dir, contentFile });
      if (result && typeof result.contentFile === "string") contentFile = result.contentFile;
    }
    const server = createSiteServer({ rootDir: ROOT, contentFile, ...rest });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    try {
      await fn({ base: `http://127.0.0.1:${port}`, contentFile, dir, server });
    } finally {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections?.();
      });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function getJson(url, init) {
  const res = await fetch(url, init);
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  return { res, body, text };
}

function postJson(url, body, headers = {}) {
  return getJson(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function putJson(url, body, headers = {}) {
  return getJson(url, {
    method: "PUT",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function login(base, password = PASSWORD, username = "admin", extraHeaders = {}) {
  return postJson(
    `${base}/api/admin/login`,
    { username, password },
    { ...ADMIN_HEADER, ...extraHeaders },
  ).then(({ res, body }) => {
    const setCookie = res.headers.get("set-cookie") || "";
    const cookie = setCookie ? setCookie.split(";")[0] : "";
    return { res, body, setCookie, cookie };
  });
}

function adminHeaders(cookie, extra = {}) {
  return { cookie, ...ADMIN_HEADER, ...extra };
}

function editedContent(mutate) {
  const content = defaultContent();
  if (typeof mutate === "function") mutate(content);
  return content;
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

async function waitFor(predicate, timeoutMs = 2000) {
  const startedAt = Date.now();
  for (;;) {
    if (predicate()) return;
    if (Date.now() - startedAt > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

// ---- content model ---------------------------------------------------------

test("default content validates, carries honest statuses and contains no token details", () => {
  const defaults = defaultContent();
  const result = validateContent(defaults);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(result.errors, []);

  const c = result.content;
  assert.equal(c.countdown.enabled, true);
  assert.equal(c.countdown.label, "PUBLIC REVEAL TARGET");
  assert.equal(c.countdown.date, "2027-01-02T05:00:00.000Z");
  assert.equal(c.links.tracerDemo, "", "Tracer stays unlinked until the owner sets its URL in admin");
  assert.match(c.countdown.note, /not a token launch/i);
  assert.equal(c.notice.enabled, false);

  assert.deepEqual(Object.keys(CAPABILITY_STATUS_LABELS), SITE_STATUSES);
  assert.deepEqual(Object.keys(SITE_STATUS_LABELS), SITE_STATUSES);
  for (const cap of c.capabilities) {
    assert.ok(SITE_STATUSES.includes(cap.status));
    if (cap.status !== "live") assert.ok(cap.note.length > 0, `limited capability ${cap.label} must state its scope`);
  }
  assert.ok(c.capabilities.some((x) => x.status === "limited"), "partial Tracer scopes must be marked limited");
  assert.equal(c.capabilities.length, 7);

  const token = c.roadmap.find((r) => r.name === "ANDTRINX token");
  assert.ok(token);
  assert.equal(token.status, "planned");
  assert.match(token.note, /no contract, no ticker, no date/i);
  assert.ok(c.roadmap.some((r) => r.name === "Sentinel v0.1" && r.status === "in-development"));
  assert.equal(c.links.sentinelDemo, "", "Sentinel demo link stays hidden until it is deployed");

  // No contract address, ticker or guaranteed-return promises anywhere in the shipped defaults.
  const text = JSON.stringify(c);
  assert.doesNotMatch(text, /0x[0-9a-fA-F]{40}/);
  assert.doesNotMatch(text, /\$[A-Z]{2,}\b/);
  assert.doesNotMatch(text, /guaranteed|risk-free|100x|airdrop|presale/i);
  // Every chapter's headline mentions the brand spelled ANDTRINX where relevant.
  assert.match(c.chapters.vision.headline, /VERIFICATION-FIRST/);
  assert.match(c.chapters.tracer.subheadline, /ANDTRINX/);
  // A packaged default must not claim Sentinel is live.
  assert.doesNotMatch(text, /Sentinel[^"]{0,40}status":"live/);
});

test("validateContent normalises text, trims values, ignores unknown keys and canonicalises dates", () => {
  const input = defaultContent();
  input.countdown.date = "2027-02-03T04:05:00+02:00";
  input.countdown.label = "  PUBLIC REVEAL TARGET  ";
  input.notice = { enabled: true, text: "  Tracer demo is live.  ", extra: "ignored" };
  input.links.repo = "  https://github.com/Devolxxa1/andtrinx-tracer  ";
  input.evil = { nested: true };
  input.countdown.extra = "ignored";
  const result = validateContent(input);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.content.countdown.date, "2027-02-03T02:05:00.000Z");
  assert.equal(result.content.countdown.label, "PUBLIC REVEAL TARGET");
  assert.equal(result.content.notice.text, "Tracer demo is live.");
  assert.equal(result.content.links.repo, "https://github.com/Devolxxa1/andtrinx-tracer");
  assert.equal(result.content.evil, undefined);
  assert.equal(result.content.notice.extra, undefined);
  assert.equal(result.content.countdown.extra, undefined);
  assert.deepEqual(result.content.flow.stages.map((s) => s.title), ["INPUT", "INSPECT", "VERIFY", "TRACE"]);
  assert.deepEqual(result.content.flow.outcomes.map((o) => o.title), ["CONFIRMED", "FAILED", "UNVERIFIABLE"]);
});

test("validateContent allows only safe link forms", () => {
  const good = [
    "https://andtrinx-tracer.devolxxa1.workers.dev",
    "https://example.com/path?x=1#frag",
    "http://localhost:8787/demo",
    "http://127.0.0.1:8790/admin",
    "#tracer",
    "/docs/readme",
    "",
  ];
  for (const url of good) {
    const content = defaultContent();
    content.links.docs = url;
    const result = validateContent(content);
    assert.equal(result.ok, true, `${url} should be accepted: ${JSON.stringify(result.errors)}`);
    assert.equal(result.content.links.docs, url);
  }
  const bad = [
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "http://example.com/insecure",
    "https://",
    "//evil.example.com/x",
    "ftp://example.com/file",
    "https://example.com/with space",
    'https://example.com/"quote',
    "https://example.com/<tag>",
    "tel:+123456",
  ];
  for (const url of bad) {
    const content = defaultContent();
    content.links.repo = url;
    const result = validateContent(content);
    assert.equal(result.ok, false, `${url} should be rejected`);
    assert.equal(result.content, null);
    assert.ok(result.errors.some((e) => e.startsWith("links.repo")), JSON.stringify(result.errors));
  }
});

test("validateContent reports field paths for every invalid section", () => {
  const cases = [
    ["non-object input", null, /Content must be a JSON object/],
    ["missing countdown group", (c) => { delete c.countdown; }, /countdown must be an object/],
    ["countdown flag not boolean", (c) => { c.countdown.enabled = "yes"; }, /countdown\.enabled must be true or false/],
    ["empty countdown label", (c) => { c.countdown.label = "   "; }, /countdown\.label is required/],
    ["long countdown label", (c) => { c.countdown.label = "x".repeat(61); }, /countdown\.label must be at most 60 characters/],
    ["bad date", (c) => { c.countdown.date = "next Tuesday"; }, /countdown\.date must be an ISO date/],
    ["out-of-range date", (c) => { c.countdown.date = "1999-01-01T00:00:00Z"; }, /countdown\.date must be an ISO date/],
    ["long note", (c) => { c.countdown.note = "x".repeat(201); }, /countdown\.note must be at most 200 characters/],
    ["empty problem headline", (c) => { c.chapters.problem.headline = ""; }, /chapters\.problem\.headline is required/],
    ["missing vision group", (c) => { delete c.chapters.vision; }, /chapters\.vision must be an object/],
    ["long principle", (c) => { c.chapters.vision.principle = "x".repeat(161); }, /chapters\.vision\.principle must be at most 160 characters/],
    ["long tagline", (c) => { c.chapters.close.tagline = "x".repeat(61); }, /chapters\.close\.tagline must be at most 60 characters/],
    ["wrong stage count", (c) => { c.flow.stages = c.flow.stages.slice(0, 3); }, /flow\.stages must contain exactly 4 stages/],
    ["wrong outcome count", (c) => { c.flow.outcomes = [...c.flow.outcomes, { title: "EXTRA", text: "x" }]; }, /flow\.outcomes must contain exactly 3 result categories/],
    ["empty stage title", (c) => { c.flow.stages[1].title = ""; }, /flow\.stages\[1\]\.title is required/],
    ["invalid capability status", (c) => { c.capabilities[0].status = "audited"; }, /capabilities\[0\]\.status must be one of: live, limited, in-development, planned/],
    ["empty capability label", (c) => { c.capabilities[2].label = ""; }, /capabilities\[2\]\.label is required/],
    ["too many capabilities", (c) => { c.capabilities = Array.from({ length: 13 }, (_, i) => ({ label: `Cap ${i}`, status: "planned", note: "" })); }, /capabilities may list at most 12 items/],
    ["capabilities not array", (c) => { c.capabilities = {}; }, /capabilities must be an array/],
    ["invalid roadmap status", (c) => { c.roadmap[1].status = "soon"; }, /roadmap\[1\]\.status must be one of/],
    ["empty roadmap name", (c) => { c.roadmap[0].name = " "; }, /roadmap\[0\]\.name is required/],
    ["long roadmap note", (c) => { c.roadmap[0].note = "x".repeat(241); }, /roadmap\[0\]\.note must be at most 240 characters/],
    ["too many roadmap items", (c) => { c.roadmap = Array.from({ length: 17 }, (_, i) => ({ name: `R${i}`, status: "planned", note: "" })); }, /roadmap may list at most 16 items/],
  ];
  for (const [name, mutate, pattern] of cases) {
    let input = null;
    if (typeof mutate === "function") {
      input = defaultContent();
      mutate(input);
    }
    const result = validateContent(input);
    assert.equal(result.ok, false, `${name} should be rejected`);
    assert.equal(result.content, null, `${name} should not return content`);
    assert.ok(result.errors.some((e) => pattern.test(e)), `${name}: ${JSON.stringify(result.errors)}`);
  }
  assert.deepEqual(Object.keys(contentLimits()).sort(), [
    "capabilityLabel", "capabilityNote", "headline", "label", "maxCapabilities", "maxRoadmap", "note",
    "principle", "roadmapName", "roadmapNote", "short", "support", "tagline", "url",
  ]);
});

test("loadContentLenient merges partial files and falls back safely", () => {
  const partial = loadContentLenient({ countdown: { note: "Custom note only." } });
  assert.deepEqual(partial.errors, []);
  assert.equal(partial.content.countdown.note, "Custom note only.");
  assert.equal(partial.content.countdown.label, "PUBLIC REVEAL TARGET");
  assert.equal(partial.content.countdown.date, "2027-01-02T05:00:00.000Z");
  assert.equal(partial.content.capabilities.length, 7);

  const chaptersOnly = loadContentLenient({ chapters: { close: { tagline: "EVIDENCE FIRST." } } });
  assert.deepEqual(chaptersOnly.errors, []);
  assert.equal(chaptersOnly.content.chapters.close.tagline, "EVIDENCE FIRST.");
  assert.equal(chaptersOnly.content.chapters.problem.headline, "CRYPTO IS FULL OF CLAIMS.");

  const badLink = loadContentLenient({ links: { repo: "javascript:alert(1)" } });
  assert.ok(badLink.errors.some((e) => /links\.repo/.test(e)));
  assert.equal(badLink.content.links.repo, "https://github.com/Devolxxa1/andtrinx-tracer", "invalid files fall back to defaults");

  for (const raw of [null, "text", 42, [], undefined]) {
    const fallback = loadContentLenient(raw);
    assert.ok(fallback.errors.length > 0);
    assert.deepEqual(fallback.content, defaultContent());
  }

  const normalised = loadContentLenient({ countdown: { date: "2027-03-04T05:06:00+01:00" } });
  assert.deepEqual(normalised.errors, []);
  assert.equal(normalised.content.countdown.date, "2027-03-04T04:06:00.000Z");
});

test("patchContent merges partial patches without mutating the current content", () => {
  const current = defaultContent();
  const snapshot = JSON.stringify(current);

  const countdownPatch = patchContent(current, { countdown: { enabled: false } });
  assert.equal(countdownPatch.ok, true, JSON.stringify(countdownPatch.errors));
  assert.equal(countdownPatch.content.countdown.enabled, false);
  assert.equal(countdownPatch.content.countdown.label, "PUBLIC REVEAL TARGET");
  assert.equal(countdownPatch.content.chapters.problem.headline, current.chapters.problem.headline);

  const chapterPatch = patchContent(current, { chapters: { close: { tagline: "A NEW TAGLINE." } } });
  assert.equal(chapterPatch.ok, true, JSON.stringify(chapterPatch.errors));
  assert.equal(chapterPatch.content.chapters.close.tagline, "A NEW TAGLINE.");
  assert.equal(chapterPatch.content.chapters.problem.transition, "LESS GUESSING. MORE EVIDENCE.");

  const linkPatch = patchContent(current, { links: { sentinelDemo: "https://example.com/sentinel" } });
  assert.equal(linkPatch.ok, true);
  assert.equal(linkPatch.content.links.sentinelDemo, "https://example.com/sentinel");
  assert.equal(linkPatch.content.links.tracerDemo, current.links.tracerDemo);

  const listPatch = patchContent(current, { capabilities: [{ label: "Only one", status: "limited", note: "Scoped." }] });
  assert.equal(listPatch.ok, true);
  assert.equal(listPatch.content.capabilities.length, 1);

  assert.equal(JSON.stringify(current), snapshot, "current content must not be mutated");

  const badPatch = patchContent(current, { chapters: { problem: { headline: "" } } });
  assert.equal(badPatch.ok, false);
  assert.ok(badPatch.errors.some((e) => /chapters\.problem\.headline/.test(e)));

  const badFlow = patchContent(current, { flow: { stages: [] } });
  assert.equal(badFlow.ok, false);
  assert.ok(badFlow.errors.some((e) => /flow\.stages/.test(e)));

  assert.equal(patchContent(current, null).ok, false);
  assert.equal(patchContent(current, []).ok, false);
  assert.equal(patchContent(current, "nope").ok, false);
  assert.equal(patchContent(current, { unknown: 1 }).ok, true, "unknown keys are ignored");
});

// ---- config ----------------------------------------------------------------

test("loadSiteConfig reads flags and env with safe defaults", () => {
  const defaults = loadSiteConfig({}, []);
  assert.equal(defaults.publicMode, false);
  assert.equal(defaults.host, "127.0.0.1");
  assert.equal(defaults.port, 8790);
  assert.equal(defaults.trustProxy, false);
  assert.equal(defaults.adminUser, "admin");
  assert.equal(defaults.adminPassword, "");
  assert.equal(defaults.sessionHours, 12);
  assert.equal(defaults.sessionSecret, "");
  assert.equal(defaults.github, null);
  assert.match(defaults.contentFile.replace(/\\/g, "/"), /\/site\/content\.json$/);

  const publicFlag = loadSiteConfig({}, ["--public"]);
  assert.equal(publicFlag.publicMode, true);
  assert.equal(publicFlag.host, "0.0.0.0");

  const publicEnv = loadSiteConfig({ SITE_MODE: "public", PORT: "9000", HOST: "0.0.0.0", TRUST_PROXY: "1" });
  assert.equal(publicEnv.publicMode, true);
  assert.equal(publicEnv.port, 9000);
  assert.equal(publicEnv.trustProxy, true);

  assert.throws(() => loadSiteConfig({ PORT: "abc" }, []), /PORT must be an integer/);
  assert.throws(() => loadSiteConfig({ PORT: "70000" }, []), /PORT must be an integer/);
  assert.throws(() => loadSiteConfig({ SITE_ADMIN_PASSWORD: "short" }, []), /at least 10 characters/);
  assert.throws(() => loadSiteConfig({ SITE_ADMIN_USER: "u".repeat(65) }, []), /SITE_ADMIN_USER must be at most 64/);
  assert.throws(() => loadSiteConfig({ SITE_SESSION_HOURS: "0" }, []), /SITE_SESSION_HOURS must be an integer/);
  assert.throws(() => loadSiteConfig({ SITE_SESSION_SECRET: "too-short" }, []), /SITE_SESSION_SECRET must be at least 32/);
  assert.equal(loadSiteConfig({ SITE_SESSION_SECRET: "s".repeat(32) }, []).sessionSecret, "s".repeat(32));

  const admin = loadSiteConfig({ SITE_ADMIN_PASSWORD: PASSWORD, SITE_ADMIN_USER: " owner " }, []);
  assert.equal(admin.adminPassword, PASSWORD);
  assert.equal(admin.adminUser, "owner");

  const gh = loadSiteConfig({ SITE_GITHUB_TOKEN: "ghp_example", SITE_GITHUB_PATH: "/site/content.json" }, []);
  assert.deepEqual(gh.github, {
    token: "ghp_example",
    repo: "Devolxxa1/andtrinx-tracer",
    branch: "main",
    path: "site/content.json",
  });
  assert.equal(loadSiteConfig({ SITE_GITHUB_TOKEN: "   " }, []).github, null);
  assert.throws(() => loadSiteConfig({ SITE_GITHUB_TOKEN: "t", SITE_GITHUB_REPO: "not-a-repo" }, []), /SITE_GITHUB_REPO/);
  assert.throws(() => loadSiteConfig({ SITE_GITHUB_TOKEN: "t", SITE_GITHUB_PATH: "../escape.json" }, []), /SITE_GITHUB_PATH/);
});

// ---- static pages + brand assets --------------------------------------------

test("homepage, admin page and assets are served from a fixed allow-list with a strict CSP", async () => {
  await withSite({}, async ({ base }) => {
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    assert.equal(home.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(home.headers.get("cache-control"), "no-store");
    assert.equal(home.headers.get("content-security-policy"), STRICT_CSP);
    assert.equal(home.headers.get("x-content-type-options"), "nosniff");
    assert.equal(home.headers.get("referrer-policy"), "no-referrer");
    assert.equal(home.headers.get("x-frame-options"), "DENY");
    assert.match(home.headers.get("permissions-policy"), /camera=\(\), microphone=\(\), geolocation=\(\)/);
    const html = await home.text();
    assert.match(html, /<title>ANDTRINX — See the evidence\.<\/title>/);
    assert.match(html, /<script src="\/site\/scene\.js" defer><\/script>/);
    assert.match(html, /<script src="\/site\/app\.js" defer><\/script>/);
    assert.match(html, /<link rel="stylesheet" href="\/site\/site\.css">/);
    assert.match(html, /id="intro-enter"/);
    assert.match(html, /SEE THE EVIDENCE\./);
    // No inline scripts, inline style attributes or third-party resources (CSP forbids them).
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);
    assert.doesNotMatch(html, /\sstyle="/i);
    assert.doesNotMatch(html, /\son[a-z]+="/i);
    // No third-party scripts, styles, fonts or images; external hrefs are only the documented CTAs.
    assert.doesNotMatch(html, /<(?:script|link|img)\b[^>]*\b(?:src|href)="(?:https?:)?\/\//i);
    assert.doesNotMatch(html, /(?:src|href)="\/\//i);
    const externalHrefs = [...html.matchAll(/\bhref="(https?:\/\/[^"]+)"/gi)].map((m) => m[1]);
    const allowedExternal = (u) =>
      u === "https://andtrinx-tracer.devolxxa1.workers.dev" || u.startsWith("https://github.com/Devolxxa1/andtrinx-tracer");
    assert.deepEqual(externalHrefs.filter((u) => !allowedExternal(u)), [], "only documented external CTAs are linked");
    assert.ok(externalHrefs.length >= 1);
    assert.equal((html.match(/<h1\b/gi) || []).length >= 1, true);

    const admin = await fetch(`${base}/admin`);
    assert.equal(admin.status, 200);
    assert.equal(admin.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(admin.headers.get("content-security-policy"), STRICT_CSP);
    const adminHtml = await admin.text();
    assert.match(adminHtml, /<title>ANDTRINX — Site Admin<\/title>/);
    assert.match(adminHtml, /<meta name="robots" content="noindex, nofollow">/);
    assert.match(adminHtml, /<script src="\/site\/admin\.js" defer><\/script>/);
    assert.doesNotMatch(adminHtml, /<script(?![^>]*\bsrc=)[^>]*>/i);
    assert.doesNotMatch(adminHtml, /\sstyle="/i);
    assert.doesNotMatch(adminHtml, /\son[a-z]+="/i);
    assert.equal((await fetch(`${base}/admin/`)).status, 200);

    const assets = [
      ["/site/fonts.css", "text/css; charset=utf-8", "public, max-age=86400"],
      ["/site/site.css", "text/css; charset=utf-8", "no-cache"],
      ["/site/scene.js", "text/javascript; charset=utf-8", "no-cache"],
      ["/site/app.js", "text/javascript; charset=utf-8", "no-cache"],
      ["/site/admin.css", "text/css; charset=utf-8", "no-cache"],
      ["/site/admin.js", "text/javascript; charset=utf-8", "no-cache"],
      ["/site/brand/andtrinx-logo.png", "image/png", "public, max-age=600"],
      ["/site/brand/tracer-icon.png", "image/png", "public, max-age=600"],
    ];
    for (const [path, type, cache] of assets) {
      const res = await fetch(base + path);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get("content-type"), type, path);
      assert.equal(res.headers.get("cache-control"), cache, path);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff", path);
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.ok(bytes.length > 1000, `${path} should not be empty`);
    }

    const fonts = await (await fetch(`${base}/site/fonts.css`)).text();
    for (const family of ["Space Grotesk", "Inter", "JetBrains Mono"]) {
      assert.ok(fonts.includes(family), `embedded font ${family} should be present`);
    }
    assert.match(fonts, /data:font\/woff2;base64,/);
    assert.doesNotMatch(fonts, /https?:\/\//, "fonts must be self-hosted, never fetched from a CDN");

    for (const sheet of ["/site/site.css", "/site/admin.css"]) {
      const css = await (await fetch(base + sheet)).text();
      assert.doesNotMatch(css, /@import|url\(\s*["']?https?:/i, `${sheet} must not pull external assets`);
      // Palette rule (after removing comments): no purple / violet / magenta / neon hues in the CSS.
      const cssCode = css.replace(/\/\*[\s\S]*?\*\//g, "");
      assert.doesNotMatch(cssCode, /purple|violet|magenta|rainbow|neon/i, sheet);
      for (const hex of cssCode.match(/#[0-9a-fA-F]{6}\b/g) || []) {
        const r = parseInt(hex.slice(1, 3), 16) / 255;
        const g = parseInt(hex.slice(3, 5), 16) / 255;
        const b = parseInt(hex.slice(5, 7), 16) / 255;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const lightness = (max + min) / 2;
        const delta = max - min;
        if (delta < 0.08) continue; // neutral / grey / chrome
        const sat = delta / (1 - Math.abs(2 * lightness - 1));
        if (sat < 0.25) continue;
        let hue;
        if (max === r) hue = 60 * (((g - b) / delta) % 6);
        else if (max === g) hue = 60 * ((b - r) / delta + 2);
        else hue = 60 * ((r - g) / delta + 4);
        if (hue < 0) hue += 360;
        assert.ok(!(hue >= 235 && hue <= 335), `palette rule: ${sheet} uses ${hex} in the purple/magenta hue range (${Math.round(hue)}°)`);
      }
    }

    const robots = await fetch(`${base}/robots.txt`);
    assert.equal(robots.status, 200);
    assert.match(robots.headers.get("content-type"), /^text\/plain/);
    const robotsText = await robots.text();
    assert.match(robotsText, /Disallow: \/admin/);

    const favicon = await fetch(`${base}/favicon.ico`);
    assert.equal(favicon.status, 204);

    const head = await fetch(`${base}/`, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");

    const postHome = await fetch(`${base}/`, { method: "POST" });
    assert.equal(postHome.status, 405);
    assert.equal(postHome.headers.get("allow"), "GET, HEAD");
  });
});

test("brand PNGs are byte-identical to the owner-supplied files", async () => {
  const pairs = [
    ["web/site/brand/andtrinx-logo.png", "brand/assets/andtrinx-mark-transparent.png"],
    ["web/site/brand/tracer-icon.png", "brand/assets/tracer-avatar.png"],
  ];
  for (const [sitePath, brandPath] of pairs) {
    const [siteBytes, brandBytes] = await Promise.all([readFile(join(ROOT, sitePath)), readFile(join(ROOT, brandPath))]);
    assert.ok(brandBytes.length > 1000, brandPath);
    assert.equal(Buffer.compare(siteBytes, brandBytes), 0, `${sitePath} must match ${brandPath} byte for byte`);
  }
});

test("the site server stays separate from the Tracer and Sentinel demos", async () => {
  await withSite({}, async ({ base }) => {
    const notHere = [
      "/api/inspect",
      "/api/verify",
      "/api/sentinel/scan",
      "/api/sentinel/jobs/abc",
      "/api/trace",
      "/sentinel",
      "/sentinel/",
      "/tracer",
      "/src/site-server.mjs",
      "/package.json",
      "/site/../src/site-server.mjs",
      "/site/%2e%2e/%2e%2e/package.json",
      "/site/brand/",
      "/site/brand/../../package.json",
      "/web/site/index.html",
      "/site/admin.html",
    ];
    for (const path of notHere) {
      const res = await fetch(base + path);
      assert.equal(res.status, 404, `${path} must not be served`);
      if (path.startsWith("/api/")) {
        assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
        assert.deepEqual(await res.json(), { error: "Not found." });
      } else {
        assert.equal(await res.text(), "Not found.");
      }
    }
  });
});

// ---- health + public content ------------------------------------------------

test("health and public content endpoints respond with truthful defaults", async () => {
  await withSite({}, async ({ base }) => {
    const health = await getJson(`${base}/api/health`);
    assert.equal(health.res.status, 200);
    assert.equal(health.res.headers.get("cache-control"), "no-store");
    assert.equal(health.body.ok, true);
    assert.equal(health.body.service, "andtrinx-site");
    assert.equal(health.body.version, SITE_VERSION);
    assert.equal(health.body.mode, "local");
    assert.ok(!Number.isNaN(Date.parse(health.body.time)));

    const content = await getJson(`${base}/api/content`);
    assert.equal(content.res.status, 200);
    assert.equal(content.body.ok, true);
    assert.equal(content.body.schema, CONTENT_SCHEMA);
    assert.equal(content.body.updatedAt, null);
    assert.equal(content.body.content.countdown.label, "PUBLIC REVEAL TARGET");
    assert.equal(content.body.content.countdown.date, "2027-01-02T00:00:00-05:00");
    assert.equal(new Date(content.body.content.countdown.date).toISOString(), "2027-01-02T05:00:00.000Z");
    assert.equal(content.body.content.links.tracerDemo, "", "no Run Tracer link until the owner sets one");
    assert.equal(content.body.content.links.sentinelDemo, "");
    assert.equal(content.body.storage, undefined, "public endpoint must not expose admin internals");

    const missing = await getJson(`${base}/api/admin/content`);
    assert.equal(missing.res.status, 503);
    assert.match(missing.body.error, /Admin is disabled/);
  });

  await withSite({ publicMode: true, trustProxy: true }, async ({ base }) => {
    const health = await getJson(`${base}/api/health`);
    assert.equal(health.body.mode, "public");
  });
});

// ---- admin disabled ---------------------------------------------------------

test("admin is locked (503) when SITE_ADMIN_PASSWORD is not set", async () => {
  await withSite({}, async ({ base }) => {
    const session = await getJson(`${base}/api/admin/session`);
    assert.equal(session.res.status, 200);
    assert.deepEqual(session.body, { ok: true, configured: false, authenticated: false, user: null, storage: null });

    const wrongLogin = await login(base, "anything-longer");
    assert.equal(wrongLogin.res.status, 503);
    assert.match(wrongLogin.body.error, /Admin is disabled/);
    assert.equal(wrongLogin.setCookie, "");

    const put = await putJson(`${base}/api/admin/content`, defaultContent(), ADMIN_HEADER);
    assert.equal(put.res.status, 503);

    const patch = await getJson(`${base}/api/admin/content`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...ADMIN_HEADER },
      body: JSON.stringify({ countdown: { enabled: false } }),
    });
    assert.equal(patch.res.status, 503);

    // The public homepage still loads and the page itself explains how to enable admin.
    const page = await fetch(`${base}/admin`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /SITE_ADMIN_PASSWORD/);
  });
});

// ---- login, session, cookie flags -------------------------------------------

test("login requires the admin header, rejects bad credentials and sets a strict HttpOnly cookie", async () => {
  await withSite({ adminPassword: PASSWORD }, async ({ base }) => {
    const noHeader = await postJson(`${base}/api/admin/login`, { username: "admin", password: PASSWORD });
    assert.equal(noHeader.res.status, 403);
    assert.match(noHeader.body.error, /admin page/);

    const wrongPass = await login(base, "not-the-password");
    assert.equal(wrongPass.res.status, 401);
    assert.deepEqual(wrongPass.body, { error: "Wrong username or password." });
    assert.equal(wrongPass.setCookie, "");

    const wrongUser = await login(base, PASSWORD, "root");
    assert.equal(wrongUser.res.status, 401);
    assert.match(wrongUser.body.error, /Wrong username or password/);

    const notJson = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "content-type": "text/plain", ...ADMIN_HEADER },
      body: "username=admin&password=whatever",
    });
    assert.equal(notJson.status, 415);
    assert.match((await notJson.json()).error, /application\/json/);

    const notObject = await postJson(`${base}/api/admin/login`, JSON.stringify("just a string"), ADMIN_HEADER);
    assert.equal(notObject.res.status, 400);
    assert.match(notObject.body.error, /JSON object/);

    const tooBig = await postJson(`${base}/api/admin/login`, { username: "admin", password: "x".repeat(3000) }, ADMIN_HEADER);
    assert.equal(tooBig.res.status, 413);

    const ok = await login(base);
    assert.equal(ok.res.status, 200);
    assert.deepEqual(ok.body, {
      ok: true,
      user: "admin",
      storage: {
        durable: false,
        mode: "local",
        github: null,
        note: "Saved to this server's disk only (site/content.json). A free hosted instance resets its disk on restart or redeploy — set SITE_GITHUB_TOKEN for durable saves, and use Export JSON as a backup.",
      },
    });
    assert.match(ok.setCookie, /^andtrinx_admin=v1\.\d+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+; /);
    assert.match(ok.setCookie, /; Path=\//);
    assert.match(ok.setCookie, /; HttpOnly/);
    assert.match(ok.setCookie, /; SameSite=Strict/);
    assert.match(ok.setCookie, /; Max-Age=43200/);
    assert.doesNotMatch(ok.setCookie, /; Secure/, "plain HTTP local dev cannot set Secure");

    const anon = await getJson(`${base}/api/admin/session`);
    assert.deepEqual(anon.body, { ok: true, configured: true, authenticated: false, user: null, storage: null });

    const authed = await getJson(`${base}/api/admin/session`, { headers: { cookie: ok.cookie } });
    assert.equal(authed.body.authenticated, true);
    assert.equal(authed.body.user, "admin");
    assert.equal(authed.body.storage.mode, "local");

    const forged = await getJson(`${base}/api/admin/session`, { headers: { cookie: ok.cookie.replace(/.$/, (ch) => (ch === "A" ? "B" : "A")) } });
    assert.equal(forged.body.authenticated, false, "tampered cookie must not authenticate");

    const noCookie = await getJson(`${base}/api/admin/content`);
    assert.equal(noCookie.res.status, 401);
    assert.equal(noCookie.body.error, "Sign in to continue.");

    const adminContent = await getJson(`${base}/api/admin/content`, { headers: { cookie: ok.cookie } });
    assert.equal(adminContent.res.status, 200);
    assert.equal(adminContent.body.content.countdown.label, "PUBLIC REVEAL TARGET");
    assert.equal(adminContent.body.updatedAt, null);
    assert.equal(adminContent.body.storage.mode, "local");
    assert.deepEqual(adminContent.body.meta.statuses, ["live", "limited", "in-development", "planned"]);
    assert.equal(adminContent.body.meta.capabilityLabels.live, "AVAILABLE");
    assert.equal(adminContent.body.meta.roadmapLabels.live, "LIVE");
    assert.equal(adminContent.body.meta.limits.maxCapabilities, 12);
    assert.equal(adminContent.body.meta.saveHeader, "andtrinx-site-admin-v1");
  });
});

test("cookies get the Secure flag behind an HTTPS proxy and honour SITE_ADMIN_USER", async () => {
  await withSite({ adminPassword: PASSWORD, adminUser: "owner", trustProxy: true }, async ({ base }) => {
    const plain = await login(base, PASSWORD, "owner");
    assert.equal(plain.res.status, 200);
    assert.doesNotMatch(plain.setCookie, /; Secure/);

    const https = await login(base, PASSWORD, "owner", { "x-forwarded-proto": "https" });
    assert.equal(https.res.status, 200);
    assert.match(https.setCookie, /; Secure/);
    assert.equal(https.body.user, "owner");

    const publicPage = await fetch(`${base}/admin`);
    assert.equal(publicPage.headers.get("content-security-policy"), STRICT_CSP);
  });
});

// ---- saving content ---------------------------------------------------------

test("PUT validates, saves to disk and the public API serves the saved content across a restart", async () => {
  await withSite({ adminPassword: PASSWORD }, async ({ base, contentFile }) => {
    const { cookie } = await login(base);

    const noHeader = await putJson(`${base}/api/admin/content`, defaultContent(), { cookie });
    assert.equal(noHeader.res.status, 403);

    const wrongHeader = await putJson(`${base}/api/admin/content`, defaultContent(), { cookie, "x-requested-with": "something-else" });
    assert.equal(wrongHeader.res.status, 403);

    const noCookie = await putJson(`${base}/api/admin/content`, defaultContent(), ADMIN_HEADER);
    assert.equal(noCookie.res.status, 401);

    const notJson = await fetch(`${base}/api/admin/content`, {
      method: "PUT",
      headers: { ...adminHeaders(cookie), "content-type": "text/plain" },
      body: JSON.stringify(defaultContent()),
    });
    assert.equal(notJson.status, 415);

    const badJson = await putJson(`${base}/api/admin/content`, "{not json", adminHeaders(cookie));
    assert.equal(badJson.res.status, 400);
    assert.match(badJson.body.error, /not valid JSON/);

    const arrayBody = await putJson(`${base}/api/admin/content`, "[]", adminHeaders(cookie));
    assert.equal(arrayBody.res.status, 400);
    assert.match(arrayBody.body.error, /JSON object/);

    const tooBig = await putJson(`${base}/api/admin/content`, { notice: { enabled: true, text: "x".repeat(33000) } }, adminHeaders(cookie));
    assert.equal(tooBig.res.status, 413);
    assert.match(tooBig.body.error, /too large/);

    const invalid = editedContent((c) => {
      c.chapters.problem.headline = "";
      c.capabilities[0].status = "maybe";
    });
    const invalidRes = await putJson(`${base}/api/admin/content`, invalid, adminHeaders(cookie));
    assert.equal(invalidRes.res.status, 400);
    assert.equal(invalidRes.body.error, "Some fields need fixing.");
    assert.ok(invalidRes.body.errors.some((e) => /chapters\.problem\.headline is required/.test(e)));
    assert.ok(invalidRes.body.errors.some((e) => /capabilities\[0\]\.status/.test(e)));
    assert.equal((await getJson(`${base}/api/content`)).body.updatedAt, null, "invalid save must not change anything");

    const edited = editedContent((c) => {
      c.countdown.note = "A product reveal — not a token launch. Edited in test.";
      c.countdown.enabled = true;
      c.chapters.problem.headline = "CLAIMS ARE EVERYWHERE.";
      c.capabilities.push({ label: "Test capability", status: "planned", note: "Not built yet." });
      c.roadmap[0].status = "in-development";
      c.links.sentinelDemo = "https://example.com/sentinel-demo";
      c.notice = { enabled: true, text: "Tracer demo is live — Sentinel demo coming later." };
    });
    const saved = await putJson(`${base}/api/admin/content`, edited, adminHeaders(cookie));
    assert.equal(saved.res.status, 200);
    assert.equal(saved.body.ok, true);
    assert.equal(saved.body.content.countdown.note, edited.countdown.note);
    assert.equal(saved.body.content.chapters.problem.headline, "CLAIMS ARE EVERYWHERE.");
    assert.equal(saved.body.content.capabilities.length, 8);
    assert.equal(saved.body.content.capabilities[7].label, "Test capability");
    assert.equal(saved.body.content.roadmap[0].status, "in-development");
    assert.equal(saved.body.content.links.sentinelDemo, "https://example.com/sentinel-demo");
    assert.deepEqual(saved.body.saved, { local: { ok: true }, github: { configured: false } });
    assert.equal(saved.body.storage.mode, "local");
    assert.equal(saved.body.user, "admin");
    assert.ok(!Number.isNaN(Date.parse(saved.body.updatedAt)));

    const pub = await getJson(`${base}/api/content`);
    assert.equal(pub.body.updatedAt, saved.body.updatedAt);
    assert.equal(pub.body.content.countdown.note, edited.countdown.note);
    assert.equal(pub.body.content.chapters.problem.headline, "CLAIMS ARE EVERYWHERE.");

    const onDisk = JSON.parse(await readFile(contentFile, "utf8"));
    assert.equal(onDisk.schema, CONTENT_SCHEMA);
    assert.equal(typeof onDisk.updatedAt, "string");
    assert.equal(onDisk.countdown.note, edited.countdown.note);
    assert.equal(onDisk.chapters.problem.headline, "CLAIMS ARE EVERYWHERE.");
    assert.equal(onDisk.capabilities.length, 8);
    assert.equal(onDisk.updatedAt, saved.body.updatedAt);

    // A brand-new server instance using the same content file sees the saved edits.
    const second = createSiteServer({ rootDir: ROOT, contentFile });
    second.listen(0, "127.0.0.1");
    await once(second, "listening");
    try {
      const port = second.address().port;
      const again = await getJson(`http://127.0.0.1:${port}/api/content`);
      assert.equal(again.body.updatedAt, saved.body.updatedAt);
      assert.equal(again.body.content.countdown.note, edited.countdown.note);
      assert.equal(again.body.content.roadmap[0].status, "in-development");
    } finally {
      await new Promise((resolve) => {
        second.close(resolve);
        second.closeAllConnections?.();
      });
    }
  });
});

test("PATCH merges partial updates and keeps the rest of the content", async () => {
  await withSite({ adminPassword: PASSWORD }, async ({ base }) => {
    const { cookie } = await login(base);

    const patch1 = await getJson(`${base}/api/admin/content`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...adminHeaders(cookie) },
      body: JSON.stringify({ links: { docs: "https://example.com/docs" } }),
    });
    assert.equal(patch1.res.status, 200);
    assert.equal(patch1.body.content.links.docs, "https://example.com/docs");
    assert.equal(patch1.body.content.links.repo, "https://github.com/Devolxxa1/andtrinx-tracer");
    assert.equal(patch1.body.content.countdown.label, "PUBLIC REVEAL TARGET");

    const patch2 = await getJson(`${base}/api/admin/content`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...adminHeaders(cookie) },
      body: JSON.stringify({ chapters: { close: { tagline: "EVIDENCE, NOT PROMISES." } }, countdown: { enabled: false } }),
    });
    assert.equal(patch2.res.status, 200);
    assert.equal(patch2.body.content.chapters.close.tagline, "EVIDENCE, NOT PROMISES.");
    assert.equal(patch2.body.content.chapters.vision.headline, "A VERIFICATION-FIRST CRYPTO AI AGENT ECOSYSTEM.");
    assert.equal(patch2.body.content.countdown.enabled, false);
    assert.equal(patch2.body.content.links.docs, "https://example.com/docs");

    const patchBad = await getJson(`${base}/api/admin/content`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...adminHeaders(cookie) },
      body: JSON.stringify({ links: { docs: "javascript:alert(1)" } }),
    });
    assert.equal(patchBad.res.status, 400);
    assert.ok(patchBad.body.errors.some((e) => /links\.docs/.test(e)));

    const pub = await getJson(`${base}/api/content`);
    assert.equal(pub.body.content.links.docs, "https://example.com/docs");
    assert.equal(pub.body.content.countdown.enabled, false);
    assert.equal(pub.body.content.chapters.close.tagline, "EVIDENCE, NOT PROMISES.");
  });
});

test("logout clears the cookie and revokes the session token", async () => {
  await withSite({ adminPassword: PASSWORD }, async ({ base }) => {
    const first = await login(base);
    assert.equal(first.res.status, 200);

    const noHeader = await postJson(`${base}/api/admin/logout`, {}, { cookie: first.cookie });
    assert.equal(noHeader.res.status, 403);

    const out = await postJson(`${base}/api/admin/logout`, {}, adminHeaders(first.cookie));
    assert.equal(out.res.status, 200);
    assert.deepEqual(out.body, { ok: true });
    const clearedCookie = out.res.headers.get("set-cookie") || "";
    assert.match(clearedCookie, /^andtrinx_admin=; /);
    assert.match(clearedCookie, /Max-Age=0/);
    assert.match(clearedCookie, /HttpOnly/);
    assert.match(clearedCookie, /SameSite=Strict/);

    const after = await getJson(`${base}/api/admin/session`, { headers: { cookie: first.cookie } });
    assert.equal(after.body.authenticated, false, "revoked token must not work again");
    const contentAfter = await getJson(`${base}/api/admin/content`, { headers: { cookie: first.cookie } });
    assert.equal(contentAfter.res.status, 401);

    const second = await login(base);
    assert.equal(second.res.status, 200);
    assert.notEqual(second.cookie, first.cookie);
    const ok = await getJson(`${base}/api/admin/session`, { headers: { cookie: second.cookie } });
    assert.equal(ok.body.authenticated, true);
  });
});

// ---- rate limiting ----------------------------------------------------------

test("repeated failed sign-ins are rate limited (429 + Retry-After) and recover after the window", async () => {
  let clock = 1_780_000_000_000;
  await withSite(
    { adminPassword: PASSWORD, now: () => clock, loginMaxFailures: 3, loginWindowMs: 60_000 },
    async ({ base }) => {
      for (let i = 0; i < 3; i += 1) {
        const bad = await login(base, "wrong-password-" + i);
        assert.equal(bad.res.status, 401, `attempt ${i + 1}`);
      }
      const limited = await login(base, "wrong-password-again");
      assert.equal(limited.res.status, 429);
      assert.match(limited.body.error, /Too many sign-in attempts/);
      assert.ok(limited.body.retryAfterSeconds > 0 && limited.body.retryAfterSeconds <= 60);
      assert.equal(Number(limited.res.headers.get("retry-after")), limited.body.retryAfterSeconds);
      assert.equal(limited.setCookie, "");

      const blockedEvenWithRightPassword = await login(base);
      assert.equal(blockedEvenWithRightPassword.res.status, 429, "the limit applies before password checking");

      clock += 61_000;
      const recovered = await login(base);
      assert.equal(recovered.res.status, 200);
    },
  );
});

test("proxy mode rate-limits per forwarded visitor IP; local mode ignores forwarded headers", async () => {
  await withSite(
    { adminPassword: PASSWORD, trustProxy: true, loginMaxFailures: 2, loginWindowMs: 60_000 },
    async ({ base }) => {
      const visitorA = { "x-andtrinx-visitor-ip": "203.0.113.10" };
      const visitorB = { "x-andtrinx-visitor-ip": "203.0.113.20" };
      assert.equal((await login(base, "bad-1", "admin", visitorA)).res.status, 401);
      assert.equal((await login(base, "bad-2", "admin", visitorA)).res.status, 401);
      assert.equal((await login(base, "bad-3", "admin", visitorA)).res.status, 429);
      assert.equal((await login(base, "bad-1", "admin", visitorB)).res.status, 401, "visitor B has its own bucket");
      assert.equal((await login(base, PASSWORD, "admin", visitorB)).res.status, 200);
      assert.equal((await login(base, PASSWORD, "admin", visitorA)).res.status, 429, "visitor A is still blocked");
      // x-forwarded-for is only used when the dedicated visitor header is missing.
      const visitorC = { "x-forwarded-for": "198.51.100.7, 10.0.0.1" };
      assert.equal((await login(base, "bad-1", "admin", visitorC)).res.status, 401);
      assert.equal((await login(base, PASSWORD, "admin", visitorC)).res.status, 200);
    },
  );

  await withSite(
    { adminPassword: PASSWORD, trustProxy: false, loginMaxFailures: 2, loginWindowMs: 60_000 },
    async ({ base }) => {
      // Without TRUST_PROXY the headers are ignored, so both attempts share the socket IP bucket.
      assert.equal((await login(base, "bad-1", "admin", { "x-andtrinx-visitor-ip": "203.0.113.10" })).res.status, 401);
      assert.equal((await login(base, "bad-2", "admin", { "x-andtrinx-visitor-ip": "203.0.113.20" })).res.status, 401);
      assert.equal((await login(base, PASSWORD, "admin", { "x-andtrinx-visitor-ip": "203.0.113.30" })).res.status, 429);
    },
  );
});

// ---- GitHub sync ------------------------------------------------------------

function githubFetcher(options = {}) {
  const calls = [];
  const getStatus = options.getStatus ?? 200;
  const putStatus = options.putStatus ?? 200;
  const putBody = options.putBody ?? { commit: { sha: "abcdef1234567890" } };
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET", headers: init.headers, body: init.body });
    if ((init.method || "GET") === "GET") {
      if (options.getDeferred) await options.getDeferred.promise;
      return new Response(JSON.stringify(getStatus === 200 ? { sha: "oldsha123" } : { message: "Not Found" }), {
        status: getStatus,
        headers: { "content-type": "application/json" },
      });
    }
    if (options.onPut) await options.onPut();
    return new Response(JSON.stringify(putBody), { status: putStatus, headers: { "content-type": "application/json" } });
  };
  return { fetchImpl, calls };
}

test("GitHub sync commits the content file and reports durable storage", async () => {
  const gh = githubFetcher();
  const github = { token: "ghp_test_token", repo: "Devolxxa1/andtrinx-tracer", branch: "main", path: "site/content.json" };
  await withSite({ adminPassword: PASSWORD, github, fetchImpl: gh.fetchImpl }, async ({ base, contentFile }) => {
    const { cookie, body: loginBody } = await login(base);
    assert.equal(loginBody.storage.mode, "github");
    assert.equal(loginBody.storage.durable, true);
    assert.deepEqual(loginBody.storage.github, { repo: "Devolxxa1/andtrinx-tracer", branch: "main", path: "site/content.json" });

    const edited = editedContent((c) => {
      c.countdown.note = "A product reveal — not a token launch. GitHub sync test.";
    });
    const saved = await putJson(`${base}/api/admin/content`, edited, adminHeaders(cookie));
    assert.equal(saved.res.status, 200);
    assert.equal(saved.body.ok, true);
    assert.deepEqual(saved.body.saved.local, { ok: true });
    assert.deepEqual(saved.body.saved.github, { configured: true, ok: true, commit: "abcdef1234" });
    assert.equal(saved.body.storage.mode, "github");
    assert.equal(saved.body.storage.durable, true);

    // Call 0 is the startup hydration read; then the save does GET (sha) + PUT (commit).
    assert.equal(gh.calls.length, 3);
    const [hydrateCall, getCall, putCall] = gh.calls;
    assert.equal(hydrateCall.method, "GET");
    assert.equal(hydrateCall.url, "https://api.github.com/repos/Devolxxa1/andtrinx-tracer/contents/site/content.json?ref=main");
    assert.equal(getCall.method, "GET");
    assert.equal(getCall.url, "https://api.github.com/repos/Devolxxa1/andtrinx-tracer/contents/site/content.json?ref=main");
    assert.equal(getCall.headers.authorization, "Bearer ghp_test_token");
    assert.equal(getCall.headers.accept, "application/vnd.github+json");

    assert.equal(putCall.method, "PUT");
    assert.equal(putCall.url, "https://api.github.com/repos/Devolxxa1/andtrinx-tracer/contents/site/content.json");
    assert.equal(putCall.headers.authorization, "Bearer ghp_test_token");
    const payload = JSON.parse(putCall.body);
    assert.equal(payload.message, "Site admin: update site content");
    assert.equal(payload.branch, "main");
    assert.equal(payload.sha, "oldsha123");
    const committedText = Buffer.from(payload.content, "base64").toString("utf8");
    const onDiskText = await readFile(contentFile, "utf8");
    assert.equal(committedText, onDiskText, "GitHub and local copies must be identical");
    assert.equal(JSON.parse(committedText).countdown.note, edited.countdown.note);
    assert.equal(saved.body.content.countdown.note, edited.countdown.note);
  });
});

test("GitHub sync failure keeps the local save and reports the problem", async () => {
  const gh = githubFetcher({ getStatus: 404, putStatus: 422, putBody: { message: "sha mismatch" } });
  const github = { token: "ghp_test_token", repo: "Devolxxa1/andtrinx-tracer", branch: "main", path: "site/content.json" };
  await withSite({ adminPassword: PASSWORD, github, fetchImpl: gh.fetchImpl }, async ({ base, contentFile }) => {
    const { cookie } = await login(base);
    const edited = editedContent((c) => {
      c.chapters.close.tagline = "LOCAL SAVE WINS.";
    });
    const saved = await putJson(`${base}/api/admin/content`, edited, adminHeaders(cookie));
    assert.equal(saved.res.status, 200);
    assert.equal(saved.body.ok, true);
    assert.deepEqual(saved.body.saved.local, { ok: true });
    assert.equal(saved.body.saved.github.configured, true);
    assert.equal(saved.body.saved.github.ok, false);
    assert.match(saved.body.saved.github.error, /GitHub save failed \(HTTP 422\): sha mismatch/);
    assert.equal(JSON.parse(await readFile(contentFile, "utf8")).chapters.close.tagline, "LOCAL SAVE WINS.");
    const pub = await getJson(`${base}/api/content`);
    assert.equal(pub.body.content.chapters.close.tagline, "LOCAL SAVE WINS.");
    // A 404 from the contents API means the file does not exist yet: create it without a sha.
    const putPayload = JSON.parse(gh.calls.find((c) => c.method === "PUT").body);
    assert.equal("sha" in putPayload, false);
  });
});

test("a failed disk write and a failed GitHub sync return 500 and publish nothing", async () => {
  const gh = githubFetcher({ getStatus: 404, putStatus: 500, putBody: { message: "boom" } });
  const github = { token: "ghp_test_token", repo: "Devolxxa1/andtrinx-tracer", branch: "main", path: "site/content.json" };
  await withSite({ adminPassword: PASSWORD, github, fetchImpl: gh.fetchImpl }, async ({ base, contentFile, dir }) => {
    // Make the content path an existing directory so the atomic rename cannot replace it.
    const brokenContentFile = join(dir, "content-as-directory");
    await mkdir(brokenContentFile);
    const server = createSiteServer({ rootDir: ROOT, adminPassword: PASSWORD, github, fetchImpl: gh.fetchImpl, contentFile: brokenContentFile });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const brokenBase = `http://127.0.0.1:${server.address().port}`;
      const { cookie } = await login(brokenBase);
      const edited = editedContent((c) => {
        c.notice = { enabled: true, text: "This save should fail everywhere." };
      });
      const saved = await putJson(`${brokenBase}/api/admin/content`, edited, adminHeaders(cookie));
      assert.equal(saved.res.status, 500);
      assert.match(saved.body.error, /Could not save the content/);
      assert.equal(saved.body.saved.local.ok, false);
      assert.match(saved.body.saved.local.error, /Could not write the content file/);
      assert.equal(saved.body.saved.github.ok, false);
      const pub = await getJson(`${brokenBase}/api/content`);
      assert.equal(pub.body.content.notice.text, "", "failed save must not change public content");
      assert.equal(pub.body.updatedAt, null);
    } finally {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections?.();
      });
    }
    // sanity: the original server in this test still has its own working path
    assert.ok(contentFile.endsWith("content.json"));
    void base;
  });
});

test("GitHub success still publishes when the local disk write fails, and the admin is warned", async () => {
  const gh = githubFetcher();
  const github = { token: "ghp_test_token", repo: "Devolxxa1/andtrinx-tracer", branch: "main", path: "site/content.json" };
  await withSite({ adminPassword: PASSWORD }, async ({ base: _unused, dir }) => {
    const brokenContentFile = join(dir, "content-as-directory");
    await mkdir(brokenContentFile);
    const server = createSiteServer({ rootDir: ROOT, adminPassword: PASSWORD, github, fetchImpl: gh.fetchImpl, contentFile: brokenContentFile });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const { cookie } = await login(base);
      const edited = editedContent((c) => {
        c.notice = { enabled: true, text: "Published from GitHub even though disk failed." };
      });
      const saved = await putJson(`${base}/api/admin/content`, edited, adminHeaders(cookie));
      assert.equal(saved.res.status, 200);
      assert.equal(saved.body.ok, true);
      assert.equal(saved.body.saved.local.ok, false);
      assert.match(saved.body.saved.local.error, /Could not write the content file/);
      assert.deepEqual(saved.body.saved.github, { configured: true, ok: true, commit: "abcdef1234" });
      const pub = await getJson(`${base}/api/content`);
      assert.equal(pub.body.content.notice.text, "Published from GitHub even though disk failed.");
    } finally {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections?.();
      });
    }
  });
});

test("a second save while one is in progress is rejected with 409", async () => {
  const putGate = deferred();
  const putEntered = deferred();
  const gh = githubFetcher({
    onPut: async () => {
      putEntered.resolve();
      await putGate.promise;
    },
  });
  const github = { token: "ghp_test_token", repo: "Devolxxa1/andtrinx-tracer", branch: "main", path: "site/content.json" };
  await withSite({ adminPassword: PASSWORD, github, fetchImpl: gh.fetchImpl }, async ({ base }) => {
    const { cookie } = await login(base);
    const firstBody = editedContent((c) => {
      c.notice = { enabled: true, text: "First save." };
    });
    const firstPromise = putJson(`${base}/api/admin/content`, firstBody, adminHeaders(cookie));
    await putEntered.promise;
    const second = await putJson(
      `${base}/api/admin/content`,
      editedContent((c) => {
        c.notice = { enabled: true, text: "Second save." };
      }),
      adminHeaders(cookie),
    );
    assert.equal(second.res.status, 409);
    assert.match(second.body.error, /already in progress/);
    putGate.resolve();
    const first = await firstPromise;
    assert.equal(first.res.status, 200);
    assert.equal(first.body.content.notice.text, "First save.");
    const pub = await getJson(`${base}/api/content`);
    assert.equal(pub.body.content.notice.text, "First save.");
  });
});

test("on start, the latest committed content is read back from GitHub (durable across restarts)", async () => {
  const github = { token: "ghp_test_token", repo: "Devolxxa1/andtrinx-tracer", branch: "main", path: "site/content.json" };
  const committed = editedContent((c) => {
    c.countdown.note = "Restored from GitHub after restart.";
    c.notice = { enabled: true, text: "Restored notice." };
    c.capabilities[0].status = "limited";
  });
  const doc = { schema: CONTENT_SCHEMA, updatedAt: "2027-01-01T10:00:00.000Z", ...committed };
  const calls = [];
  const fakeGithub = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET", headers: init.headers });
    // GitHub returns base64 wrapped at 60 characters with newlines.
    const base64 = Buffer.from(JSON.stringify(doc, null, 2), "utf8").toString("base64").replace(/(.{60})/g, "$1\n");
    return new Response(JSON.stringify({ type: "file", sha: "abc123", encoding: "base64", content: base64 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  await withSite(
    {
      adminPassword: PASSWORD,
      github,
      fetchImpl: fakeGithub,
      setup: async ({ contentFile }) => {
        // A stale local copy (e.g. disk kept from an older deploy) must not win over GitHub.
        await writeFile(
          contentFile,
          JSON.stringify({ schema: CONTENT_SCHEMA, updatedAt: "2026-01-01T00:00:00.000Z", countdown: { note: "Stale local disk note." } }),
          "utf8",
        );
      },
    },
    async ({ base }) => {
      const pub = await getJson(`${base}/api/content`);
      assert.equal(pub.body.content.countdown.note, "Restored from GitHub after restart.");
      assert.equal(pub.body.content.notice.text, "Restored notice.");
      assert.equal(pub.body.content.capabilities[0].status, "limited");
      assert.equal(pub.body.content.capabilities.length, 7);
      assert.equal(pub.body.updatedAt, "2027-01-01T10:00:00.000Z");
      assert.equal(calls.length, 1);
      assert.equal(calls[0].method, "GET");
      assert.equal(calls[0].url, "https://api.github.com/repos/Devolxxa1/andtrinx-tracer/contents/site/content.json?ref=main");
      assert.equal(calls[0].headers.authorization, "Bearer ghp_test_token");

      const { cookie } = await login(base);
      const admin = await getJson(`${base}/api/admin/content`, { headers: { cookie } });
      assert.equal(admin.body.content.countdown.note, "Restored from GitHub after restart.");
      assert.equal(admin.body.storage.mode, "github");
    },
  );

  // A broken/invalid file in the repo (or a GitHub outage) must never override good local content.
  const invalidDoc = { schema: CONTENT_SCHEMA, links: { repo: "javascript:alert(1)" } };
  const invalidFetcher = async () =>
    new Response(JSON.stringify({ content: Buffer.from(JSON.stringify(invalidDoc)).toString("base64") }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  await withSite(
    {
      adminPassword: PASSWORD,
      github,
      fetchImpl: invalidFetcher,
      setup: async ({ contentFile }) => {
        await writeFile(contentFile, JSON.stringify({ schema: CONTENT_SCHEMA, countdown: { note: "Good local note." } }), "utf8");
      },
    },
    async ({ base }) => {
      const pub = await getJson(`${base}/api/content`);
      assert.equal(pub.body.content.countdown.note, "Good local note.");
      assert.equal(pub.body.content.links.repo, "https://github.com/Devolxxa1/andtrinx-tracer");
    },
  );

  const offlineFetcher = async () => {
    throw new Error("network down");
  };
  await withSite(
    {
      adminPassword: PASSWORD,
      github,
      fetchImpl: offlineFetcher,
      setup: async ({ contentFile }) => {
        await writeFile(contentFile, JSON.stringify({ schema: CONTENT_SCHEMA, countdown: { note: "Offline local note." } }), "utf8");
      },
    },
    async ({ base }) => {
      const pub = await getJson(`${base}/api/content`);
      assert.equal(pub.body.content.countdown.note, "Offline local note.");
      const health = await getJson(`${base}/api/health`);
      assert.equal(health.body.ok, true);
    },
  );
});

// ---- resilience of stored content ------------------------------------------

test("stored content problems fall back to defaults, and valid partial files are merged", async () => {
  // 1. Corrupt JSON on disk → defaults, no crash.
  await withSite(
    {
      setup: async ({ contentFile }) => {
        await writeFile(contentFile, "{ this is not json", "utf8");
      },
    },
    async ({ base }) => {
      const pub = await getJson(`${base}/api/content`);
      assert.equal(pub.res.status, 200);
      assert.equal(pub.body.updatedAt, null);
      assert.equal(pub.body.content.countdown.note, "A product reveal — not a token launch.");
      const health = await getJson(`${base}/api/health`);
      assert.equal(health.body.ok, true);
    },
  );

  // 2. Valid partial file (hand-written) → merged with defaults; invalid updatedAt is ignored.
  await withSite(
    {
      setup: async ({ contentFile }) => {
        await writeFile(contentFile, JSON.stringify({ updatedAt: "not-a-date", countdown: { note: "Hand-edited note." } }), "utf8");
      },
    },
    async ({ base }) => {
      const pub = await getJson(`${base}/api/content`);
      assert.equal(pub.body.updatedAt, null);
      assert.equal(pub.body.content.countdown.note, "Hand-edited note.");
      assert.equal(pub.body.content.countdown.label, "PUBLIC REVEAL TARGET");
      assert.equal(pub.body.content.capabilities.length, 7);
    },
  );

  // 3. File with an unsafe field → defaults instead of publishing the bad value.
  await withSite(
    {
      setup: async ({ contentFile }) => {
        await writeFile(
          contentFile,
          JSON.stringify({ schema: CONTENT_SCHEMA, updatedAt: "2026-12-27T00:00:00.000Z", links: { repo: "javascript:alert(1)" } }),
          "utf8",
        );
      },
    },
    async ({ base }) => {
      const pub = await getJson(`${base}/api/content`);
      assert.equal(pub.body.content.links.repo, "https://github.com/Devolxxa1/andtrinx-tracer");
      assert.equal(pub.body.updatedAt, "2026-12-27T00:00:00.000Z");
    },
  );
});
