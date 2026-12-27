# Public demo — limits, hosting and go-live checklist

Status: **live as of 26 Dec 2026 — public link <https://andtrinx-tracer.devolxxa1.workers.dev>**, a free
Cloudflare Worker front door (`deploy/cloudflare-worker.js`) in front of the free Render origin
<https://andtrinx-tracer-demo.onrender.com> (direct `*.onrender.com` is blocked on the owner's network).
Go-live checklist §6 passed (evidence in §5); the with-link X post is cleared once the owner has opened the
Worker page himself. Public repo: <https://github.com/Devolxxa1/andtrinx-tracer>. The free origin sleeps
when idle, so the first load after a quiet period can take 30–90 s to wake.

The demo is the same zero-dependency Node server (`src/web-server.mjs`) that powers `npm run web`, started in
**public mode**. It serves the same single-page site (`web/index.html`: four tool tabs — Inspect, Burns,
Verify, Sentinel check — eight saved results, light + dark theme, no external fonts, CDNs, wallets or
trackers) and adds limits so one visitor cannot exhaust the free public RPC for everyone.

---

## 1. What "limited" means

Public mode is on with `npm run web:public`, `DEMO_MODE=public` or `--public`. Defaults:

| Limit | Default | Why |
|---|---|---|
| Live scans per visitor (`inspect` + `burns` + Sentinel jobs) | **3 per 15 min**, per IP | Full-history scans cost ~15 `eth_getLogs` calls on a rate-limited free RPC (a Sentinel token check costs ~60) |
| Payment verifications per visitor | **20 per 15 min**, per IP | Cheap (1–4 RPC calls) but still limited |
| Live scans running at once | **1** (queue holds **6**, waits up to **120 s**) | Concurrent scans trigger HTTP 429 on the public RPC; queued requests get `503` when the queue is full; a queued Sentinel job that cannot start reports `error` on the job instead (and refunds its quota) |
| Live scans across all visitors | **200 per UTC day** | Hard cap on daily RPC usage; resets at 00:00 UTC |
| Trace cache | **10 min** (30 s locally) | Repeat requests for the same token / tx are instant and use **no quota**; in-flight scans are shared; finished Sentinel jobs are reused for the same TTL |
| Saved results (`/api/samples/*`) | **unlimited** | Real signed Traces shipped in `traces/` (six Tracer + two Sentinel); static JSON, no RPC calls |
| Optional token allowlist (`DEMO_ALLOWED_TOKENS`) | off (any valid address) | Set it to restrict live scans to named tokens if the RPC struggles |

Fairness rules implemented in the server:

- **Cache hits and joined in-flight requests never use quota** — so popular tokens (MEMORIA, NOMAD) are served
  from cache after the first scan.
- **A request that never ran gets its quota back** — if the queue is full or the wait times out, both the
  visitor ticket and the daily unit are refunded (same for a Sentinel job that never starts).
- **Sentinel checks are polled jobs, not long requests** — `POST /api/sentinel/token` and
  `POST /api/sentinel/wallet` take their quota unit immediately (after validation and allow-list) and return
  `202` with a job id; the page polls `GET /api/sentinel/jobs/:id` every 2.5 s, so a multi-minute token check
  never holds one HTTP request open through the Worker or Render. An identical request while the job is
  queued/running joins it (same id, no extra quota); a finished job is reused for the cache TTL with no
  quota; jobs are in memory and kept 15 min after finishing (a Render restart loses them → `404`).
- **A missing/blocked source is `unverifiable`**, never `failed` — the demo does not change Tracer's status
  semantics; it only gates how often live scans can run.
- **Saved results are labelled** — the UI prepends "Saved Trace — captured YYYY-MM-DD. Loaded unchanged from
  `traces/`; live state may have changed since." The JSON is served unchanged, so its Ed25519 attestation still
  verifies.
- **Refusals explain themselves** — `429` with `Retry-After` (visitor limit) or a message pointing at
  `00:00 UTC` (daily cap); `503` with `Retry-After: 60` when the queue is full or waited too long.

The page shows a **"Public demo — limited live scans"** banner with the visitor's remaining quota (from
`GET /api/usage`) and refreshes it after every request.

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
| GET | `/api/inspect?address=0x…` | Tracer v0.1 `inspect_token` (live scan, limited) |
| GET | `/api/burns?address=0x…&minBurnedPct=…` | Burn Tracer `audit_burns` (live scan, limited; threshold optional) |
| POST | `/api/verify` | `verify_transfer` with `{ txHash, recipient?, token?, minAmount? }` (limited, cached) |
| POST | `/api/sentinel/token` | Sentinel v0.1 `token_security_check` with `{ address }` → `202` job `{ id, task, status: "queued", createdAt }` + `Location: /api/sentinel/jobs/:id` (limited, shares queue/cache; poll the job) |
| POST | `/api/sentinel/wallet` | Sentinel v0.1 `wallet_approvals` with `{ wallet, token }` → `202` job (same rules; poll the job) |
| GET | `/api/sentinel/jobs/:id` | `200` `{ id, task, status: queued \| running \| done \| error, createdAt, startedAt?, finishedAt?, trace?, error?, retryAfterSeconds? }`; `404` for unknown/expired |
| GET | `/api/samples` | Metadata list of the eight saved Traces in `traces/` |
| GET | `/api/samples/:id` | One saved Trace, unchanged: `memoria-inspect`, `memoria-burns`, `nomad-inspect`, `nomad-burns`, `native-verify`, `erc20-verify`, `memoria-sentinel-token`, `memoria-sentinel-approvals` |

Inputs are validated server-side; request bodies are capped at 16 KB; there is no path surface beyond the
fixed sample ids.

---

## 3. Hosting

### Option A — Render Blueprint (recommended free route)

`render.yaml` in the repo root defines a free web service with public mode and the default limits. **Done:
deployed 26 Dec 2026 as `andtrinx-tracer-demo` → <https://andtrinx-tracer-demo.onrender.com>.**

1. Source is public at <https://github.com/Devolxxa1/andtrinx-tracer>; `main` tracks `origin/main` and `git status`
   is clean. (For a fresh copy: create an empty public repo, `git remote add origin <url>`, `git push -u origin main`.
   No `.env` or key file is tracked.)
2. On [Render](https://render.com): **New → Blueprint**, pick `Devolxxa1/andtrinx-tracer`, apply (or open
   <https://render.com/deploy?repo=https://github.com/Devolxxa1/andtrinx-tracer> while signed in). Render runs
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
**<https://andtrinx-tracer.devolxxa1.workers.dev>** (verified through the Worker from the owner's PC — §5).
Steps as done:

1. Create a free account at <https://dash.cloudflare.com/sign-up> (no card needed).
2. **Workers & Pages → Create → Worker** (the "Hello World" starter) → name it `andtrinx-tracer`
   → **Deploy**. Note the `*.workers.dev` subdomain Cloudflare gives your account (here `devolxxa1`).
3. **Edit code** → replace everything with the contents of `deploy/cloudflare-worker.js` → **Deploy**.
4. URL: `https://<worker-name>.<your-subdomain>.workers.dev` (here
   <https://andtrinx-tracer.devolxxa1.workers.dev>). Check `/api/health` →
   `"ok": true, "mode": "public"`.
5. The Worker forwards the visitor's real IP in `X-Andtrinx-Visitor-IP`. The server trusts that
   header only when `TRUST_PROXY=1` and only if it parses as an IP, so per-visitor quotas still work
   behind the Worker even though Render then sees the Worker's IP. The server commit
   "Read forwarded visitor IP in front-proxy mode" is live on Render; verified 26 Dec 2026 with a
   fresh visitor bucket through the Worker (3 live scans, then a `429` on the 4th — §5). If Render was
   ever redeployed from older code, click **Manual Deploy** in Render.
6. Limits are unchanged: 3 live scans / visitor / 15 min, 20 verifications / visitor / 15 min, 200
   live scans / UTC day, one scan at a time (queue 6). Without the header the server falls back to the
   first `X-Forwarded-For` hop. A direct visitor to the Render URL can send the header too, so the
   per-visitor cap is best-effort; the daily cap is global.
7. The Render origin still sleeps when idle: the first load after a quiet period can take 30–90 s
   (Render shows "Application loading"; reload; one cold live scan through the Worker took ~88 s).
   The Worker itself has no cold start.
8. Cloudflare free plan limits for a Worker: 100,000 requests/day, 10 ms CPU per request — proxying
   uses almost no CPU. The Worker URL is the public link in the X post, README and this doc; the
   Render URL stays the origin/backup.

---

## 4. Environment variables

| Variable | Default (public mode) | Meaning |
|---|---|---|
| `DEMO_MODE` | `local` (or `public` in the Docker image) | `public` enables the limits below; `--public` does the same |
| `HOST` / `PORT` | `0.0.0.0` / `8787` in public mode; `127.0.0.1` / `8787` locally | Bind address (hosts usually set `PORT`) |
| `TRUST_PROXY` | off | `1` = trust proxy headers for the visitor IP: a valid `X-Andtrinx-Visitor-IP` (sent by the Cloudflare Worker front door) wins, then the first `X-Forwarded-For` hop |
| `HEAVY_PER_IP` | `3` | Live scans per visitor per window; `0` disables this cap |
| `HEAVY_WINDOW_MIN` | `15` | Window length in minutes |
| `VERIFY_PER_IP` | `20` | Payment verifications per visitor per window; `0` disables this cap |
| `VERIFY_WINDOW_MIN` | `15` | Window length in minutes |
| `DAILY_SCAN_CAP` | `200` | Live scans per UTC day across everyone; `0` disables the cap |
| `MAX_QUEUE` | `6` | Requests allowed to wait behind the running scan; `0` = reject immediately when busy |
| `QUEUE_WAIT_SEC` | `120` | Give up waiting after this many seconds |
| `CACHE_TTL_SEC` | `600` (public) / `30` (local) | How long completed scans/verifications are reused |
| `DEMO_ALLOWED_TOKENS` | empty | Comma-separated addresses allowed for live `inspect`/`burns` (verification is not restricted) |
| `ANDRINX_TRACE_PRIVATE_KEY` | unset (ephemeral per scan) | Optional stable Ed25519 key so live Traces share one signer. Still self-signed until ERC-8004 identity is registered. Keep it secret |
| `ANDRINX_SIGNER_IDENTITY` | unset | Free-text note in the attestation; not proof of identity |

Invalid values fail fast at startup with a clear message (for example `HEAVY_PER_IP must be an integer…`).

---

## 5. What was verified (25 Dec 2026; Sentinel web surface added 27 Dec 2026 UTC)

- **Sentinel web surface (built 26 Dec 2026 Pacific, deployed 27 Dec 2026 ~01:48 UTC):** commit `2a36413`.
  `npm test`: **111 offline tests pass** (88 original + 18 Sentinel + 1 scan + 4 new Sentinel web-demo tests;
  `test/web-server.test.mjs` now has 15 tests, incl. Sentinel page surface, validation, local job wiring +
  cached reuse, scan error + retry, public quota/cache/allow-list/in-flight join, queue wait-timeout error
  job + quota refund, and 8 saved samples with valid attestations). Headless Chrome (local server, page bytes
  identical to the deployed 374,616-byte page): 13/13 — 4 tabs, Sentinel tab opens on Token check, Wallet
  approvals toggle, both saved Sentinel Traces render with evidence tables and `/address/` links, light
  theme, 390 px mobile with no horizontal overflow, one live wallet-approvals run completes through the
  page's polling flow, no console/page errors. Through the public Worker: page has Sentinel tab + 8 samples;
  `POST /api/sentinel/wallet` → `202` → polled `done` in ~4 s (4 confirmed, attestation valid);
  `POST /api/sentinel/token` → `202` → polled 5× → `done` in ~19 s (3 confirmed / 2 failed / 1
  unverifiable, attestation valid — warm RPC run; expect ~2 min or more when slow); cached wallet repeat
  → `200` same job id; bad address → `400`; unknown job → `404`; usage 3 → 1 visitor scans, daily 200 → 198.
- `npm test` before the Sentinel web surface: **107 offline tests** (88 at the 25 Dec check; 18 Sentinel tests + 1 scan test added on 26 Dec), including `test/web-server.test.mjs` (11 tests then): config parsing,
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
- GitHub push done (25 Dec 2026, 16:50 UTC): public repo `Devolxxa1/andtrinx-tracer`, branch `main`, 68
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
  **<https://andtrinx-tracer.devolxxa1.workers.dev>**; DNS resolves to Cloudflare edge (`104.21.69.176`,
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

1. **Done (25 Dec 2026):** repo is public at <https://github.com/Devolxxa1/andtrinx-tracer>; no `.env` or key
   file is tracked.
2. **Done (26 Dec 2026):** deployed with `render.yaml` as `andtrinx-tracer-demo` on the free Render plan, and
   the free Cloudflare Worker front door (`deploy/cloudflare-worker.js`) as `andtrinx-tracer` →
   <https://andtrinx-tracer.devolxxa1.workers.dev>, which loads from the owner's network.
3. **Done:** `/api/health` → `"ok": true, "mode": "public"`; `/api/usage` → limits match the banner (checked
   through the Worker as well).
4. **Done through the Worker on the owner's PC:** one saved result, one live inspect, one payment
   verification, two more live inspects; quotas moved correctly (details in §5).
5. **Done through the Worker:** the 4th live scan in 15 minutes returned HTTP 429 with the friendly limit
   message and `Retry-After`, not a crash or an error page.
6. **Cleared, not posted yet:** the with-link X post (`brand/x-feedback-post.md` §1b) now uses
   <https://andtrinx-tracer.devolxxa1.workers.dev> once the owner has opened the page himself. Keep "limited
   public demo", "free instance may take 30–90 s to wake", no ticker, no contract, no token date.
7. **Optional, not done:** custom domain (Cloudflare Worker → Custom Domains); `DEMO_ALLOWED_TOKENS` if the
   RPC struggles; stable `ANDRINX_TRACE_PRIVATE_KEY` so live Traces share one signer fingerprint.
8. **Done (27 Dec 2026 UTC):** Sentinel tab + 8 saved results deployed (commit `2a36413`); live wallet and
   token jobs verified through the Worker with valid attestations, cache repeat, validation and quota
   accounting (details in §5). Public post about Sentinel not written/posted yet — keep "one-shot checks,
   not an audit, no monitoring" wording.

**Never claim:** "audited", "live users", "SLA", "unlimited", or "always instant". The demo is read-only, free
and limited — say so plainly.

---

## 7. Later (not now)

- Telegram bot: only after the site demo is stable and feedback says people want it. It would call the same
  Tracer functions server-side; the same queue/daily cap must apply so the bot cannot bypass the limits.
- Persistent rate limiting / analytics if traffic justifies it (today: no tracking, only error logs).
- Paid tier via USDG/x402: evaluate only if usage costs appear (`docs/03-roadmap.md` Phase 4).
