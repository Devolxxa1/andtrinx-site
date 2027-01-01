#!/usr/bin/env node
// Copies the public site files from web/site/ into public/ for Vercel's static CDN.
//
// Why a copy instead of serving web/site/ directly: the site's URLs are / and /admin plus
// /site/<asset> (see STATIC_FILES in src/site-server.mjs), while the files live flat in web/site/.
// Vercel publishes `public/` at the domain root, so:
//   web/site/index.html            -> public/index.html        (/ and /index.html)
//   web/site/admin.html            -> public/admin.html        (/admin via cleanUrls)
//   web/site/<css|js>              -> public/site/<css|js>
//   web/site/brand/<png>           -> public/site/brand/<png>
// public/ is generated and git-ignored; the source of truth stays web/site/.

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "web", "site");
const out = join(root, "public");

const PAGES = ["index.html", "admin.html"];
const SITE_ASSETS = ["fonts.css", "site.css", "scene.js", "app.js", "admin.css", "admin.js"];
const BRAND_ASSETS = ["andtrinx-logo.png", "tracer-icon.png"];

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "site", "brand"), { recursive: true });

for (const page of PAGES) {
  cpSync(join(src, page), join(out, page));
}
for (const asset of SITE_ASSETS) {
  cpSync(join(src, asset), join(out, "site", asset));
}
for (const asset of BRAND_ASSETS) {
  cpSync(join(src, "brand", asset), join(out, "site", "brand", asset));
}

// Same robots.txt the server answers at /robots.txt.
writeFileSync(join(out, "robots.txt"), "User-agent: *\nAllow: /\nDisallow: /admin\n", "utf8");

// Touch index.html read so a missing source file fails the build loudly instead of silently.
readFileSync(join(out, "index.html"));

console.log("Vercel static build: public/ ready (" + PAGES.length + " pages, " + (SITE_ASSETS.length + BRAND_ASSETS.length) + " assets + robots.txt).");
