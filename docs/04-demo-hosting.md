# Public demo — limits, hosting and go-live checklist

Status: **live as of 26 Dec 2026 — public link <https://tracer.devolxxa1.workers.dev>**, a free
Cloudflare Worker front door. **Vercel deployment added 1 Jan 2027:** <https://and-tracer-site.vercel.app>
(project `andtrinx-tracer`, same repo) serves the demo with no sleeping origin. The Worker switches to Vercel
as soon as its code is replaced with `deploy/cloudflare-worker-tracer-vercel.js` (Option V); until then it
forwards to the old Render origin <https://andtrinx-tracer-demo.onrender.com>, which stays as a fallback.
Direct `*.vercel.app` and `*.onrender.com` are blocked on the owner's network. Public repo:
<https://github.com/Devolxxa1/andtrinx-site>. Go-live checklist (§6) passed (evidence in §5).

The demo is the same zero-dependency Node server (`src/web-server.mjs`) that powers `npm run web`, started in
**public mode**. It serves the same single-page site (`web/index.html`: three tools, saved results, light + dark
theme, no external fonts, CDNs, wallets or trackers) and supports per-visitor / daily limits so one visitor
cannot exhaust the free public RPC for everyone. **Tracer only:** Sentinel v0.1 is not part of this demo (owner direction, 27 Dec 2026
UTC). It has its own separate demo — own server, page, tests, Render blueprint and Worker, built 27 Dec 2026
UTC and **not deployed yet** (see §8). Do not add Sentinel tabs, endpoints or saved Sentinel results to this
Tracer demo/Worker.

---

## 1. What "limited" means

Public mode is on with `npm run web:public`, `DEMO_MODE=public` or `--public`. **Built-in defaults** (used
when the env vars below are unset):

| Limit | Default | Why |
|---|---|---|
| Live scans per visitor (`inspect` + `burns`) | **3 per 15 min**, per IP | Full-history scans cost ~15 `eth_getLogs` calls on a rate-limited free RPC |
| Payment verifications per visitor | **20 per 15 min**, per IP | Cheap (1–4 RPC calls) but still limited |
| Live scans running at once | **1** (queue holds **6**, waits up to **120 s**) | Concurrent scans trigger HTTP 429 on the public RPC; queued requests get `503` when the queue is full |
| Live scans across all visitors | **200 per UTC day** | Hard cap on daily RPC usage; resets at 00:00 UTC |
| Trace cache | **10 min** (30 s locally) | Repeat requests for the same token / tx are instant and use **no quota**; in-flight scans are shared |
| Saved results (`/api/samples/*`) | **unlimited** | Real signed Traces shipped in `traces/`; static JSON, no RPC calls |
| Optional token allowlist (`DEMO_ALLOWED_TOKENS`) | off (any valid address) | Set it to restrict live scans to named tokens if the RPC struggles |

**Live demo now — reveal config (29 Dec 2026; set in `render.yaml` and as env vars on the Vercel project):** `HEAVY_PER_IP=0`,
`VERIFY_PER_IP=0`, `DAILY_SCAN_CAP=0` (no per-visitor, verification or daily scan caps — `0` disables a cap
in the server), `MAX_QUEUE=30`, `QUEUE_WAIT_SEC=180`, `CACHE_TTL_SEC=600`. What still applies: **one live
scan runs at a time** (extra requests wait in the queue — 30 deep, up to 180 s), scans are cached for 10
minutes, saved results are unlimited, and queue-full / wait-timeout refusals are still `503` +
`Retry-After`. Checked live on 29 Dec 2026 through the Worker: `GET /api/usage` → `liveScansPerVisitor: 0`,
`verificationsPerVisitor: 0`, `dailyScanCap: 0`, `queueLength: 30`, `oneScanAtATime: true`. To put caps back,
edit the Vercel project env vars (or the Render service env / `render.yaml`) and redeploy — no code change needed.
On Vercel the queue, cache and counters are in-memory **per warm function instance** (several instances can
run at once): the reveal config has no caps, so the only visible difference is that "one live scan at a time"
applies per instance; cached scans live 10 minutes per instance too. The Render fallback is still one process.

Fairness rules implemented in the server:

- **Cache hits and joined in-flight requests never use quota** — so popular tokens (MEMORIA, NOMAD) are served
  from cache after the first scan.
- **A request that never ran gets its quota back** — if the queue is full or the wait times out, both the
  visitor ticket and the daily unit are refunded.
- **A missing/blocked source is `unverifiable`**, never `failed` — the demo does not change Tracer's status
  semantics; it only gates how often live scans can run.
- **Saved results are labelled** — the UI prepends "Saved Trace — captured YYYY-MM-DD. Loaded unchanged from
  `traces/`; live state may have changed since." The JSON is served unchanged, so its Ed25519 attestation still
  verifies.
- **Refusals explain themselves** — `429` with `Retry-After` (visitor limit, when enabled) or a message
  pointing at `00:00 UTC` (daily cap, when enabled); `503` with `Retry-After: 60` (or the full wait time)
  when the queue is full or waited too long.

The page shows a **"Public demo"** banner with the visitor's remaining quota from `GET /api/usage` and
refreshes it after every request. The heading is computed from the live values: "Public demo — limited live
scans" when any cap is on, "Public demo — live now · no scan caps · one scan at a time" when every cap is `0`,
with the quota line reading "live scans unlimited".

Limits are deliberately boring and in-memory (one process, no database): restarting the server or a host
sleep resets counters. That is fine for a free single-instance demo; if traffic ever justifies it, move the
counters to a shared store first.

---

## 2. Endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/` | Single-page demo site |
| GET | `/api/health` | `{ ok, service, version, mode: "public" \| "local", time }` |
| GET | `/api/usage` | Mode, limit settings, remaining quota for the calling IP, queue state |
| GET | `/api/inspect?address=0x…` | Tracer v0.1 `inspect_token` (live scan; queued, capped only if env caps are set) |
| GET | `/api/burns?address=0x…&minBurnedPct=…` | Burn Tracer `audit_burns` (live scan; threshold optional) |
| POST | `/api/verify` | `verify_transfer` with `{ txHash, recipient?, token?, minAmount? }` (queued, cached) |
| GET | `/api/samples` | Metadata list of the six saved Traces in `traces/` |
| GET | `/api/samples/:id` | One saved Trace, unchanged: `memoria-inspect`, `memoria-burns`, `nomad-inspect`, `nomad-burns`, `native-verify`, `erc20-verify` |

Inputs are validated server-side; request bodies are capped at 16 KB; there is no path surface beyond the
fixed sample ids.

---

## 3. Hosting

### Option V — Vercel (current production origin)

The Tracer demo runs as Vercel project **`andtrinx-tracer`** (same repo as everything else) at
**<https://and-tracer-site.vercel.app>** (aliases: `andtrinx-tracer.vercel.app`, `andtrinxtracer.vercel.app`).
One function (`api/index.js`) serves `/` and `/api/*`; static `public/` only holds `robots.txt`.
The public Cloudflare Worker is named **`tracer`** (address <https://tracer.devolxxa1.workers.dev>).

1. Repo files used: `vercel.json`, `api/index.js` (selects the Tracer handler when `ANDRINX_APP=tracer`),
   `scripts/build-vercel-site.mjs` (with `ANDRINX_APP=tracer` it writes `public/robots.txt`). Nothing extra
   to configure in the repo.
2. Vercel project settings: Git `Devolxxa1/andtrinx-site` branch `main`, Framework `Other`, Build Command
   `node scripts/build-vercel-site.mjs`, Output Directory `public`, Install Command `echo skip install`,
   Vercel Authentication protection off.
3. Environment variables (Production and Preview):

   | Key | Value |
   |---|---|
   | `ANDRINX_APP` | `tracer` (selects the Tracer app; leave unset on the `andtrinx-site` project) |
   | `DEMO_MODE` | `public` |
   | `TRUST_PROXY` | `1` |
   | `HEAVY_PER_IP` | `0` |
   | `VERIFY_PER_IP` | `0` |
   | `DAILY_SCAN_CAP` | `0` |
   | `MAX_QUEUE` | `30` |
   | `QUEUE_WAIT_SEC` | `180` |
   | `CACHE_TTL_SEC` | `600` |
   | `ANDRINX_TRACE_PRIVATE_KEY` | optional secret: stable Ed25519 signing key (same format as local, see `.env.example`) |

   `DEMO_MODE` and `TRUST_PROXY` are also defaulted by the wrapper whenever `VERCEL` is set, so only
   `ANDRINX_APP=tracer` is strictly required to select the app.
4. **Function limits:** `vercel.json` sets `maxDuration: 300` (Hobby's maximum with Fluid compute) and
   `includeFiles: "{traces,web}/**"` so the saved Traces and `web/index.html` ship with the function.
   Live scans take about 10 s (checked 1 Jan 2027); the 180 s queue wait fits inside 300 s.
5. **Public link:** direct `*.vercel.app` is blocked on the owner's network, so a Cloudflare Worker is
   the public address **<https://tracer.devolxxa1.workers.dev>**. Worker names cannot be renamed: a
   Worker's `workers.dev` address is `<worker-name>.<subdomain>.workers.dev`, so create a Worker named
   `tracer`, paste `deploy/cloudflare-worker-tracer-vercel.js` (`ORIGIN` is
   `https://and-tracer-site.vercel.app`) and Deploy. The older `andtrinx-tracer` Worker is no longer
   used (deleted); `deploy/cloudflare-worker.js` stays as the Render fallback code.
6. Verified on Vercel 1 Jan 2027 (via an external reader, since `*.vercel.app` is blocked here):
   `/api/health` 200 `"service":"andtrinx-tracer","mode":"public"`, `/api/usage` shows the uncapped
   config, `/api/samples` lists all 6 saved Traces and `/api/samples/memoria-inspect` returns the signed
   Trace, live `/api/inspect` for MEMORIA returned 200 in 10 s and live `/api/burns` returned 200 in 9 s
   (6 confirmed). `robots.txt` 200.

### Option A — Render Blueprint (fallback origin)

`render.yaml` in the repo root defines a free web service with public mode and the reveal config (no caps,
queue 30, wait 180 s). **Done: deployed 26 Dec 2026 as `andtrinx-tracer-demo` →
<https://andtrinx-tracer-demo.onrender.com>.**

1. Source is public at <https://github.com/Devolxxa1/andtrinx-site>; `main` tracks `origin/main` and `git status`
   is clean. (For a fresh copy: create an empty public repo, `git remote add origin <url>`, `git push -u origin main`.
   No `.env` or key file is tracked.)
2. On [Render](https://render.com): **New → Blueprint**, pick `Devolxxa1/andtrinx-site`, apply (or open
   <https://render.com/deploy?repo=https://github.com/Devolxxa1/andtrinx-site> while signed in). Render runs
   `node src/web-server.mjs` with `DEMO_MODE=public`, `TRUST_PROXY=1`, and its own `PORT`; the blueprint name is
   `andtrinx-tracer-demo`. Re-applying the blueprint after repo changes redeploys automatically on push to `main`.
3. Health check: <https://andtrinx-tracer-demo.onrender.com/api/health> → `"ok": true, "mode": "public"`.
4. **Free instances sleep after inactivity**; the first request after a pause can take 30–60 s to wake (the
   first cold hit returns Render's "Application loading" page, then the app answers). Say "free demo, may be
   slow to wake" rather than hiding it.
5. Custom domain: add it in Render → Settings → Custom Domain and point a CNAME. No domain is required yet.

`render.yaml` has commented slots for `DEMO_ALLOWED_TOKENS` and `ANDRINX_TRACE_PRIVATE_KEY` (set secrets in
the dashboard, not in the file).

### Option B — Docker on any host (Fly.io, Koyeb, a small VPS)

```bash
docker build -t andtrinx-tracer-demo .
docker run -d --name andtrinx-demo -p 8787:8787 andtrinx-tracer-demo
# behind a reverse proxy / platform that sets X-Forwarded-For:
docker run -d -p 8787:8787 -e TRUST_PROXY=1 andtrinx-tracer-demo
```

The image is `node:22-alpine`, copies only `package.json`, `src/`, `web/` and `traces/`, runs as `node`,
listens on `0.0.0.0:8787`, and defaults to `DEMO_MODE=public`. Set `DEMO_MODE=local` to disable limits.
Set `TRUST_PROXY=1` **only** when a proxy in front overwrites `X-Forwarded-For`; otherwise visitors could
spoof their IP to dodge the per-visitor limit.

### Option C — check public mode locally first

```bash
npm run web:public            # http://127.0.0.1:8787 (binds 0.0.0.0, limited)
# PowerShell, custom limits:
$env:DEMO_MODE='public'; $env:PORT='8787'; $env:HEAVY_PER_IP='3'; node src/web-server.mjs
```

For a quick public URL from a laptop, any HTTPS tunnel to port 8787 works (`TRUST_PROXY=1` if the tunnel
forwards the client IP). Tunnels are fine for testing, not for a link you post permanently.

### Option D — Hugging Face Spaces mirror (parked: not free since 2026)

> **Update (26 Dec 2026):** Hugging Face now requires a paid plan (PRO, $9/month) to create a
> **Gradio or Docker Space**; free personal accounts can only create **Static HTML** Spaces (plus up
> to two Gradio ZeroGPU Spaces). The `hf-space` branch below is ready but cannot be deployed on the
> $0 budget. Kept for reference only — use **Option E** instead.

**Observed 26 Dec 2026:** the owner's network couldn't open <https://andtrinx-tracer-demo.onrender.com>
at all ("connection timed out"), while the service was healthy from outside (relays got `200` from
`/api/health` within the same minutes). Diagnosis from that PC: the hostname resolves to
`216.24.57.16` / `216.24.57.18` (Render's Cloudflare-fronted edge) and TCP/TLS to those IPs times out;
`render.com` (the dashboard), `github.com`, `huggingface.co` and `*.hf.space` all load. So the Render
service is fine — that network drops Render's serving IPs (Vercel's `*.vercel.app` also timed out there).
A tunnel is only a stopgap (PC must stay on, URL changes). The durable fix for such networks is a
second free host on a domain they can reach.

**Ready branch:** `hf-space` (pushed to GitHub, `31522b2`) contains only the files a Docker Space
needs — `src/`, `web/`, `traces/`, `package.json`, `LICENSE`, the `Dockerfile` with `ENV TRUST_PROXY=1`,
and a Space-card `README.md` with front matter (`sdk: docker`, `app_port: 8787`). `main` is untouched.

1. On [Hugging Face](https://huggingface.co): sign in (GitHub sign-in works) → **New → Space**; name it
   `andtrinx-tracer-demo`, SDK **Docker**, hardware **CPU basic · Free**, visibility **Public**.
   Make a **Write** token at <https://huggingface.co/settings/tokens>.
2. From this repo (the `hf-space` branch exists locally; refresh it with `git fetch origin hf-space:hf-space`
   if needed):
   ```bash
   git push https://huggingface.co/spaces/<hf-username>/andtrinx-tracer-demo hf-space:main
   ```
   Use the HF username and the Write token as the password. (Or upload the branch contents through the
   Space's **Files → Upload files** page.)
3. The Space builds the `Dockerfile` and serves on `app_port` 8787. Its URL is
   `https://<hf-username>-andtrinx-tracer-demo.hf.space` (lowercase, dashes). Check
   `/api/health` → `"ok": true, "mode": "public"`, then the page, a saved result, one live scan and one
   verification from the blocked network.
4. Limits are the same public-mode limits. Free CPU Spaces sleep after 48 h without visitors; the first
   load can take 30–60 s to wake. `TRUST_PROXY=1` assumes HF's proxy sets `X-Forwarded-For` (verify the
   quota moves per visitor with `/api/usage`).
5. If the Space URL becomes the public link, update the X post URL, README and this doc. Keep the Render
   URL as the origin or retire it — don't list two "official" demos with different limits.

### Option E — Cloudflare Worker front door (free, no card — the route that loads on blocked networks)

`deploy/cloudflare-worker.js` is a single-file Cloudflare Worker that forwards every request to
<https://andtrinx-tracer-demo.onrender.com> and gives the demo a free `*.workers.dev` address on
Cloudflare's edge — reachable from the owner's network, where Render's `216.24.57.x` IPs are dropped.
Free plan: 100,000 requests/day, no card. The Render origin stays as-is (it works for everyone else);
the Worker is the link you share.

**Deployed 26 Dec 2026:** worker `andtrinx-tracer` on Cloudflare subdomain `devolxxa1` →
**<https://tracer.devolxxa1.workers.dev>** (verified through the Worker from the owner's PC — §5).
Steps as done:

1. Create a free account at <https://dash.cloudflare.com/sign-up> (no card needed).
2. **Workers & Pages → Create → Worker** (the "Hello World" starter) → name it `andtrinx-tracer`
   → **Deploy**. Note the `*.workers.dev` subdomain Cloudflare gives your account (here `devolxxa1`).
3. **Edit code** → replace everything with the contents of `deploy/cloudflare-worker.js` → **Deploy**.
4. URL: `https://<worker-name>.<your-subdomain>.workers.dev` (here
   <https://tracer.devolxxa1.workers.dev>). Check `/api/health` →
   `"ok": true, "mode": "public"`.
5. The Worker forwards the visitor's real IP in `X-Andtrinx-Visitor-IP`. The server trusts that
   header only when `TRUST_PROXY=1` and only if it parses as an IP, so per-visitor quotas still work
   behind the Worker even though Render then sees the Worker's IP. The server commit
   "Read forwarded visitor IP in front-proxy mode" is live on Render; verified 26 Dec 2026 with a
   fresh visitor bucket through the Worker (3 live scans, then a `429` on the 4th — §5). If Render was
   ever redeployed from older code, click **Manual Deploy** in Render.
6. Limits: the live demo runs the reveal config from `render.yaml` — no per-visitor, verification or daily
   caps, one scan at a time, queue 30, wait up to 180 s, 10-min cache (checked live 29 Dec 2026). The old
   3 / 20 / 200 / queue 6 / 120 s values remain the server's built-in defaults when those env vars are unset.
   The Worker still forwards the visitor's real IP in `X-Andtrinx-Visitor-IP`, so per-visitor buckets work
   again automatically if caps are turned back on. Without the header the server falls back to the first
   `X-Forwarded-For` hop. A direct visitor to the Render URL can send the header too, so per-visitor caps
   are best-effort; the daily cap (when enabled) is global.
7. The Render origin still sleeps when idle: the first load after a quiet period can take 30–90 s
   (Render shows "Application loading"; reload; one cold live scan through the Worker took ~88 s).
   The Worker itself has no cold start.
8. Cloudflare free plan limits for a Worker: 100,000 requests/day, 10 ms CPU per request — proxying
   uses almost no CPU. The Worker URL is the public link in the X post, README and this doc; the
   Render URL stays the origin/backup.

---

## 4. Environment variables

Built-in defaults are shown; values in parentheses are what the live demo sets (same values in the Vercel
project env and in `render.yaml` — the current reveal config). `ANDRINX_APP=tracer` selects the Tracer app
on Vercel (unset = main site).

| Variable | Default (public mode) | Meaning |
|---|---|---|
| `ANDRINX_APP` | unset (= `site`) | On Vercel: `tracer` runs the Tracer demo (`src/web-server.mjs`); leave unset on the main-site project |
| `DEMO_MODE` | `local` (or `public` in the Docker image / on Vercel with `ANDRINX_APP=tracer`) | `public` enables the limits below; `--public` does the same |
| `HOST` / `PORT` | `0.0.0.0` / `8787` in public mode; `127.0.0.1` / `8787` locally | Bind address (hosts usually set `PORT`) |
| `TRUST_PROXY` | off | `1` = trust proxy headers for the visitor IP: a valid `X-Andtrinx-Visitor-IP` (sent by the Cloudflare Worker front door) wins, then the first `X-Forwarded-For` hop |
| `HEAVY_PER_IP` | `3` (live: `0`) | Live scans per visitor per window; `0` disables this cap |
| `HEAVY_WINDOW_MIN` | `15` | Window length in minutes |
| `VERIFY_PER_IP` | `20` (live: `0`) | Payment verifications per visitor per window; `0` disables this cap |
| `VERIFY_WINDOW_MIN` | `15` | Window length in minutes |
| `DAILY_SCAN_CAP` | `200` (live: `0`) | Live scans per UTC day across everyone; `0` disables the cap |
| `MAX_QUEUE` | `6` (live: `30`) | Requests allowed to wait behind the running scan; `0` = reject immediately when busy |
| `QUEUE_WAIT_SEC` | `120` (live: `180`) | Give up waiting after this many seconds |
| `CACHE_TTL_SEC` | `600` (public) / `30` (local) | How long completed scans/verifications are reused |
| `DEMO_ALLOWED_TOKENS` | empty | Comma-separated addresses allowed for live `inspect`/`burns` (verification is not restricted) |
| `ANDRINX_TRACE_PRIVATE_KEY` | unset (ephemeral per scan) | Optional stable Ed25519 key so live Traces share one signer. Still self-signed until ERC-8004 identity is registered. Keep it secret |
| `ANDRINX_SIGNER_IDENTITY` | unset | Free-text note in the attestation; not proof of identity |

Invalid values fail fast at startup with a clear message (for example `HEAVY_PER_IP must be an integer…`).

---

## 5. What was verified (25 Dec 2026)

- `npm test`: **107 offline tests pass** (88 at the 25 Dec check; 18 Sentinel tests + 1 scan test were added on 26 Dec, web-server tests unchanged), including `test/web-server.test.mjs` (11 tests): config parsing,
  page/health/validation/caching in local mode, per-visitor limit + `Retry-After` + quota on cache hits,
  shared in-flight scans, serial queue + full-queue `503` with refund, queue-wait timeout refund, daily cap
  across visitors with `X-Forwarded-For` and UTC-midnight reset, per-visitor buckets via the front-proxy
  `X-Andtrinx-Visitor-IP` header (valid IP only, malformed falls back to `X-Forwarded-For`), allowlist,
  verification limit + cache, and real saved Traces served unchanged with valid attestations.
- Headless-browser check of the public-mode page: banner shows "3 of 3 live scans left for you", six saved
  results render, clicking "MEMORIA — burn audit" shows the saved note + 6 confirmed claims, the
  "native ETH sample" button fills the verify form, no console errors.
- One real live scan through the public-mode server (MEMORIA `inspect`): `200` in **31.0 s**, 4 confirmed /
  1 failed / 1 unverifiable, attested; quota went 3 → 2 and daily 200 → 199; the same request again came from
  cache in **3 ms** with no quota used.
- Light/dark theme check (CDP, local public-mode server): default is dark; the header sun/moon button
  switches to light, saves the choice in `localStorage`, and the page reloads straight into the saved theme
  with no flash. Both themes: no console/page errors, no external requests, saved Trace + error + `<details>`
  + copy fallback still work. No horizontal overflow at 1440/1280/1180/1041 and at 390/375/360/344/320 px
  (below 1280 px the header hides the status pill first; below 1120 px it hides the centre nav). Contrast of
  the light theme's small labels was checked against white/paper backgrounds (saved dates, footer meta, dim
  text ≥ 4.5:1); automated 5/5 theme checks, header 11/11 widths, narrow-mobile 8/8 checks.
- GitHub push done (25 Dec 2026, 16:50 UTC): public repo `Devolxxa1/andtrinx-site`, branch `main`, 68
  tracked files; verified via GitHub API and `git ls-remote` (`main...origin/main`).
- **Production deploy (26 Dec 2026):** Render Blueprint `andtrinx-tracer-demo` is live at
  <https://andtrinx-tracer-demo.onrender.com>. The first external hit returned Render's `503`
  "Application loading" page while the free instance woke; `/api/health` then returned `200` →
  `{"ok":true,"service":"andtrinx-tracer","version":"0.1.0","mode":"public"}`.
- **Production page:** `/` serves the theme-toggle build — full light-theme CSS, inline pre-paint theme
  script, the theme button, six saved-result cards, no external images or scripts. A full-page render shows
  the dark default landing layout and the live banner ("3 of 3 live scans left for you · 199 of 200 live scans
  left today").
- **Production limits (`/api/usage`):** public mode; 3 live scans per visitor per 15 min, 20 verifications per
  visitor per 15 min, 200 live scans per UTC day, one scan at a time, queue 6, cache 600 s, no token allowlist.
  The tests below moved the global counter 200 → 196 (4 live scans); the refused 4th request in the limit test
  did not consume a unit.
- **Saved result (production):** `/api/samples/memoria-burns` returned trace `251d2ee2-…` — 6 confirmed /
  0 failed / 0 unverifiable, Ed25519 signature (88 base64 chars).
- **Live inspect (production):** MEMORIA `inspect` returned trace `46c049bc-ba76-406b-a5cf-ab8622320dc6` in
  **9.6 s** — 4 confirmed / 0 failed / 2 unverifiable. `ownership_renounced` was `unverifiable` (`owner()`
  reverted); `lp_locked_pons` was `unverifiable` because GeckoTerminal answered HTTP 429 while DexScreener
  answered, so liquidity was reported from DexScreener only and the Pons lock check stayed `unverifiable`.
  The missing-source rule held in production.
- **Payment verification (production):** the native ETH sample (`0xecaf9ed2…`, recipient `0x1cbaf24d…`, min
  0.05 ETH) returned `200`, trace `5ebf2ab6-9502-401a-8f27-5d73885e1838` — 4 confirmed / 0 failed /
  0 unverifiable, Ed25519 attested.
- **Refusal path (production):** from one visitor bucket (same relay IP), three uncached live `inspect` scans
  succeeded in 2.1–3.6 s each (Pons launch locker, Pons v2 launch factory, Uniswap v4 PoolManager addresses);
  quota went 3 → 2 → 1 → 0 and daily went 199 → 196. The 4th inspect returned **HTTP 429**,
  `Retry-After: 858`, body `{"error":"Public demo limit: 3 live scans per visitor every 15 minutes. Try again
  in about 15 min — saved results are free and unlimited.","retryAfterSeconds":858}`, and left the daily
  counter unchanged. That bucket still had 19 of 20 verifications left after the one payment check.
- These production checks used external HTTP relays (a reader and a CORS relay) because the dev PC's network
  could not open `*.onrender.com` directly; the relays only forwarded the public requests. The owner should
  still open the page on his own phone once before posting.
- **Not done / optional:** custom domain, stable signing key (`ANDRINX_TRACE_PRIVATE_KEY`), token allowlist,
  analytics. (The temporary tunnel to the dev machine is only for private testing and must never be posted
  to X.)
- **Reachability finding (26 Dec 2026, ~08:24 UTC):** the owner's network cannot open the Render URL at all —
  `andtrinx-tracer-demo.onrender.com` → `216.24.57.16` / `216.24.57.18`, TCP/TLS times out; `*.vercel.app`
  also times out there; `render.com`, `github.com`, `huggingface.co` / `*.hf.space` and Cloudflare
  `*.pages.dev` load. Two external relays still answered `/api/health` `200` in the same minutes, so the
  Render service itself is healthy; the block is on Render's serving IPs. A tunnelmole quick tunnel to the
  local public-mode server (200, 360,275-byte root, Chrome rendered the landing page) is only a stopgap.
  Hugging Face was evaluated as a mirror but its Docker Spaces now require PRO ($9/mo), so it is parked
  (Option D). **Chosen fix: Option E**, a free Cloudflare Worker front door (`deploy/cloudflare-worker.js`).
  The Worker logic was exercised locally against an echo origin and the local public-mode server: GET `/`,
  `/api/health`, `/api/samples`, `/api/usage`, POST `/api/verify` with JSON body, 400 validation paths, and
  the forwarded `X-Andtrinx-Visitor-IP` header (spoofed incoming value overwritten). The server's handling of
  that header is covered by the new unit test (`npm test` → 88 pass).
- **Cloudflare Worker front door — live and verified (26 Dec 2026, ~11:04–11:20 UTC):** the owner deployed
  the Worker from his Cloudflare account as `andtrinx-tracer` (subdomain `devolxxa1`) →
  **<https://tracer.devolxxa1.workers.dev>**; DNS resolves to Cloudflare edge (`104.21.69.176`,
  `172.67.210.253`), and the URL **loads from the owner's PC**, where direct `*.onrender.com` times out.
  Verified directly through the Worker (no relay): `/api/health` `200` in 1.8 s → `{"ok":true,"service":
  "andtrinx-tracer","version":"0.1.0","mode":"public"}`; `/api/usage` → limits match the banner, fresh
  visitor bucket (3 live scans, 20 verifications), daily 200. `/` → `200`, 360,275 bytes, `text/html;
  charset=utf-8`, `Cache-Control: no-store`: title, light-theme CSS, pre-paint theme script, theme button and
  hero present; 0 external images/scripts; 0 replacement characters. Saved Trace `/api/samples/memoria-burns`
  → `200` in 1.6 s, trace `251d2ee2-6145-40b1-b6c7-bc2525a2b1ab`, 6 confirmed / 0 failed / 0 unverifiable,
  Ed25519 signature (88 chars). Live `inspect` of MEMORIA → `200` in 87.7 s (the Render origin was waking;
  that wait is the cold start, not a Worker cold start) — trace `d18e8980-7b8c-4840-87f2-ff2412824827`,
  5 confirmed / 0 failed / 1 unverifiable (`ownership_renounced`: `owner()` reverted), quota 3 → 2, daily
  200 → 199. Native ETH payment sample → trace `d076d557-b3ba-4c66-9130-5378c8d90e42`, 4 confirmed /
  0 failed / 0 unverifiable; verifications 20 → 19. Two more uncached live inspects (Pons launch locker
  `0x2674…4952`, Pons v2 factory `0x7ed5…ec7e`) ran in 2.2–2.3 s each → 1 confirmed / 3 failed /
  2 unverifiable, quota 2 → 1 → 0, daily 199 → 197. The 4th live scan returned **HTTP 429**, `Retry-After:
  790`, body `{"error":"Public demo limit: 3 live scans per visitor every 15 minutes. Try again in about
  14 min — saved results are free and unlimited.","retryAfterSeconds":790}`, daily unchanged at 197. So the
  Worker's `X-Andtrinx-Visitor-IP` (from `CF-Connecting-IP`) buckets per visitor through the front door.
  Headless Chrome through the Worker: theme suite passed (dark default; toggle to light saves the choice;
  reload starts in light pre-paint; toggle back to dark; 390 px mobile light layout has no horizontal
  overflow and the toggle stays visible next to the CTA), no external requests. The temporary tunnelmole
  tunnel stays private and must never be posted to X.

---

## 6. Go-live checklist — passed 26 Dec 2026

1. **Done (25 Dec 2026):** repo is public at <https://github.com/Devolxxa1/andtrinx-site>; no `.env` or key
   file is tracked.
2. **Done (26 Dec 2026):** deployed with `render.yaml` as `andtrinx-tracer-demo` on the free Render plan, and
   the free Cloudflare Worker front door (`deploy/cloudflare-worker.js`) as `andtrinx-tracer` →
   <https://tracer.devolxxa1.workers.dev>, which loads from the owner's network.
3. **Done:** `/api/health` → `"ok": true, "mode": "public"`; `/api/usage` → limits match the banner (checked
   through the Worker as well).
4. **Done through the Worker on the owner's PC:** one saved result, one live inspect, one payment
   verification, two more live inspects; quotas moved correctly (details in §5).
5. **Done through the Worker:** the 4th live scan in 15 minutes returned HTTP 429 with the friendly limit
   message and `Retry-After`, not a crash or an error page.
6. **Cleared, not posted yet:** the with-link X post (`brand/x-feedback-post.md` §1b) now uses
   <https://tracer.devolxxa1.workers.dev> once the owner has opened the page himself. Current wording
   (29 Dec 2026): "live now as a Tracer v0.1 preview", "one live scan at a time — the free instance may take
   30–90 s to wake", "public reveal targeted 2 Jan 2027 — a product reveal, not a token launch", no ticker,
   no contract, no token date.
7. **Optional, not done:** custom domain (Cloudflare Worker → Custom Domains); `DEMO_ALLOWED_TOKENS` if the
   RPC struggles; stable `ANDRINX_TRACE_PRIVATE_KEY` so live Traces share one signer fingerprint.

**Never claim:** "audited", "live users", "SLA", "unlimited", or "always instant". The demo is read-only,
free, one scan at a time over a shared queue — say so plainly.

---

## 7. Later (not now)

- Telegram bot: only after the site demo is stable and feedback says people want it. It would call the same
  Tracer functions server-side; the same queue/daily cap must apply so the bot cannot bypass the limits.
- Persistent rate limiting / analytics if traffic justifies it (today: no tracking, only error logs).
- Paid tier via USDG/x402: evaluate only if usage costs appear (`docs/03-roadmap.md` Phase 4).

---

## 8. Sentinel's own separate demo (built 27 Dec 2026 UTC; **live on Vercel 1 Jan 2027**; Cloudflare Worker front door pending)

Sentinel is **not** in the Tracer demo above and never shares its page, Worker, blueprint or limits. Its
standalone demo is a separate app on its own Vercel project `andtrinx-sentinel` (same Option V pattern as the
main site: `ANDRINX_APP=sentinel`, public mode applied automatically when `VERCEL` is set, function
`maxDuration: 300`):

| Sentinel demo | File |
|---|---|
| Server (own routes; also the Vercel handler) | `src/sentinel-web-server.mjs` (`npm run web:sentinel` local port 8791, `npm run web:sentinel:public`) |
| Vercel entry point | `api/index.js` (selects site / tracer / sentinel by `ANDRINX_APP`), `scripts/build-vercel-site.mjs` |
| Page (self-contained, Sentinel-only — owner's uncommitted redesign, served from the local tree) | `web/sentinel/index.html` |
| Tests (158 total across the repo; Sentinel page/API + source claims + Vercel handler included) | `test/sentinel-web-server.test.mjs`, `test/sentinel.test.mjs`, `test/vercel-sentinel.test.mjs` |
| Current public origin | Vercel project `andtrinx-sentinel` → `https://and-sentinel-site.vercel.app` |
| PWA files for device alerts (served at the site root; copied to `public/` by the Vercel build) | `web/sentinel/sw.js`, `manifest.webmanifest`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png` (icons: `npm run build:sentinel-icons`) |
| Hosted watch monitor + push API + cron (to create) | `deploy/cloudflare-worker-sentinel-monitor.js` (built by `npm run build:sentinel-worker`) → Worker `sentinel-monitor` + KV `SENTINEL_KV` + VAPID vars; steps below |
| Cloudflare Worker front door (to create) | `deploy/cloudflare-worker-sentinel-vercel.js` → Worker name `sentinel` → `https://sentinel.devolxxa1.workers.dev` (forwards to the Vercel origin) |
| Old Render fallback (unused) | `render-sentinel.yaml` + `deploy/cloudflare-worker-sentinel.js` |

**Endpoints (all others return `404`, including every Tracer route):** `GET /`, `/index.html`, `/api/health`
(`service: "andtrinx-sentinel"`), `/api/usage`, `/api/samples`, `/api/samples/:id` (`memoria-sentinel-token`,
`memoria-sentinel-approvals`), `POST /api/sentinel/token { address }`, `POST /api/sentinel/wallet { wallet, token }`
→ `202` job + `Location: /api/sentinel/jobs/:id` (`200` when an identical cached/queued job is reused), and
`GET /api/sentinel/jobs/:id` → `queued | running | done | error`. The page polls the job because a live token
check walks four full event histories (~21 s observed locally; 60 `eth_getLogs` queries); wallet approvals took
6–8 s. Jobs are in memory (kept 15 min, max 200); nothing is written to disk.

**Limits in public mode** (separate `SENTINEL_*` variables — the Tracer names do not affect this server):

| Variable | Default (public) | Meaning |
|---|---|---|
| `SENTINEL_DEMO_MODE` | `local` (`public` in the blueprint; `--public` also works) | Enables the limits below |
| `PORT` / `HOST` | `8791` / `127.0.0.1` local, `0.0.0.0` public | Bind address |
| `TRUST_PROXY` | off | Trust `X-Andtrinx-Visitor-IP` (valid IP only) then first `X-Forwarded-For` hop |
| `SENTINEL_SCANS_PER_IP` | `3` | Live checks per visitor per window; `0` disables |
| `SENTINEL_SCAN_WINDOW_MIN` | `15` | Window minutes |
| `SENTINEL_DAILY_SCAN_CAP` | `60` | Live checks per UTC day across everyone (lower than Tracer's 200: a token check is ~60 RPC queries); `0` disables |
| `SENTINEL_MAX_QUEUE` | `4` | Checks allowed to wait behind the one running check |
| `SENTINEL_QUEUE_WAIT_SEC` | `120` | Give up waiting after this many seconds (job reports `error`, quota refunded) |
| `SENTINEL_CACHE_TTL_SEC` | `600` | How long finished checks are reused (no quota used on a cache hit) |
| `SENTINEL_ALLOWED_TOKENS` | empty | Comma-separated token addresses allowed for live checks (saved results are always available) |
| `ANDRINX_TRACE_PRIVATE_KEY` | unset (ephemeral) | Optional stable Ed25519 signer; keep secret |

Refusals: `429` + `Retry-After` for the visitor or daily limit; `503` + `Retry-After: 60` when the queue is
already full (visitor and daily quota refunded); `403` for a token outside the allowlist. Saved results are
free and unlimited. Verified locally: `npm test` 117 pass; live public-mode wallet job 6.0 s, live token check
21.2 s, fresh page-run wallet job 7.6 s, zero console errors / external requests in headless Chrome
(`docs/05-sentinel.md` §5.2).

**Production env on the Vercel project `andtrinx-sentinel`** (set 1 Jan 2027; `vercel env update <name> production --value X --yes`):

| Variable | Value | Meaning |
|---|---|---|
| `ANDRINX_APP` | `sentinel` | Selects the Sentinel app in `api/index.js` |
| `SENTINEL_DEMO_MODE` | `public` | Public demo banner + limits |
| `TRUST_PROXY` | `1` | Trust the forwarded visitor IP |
| `SENTINEL_SCANS_PER_IP` | `0` | Uncapped per visitor (owner choice) |
| `SENTINEL_DAILY_SCAN_CAP` | `0` | Uncapped per day |
| `SENTINEL_SCAN_WINDOW_MIN` | `15` | Rate window minutes |
| `SENTINEL_MAX_QUEUE` | `30` | Checks allowed to wait behind the running check |
| `SENTINEL_QUEUE_WAIT_SEC` | `180` | Give up waiting after this many seconds |
| `SENTINEL_CACHE_TTL_SEC` | `600` | Finished checks reused for 10 min |

Vercel limits: in-memory per warm function instance (not shared across instances), jobs kept 15 min, max 200,
nothing written to disk. A live token check now takes ~1–2 min (on-chain scans + verified-source lookup on
Blockscout via the keyless `r.jina.ai` fallback); wallet approvals ~18 s.

**Deployed 1 Jan 2027 (CLI, verified through the reader relay):** `vercel --prod` from the local tree with a
temporary `.vercel` link to `andtrinx-sentinel` (restore `.vercel` afterwards, remove `.env.local`, revert
`.gitignore`). Verified: production alias `https://and-sentinel-site.vercel.app` READY; `/api/health` →
`andtrinx-sentinel`, mode `public`; `/api/usage` → 0 / 0 caps, queue 30, cache 600 s; `/api/samples/memoria-sentinel-token`
serves the 13-claim signed Trace; page contains the Sentinel logo (SVG data URI + hero logo), "Answers 13 questions"
and the 7 new claim labels; Tracer routes are not served by this project.

### Deploy steps (owner — the remaining Cloudflare Worker front door)

1. Cloudflare dashboard → **Workers & Pages → Create → Worker** → name it exactly `sentinel` → **Deploy** →
   **Edit code** → replace everything with `deploy/cloudflare-worker-sentinel-vercel.js` → **Deploy**.
   URL: `https://sentinel.devolxxa1.workers.dev`; it forwards to the Vercel origin and passes the visitor IP.
2. Verify through the Worker URL: `/api/health` → `andtrinx-sentinel`, mode `public`; `/api/usage` → 0 caps,
   queue 30, cache 600 s; `/api/samples` → exactly the two Sentinel saved results; one live wallet check
   completes; `/api/inspect`, `/api/burns`, `/api/verify` and `/api/samples/memoria-inspect` return `404`.
   Record the result in `docs/05-sentinel.md` §5.3.
3. Do **not** post a Sentinel link until step 2 passes and the owner has opened the page on his phone once.
   Never describe Sentinel as an audit or safety verdict, and never list it as part of the Tracer site.
4. Redeploying later: `vercel --prod` with the `.vercel` link pointed at `andtrinx-sentinel` (CLI-only so the
   owner's uncommitted page is served without committing it). The old Render blueprint path is kept only as a
   fallback (`render-sentinel.yaml` + `deploy/cloudflare-worker-sentinel.js`).

### Hosted watch monitor + per-device Web Push alerts (owner — Worker `sentinel-monitor`)

One Worker does both (§3.9–§3.10 of `docs/05-sentinel.md`): it serves the site by proxying every non-API
request to `SENTINEL_ORIGIN` (the Vercel origin), answers `/api/watch` and `/api/push/*` itself, and runs the
Cron Trigger that re-checks env watches (`SENTINEL_WATCHES` → webhook) and every device's watches (→ Web Push).

1. Locally: `npm run vapid-keys` → prints `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, a placeholder
   `VAPID_SUBJECT`. Keep `VAPID_PRIVATE_KEY` secret (never commit it, never put it in the site).
2. Cloudflare dashboard → **Workers & Pages → Create → Worker** → name `sentinel-monitor` → **Deploy** →
   **Edit code** → replace everything with `deploy/cloudflare-worker-sentinel-monitor.js` → **Deploy**.
3. **Storage & Databases → KV** → create namespace e.g. `sentinel-watch` → Worker `sentinel-monitor` →
   **Settings → Bindings** → KV namespace, variable name `SENTINEL_KV` → that namespace.
4. **Settings → Variables and Secrets**: `VAPID_PUBLIC_KEY` (plain), `VAPID_PRIVATE_KEY` (secret),
   `VAPID_SUBJECT` (plain, `mailto:you@example.com` or `https://…`); optionally `SENTINEL_WATCHES` (JSON
   array, e.g. `[{"kind":"token","address":"0xc84b…bd35","label":"MEMORIA"}]`), `SENTINEL_ALERT_WEBHOOK`
   (e.g. a Discord webhook URL for the whole feed), `SENTINEL_ORIGIN` (defaults to
   `https://and-sentinel-site.vercel.app`).
5. **Settings → Triggers → Cron Triggers** → add `*/15 * * * *` (every 15 minutes; every minute is the
   Cloudflare minimum but wasteful — each tick re-checks every unique watched subject).
6. Open the site **through the Worker URL** (`https://sentinel-monitor.<your-subdomain>.workers.dev`) — that
   origin serves the Vercel page and `/api/push/*` same-origin, so the Watch mode panel can register this
   device. (Opening the bare Vercel URL still works for checks, but `/api/push/config` is a 404 there and the
   panel says alerts are not switched on at that address.) A custom domain on the Worker works the same way.
7. Check: `GET <worker>/api/push/config` → `{ ok: true, enabled: true, publicKey: "<VAPID_PUBLIC_KEY>" }`;
   `GET <worker>/api/watch` → `{ ok: true, watches: [...] }` (after the first tick). On a phone: open the
   Worker URL, run a token or wallet check, tap **Watch + alert my device**, allow notifications, tap
   **Send test notification**. On iPhone/iPad add the page to the Home Screen first (iOS 16.4+).
8. The first tick after a watch is added only stores its baseline; notifications start on later ticks when
   something observable changes. Tick latency is the Cron interval — say "checked every few minutes", never
   "real-time".
