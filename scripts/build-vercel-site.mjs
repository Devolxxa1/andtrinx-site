#!/usr/bin/env node
// Builds the static `public/` directory Vercel's CDN publishes, for whichever app this project runs.
//
// One repo, three Vercel projects (same `vercel.json`, same code):
//   - `andtrinx-site` (default, ANDRINX_APP unset or "site"): main site static assets.
//       web/site/<css|js>          -> public/site/<css|js>
//       web/site/brand/<png>       -> public/site/brand/<png>
//       robots.txt                 -> public/robots.txt
//     The two HTML pages (index.html, admin.html) are NOT copied: vercel.json rewrites `/` and
//     `/admin` to api/index.js so the site server serves them with its own strict CSP headers.
//   - `andtrinx-tracer` (ANDRINX_APP=tracer): the Tracer page is served by api/index.js too (it has
//     inline scripts/styles and its own CSP), so public/ only holds robots.txt.
//   - `andtrinx-sentinel` (ANDRINX_APP=sentinel): same for Sentinel's own separate demo page
//     (web/sentinel/index.html, served by api/index.js); public/ only holds robots.txt.
//
// `public/` is generated and git-ignored; the source of truth stays web/ and web/site/.
// Usage: node scripts/build-vercel-site.mjs  (or npm run build:vercel)
// Tests import buildVercelPublic().

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SITE_ASSETS = ["fonts.css", "site.css", "scene.js", "app.js", "admin.css", "admin.js"];
const BRAND_ASSETS = ["andtrinx-logo.png", "tracer-icon.png"];
const SENTINEL_PWA_ASSETS = ["sw.js", "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png"];
const SITE_ROBOTS = "User-agent: *\nAllow: /\nDisallow: /admin\n";
const TRACER_ROBOTS = "User-agent: *\nAllow: /\n";

/** Which app to build: "tracer", "sentinel", otherwise "site". */
export function appFromEnvValue(value) {
  const v = String(value || "site").trim().toLowerCase();
  if (v === "tracer") return "tracer";
  if (v === "sentinel") return "sentinel";
  return "site";
}

/** Build `public/` under `root` (repo root by default). Returns a short summary. */
export function buildVercelPublic({ root, app = "site" } = {}) {
  const rootDir = resolve(root ?? join(dirname(fileURLToPath(import.meta.url)), ".."));
  const out = join(rootDir, "public");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  if (app === "sentinel") {
    // The Sentinel page is served by api/index.js (web/sentinel/index.html, included in the function).
    // Its service worker, web manifest and PWA icons are plain static files served from the CDN root,
    // so the page can register /sw.js and receive Web Push notifications.
    writeFileSync(join(out, "robots.txt"), TRACER_ROBOTS, "utf8");
    const pwaDir = join(rootDir, "web", "sentinel");
    for (const name of SENTINEL_PWA_ASSETS) cpSync(join(pwaDir, name), join(out, name));
    return { app, pages: 0, assets: SENTINEL_PWA_ASSETS.length, robots: true, pwa: SENTINEL_PWA_ASSETS.slice() };
  }

  if (app === "tracer") {
    // The demo page is served by api/index.js (web/index.html, included in the function).
    writeFileSync(join(out, "robots.txt"), TRACER_ROBOTS, "utf8");
    return { app, pages: 0, assets: 0, robots: true };
  }

  const src = join(rootDir, "web", "site");
  mkdirSync(join(out, "site", "brand"), { recursive: true });
  for (const asset of SITE_ASSETS) {
    cpSync(join(src, asset), join(out, "site", asset));
  }
  for (const asset of BRAND_ASSETS) {
    cpSync(join(src, "brand", asset), join(out, "site", "brand", asset));
  }
  // Fails the build loudly if a source asset or the site page is missing.
  readFileSync(join(src, "index.html"));
  readFileSync(join(src, "admin.html"));

  writeFileSync(join(out, "robots.txt"), SITE_ROBOTS, "utf8");
  return { app: "site", pages: 0, assets: SITE_ASSETS.length + BRAND_ASSETS.length, robots: true };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const app = appFromEnvValue(process.env.ANDRINX_APP);
  const summary = buildVercelPublic({ app });
  if (summary.app === "tracer" || summary.app === "sentinel") {
    console.log(`Vercel static build: public/ ready (${summary.app} page is served by api/index.js + robots.txt).`);
  } else {
    console.log(
      "Vercel static build: public/ ready (" +
        summary.assets +
        " assets + robots.txt; pages are served by api/index.js)."
    );
  }
}
