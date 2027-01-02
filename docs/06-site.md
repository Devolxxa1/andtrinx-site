# ANDTRINX main site and admin — build record, guide and test report

Status: **built and verified locally on 27 Dec 2026 — not deployed yet, no public site URL exists yet.**
The main site is its own service (`src/site-server.mjs`, port 8790). It is **not** the Tracer demo
(`src/web-server.mjs`, 8787) and **not** Sentinel's demo (`src/sentinel-web-server.mjs`, 8791): it only links
out to the live Tracer demo, the repository and the docs.

The site follows the owner's master brief (`ANDTRINX_Hatom_Inspired_Website_Master_Brief.txt`, 27 Dec 2026):
Hatom-level interaction quality, original ANDTRINX identity, a single immersive homepage, an honest
"PUBLIC REVEAL TARGET" countdown and a password-protected admin area so the owner can edit the words,
links, statuses and countdown without touching code.

---

## 1. What was built

| Part | File(s) | Notes |
|---|---|---|
| Site + admin server (zero dependencies) | `src/site-server.mjs` | Serves the page, the admin page, static assets from a fixed allow-list, the public content API and the admin API |
| Content model, defaults, validation | `src/site-content.mjs` | Every editable word/link/status/countdown; hard limits; safe link rules; defaults encode only true statuses |
| Homepage | `web/site/index.html`, `site.css`, `app.js`, `scene.js`, `fonts.css` | Semantic HTML first; canonical URL fallback; zero external requests (fonts embedded as woff2 data URIs, no CDN, no tracker) |
| Brand assets | `web/site/brand/andtrinx-logo.png`, `web/site/brand/tracer-icon.png` | Copied **byte-for-byte** from `brand/assets/andrinx-mark-transparent.png` and `brand/assets/tracer-avatar.png`; never redrawn, recoloured, cropped or regenerated. The artwork in the lockup reads "ANDRINX"; the site's own text always spells **ANDTRINX** |
| Admin UI | `web/site/admin.html`, `admin.css`, `admin.js` | Sign-in view + 8-section editor, no inline scripts/styles (strict CSP) |
| Tests (34) | `test/site-server.test.mjs`, `test/vercel-site.test.mjs`, `test/vercel-tracer.test.mjs` | Content model, config, static allow-list/CSP, brand byte-identity, auth, rate limits, saves, GitHub sync, failures, Vercel adapter + shared-secret sessions, Vercel Tracer app switch/build |
| Deploy files | `render-site.yaml`, `deploy/cloudflare-worker-site.js` | Free Render service `andtrinx-site` + its own free Cloudflare Worker front door |
| Vercel hosting | `vercel.json`, `api/index.js`, `scripts/build-vercel-site.mjs` | One repo, two Vercel projects: `andtrinx-site` (this site, default) and `andtrinx-tracer` (`ANDRINX_APP=tracer`). Static assets come from generated `public/`; `/`, `/admin` and `/api/*` are served by one Node function wrapping the same `src/site-server.mjs` handler (or `src/web-server.mjs` for Tracer) so each app sends its own CSP headers |

### The homepage in one paragraph

A single scroll-driven page with an intro (Ch0) and six chapters: **Problem** ("CRYPTO IS FULL OF
CLAIMS."), **Vision** ("A VERIFICATION-FIRST CRYPTO AI AGENT ECOSYSTEM."), **Tracer** ("MEET TRACER." with
the real Tracer icon and capability tags), **Method** (INPUT / INSPECT / VERIFY / TRACE, plus CONFIRMED /
FAILED / UNVERIFIABLE explained honestly), **Ecosystem** (roadmap with LIVE / IN DEVELOPMENT / PLANNED
labels) and **Close** ("SEE THE EVIDENCE." with the supplied logo and real links). The visual world is an
"Evidence Lattice" drawn by a small hand-rolled Canvas 2D 3D renderer (`scene.js`): a keystone arch, three
gimbal rings and seven radial modules that align, unfold and settle per chapter, with a single active
module for Tracer. No WebGL library, no Three.js, no framework, no build step.

### Motion, accessibility and fallbacks

- Intro: loading progress, "ENTER EXPERIENCE", "Skip intro"; Escape or skip enters immediately. Without
  JavaScript the intro is hidden and the page reads normally.
- Navigation: logo top-left (links to the top), chapter progress ("04 / 06 — THE METHOD"), chapter rail
  and scroll cue; on narrow screens the menu button opens a designed overlay with ECOSYSTEM / TRACER /
  METHOD / ROADMAP plus Close. Keyboard focus styles, Escape closes the menu, focus returns to the button.
- `prefers-reduced-motion: reduce`: no continuous animation; each chapter renders its static state on
  demand and stage text is shown without scroll-pinning tricks.
- Slow/no canvas: a designed SVG + CSS fallback art is shown until the canvas is ready, and if frames stay
  slower than ~88 ms for ~150 frames the renderer switches to the static fallback. Nothing traps the visitor.
- Mobile (390 × 844) has its own layout: the 3D scene sits in a clear top window, chapter copy starts
  below it, method stages and the flow diagram are grouped at the bottom of the pinned panel, and the
  capability / roadmap rows stack.
- No audio exists, so there is no sound toggle. Desktop pointer movement gently tilts the scene; touch
  does not.
- The live demo link points at `https://tracer.devolxxa1.workers.dev` (already live). The Sentinel
  demo link is empty by default so no button appears until that demo is actually deployed; it can be set
  later from the admin page.

### Copy and truth rules baked into the shipped defaults

- Countdown: label "PUBLIC REVEAL TARGET", UTC date `2027-01-02T00:00:00Z`, note "A product reveal — not a
  token launch." It is never described as a token launch and turns into "Target passed" rather than
  counting negative. The admin page warns about this whenever the countdown is edited.
- Tracer capability tags come from real status: **AVAILABLE** for token inspection, burn audit, holder
  distribution and payment verification; **LIMITED SCOPE** for LP-lock checks (Pons graduation only),
  ownership check (`owner()` only) and liquidity checks (market-data-reported pools).
- Roadmap statuses: Tracer v0.1 = **LIVE** (includes the Burn Tracer burn-audit function — not a
  separate agent or row); Sentinel v0.1 = **IN DEVELOPMENT** (CLI + MCP and standalone app built and
  tested; hosted scheduling and device alerts still being finished); Liquidity Guard, Holder Delta
  (on hold — likely a Tracer option), Deployer & Funding Trace, Claim Checker, Pulse and the ANDTRINX
  token = **PLANNED** ("Planned after Tracer, gated. No contract, no ticker, no date promised.").
- No contract address, ticker, price, user count, partnership, revenue, buyback, burn promise or token
  date appears anywhere. No fake dashboard, wallet connect, "Buy" or "Launch app" buttons.
- Palette: near-black, graphite, charcoal, silver, chrome, restrained off-white. No purple, violet,
  magenta, neon or rainbow (a test checks the CSS hex values by hue).
- Every style the default admin "Method & results" block explains: infrastructure failure is never
  reported as a failed claim.

---

## 2. Run it locally

```powershell
# From the andtrinx folder. Zero dependencies needed for the site itself.
$env:SITE_ADMIN_PASSWORD = "pick-a-long-passphrase-you-do-not-reuse"   # 10+ characters; optional locally
npm run web:site
# http://127.0.0.1:8790        -> homepage
# http://127.0.0.1:8790/admin  -> admin (sign in with SITE_ADMIN_USER, default "admin")
```

- Without `SITE_ADMIN_PASSWORD` the homepage still works and `/admin` shows "Admin is turned off" with
  plain instructions; every admin API call returns `503`.
- `npm run web:site:public` (or `node src/site-server.mjs --public`) binds `0.0.0.0` — this is what the
  hosted service runs. Set `TRUST_PROXY=1` behind a proxy/Worker so the per-visitor sign-in limit and the
  `Secure` cookie use the forwarded visitor headers (the hosted blueprint sets it).
- Local admin saves are written atomically to `site/content.json` (override with `SITE_CONTENT_FILE`).
  That file is runtime state and is git-ignored. Delete it to return to the shipped defaults.

### Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `SITE_ADMIN_USER` | `admin` | Admin username (max 64 chars) |
| `SITE_ADMIN_PASSWORD` | unset (admin off) | Admin passphrase, **at least 10 characters**. Use a unique passphrase, not one reused elsewhere |
| `SITE_SESSION_HOURS` | `12` | How long an admin sign-in lasts (1–168) |
| `SITE_SESSION_SECRET` | unset (random per process) | Optional shared secret (32+ chars) used to derive the cookie-signing key, so sessions verify across Vercel/serverless instances |
| `SITE_CONTENT_FILE` | `<repo>/site/content.json` | Where the admin saves content on disk |
| `SITE_MODE` | `local` | `public` enables public mode (same as `--public`) |
| `PORT` / `HOST` | `8790` / `127.0.0.1` (`0.0.0.0` in public mode) | Bind address |
| `TRUST_PROXY` | off | `1` = trust `X-Andtrinx-Visitor-IP` (valid IP only), then the first `X-Forwarded-For` hop, and `X-Forwarded-Proto: https` for the cookie `Secure` flag |
| Sign-in limit (built in) | `6` failed attempts per visitor per `15` minutes | Not configurable by environment variable; enforced per visitor IP (via the proxy headers when `TRUST_PROXY=1`), returns `429` + `Retry-After` until the window passes |
| `SITE_GITHUB_TOKEN` | unset | Optional fine-grained GitHub token (this one repo, Contents: read and write). Turns on durable saves |
| `SITE_GITHUB_REPO` | `Devolxxa1/andtrinx-site` | Repository (`owner/name`) the admin commits to |
| `SITE_GITHUB_BRANCH` | `main` | Branch the admin commits to / reads back from |
| `SITE_GITHUB_PATH` | `site/content.json` | File path inside the repository |

---

## 3. Admin page — plain-language guide

Open `/admin`, type the username and password, press **Sign in**. On a phone or computer the page shows
eight sections in a left/top menu:

1. **Countdown** — on/off, label, UTC date (`date` field) + UTC time (`time` field), and the note under
   it. A live preview shows exactly how it will read ("Shows on the site as: 2 JAN 2027 · 00:00 UTC").
   The UTC fields are used instead of a local-time picker so the target cannot shift by timezone.
2. **Notice bar** — an optional single-line banner at the top of the site.
3. **Links** — Tracer demo, Sentinel demo, repository, docs. HTTPS links, `#anchor` or `/path` only;
   scripts and other schemes are refused. Leave Sentinel demo empty until it is live — the button hides.
4. **Chapter text** — headline, supporting text and labels for Problem, Vision, Tracer, Method, Ecosystem
   and Close.
5. **Method & results** — the four stage descriptions and the three result-category descriptions.
6. **Tracer capabilities** — add and remove items: label, status, note. Status is
   one of `live` (shows **AVAILABLE**), `limited` (**LIMITED SCOPE**), `in-development` (**IN
   DEVELOPMENT**), `planned` (**PLANNED**). Anything not fully working must not be marked live; partial
   scopes are marked limited and say what the scope is.
7. **Roadmap** — name, status and note for each item (LIVE / LIMITED SCOPE / IN DEVELOPMENT / PLANNED).
8. **Backup & restore** — **Export JSON** downloads the current form (including unsaved edits) as a
   backup file; **Import JSON** loads a backup file into the form for review. Importing does **not**
   publish anything until you press **Save changes**.

**Saving.** The bottom dock shows **Discard** and **Save changes**, with a "You have unsaved changes"
marker. Save validates every field and shows plain errors; if something is wrong the first problem is
scrolled to and focused and nothing is published. On success the site updates immediately. A field error
names the section and field (for example "Problem headline is required.").

**Where saves go.** The page always shows a storage banner:

- **Disk only** (no `SITE_GITHUB_TOKEN`): edits are saved to `site/content.json` on that server. A free
  Render service wipes its disk whenever it restarts, sleeps long enough to be recycled, or redeploys —
  so disk-only edits can be lost. Use Export JSON as a backup.
- **GitHub sync** (`SITE_GITHUB_TOKEN` set): each save also commits `site/content.json` to the configured
  repository/branch. Edits then survive restarts because the server reads the latest committed content
  from GitHub when it starts. If the GitHub save fails, the local save is kept and the admin page shows
  the exact problem; if both fail, nothing is published and an error is shown. Saves happen one at a time.

**Session safety.** The sign-in cookie is HttpOnly, SameSite=Strict, `Secure` on HTTPS, signed with a key
that is regenerated every time the server starts, and revoked on sign-out. After 12 hours or a server
restart you are simply asked to sign in again (unsaved edits stay in the form). Non-GET admin requests
must carry the admin page's custom header and `application/json`, which blocks cross-site form posts.
Every admin response and page is marked `noindex`; `/robots.txt` disallows `/admin`.

**Security note for the owner.** The admin password protects the editor only — the public site is public.
Use a long unique passphrase; never reuse your GitHub, email or bank password. A fine-grained GitHub token
limited to this one repository with Contents read/write is enough; never paste a token into the site,
a chat, a screenshot or the admin form (the token goes only into the host's environment variables).

---

## 4. Technical contract

### Pages and routes

| Route | Purpose |
|---|---|
| `GET /` (also `/index.html`) | Homepage (semantic HTML; `no-store`) |
| `GET /admin` (also `/admin/`) | Admin page (`no-store`) |
| `GET /site/*` | Fixed allow-list: `fonts.css`, `site.css`, `scene.js`, `app.js`, `admin.css`, `admin.js`, `brand/andtrinx-logo.png`, `brand/tracer-icon.png`. Anything else under `/site/` is `404` |
| `GET /robots.txt` | `User-agent: *`, `Allow: /`, `Disallow: /admin` |
| `GET /favicon.ico` | `204` (the pages carry an inline SVG favicon) |
| `GET /api/health` | `{ ok, service: "andtrinx-site", version, mode: "local" \| "public", time }` |
| `GET /api/content` | Public content: `{ ok, schema, content, updatedAt }` |
| `POST /api/admin/login` | `{ username, password }` → sets the session cookie; `401` wrong, `429` limited, `503` disabled |
| `POST /api/admin/logout` | Revokes the session and clears the cookie |
| `GET /api/admin/session` | `{ ok, configured, authenticated, user, storage }` |
| `GET /api/admin/content` | Full content + `updatedAt` + `storage` + `meta` (statuses, labels, limits, save header) |
| `PUT /api/admin/content` | Full content document → validate, save locally, sync to GitHub if configured |
| `PATCH /api/admin/content` | Partial content document; merged into the current content, then validated as a whole |

Errors are JSON `{ "error": "..." }` (plus `errors: [...]` for validation lists). Other methods on known
routes return `405` with `Allow`; every other path returns `404` ("Not found."). Nothing from the Tracer
demo (`/api/inspect`, `/api/burns`, `/api/verify`, `/api/samples`) or Sentinel demo (`/api/sentinel/*`)
exists on this server, and the site server never serves files outside its allow-list (path traversal,
`/src/*`, `/package.json`, `web/site/index.html` direct paths are all `404`).

### Security headers (every response)

```
content-security-policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:;
  font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'
x-content-type-options: nosniff
referrer-policy: no-referrer
x-frame-options: DENY
permissions-policy: camera=(), microphone=(), geolocation=()
```

No inline `<script>`, no inline `style=` attributes and no inline event handlers exist in either HTML
page (a test enforces this). CSS and JS for the site and admin are served `no-cache`; the two brand PNGs
are `public, max-age=600`; HTML and API responses are `no-store`. JSON request bodies are capped (login
2 KB, content 32 KB) and must be sent as `application/json` (`415` otherwise, `413` when too large).

### Content limits (enforced on save and on load)

Label 60 · note 200 · URL 300 · headline 90 · support 280 · short 80 · principle 160 · tagline 60 ·
capability label 60 · capability note 240 · roadmap name 60 · roadmap note 240 · at most 12 capabilities
and 16 roadmap items. Links allow `https://…`, `http://localhost…` / `http://127.0.0.1…` (local testing),
`#anchor` and single-slash `/path`; protocol-relative `//host`, `javascript:`, `data:` and other schemes
are rejected. Text is trimmed; unknown keys are dropped; countdown ISO dates are normalised to UTC.

### How saves work in detail

1. `PUT`/`PATCH` is authenticated, header-checked, JSON-checked and size-checked.
2. A save lock (in-process) returns `409` if another save is already running.
3. Validation runs; failures return `400` with every error path and publish nothing.
4. The server writes the document atomically (temp file + rename) to `contentFile` and updates its
   in-memory copy; the public `/api/content` serves the new content immediately.
5. If GitHub sync is configured: read the current file SHA (`GET contents/…?ref=branch`; a `404` means the
   file does not exist yet, so the commit is created without a `sha`), then `PUT contents/…` with base64
   content, message "Site admin: update site content", branch and sha. The result reports the short commit
   SHA, or the exact error. A GitHub-only failure still counts as a saved local edit (with a warning in
   the admin page); a disk failure with GitHub success still publishes through the in-memory copy and
   reports the disk warning; both failing returns `500` and leaves the public content unchanged.
6. On startup with GitHub configured, the server reads the latest committed file from GitHub (bounded by
   a 10 s timeout). A missing, unreadable or invalid file is ignored and the local disk copy / shipped
   defaults are used instead.

---

## 5. Deploy (owner steps — free, no card)

The Render + Worker path below is the original setup. **Vercel** is now also supported and is the
recommended fix when phones (e.g. iOS) show **Bad Gateway**: on the Render path the free instance sleeps
and the Worker's fetch to it can fail with a 502; on Vercel the pages come from the CDN and only `/api/*`
runs as a short-lived function.

### Option A — Vercel (static CDN + one serverless function)

Ready-made files in the repo: `vercel.json`, `api/index.js` (wraps the same `src/site-server.mjs`
handler; with `ANDRINX_APP=tracer` it runs `src/web-server.mjs` instead, for the separate Tracer project),
`scripts/build-vercel-site.mjs` (builds `public/`: static `site/` assets + `robots.txt`; the HTML pages are
served by `api/index.js`), `npm run build:vercel`.

**Dashboard deploy:**

1. <https://vercel.com> → **Add New → Project** → import `Devolxxa1/andtrinx-site`. Framework preset:
   Other. Root directory: repo root. Build command `node scripts/build-vercel-site.mjs`; output directory
   `public`; install command skipped (`vercel.json` already sets all three).
2. Environment variables (Production and Preview):

   | Key | Value |
   |---|---|
   | `SITE_ADMIN_PASSWORD` | your own long unique passphrase (10+ characters) |
   | `SITE_SESSION_SECRET` | 32+ random characters (32 bytes hex is ideal). Signs admin cookies on every warm instance |
   | `SITE_GITHUB_TOKEN` | fine-grained token for this one repo, **Contents: Read and write** (makes admin saves durable) |
   | `SITE_ADMIN_USER` | optional, default `admin` |
   | `SITE_SESSION_HOURS` | optional, default `12` |

   Do **not** set `HOST`, `PORT`, `TRUST_PROXY`, `SITE_MODE` or `SITE_CONTENT_FILE`: the function detects
   Vercel and defaults to public mode, trusted proxy headers and `/tmp/andtrinx-site-content.json`.
   Do **not** set `ANDRINX_APP` on this project (unset = main site); `ANDRINX_APP=tracer` belongs only on
   the separate Vercel project **`andtrinx-tracer`** (see `docs/04-demo-hosting.md` Option V).
3. **Deploy.** Public URL: `https://<project>.vercel.app` — homepage `/`, admin `/admin`, health
   `/api/health`, robots `/robots.txt`. Verify with the same checklist as Step 3 below.

**CLI deploy (alternative):** `npm i -g vercel` → `vercel login` → from the repo folder `vercel --prod`.
(If `vercel login` asks for a browser, approve it there; never paste tokens or passwords into chat.)

**How it differs from Render:**

- `web/site/` stays the single source of truth; `public/` is generated and git-ignored (static assets only).
  `/` and `/admin` are rewrites to `api/index.js` so the site server sends the pages with its own strict CSP
  headers; `vercel.json` keeps the static-asset security headers but no longer sets a global CSP (the Tracer
  project's page needs inline scripts/styles). The function bundles `web/**` and `traces/**` via
  `includeFiles`. Content changes made in `/admin` do not need a redeploy: the homepage fetches
  `/api/content` at load.
- Vercel's filesystem is read-only except `/tmp`. With `SITE_GITHUB_TOKEN` set, a cold function loads the
  latest committed `site/content.json` from GitHub, saves commit it there, and warm functions re-read it
  when their copy is older than 15 s. Without the token, edits live only in that warm instance and vanish
  on the next cold start (the admin shows the non-durable warning).
- `SITE_SESSION_SECRET` is required for reliable admin sign-in on Vercel (otherwise each warm instance
  signs with its own random key). Sign-out revocation and the sign-in rate limit are per instance.
- API routing: Vercel's catch-all `api/[...path].js` only matched one path segment in production, so the
  function is a single `api/index.js` and `vercel.json` rewrites `/api/:path+` to it (rewrites keep the
  original URL, including nested paths like `/api/admin/login`, in `req.url`).
- **If `*.vercel.app` will not open on your network** (TCP connects, HTTPS hangs — seen on some ISPs):
  keep the Cloudflare edge in front with `deploy/cloudflare-worker-site-vercel.js`. It is the same
  Worker as before with `ORIGIN = "https://andtrinxsite.vercel.app"` (Vercel project `andtrinx-site`,
  both `andtrinxsite.vercel.app` and `andtrinx-site.vercel.app` are attached to it). Create a new
  Cloudflare Worker named `andtrinxsite`, paste the file in the dashboard → Deploy; the public site is
  `https://andtrinxsite.<your-subdomain>.workers.dev`, reachable wherever Cloudflare is. The older
  `andtrinx-site` Worker stays as a fallback.
- The original Worker/Render files are unchanged and can stay as a fallback.
- Vercel project settings (set once): Framework `Other`, Build Command `node scripts/build-vercel-site.mjs`,
  Output Directory `public`, Install Command `echo skip install`; Git `Devolxxa1/andtrinx-site` branch `main`;
  Vercel Authentication protection off; domains `andtrinxsite.vercel.app` and `andtrinx-site.vercel.app`
  attached. A push to `main` deploys both Vercel projects (`andtrinx-site` and `andtrinx-tracer`).
- Live main site 1 Jan 2027: **<https://andtrinx-site.devolxxa1.workers.dev>** (Cloudflare Worker ->
  Vercel); `andtrinxsite.vercel.app` serves the same deployment directly where `*.vercel.app` is reachable.

### Option B — Render (origin) + Cloudflare Worker front door

The original setup, kept for reference:

#### Step 1 — Render (origin)

**Option A: Blueprint.** Render dashboard → **New → Blueprint** → pick `Devolxxa1/andtrinx-site` →
Render reads the default `render.yaml` (Tracer demo), so do **not** use the default file. Create the
service manually with Option B, matching `render-site.yaml`.

**Option B: manual (do this one).** Render dashboard → **New → Web Service** → pick
`Devolxxa1/andtrinx-site` and connect it:

| Setting | Value |
|---|---|
| Name | `andtrinx-site` (this sets the URL `https://andtrinx-site.onrender.com`) |
| Runtime | Node |
| Build Command | `echo "no build step needed"` |
| Start Command | `node src/site-server.mjs --public` |
| Health Check Path | `/api/health` |
| Instance type | Free |

Environment variables:

| Key | Value |
|---|---|
| `NODE_VERSION` | `22` |
| `SITE_MODE` | `public` |
| `HOST` | `0.0.0.0` |
| `TRUST_PROXY` | `1` |
| `SITE_ADMIN_USER` | `admin` (or your preferred username) |
| `SITE_ADMIN_PASSWORD` | **your own long unique passphrase** (10+ characters) |
| `SITE_SESSION_HOURS` | `12` |
| `SITE_GITHUB_TOKEN` | your fine-grained token for this one repo with **Contents: Read and write** (recommended; leave unset to start with disk-only saves) |
| `SITE_GITHUB_REPO` | `Devolxxa1/andtrinx-site` |
| `SITE_GITHUB_BRANCH` | `main` |
| `SITE_GITHUB_PATH` | `site/content.json` |

Turn **Auto-Deploy off** if you use GitHub sync: then admin saves commit content to the repo without
restarting the site, and the running server picks new content up immediately and re-reads it on any
later restart. When code changes are pushed, click **Manual Deploy → Deploy latest commit** in Render.
(With auto-deploy on, every admin save would trigger a short redeploy.)

#### Step 2 — Cloudflare Worker front door (public link)

Some networks (including the owner's) block Render's serving IPs, so `*.onrender.com` may not load even
when Render is healthy. The free Worker forwards to the Render origin:

1. Cloudflare dashboard → **Workers & Pages → Create → Worker** → name it e.g. `andtrinx-site` →
   **Deploy** → **Edit code** → replace everything with `deploy/cloudflare-worker-site.js` → **Deploy**.
   (If you rename the Render service, update `ORIGIN` at the top of that file first.)
2. Public URL: `https://andtrinx-site.<your-subdomain>.workers.dev` — homepage at `/`, admin at `/admin`.
   The Worker is its own separate Worker (not the Tracer or Sentinel Worker); it forwards the visitor's
   real IP in `X-Andtrinx-Visitor-IP` so admin rate limiting works per visitor, passes cookies and the
   custom admin header straight through, and caches nothing.

#### Step 3 — Verify before announcing

1. `https://<worker>/api/health` → `{"ok":true,"service":"andtrinx-site","version":"0.1.0","mode":"public",...}`.
2. Homepage loads through the Worker: intro plays, Enter and Skip work, all six chapters scroll, the
   Tracer demo button opens the live Tracer demo, no wallet/buy/token-date button anywhere.
3. `/admin` through the Worker: wrong password is refused; your password signs in; the storage banner
   shows GitHub sync (if the token is set); change the countdown note or a chapter word, save, reload the
   homepage in a private window and see the change; export a JSON backup; sign out.
4. `/robots.txt` contains `Disallow: /admin`; `/api/inspect` returns `404`; the Tracer and Sentinel demos
   are unchanged.
5. Only then post the link. Record the live verification date and results in this file.

---

## 6. Test and build report (local verification only — 27 Dec 2026)

No hosted deployment has been performed, so nothing here is a live/public check. Everything below was run
on the owner's Windows PC (Node v24.15.0, headless Chrome via DevTools, 1440 × 900 desktop and 390 × 844
mobile emulation).

### Automated tests

- `npm test` → **143 tests, 143 pass, 0 fail** (~5.7 s, offline). That is the 117 tests that existed before
  this work plus **26 new tests** in `test/site-server.test.mjs`, all passing.
- `node --check` passes for `src/site-server.mjs`, `src/site-content.mjs`, `web/site/scene.js`,
  `web/site/app.js`, `web/site/admin.js`, `deploy/cloudflare-worker-site.js`.
- The 26 new tests cover:
  - **Content model:** shipped defaults validate and contain no contract address, ticker, price/return
    promise or token launch date; countdown label/date/note; statuses and labels; partial Tracer scopes are
    marked limited with a stated scope; Sentinel is not live; link forms accepted/rejected; trimming,
    unknown-key rejection and UTC date normalisation; field-path error messages for every section and
    limit; lenient partial-file merge and invalid-file fallback; `patchContent` partial/nested merges
    without mutating input.
  - **Config:** default host/port/content file, `--public`, env parsing, invalid `PORT`, short password
    refusal, username length, session hours, GitHub config validation and normalisation.
  - **Static serving:** homepage/admin HTML, strict CSP and other security headers, no inline scripts /
    styles / handlers, only documented external links, CSS/JS cache headers, embedded woff2 fonts with no
    CDN URL, palette hue check on both stylesheets, allow-listed assets, `robots.txt`, `favicon.ico` 204,
    `HEAD`, `405` on POST; brand PNGs byte-identical to the owner-supplied files.
  - **Separation:** Tracer and Sentinel API routes, `/sentinel`, `/tracer`, source files, package files,
    traversal and encoded-traversal paths all return `404`.
  - **Health/content/admin-disabled:** `/api/health`, `/api/content` (no admin internals leaked), admin
    `503` when no password is set, `/admin` still explains how to enable it.
  - **Auth:** custom admin header required, wrong username/password `401`, non-JSON `415`, oversized body
    `413`, strict HttpOnly/SameSite cookie with `Max-Age`, tampered cookie rejected, cookie `Secure` flag
    behind an HTTPS proxy, `SITE_ADMIN_USER`, session endpoint states, logout revoking the token.
  - **Rate limit:** three failures then `429` with `Retry-After`/`retryAfterSeconds` even for the right
    password while blocked, recovery after the window; in proxy mode per-visitor buckets from
    `X-Andtrinx-Visitor-IP` and fallback `X-Forwarded-For`; forwarded headers ignored without proxy trust.
  - **Saving:** `PUT` auth/header/JSON checks, validation errors publish nothing, full save reflected on
    `/api/content`, on disk and from a fresh server instance; `PATCH` partial merges; `409` for a second
    save while one is in flight.
  - **GitHub sync:** fake GitHub API verifies the exact URLs, auth headers, sha lookup, commit message,
    branch and base64 content equal to the disk copy; startup hydration restores the committed copy over
    a stale local disk; invalid/hand-broken file or network failure keeps local content; GitHub failure
    keeps the local save and reports the error; 404 creates the file without `sha`; disk failure with
    GitHub success publishes and warns; disk + GitHub failure returns `500` and publishes nothing.
  - **Resilience:** corrupt JSON, invalid `updatedAt`, unsafe stored link values and hand-written partial
    files on disk fall back or merge safely without crashing.

### Browser verification of the homepage (headless Chrome, local server)

- **Desktop 1440 × 900:** loading bar reaches 100%, Enter and Skip both work, zero console errors, zero
  external requests (all 13 requests go to the site itself), no horizontal overflow, all six chapters
  and the Tracer/method/ecosystem visuals render, the scroll progress, chapter rail and menu overlay
  work, nav links jump to the right sections, countdown reads `PUBLIC REVEAL TARGET` with the
  "not a token launch" note, and the Tracer/ecosystem tags match the saved content.
- **Mobile 390 × 844:** intro, menu overlay and all chapters verified; no horizontal overflow; the scene
  sits in the clear top window; method stages and flow diagram sit together at the bottom of the pinned
  panel; capability and roadmap rows stack; menus close on Escape/selection.
- **Reduced motion:** no continuous animation; each chapter displays its static state; stage text is
  visible without overlapping the overlay.
- **JavaScript disabled:** intro, scroll cue, rail and menu button are hidden; the full text, chapter
  order, nav links, static SVG fallback art and footer links are visible and readable on desktop and
  mobile; no sideways scroll.

### Admin page verification (headless Chrome, 52 scripted checks + screenshots)

- Login view renders; wrong password shows a plain error; empty password is blocked; the "admin is off"
  state shows its banner; correct password opens the editor.
- All 8 sections and the section nav exist; storage banner (disk-only warning) is visible; desktop has no
  overflow; UTC date + time fields produce the expected ISO instant and the live preview ("2 JAN 2027 ·
  00:00 UTC"); saving the date persists to `/api/content` and restores correctly.
- Dirty-state dock appears on edits; Discard asks for confirmation and reloads the saved state.
- Successful save shows a success banner and the public `/api/content` reflects it; validation failure
  shows "Problem headline is required.", the banner scrolls into view below the fixed header, the field is
  focused, and the bad value is not published.
- Add/remove capability and roadmap status changes persist; Export JSON downloads the current form values;
  Import loads a backup into the form without publishing until Save; invalid/oversized/unrecognized import
  is rejected with a message; stale session (401) returns to login with "Your session expired…" and
  publishes nothing; re-login works; logout revokes and shows "You have been signed out."
- Mobile 390 × 844: login and editor have no horizontal overflow, the save dock stays inside the viewport,
  capability rows stack, long note textareas auto-grow (no clipped text), logout works.
- 0 JavaScript errors and 0 external requests across the admin checks (intentional negative tests produce
  expected 400/401/429 network log entries only).
- All temporary test edits were made against a temporary content file and the server content was reset
  to defaults afterwards.

### Screenshots reviewed

Intro loading/ready, Problem, Vision, Tracer, Method (top, stages, outcomes), Ecosystem, Close at desktop
and mobile; no-JS desktop/mobile; reduced-motion chapters; admin login, editor top, countdown section,
validation error banner, capabilities editor, and mobile editor views.

### Known limitations (honest list)

1. **Not deployed.** No public site URL, Render service or Cloudflare Worker exists yet. Deployment and
   the post-deploy checklist in §5 have not been run.
2. **No custom domain.** The site would live on `*.workers.dev` (and `*.onrender.com` origin) until a
   domain is bought and configured. No email, analytics or tracking is included by design.
3. **Visual verification is headless Chrome desktop + mobile emulation only.** No physical phone, Safari
   or Firefox pass has been done; touch scrolling feel on real devices is unverified. The 3D scene is
   Canvas 2D software rendering (no WebGL), so very low-end phones may land on the static fallback.
4. **Timing-heavy visuals were tested at sampled scroll positions**, not as a frame-by-frame motion study.
5. **Content edits are plain text only.** No image upload, rich text or layout editing; heading lengths
   are capped (largest 90 characters) and long headlines may wrap on narrow phones.
6. **Free-host behaviour:** a Render free instance sleeps when idle (30–90 s first load), and its disk is
   ephemeral. Without `SITE_GITHUB_TOKEN`, admin saves can be lost on restart; with it, saves are durable
   through GitHub commits, but the admin page is still only as safe as the owner's password (12-hour
   sessions, 6-failures-per-15-minutes limit, per-process signing key).
7. **GitHub sync is single-writer.** Two saves at once on the same instance are blocked with `409`, but
   two different server instances saving concurrently can race in GitHub; the last commit wins.
8. **Sentinel demo stays hidden** until its own demo is deployed and the owner fills the Sentinel demo
   link in the admin page. The roadmap default honestly says Sentinel v0.1 is "IN DEVELOPMENT" with its
   demo awaiting deployment.
9. **No accessibility audit with a screen reader** was run. Keyboard operation, focus styles, semantic
   landmarks, contrast-checked palette and reduced-motion support are implemented and spot-checked, not
   certified.
10. **The supplied logo artwork spells "ANDRINX"** (the owner's supplied lockup). It is used unmodified as
    required; all site text spells ANDTRINX. The filename in `web/site/brand/` is `andtrinx-logo.png`
    (the ANDTRINX spelling) while the artwork in the supplied lockup itself reads "ANDRINX".
