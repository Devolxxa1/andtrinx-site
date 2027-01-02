# Andtrinx — Tracers v0.1

**Proof, not promises.** Andtrinx is a verifiable-work layer for AI agents on Robinhood Chain. Tracers do real, read-only on-chain work and return a **Trace** where every claim has a status, an answer, evidence and a source.

Andtrinx is a verification-first ecosystem: specialised agents investigating tokens, wallets, liquidity and crypto-related claims, all producing evidence-backed reports through a shared proof engine. Built and tested against live Robinhood Chain data so far:

- **Tracer v0.1** — token diligence (`inspect_token`) and payment / burn verification (`verify_transfer`).
- **Burn Tracer** — a **Tracer function** (the Audit burns tool, not a separate agent): burned-supply audit (`audit_burns`), full-history burn reconstruction reconciled against live `balanceOf()`.
- **Sentinel v0.1** (agent #2, built 26 Dec 2026; CLI + MCP + its own separate demo, live on its own Vercel project `andtrinx-sentinel` at <https://and-sentinel-site.vercel.app> — never merged into the Tracer web demo) — two one-shot, read-only checks: `sentinel_token_check` (6 RPC claims: bytecode, mints from `0x0`, `owner()` status, standard ownership and pause events; plus 7 verified-source claims from Blockscout: verified source/ABI, proxy, restricted functions, mint/blacklist/pause/fee names) and `sentinel_wallet_approvals` (one wallet's ERC-20 approvals on one token: outstanding and unlimited allowances). **Not an audit, no safety verdict.** Watch mode (added 1 Jan 2027): a watch list re-runs a check and records or POSTs a deterministic change receipt (with evidence) to a webhook — locally via the CLI, or hosted 24/7 by the `sentinel-monitor` Cloudflare Worker (built + tested, `deploy/cloudflare-worker-sentinel-monitor.js`; paste it once in the Cloudflare dashboard). Per-device alerts (added 1 Jan 2027): the Sentinel page has a watch panel and a "Watch + alert me" button on every receipt, backed by a service worker/manifest/icons and VAPID-gated `/api/push/*` on the same `sentinel-monitor` Worker (built + tested; needs the owner deploy and VAPID keys). No email/Telegram bot yet.

- **ANDTRINX main website + admin** (**live since 1 Jan 2027** at <https://andtrinx-site.devolxxa1.workers.dev>, hosted on Vercel behind the free Cloudflare Worker) — its own separate service (`src/site-server.mjs`, port 8790): an immersive single-page homepage plus a password-protected `/admin` area to edit the copy, links, statuses and the honest "PUBLIC REVEAL TARGET" countdown. It only links out to the Tracer demo; it is not the Tracer demo and not Sentinel's demo. Local guide, deploy steps and full test report: [`docs/06-site.md`](docs/06-site.md).

Inside Tracer, payment verification, Burn Tracer and holder distribution (top-10 snapshot) are **implemented at v0.1 scope**. **LP-lock verification (Pons graduation only), contract ownership (`owner()` only) and liquidity checks (market-data-reported pools) are partial** and state their limits. Sentinel reads no verified source or ABI (no free verified-ABI source worked from the dev PC on 26 Dec 2026). **Still planned (no code): Claim Checker** (Tracer mode), **Holder Delta** (parked Tracer option), **Liquidity Guard** and **Pulse** (Sentinel watch rules), and **Deployer & Funding Trace** (separate new agent #3). Sentinel's hosted monitor deploy is pending on the owner, and its new watch rules are not built. See the capability audit and roadmap in [`docs/03-roadmap.md`](docs/03-roadmap.md), the ordered next update in [`docs/07-next-update-plan.md`](docs/07-next-update-plan.md) and the Sentinel build record in [`docs/05-sentinel.md`](docs/05-sentinel.md).

> **Live demo (Tracer):** **[tracer.devolxxa1.workers.dev](https://tracer.devolxxa1.workers.dev)** — free Cloudflare Worker front door, read-only, no wallet, live now as a Tracer v0.1 preview (no per-visitor scan caps; one live scan at a time per warm instance, queue 30, max wait 180 s; scans cached 10 min; saved results unlimited). The demo runs on **Vercel** at [and-tracer-site.vercel.app](https://and-tracer-site.vercel.app) (project `andtrinx-tracer`, no sleeping origin); direct `*.vercel.app` is blocked on some networks, so share the Worker link. The Worker switches from the old Render fallback origin to Vercel as soon as its code is replaced with `deploy/cloudflare-worker-tracer-vercel.js` (steps in [`docs/04-demo-hosting.md`](docs/04-demo-hosting.md) §3 Option V).
> **Source code:** public at **[github.com/Devolxxa1/andtrinx-site](https://github.com/Devolxxa1/andtrinx-site)** (pushed 25 Dec 2026). Deploy notes and the completed go-live checks: [`docs/04-demo-hosting.md`](docs/04-demo-hosting.md).

> **Status: 27 December 2026 — working code, not a token launch.**
> No token is deployed. No contracts hold funds. No wallet or paid API key is required.
> Public product reveal target: **2 January 2027** (a product reveal, not a token launch). Planned order: **Tracer → ANDTRINX token → specialised agents.** The token launches after Tracer, only when contracts, legal review, liquidity and security are genuinely ready — no date promised. See [`docs/03-roadmap.md`](docs/03-roadmap.md) for the roadmap and the honest list of hard problems.

---

## What is real today

| Component | Status | Notes |
|---|---|---|
| `inspect_token` Tracer | **Working** | Token diligence, live against Robinhood Chain mainnet (4663) |
| `verify_transfer` Tracer | **Working** | Native ETH and ERC-20 payments / burn claims |
| `audit_burns` — Tracer burn audit (Burn Tracer function) | **Working** | Full-history burned-supply audit, reconciled against live `balanceOf()` |
| `sentinel_token_check` — Sentinel v0.1 (agent #2) | **Working — CLI + MCP + own separate demo (live on Vercel)** | 13 claims: 6 RPC claims (bytecode, full-history scan, mints from `0x0`, `owner()` status, standard `OwnershipTransferred` and `Paused`/`Unpaused` events) + 7 verified-source claims from Blockscout (source/ABI available, proxy, owner-restricted functions, mint / blacklist / pause functions, fee or tax logic) — name and modifier matches only. Not an audit. Never in the Tracer web demo |
| `sentinel_wallet_approvals` — Sentinel v0.1 (agent #2) | **Working — CLI + MCP + own separate demo (live on Vercel)** | 4 RPC claims for one wallet + one token: Approval history scanned, approvals found, outstanding and unlimited (≥ 2^255) allowances from live `allowance()` reads |
| Sentinel watch mode — CLI (added 1 Jan 2027) | **Working — local watch list + webhook alerts** | `watch add/list/remove/run/alerts`: baseline snapshot per watch, deterministic change rules with evidence (new mints, ownership/pause events, `owner()` change, source verified/lost, proxy reported, newly matched source names; new Approval events, new/increased/unlimited approvals), dedupe by fingerprint, retried webhook delivery. Local runs via cron/Task Scheduler, or hosted 24/7 by the `sentinel-monitor` Worker (Cron Trigger + KV; file built + tested, awaiting owner dashboard deploy) |
| Sentinel device alerts - Web Push (added 1 Jan 2027) | **Built + tested - awaiting owner Worker deploy + VAPID keys** | Watch panel on the Sentinel page + "Watch + alert me" on each receipt; no accounts (random device key in the browser); service worker `web/sentinel/sw.js` + manifest + icons; `GET /api/push/config`, `POST /api/push/register`, `GET/POST /api/push/watches`, `POST /api/push/test`, `POST /api/push/unsubscribe` on `sentinel-monitor`; RFC 8291 aes128gcm + VAPID in `src/tracer/webpush.mjs`; `npm run vapid-keys`; per-device push tick in the Worker cron. Not real-time (Cron schedule), no per-device email/Telegram |
| Trace format + statuses | **Working** | `planned / attempted / confirmed / failed / unverifiable` |
| Trace attestation | **Working** | Ed25519 signature + SHA-256 payload hash; self-signed by default (see below) |
| CLI | **Working** | `inspect`, `burns`, `verify`, `sentinel`, `verify-trace` |
| MCP server | **Working** | `npm run mcp` — gives any MCP-capable agent all five read-only tools (`inspect_token`, `verify_transfer`, `audit_burns`, `sentinel_token_check`, `sentinel_wallet_approvals`) |
| Web demo (local) | **Working** | `npm run web` → http://127.0.0.1:8787 (three Tracer tools, light + dark theme, no scan limits; Tracer only — Sentinel is never part of it) |
| Sentinel demo (separate app) | **Live origin on Vercel — Cloudflare Worker front door pending** | `npm run web:sentinel` → http://127.0.0.1:8791 (`web:sentinel:public` for public-mode limits): own server `src/sentinel-web-server.mjs`, own page `web/sentinel/index.html` (2 tools, 2 saved Sentinel results, "What Sentinel does not see"), own tests. Hosted on its own Vercel project `andtrinx-sentinel` (`ANDRINX_APP=sentinel`, <https://and-sentinel-site.vercel.app>, public mode with uncapped limits: 0 per-visitor / 0 daily cap, queue 30, wait 180 s, cache 600 s). Paste `deploy/cloudflare-worker-sentinel-vercel.js` into a Cloudflare Worker named `sentinel` to get <https://sentinel.devolxxa1.workers.dev>; steps in [`docs/04-demo-hosting.md`](docs/04-demo-hosting.md) §8 |
| Public demo mode | **Live (Cloudflare Worker → Vercel origin)** | <https://tracer.devolxxa1.workers.dev> — `DEMO_MODE=public` with the reveal config (`HEAVY_PER_IP=0`, `VERIFY_PER_IP=0`, `DAILY_SCAN_CAP=0`, `MAX_QUEUE=30`, `QUEUE_WAIT_SEC=180`, `CACHE_TTL_SEC=600`): no per-visitor, verification or daily scan caps (`0` = uncapped), one live scan at a time per warm instance (queue 30, wait 180 s), 10-min cache, saved results unlimited. The server's built-in public defaults (when those env vars are unset) are 3 live scans per visitor / 15 min, 20 payment checks per visitor / 15 min, queue 6, 200 live scans per UTC day. Hosted on Vercel project `andtrinx-tracer` (`ANDRINX_APP=tracer` + the same values as project env vars); the free Cloudflare Worker (`deploy/cloudflare-worker-tracer-vercel.js`) fronts the Vercel origin <https://and-tracer-site.vercel.app>. `render.yaml` + `Dockerfile` stay as self-hosted/Render fallbacks; guide in [`docs/04-demo-hosting.md`](docs/04-demo-hosting.md) |
| Main website + admin (`web/site/`) | **Live (Vercel + Cloudflare Worker)** | <https://andtrinx-site.devolxxa1.workers.dev> (admin at `/admin`) — hosted on Vercel project `andtrinx-site`, fronted by the free Cloudflare Worker (`deploy/cloudflare-worker-site-vercel.js`) because direct `*.vercel.app` is blocked on some networks. Separate zero-dependency server `src/site-server.mjs` (port 8790; `npm run web:site`): immersive homepage (intro + 6 chapters, hand-built canvas 3D, mobile layout, reduced-motion + no-JS fallbacks, zero external requests) and password-protected `/admin` (8 sections, honest UTC countdown, validation, export/import, disk save + GitHub sync via `SITE_GITHUB_TOKEN`). Vercel env: `SITE_ADMIN_PASSWORD`, `SITE_SESSION_SECRET`, `SITE_GITHUB_TOKEN`. Owner steps + test report in [`docs/06-site.md`](docs/06-site.md) |
| Offline tests | **Passing** | `npm test` — 151 tests, ~5 s, no network (includes site/admin, Vercel hosting and Vercel Tracer adapter tests) |
| Live smoke test | **Passing** | `npm run smoke` (real RPC + market APIs, 4 checks; pauses and retries the burn scan if the public RPC rate-limits; does not run Sentinel) |
| MCP smoke test | **Passing** | `npm run mcp:smoke` (real stdio MCP client; lists all five tools and calls the three Tracer tools; same rate-limit retry) |
| Public demo URL (Tracer demo) | **Live** | <https://tracer.devolxxa1.workers.dev> (free Cloudflare Worker front door → Vercel origin <https://and-tracer-site.vercel.app>, no sleeping origin; no custom domain yet). Go-live checks passed 26 Dec 2026; Vercel migration verified 1 Jan 2027 (health, usage, saved Traces, live inspect + burns scans, see [`docs/04-demo-hosting.md`](docs/04-demo-hosting.md) §5). Sentinel's demo is a separate service and is **not deployed yet** |
| ERC-8004 on-chain identity | Not registered | Next step on Robinhood Chain testnet (46630) |
| Planned work: Claim Checker (Tracer mode), Holder Delta (parked Tracer option), Liquidity Guard + Pulse (Sentinel watch rules), Deployer & Funding Trace (separate new agent #3) | **Planned — not built** | No code. Tracer v0.1 already has one-shot `liquidity_present`, `lp_locked_pons` (Pons only) and top-10 holder concentration claims. Sentinel's hosted monitor deploy is pending on the owner. Ordered plan: [`docs/07-next-update-plan.md`](docs/07-next-update-plan.md); roadmap: [`docs/03-roadmap.md`](docs/03-roadmap.md) §3 |
| `$ANDRX` token / contracts | **Not deployed** | Planned after Tracer, before the specialised agents; no date promise. No presale, no airdrop, no points |

---

## Quickstart (free — no API keys)

Requirements: **Node.js 20+** (developed on Node 24). Everything uses Node's built-in `fetch` and BigInt.

```bash
cd andtrinx
npm install          # only two dependencies, for the MCP server
npm test             # offline unit tests (~5.7s, 143 tests)
npm run smoke        # live end-to-end test (network; ~2–4 min, 4 checks; retries the burn scan if the RPC rate-limits)
npm run mcp:smoke    # live MCP client test over stdio (~2–4 min; lists 5 tools, calls the 3 Tracer tools)
npm run trace        # inspect MEMORIA live
npm run burns -- 0xc84b411cae3b86eec20e9699256be7c43b17bd35   # audit MEMORIA burns live
npm run sentinel -- 0xc84b411cae3b86eec20e9699256be7c43b17bd35  # Sentinel token check live (~2 min)
npm run sentinel -- --wallet 0xfbbb13b8b0c74078a9250fcde7d2f536434aac99 --token 0xc84b411cae3b86eec20e9699256be7c43b17bd35  # Sentinel wallet approvals live (~30 s)
npm run web          # local Tracer demo at http://127.0.0.1:8787 (no scan limits)
npm run web:public   # limited Tracer public-demo mode at http://127.0.0.1:8787 (see docs/04-demo-hosting.md)
npm run web:sentinel # Sentinel's own separate demo at http://127.0.0.1:8791 (no live-check limits)
npm run web:sentinel:public  # Sentinel demo in limited public mode (separate app, separate limits)
npm run web:site     # ANDTRINX main site + admin at http://127.0.0.1:8790 (set SITE_ADMIN_PASSWORD to enable /admin)
```

---

## Use it

### 1. CLI

```bash
# Inspect a token (human-readable Trace)
npm run inspect -- 0xc84b411cae3b86eec20e9699256be7c43b17bd35

# Save the signed Trace as JSON
node src/cli.mjs inspect 0x14c0a77e792f6c9818888630e95c50cf3b48c979 --out traces/nomad-trace.json

# Audit a token's burns (Burn Tracer) and save the signed Trace as JSON
node src/cli.mjs burns 0xc84b411cae3b86eec20e9699256be7c43b17bd35 --out traces/memoria-burns-trace.json

# Test a specific burn claim: "at least 1% of supply was burned" (fails for MEMORIA: 0.4705% burned)
node src/cli.mjs burns 0xc84b411cae3b86eec20e9699256be7c43b17bd35 --min-share 1

# Verify an ERC-20 payment claim
npm run verify -- --tx 0xe3043dcb549ccc8dd070a6187344ba7f569ebe4374fa1275b4efadc408572051 \
  --token 0xc84b411cae3b86eec20e9699256be7c43b17bd35 \
  --to 0x8366a39cc670b4001a1121b8f6a443a643e40951 \
  --min 100000

# Verify a native ETH payment claim
npm run verify -- --tx 0xecaf9ed25764b84e123383458f738cb844d768b821d19c7b4ed090ece4ea4096 \
  --to 0x1cbaf24d53fe930fce8eff149fa797d2611da149 --min 0.05

# Check a burn claim (ERC-20 Transfer to the dead address)
npm run verify -- --tx <hash> --token <token> --to 0x000000000000000000000000000000000000dEaD --min <amount>

# Sentinel v0.1 — token security-surface check (RPC scans + verified source on Blockscout, ~1–2 min)
npm run sentinel -- 0xc84b411cae3b86eec20e9699256be7c43b17bd35

# Sentinel v0.1 — one wallet's ERC-20 approvals on one token (RPC only, ~30 s)
npm run sentinel -- --wallet 0xfbbb13b8b0c74078a9250fcde7d2f536434aac99 \
  --token 0xc84b411cae3b86eec20e9699256be7c43b17bd35

# Sentinel watch mode — re-run checks and alert on changes (webhook optional; stored in sentinel-watches.json)
npm run watch -- add token 0xc84b411cae3b86eec20e9699256be7c43b17bd35 --label MEMORIA
npm run watch -- add wallet 0xfbbb13b8b0c74078a9250fcde7d2f536434aac99 \
  --token 0xc84b411cae3b86eec20e9699256be7c43b17bd35 --label "sample wallet"
npm run watch -- run          # first run records the baseline; later runs alert on changes
SENTINEL_ALERT_WEBHOOK=https://discord.com/api/webhooks/... npm run watch -- run   # or --webhook <url>
npm run watch -- alerts       # alert history with evidence

# Hosted watch mode: build the self-contained Cloudflare Worker (paste it once in the dashboard)
npm run build:sentinel-worker  # -> deploy/cloudflare-worker-sentinel-monitor.js
npm run vapid-keys             # one-time Web Push keys for the Worker: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT
npm run build:sentinel-icons   # regenerate the PWA icons in web/sentinel/ (optional)

# Verify a saved Trace's attestation
npm run verify-trace -- traces/memoria-trace.json
```

Useful options: `--json` prints raw JSON; `--out <file>` writes the Trace JSON; `--no-sign` skips signing; `--min-share <pct>` (burns only) tests a claimed minimum burned share; `--wallet <address> --token <address>` (sentinel only) runs the wallet approvals check instead of the token check.

### 2. MCP server (plug the Tracer into any MCP client)

```bash
npm run mcp
```

The server speaks MCP over stdio and exposes five read-only tools: `inspect_token`, `verify_transfer`, `audit_burns` (Burn Tracer), `sentinel_token_check` and `sentinel_wallet_approvals` (Sentinel v0.1). Example client configuration (use an absolute path; on Windows, forward slashes work):

```json
{
  "mcpServers": {
    "andtrinx-tracer": {
      "command": "node",
      "args": ["<ABSOLUTE_PATH_TO>/andtrinx/src/mcp-server.mjs"]
    }
  }
}
```

No wallet, no private key, no API key. Set `ANDRINX_DISABLE_SIGNING=1` to disable signing. All logs go to stderr so stdout stays a clean MCP stream.

**Long-running tool note:** `sentinel_token_check` makes four full-history scans (60 `eth_getLogs` queries) and takes about 2 minutes on the public RPC, longer when it rate-limits. MCP clients with a default 60-second request timeout must raise it for that tool (with the official SDK: `client.callTool(params, undefined, { timeout: 300000 })`). `sentinel_wallet_approvals` takes about 30 seconds. Both were verified live on 26 Dec 2026 through the official SDK client against mainnet.

### 3. Web demo (local + public-demo mode)

```bash
npm run web          # local: http://127.0.0.1:8787, no scan limits
npm run web:public   # public-demo mode: shared queue + optional caps (live demo runs the uncapped reveal config), saved results
```

The page calls the same Tracer code through read-only endpoints:

- `GET /api/inspect?address=0x…`
- `GET /api/burns?address=0x…&minBurnedPct=…` (threshold optional)
- `POST /api/verify` with `{ "txHash": "0x…", "recipient": "0x…", "token": "0x…", "minAmount": "…" }`
- `GET /api/samples` and `GET /api/samples/:id` — the six real signed Traces in `traces/`, served unchanged and labelled as saved results (unlimited, no RPC calls)
- `GET /api/usage` — demo mode, limits and this visitor's remaining quota (shown in the page banner)
- `GET /api/health`

**Public-demo mode** (`npm run web:public`, `DEMO_MODE=public` or `--public`) is what a hosted demo runs.
Built-in defaults (no env overrides): live scans **3 per visitor every 15 minutes**, payment verification
**20 per visitor every 15 minutes**, **one live scan runs at a time** (queue of 6, max wait 120 s), **200 live
scans per UTC day** across everyone, and completed scans are cached for 10 minutes. **The live demo currently
runs the reveal config set in the Vercel project env (`render.yaml` has the same values for the Render fallback):**
(no visitor or daily caps), `MAX_QUEUE=30`, `QUEUE_WAIT_SEC=180` — it still runs **one live scan at a time**
and caches scans for 10 minutes (checked live 29 Dec 2026: `/api/usage` → `liveScansPerVisitor: 0`,
`dailyScanCap: 0`, `queueLength: 30`). Cache hits and joined in-flight scans use no quota; a request that never
ran (queue full or wait timeout) gets its quota back when caps are on. Refusals are `429`/`503` with a
readable message and `Retry-After`. `DEMO_ALLOWED_TOKENS` optionally restricts live scans to named tokens;
`TRUST_PROXY=1` uses `X-Forwarded-For` behind a host/proxy. **Hosting: Vercel project `andtrinx-tracer`** (`ANDRINX_APP=tracer`, build `node scripts/build-vercel-site.mjs`, shared `api/index.js`, env values above) behind the Cloudflare Worker `deploy/cloudflare-worker-tracer-vercel.js`; `render.yaml` (Render Blueprint) and `Dockerfile` remain as fallbacks. Cloudflare Worker code for the Render fallback: `deploy/cloudflare-worker.js`.
`Dockerfile` (any container host). Full limits, variables, deploy steps and go-live checklist:
[`docs/04-demo-hosting.md`](docs/04-demo-hosting.md). **The public demo is live** at
<https://tracer.devolxxa1.workers.dev> (Cloudflare Worker front door); the free Render origin
The Vercel origin <https://and-tracer-site.vercel.app> does not sleep; the Render fallback origin <https://andtrinx-tracer-demo.onrender.com> sleeps when idle (30–90 s to wake).
There is no custom domain yet.

Completed inspections and burn audits are cached in memory (30 s locally, 10 min in public mode; burn audits
keyed by address + threshold; concurrent requests share one scan). `PORT` / `HOST` change the bind address
(`0.0.0.0` by default in public mode). The UI is a single self-contained HTML file: Inter, Space Grotesk and
JetBrains Mono are embedded as `woff2` data URIs (SIL OFL 1.1, see [`web/FONT-LICENSES.md`](web/FONT-LICENSES.md)),
and the Andtrinx emblem is embedded as WebP data URIs — no external fonts, images, CDNs or trackers.
The page is a landing-style console in Andtrinx's dark metallic palette: a centered hero over the 3D emblem,
pill navigation, a three-card tool picker (Inspect / Burns / Verify), a six-card saved-results grid, and a
"how it works" band. Every `Run Tracer` button jumps to the tool and focuses its input, and every result
scrolls into view below the sticky header. A theme button in the header switches between the default dark
metallic look and a light silver "daylight" look (saved in `localStorage`, no flash on reload, no extra
requests — both themes use the same embedded assets and CSS variables).

### 4. Sentinel's own separate demo (not the Tracer demo)

Sentinel is never part of the Tracer page above. It has its own standalone app built 27 Dec 2026 UTC and
verified locally — **not deployed yet**:

```bash
npm run web:sentinel          # http://127.0.0.1:8791 — Sentinel page, local mode (no live-check limits)
npm run web:sentinel:public   # public mode: 3 live checks per visitor / 15 min, 60 per UTC day, queue 4, 10-min cache
```

- Own zero-dependency server `src/sentinel-web-server.mjs` (port 8791) and self-contained page
  `web/sentinel/index.html`: two tools (**Token check**, **Wallet approvals**), a "Watch mode · device alerts"
  panel (per-device Web Push, §3.10 of `docs/05-sentinel.md`), a "What Sentinel does not see"
  scope section, two saved signed Sentinel results (`memoria-sentinel-token`, `memoria-sentinel-approvals`),
  dark + light theme, zero Tracer mentions.
- API: `GET /`, `/api/health` (`service: "andtrinx-sentinel"`), `/api/usage`, `/api/samples`,
  `/api/samples/:id`; `POST /api/sentinel/token` `{ address }`, `POST /api/sentinel/wallet` `{ wallet, token }` →
  `202` + `Location: /api/sentinel/jobs/:id`; `GET /api/sentinel/jobs/:id` → `queued | running | done | error`;
  static `/sw.js`, `/manifest.webmanifest`, `/icon-192.png`, `/icon-512.png`, `/apple-touch-icon.png` (PWA files
  for device alerts; copied to `public/` for the Vercel build). `/api/push/*` returns a JSON `404` here - those
  endpoints live on the `sentinel-monitor` Worker. Every Tracer route and Tracer sample id returns `404` here.
- Live checks run as polled in-memory jobs (one at a time) because a token check walks four full event
  histories (~21 s observed; 60 `eth_getLogs` queries) and wallet approvals took 6–8 s. Cache hits use no
  quota; a check that never started gets its quota back (`429` / `503` + `Retry-After`).
- Own `SENTINEL_*` environment variables and limits — full table, deploy files (`render-sentinel.yaml`,
  `deploy/cloudflare-worker-sentinel.js`) and owner deploy steps in
  [`docs/04-demo-hosting.md`](docs/04-demo-hosting.md) §8; build record + local verification in
  [`docs/05-sentinel.md`](docs/05-sentinel.md) §5.1–§5.2.
- Verified locally with `npm test` (143 pass, incl. the site/admin tests),
  real live wallet + token checks through the public-mode server, a fresh live wallet check through the
  page, and headless Chrome (dark/light, 1440 px + 390 px, zero console errors, zero external requests).
  There is **no Sentinel public URL yet**.

### 5. ANDTRINX main website and admin (built locally — not deployed yet)

The main site is its own separate service — not the Tracer app, not Sentinel's app. No agent link is
shown until the owner pastes its URL in /admin (Run Tracer, then Run Sentinel, as each one goes live):

```bash
npm run web:site          # http://127.0.0.1:8790      (set SITE_ADMIN_PASSWORD to enable /admin)
npm run web:site:public   # public mode for the hosted service (bind 0.0.0.0; add TRUST_PROXY=1 behind the Worker)
```

- `src/site-server.mjs` (port 8790) + `web/site/` (`index.html`, `site.css`, `app.js`, `scene.js`,
  `fonts.css`, `admin.html`, `admin.css`, `admin.js`, `brand/`).
- **Homepage:** intro (loading progress, Enter, Skip) + six scroll chapters — Problem, Vision, Tracer
  (real Tracer icon, capability tags), Method (INPUT / INSPECT / VERIFY / TRACE and CONFIRMED / FAILED /
  UNVERIFIABLE), Ecosystem (roadmap with LIVE / IN DEVELOPMENT / PLANNED labels), Close. Hand-built
  canvas 3D "Evidence Lattice"; no framework or 3D library; fonts embedded; zero external requests;
  designed mobile layout; reduced-motion, slow-device and no-JS fallbacks.
- **Brand assets:** `web/site/brand/andtrinx-logo.png` and `tracer-icon.png` are byte-identical copies of
  the owner's `brand/assets/andtrinx-mark-transparent.png` and `tracer-avatar.png`.
- **Admin (`/admin`):** password sign-in (turned off with a plain message unless `SITE_ADMIN_PASSWORD`,
  10+ characters, is set), 8 editing sections (countdown in Canada Eastern Time date + time, notice bar, links,
  chapter text, method & results, Tracer capabilities, roadmap, backup/restore), validation with plain
  errors, unsaved-changes dock, export/import JSON. Saves go to `site/content.json` (disk) and, when
  `SITE_GITHUB_TOKEN` is set, are committed to GitHub so edits survive free-host restarts.
- **Honest by default:** the countdown is "PUBLIC REVEAL TARGET" for 2 Jan 2027, 00:00 Canada Eastern Time,
  with the note "A product reveal — not a token launch." Tracer and Sentinel link fields start empty, so
  no Run Tracer / Open Sentinel button appears until the owner adds the URL in /admin. Partial Tracer scopes are marked LIMITED SCOPE; Sentinel v0.1 is
  IN DEVELOPMENT; planned agents and the token are PLANNED with no contract, ticker or date. No wallet
  connect, buy button, fake dashboard or token date anywhere.
- **Deploy files:** `render-site.yaml` (free service `andtrinx-site`) and
  `deploy/cloudflare-worker-site.js` (Render fallback Worker) and `deploy/cloudflare-worker-site-vercel.js` (live Worker front door, `ORIGIN https://andtrinxsite.vercel.app`);
  plus **Vercel hosting** — `vercel.json`, `api/index.js` (wraps the same `src/site-server.mjs` handler and, with `ANDRINX_APP=tracer`, the Tracer `src/web-server.mjs` handler),
  and `scripts/build-vercel-site.mjs` (`npm run build:vercel`, builds the git-ignored `public/`; the HTML pages are served by `api/index.js` so each app sends its own CSP headers).
  Vercel serves static assets from its CDN and pages + `/api/*` from one function, which avoids the Render cold-start
  **Bad Gateway** seen on some phones (iOS). Set `SITE_ADMIN_PASSWORD`, `SITE_SESSION_SECRET` (32+ chars)
  and `SITE_GITHUB_TOKEN` in the Vercel project.
  Owner deploy steps, environment variables, API reference, security notes, test + build report and
  remaining limitations: [`docs/06-site.md`](docs/06-site.md).

---

## The tools

### `inspect_token` — on-chain diligence

For a token address on Robinhood Chain (4663), Tracer records these claims:

| Claim id | Question | How it is checked |
|---|---|---|
| `contract_exists` | Does the address contain contract bytecode? | `eth_getCode` |
| `token_metadata` | Is there readable ERC-20 `name`, `symbol`, `decimals`, `totalSupply`? | `eth_call` |
| `ownership_renounced` | Does `owner()` return the zero address? | `eth_call`; a revert is reported `unverifiable` (owner() reverted/not implemented) and an RPC failure is reported `unverifiable` with the RPC error as a distinct answer — never guessed. Only `owner()` is checked; proxy admin/roles are not |
| `liquidity_present` | Is there a live pool with reported reserves? | GeckoTerminal pools + DexScreener free APIs (market-data-reported reserves, not on-chain reserve verification). `failed` only when a pool-data source responded with no live pool; if both pool-data sources fail, `unverifiable` even when the token lookup succeeded |
| `lp_locked_pons` | Did the token graduate on Pons, with liquidity held under the documented Pons lock? | GeckoTerminal launchpad metadata + on-chain balances of the Pons launch locker and Uniswap v4 PoolManager. **Pons only**; `confirmed` only for completed graduation with a positive locker balance; a zero or unreadable locker balance, or a failed GeckoTerminal lookup, is `unverifiable` with the actual reason |
| `top10_concentration` | Do the top 10 non-pool, non-locker holders control **less than 25%** of supply? | Full Transfer-log reconstruction, reconciled against `totalSupply()` and live `balanceOf()` calls |

**Holder scan details**

- Uses the shared scanner in `src/tracer/scan.mjs` (also used by Burn Tracer): ERC-20 `Transfer` logs are read in 10M-block chunks from the latest block back to **block 0** (the public RPC caps each `eth_getLogs` at 10M blocks and 10,000 logs).
- Dense ranges are split automatically in half when the RPC reports the 10,000-log limit.
- Refuses to report concentration (`unverifiable`) if logs exceed the safety caps, full history is not reached, log-derived balances do not sum to `totalSupply()`, or a live `balanceOf()` disagrees with the log-derived balance.
- Excludes and reports separately: **Uniswap v4 PoolManager** `0x8366a39c…43e40951` (pool liquidity, not a wallet), **Pons launch locker** `0x267444d0…574952` (locked supply, 4/49 at graduation), the **zero address**, and the **dead address** `0x…dEaD`.

**LP-lock honesty:** `lp_locked_pons` is `confirmed` only when GeckoTerminal reports completed Pons graduation **and** the documented Pons launch locker actually holds a token balance. If graduation is reported but the locker balance is zero or cannot be read (or PoolManager cannot be read), the claim is `unverifiable` with the specific reason — never "no balance" when the read merely failed. Tracer does not audit locker bytecode; permanence is per Pons documentation, and non-Pons locks are not assessed. This is stated in every Trace's limitations.

### `verify_transfer` — payments and burns

Inputs: `txHash`, optional `recipient`, optional `token` (omit for native ETH), optional `minAmount` (human units).

Claims produced:

- `tx_confirmed` — receipt exists, block included, status success (`failed` if reverted, `unverifiable` if no receipt yet).
- `transfer_observed` — at least one matching asset transfer exists in the transaction.
- `recipient_received` — the claimed recipient actually received the asset (zero / dead address = burn check).
- `min_amount_received` — observed amount is at least `minAmount` (only when provided).

Native ETH checks inspect the top-level transaction value and recipient. ERC-20 checks sum `Transfer` events emitted by the specified token contract in the receipt. Internal transfers and bridge messages are **not** inspected — this is stated in the Trace limitations.

### `audit_burns` — Tracer burn audit (Burn Tracer function, not a separate agent)

For a token address, Burn Tracer reconstructs how much of the supply sits at recognized burn addresses — the zero address (`0x000…0000`) and the dead address (`0x000…dEaD`) — and returns a signed Trace with these claims:

| Claim id | Question | How it is checked |
|---|---|---|
| `contract_exists` | Does the address contain contract bytecode? | `eth_getCode`; stops here for an EOA |
| `token_metadata` | Is there readable ERC-20 `name`, `symbol`, `decimals`, `totalSupply`? | `eth_call`; `decimals` + `totalSupply` are required to continue |
| `burn_history_scanned` | Was the full Transfer history from block 0 to the latest block scanned for transfers to `0x0` and `0xdead`? | Shared scanner: one plain Transfer scan for the whole token (~15 queries); falls back to one filtered scan per burn address (sequential, ~30 queries) only if the token exceeds the log cap or emits malformed Transfer logs |
| `burn_transfers_observed` | Do Transfer logs show any tokens sent to `0x0` or `0xdead`? | Sum of non-removed `Transfer` events whose `to` is a burn address; first/last/largest burn per address in evidence |
| `burn_balances_reconciled` | Do log-derived burn-address balances match live `balanceOf()` at `0x0` and `0xdead`? | `balanceOf(0x0)` and `balanceOf(0xdead)` compared with log-derived balances; any mismatch or failed read → `unverifiable` |
| `burned_supply` | Has any supply been sent to burn addresses? Or, with `minBurnedPct` / `--min-share`: **has at least X% of total supply been sent to burn addresses?** | Only reported when scans completed and burn figures reconcile; `confirmed` / `failed` against the optional threshold |

**What a Burn Trace proves — and what it does not**

- Counts only `Transfer` events emitted by the token contract that credit `0x0` or `0xdead`. Custom burn events, direct supply reduction without a Transfer to these addresses, and sends to any other burn wallet are **not** counted.
- Treats tokens at `0x0` / `0xdead` as burned because no known private key controls them. It does not audit bytecode for custom logic that could move them, and a burn does not prove supply cannot be re-minted by an owner.
- If full history cannot be scanned, logs exceed the caps, or live `balanceOf()` disagrees with logs, burn totals are reported as `unverifiable`, never guessed.
- A burn is supply removal, not a demand mechanism — no statement about price, liquidity or team intent.

Example live results (25 Dec 2026, `traces/*-burns-trace.json`):

| Token | Burned at `0xdead` | Share of supply | Claims |
|---|---|---|---|
| MEMORIA | 4,705,385.772794559687802871 MEMORIA | 0.4705% | 6 confirmed |
| NOMAD | 7,278,918.532457706729123362 NOMAD | 0.7278% | 6 confirmed |

### Sentinel v0.1 (agent #2) — `sentinel_token_check` / `sentinel_wallet_approvals`

Built 26 Dec 2026. Two one-shot, read-only checks, available in the **CLI, the MCP server and their own separate demo** (`src/sentinel-web-server.mjs` + `web/sentinel/index.html`) — live on its own Vercel project `andtrinx-sentinel` at <https://and-sentinel-site.vercel.app>; Sentinel is deliberately **not** part of the Tracer web demo (owner direction, 27 Dec 2026 UTC). Sentinel is **not an audit**, gives no safety verdict, no threat score and no monitoring/alerts. `sentinel_token_check` combines on-chain RPC reads with **verified source / ABI reads from Blockscout** (added 1 Jan 2027): it reports whether verified source and ABI exist, whether Blockscout marks the contract as a proxy, and whether the verified source / ABI **names** common access modifiers, mint-style functions, blacklist/blocklist/denylist functions, pause functions and fee/tax identifiers. Those source checks are text heuristics on names and modifiers only — renamed or custom logic, honeypots, transfer taxes in practice, hidden mint logic and unverified implementations are **not** covered. If Blockscout fails, all source claims are `unverifiable`, never guessed. Every Trace carries these limits in `limitations[]`. Full build record: [`docs/05-sentinel.md`](docs/05-sentinel.md).

**`sentinel_token_check`** (token address) — 13 claims (6 on-chain RPC + 7 verified-source):

| Claim id | Question | How it is checked |
|---|---|---|
| `contract_exists` | Does the address contain contract bytecode? | `eth_getCode`; an EOA is `failed` and the Trace stops; RPC failure is `unverifiable` and stops |
| `event_history_scanned` | Was full history from block 0 to the latest block scanned for mints, ownership changes and pause events? | Four full-history `eth_getLogs` walks (mints from `0x0`, `OwnershipTransferred`, `Paused`, `Unpaused` — one topic each); `confirmed` only if all four reach block 0 with parseable logs |
| `mint_events_observed` | Do `Transfer` logs show tokens minted from the zero address (`0x0`)? | `topics = [Transfer, 0x0]`; `confirmed` if any mint, `failed` if none in full history. Includes the initial supply mint; does not mean tokens were minted after launch |
| `ownership_active` | Does `owner()` return an active owner address? | `eth_call owner()`; non-zero → `confirmed`, zero → `failed` (renounced / never set), revert or not implemented → `unverifiable`, RPC failure → `unverifiable`. Only `owner()` — no roles, proxies or multisig |
| `ownership_transfers` | Do logs show any standard `OwnershipTransferred` events? | `topics = [OwnershipTransferred]`; `confirmed` if any, `failed` if none in full history. Custom ownership events are not covered |
| `pause_events_observed` | Have standard `Paused` or `Unpaused` events been emitted? | Two full-history walks, `topics = [Paused]` and `topics = [Unpaused]`; `confirmed` if any, `failed` if none. Custom pause/blacklist events are not covered and their absence does not prove such a function does not exist |
| `verified_source_available` | Are verified contract source code and ABI available on Blockscout for this address? | Blockscout v2 API `/api/v2/smart-contracts/<address>` (direct, falling back to the keyless `r.jina.ai` reader when Cloudflare challenges the request). `confirmed` if `is_verified`, ABI non-empty and source non-empty; `failed` if not verified; `unverifiable` if the lookup fails |
| `proxy_contract` | Does Blockscout report this contract as a proxy with a separate implementation? | Blockscout `proxy_type` / `implementations` on the verified contract. `unverifiable` when source is not verified |
| `source_owner_restricted_functions` | Do functions in the verified source use a common access-control modifier? | Matches `onlyOwner`, `onlyAdmin`, `onlyRole(...)`, `onlyMinter`, `onlyManager`, `onlyOperator`, `onlyController` in function headers in the verified source text. Renamed or custom checks are not matched |
| `source_mint_function` | Does the verified ABI list a callable mint-style function? | ABI function names `mint`, `mintTo`, `mintBatch`, `issue`, `issueTo` (exact names, case-insensitive) |
| `source_blacklist_function` | Does the verified ABI list a callable blacklist / blocklist / denylist function? | ABI function name contains blacklist, blocklist or denylist |
| `source_pause_function` | Does the verified ABI list a callable pause / unpause function? | ABI function names `pause`, `unpause` |
| `source_fee_or_tax_logic` | Does the verified source or ABI mention fee or tax logic? | ABI function name contains fee or tax, or the verified source contains one of a fixed list of fee/tax identifiers (`transferTax`, `sellFee`, `buyFee`, `_taxFee`, `taxFee`, `feeBps`, `setFees`, `setFee`, `maxTxAmount`, `_maxTxAmount`, `maxWalletAmount`, `_maxWalletAmount`, `feeReceiver`, `marketingFee`, `liquidityFee`) |

**`sentinel_wallet_approvals`** (`wallet` + `token`) — 4 claims, one wallet and one token per call:

| Claim id | Question | How it is checked |
|---|---|---|
| `approval_history_scanned` | Was this wallet's full ERC-20 `Approval` history on this token scanned from block 0 to the latest block? | `eth_getLogs` address = token, `topics = [Approval, wallet]`; `confirmed` only if history from block 0 is complete and parseable, otherwise `unverifiable` (and no allowance reads run) |
| `approvals_found` | Has this wallet ever set an ERC-20 `Approval` on this token? | Parsed non-removed logs; `confirmed` if any, `failed` if none in full history |
| `outstanding_approvals` | Do any spenders from this history still have a non-zero allowance? | Live `allowance(wallet, spender)` for each distinct spender; `confirmed` if any readable allowance > 0, `failed` if all readable are 0 (or no history), `unverifiable` if nothing readable is > 0 but a read failed |
| `unlimited_approvals` | Does any spender have an outstanding unlimited allowance (≥ 2^255)? | Same live reads; `confirmed` if any readable allowance ≥ 2^255 (`2^255 − 1` counts as finite), `failed` if none readable is unlimited, `unverifiable` if a read failed and none readable is unlimited |

**What a Sentinel Trace proves — and what it does not**

- **Not an audit, no safety verdict, no threat score, no honeypot/rug detector.** It reports exactly the listed RPC reads, standard event logs and verified-source name matches, with a status for each claim.
- Source claims are **name/modifier heuristics** on what Blockscout lists (verified source + ABI): `confirmed` means the name or identifier was found, not that the behaviour is dangerous; `failed` means it was not found, not that it does not exist. They never read bytecode logic or who holds a role.
- Mints are counted only as ERC-20 `Transfer` events from `0x0`; the initial supply mint is included. Custom mint events or mints without a `Transfer` event are not counted.
- Ownership and pause checks rely on `owner()` and the standard OpenZeppelin-style events only. `owner()` reverting is reported `unverifiable`, not as "no owner exists".
- Wallet approvals cover **only** ERC-20 `Approval` events emitted by the specified token contract. Other tokens, ERC-721/ERC-1155 operator approvals, Permit2 signatures / off-chain permits and native ETH are not included. Allowances set without an `Approval` event are not discovered.
- An unlimited allowance is a **risk signal**, not proof of loss or malicious intent; Sentinel does not evaluate the spender or whether the wallet trusts it.
- Any RPC failure, log cap, incomplete history or malformed log is `unverifiable` — never guessed and never turned into `failed`.
- **Watch mode re-checks on a schedule and alerts on changes; it is not continuous block-by-block indexing and is not real-time.** Added 1 Jan 2027 (`npm run watch`, `src/tracer/watch.mjs` + `watch-rules.mjs`): a watch list, one fresh signed check per run, deterministic change rules that only fire when both the baseline and the new scan completed, a stored alert history with evidence (max 50 per watch), dedupe by fingerprint, and webhook POST delivery retried until it succeeds. Run it with `watch run` from your own scheduler (cron / Windows Task Scheduler), or host it with the `sentinel-monitor` Cloudflare Worker (`npm run build:sentinel-worker` → `deploy/cloudflare-worker-sentinel-monitor.js`; Cron Trigger + KV + `SENTINEL_WATCHES` / `SENTINEL_ALERT_WEBHOOK`, `GET /api/watch` status) — the Worker file is built and tested and needs the owner's one-time dashboard deploy. **Per-device alerts** (`docs/05-sentinel.md` §3.10, added 1 Jan 2027): the Sentinel page has a "Watch mode · device alerts" panel and a "Watch + alert me" button on each receipt; each browser registers with a random device key (no account) and gets a Web Push notification (RFC 8291 aes128gcm + VAPID, `src/tracer/webpush.mjs`) on that device when a watched token or wallet changes. Checks run on the Worker's Cron Trigger (every few minutes, `*/15 * * * *` recommended), not in real time; push needs `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` set on `sentinel-monitor` (`npm run vapid-keys`) and the page opened through an origin that reaches the Worker's `/api/push/*`; iOS/iPadOS needs 16.4+ and Add to Home Screen; free-tier tick and public-RPC limits bound how many watches one tick can scan. There is no per-device email/Telegram bot, no multi-token approval sweep, no blocklist feed, and no balance-drain or role-holder rules. Every alert says "not an audit or safety verdict"; changes are observations (new mint Transfer, owner() change, new unlimited approval, newly matched source name), never a threat or scam label. The one-shot demo is live on its own Vercel project `andtrinx-sentinel` (<https://and-sentinel-site.vercel.app>, behind the Cloudflare Worker `sentinel` front door once created); it is a separate app and is never merged into the Tracer demo.

Example live results (wallet 26 Dec 2026; token re-run 1 Jan 2027, `traces/sentinel-memoria-token-check.json` + `traces/sentinel-memoria-wallet-approvals.json`):

| Check | Subject | Result |
|---|---|---|
| `token_security_check` | MEMORIA | 13 claims: 4 confirmed (bytecode 3,248 bytes; full history from block 0 scanned; 1 mint from `0x0` of 1,000,000,000 MEMORIA at block 117,090,764 = initial supply; verified source `PonsV2LauncherToken` with 18 ABI functions and ~3.4 KB source on Blockscout) · 8 failed (no standard `OwnershipTransferred` events; no standard `Paused`/`Unpaused` events; not a proxy; no common access modifier; no mint / blacklist / pause function names; no fee or tax identifiers) · 1 unverifiable (`owner()` reverted) |
| `wallet_approvals` | wallet `0xfbbb…aac99` on MEMORIA | 4 confirmed: 15 queries to block 147,078,833, 8 `Approval` events, 2 spenders — one unlimited allowance (`2^256 − 1`) and one finite outstanding allowance of 13,990,811.869610500668715876 MEMORIA |

---

## Status semantics (non-negotiable)

| Status | Meaning |
|---|---|
| `planned` | The check is defined but has not run |
| `attempted` | The check ran but has no terminal observation yet |
| `confirmed` | Evidence supports the claim |
| `failed` | Evidence **contradicts** the claim — not a tool error |
| `unverifiable` | The check could not be performed, or the evidence cannot settle the claim |

A Trace is `completed` only when no claim is left `planned` or `attempted`. Every claim carries `question`, `status`, `answer`, `evidence`, `source` and `retrievedAt`.

**Ecosystem proof-status mapping** (`PROOF_STATUS` in `src/tracer/trace.mjs`): `confirmed` = **VERIFIED**, `failed` = **FAILED**, `unverifiable` = **UNVERIFIED**. **UNAVAILABLE** (a required source or check could not be reached or run) is currently folded into `unverifiable` with the error recorded in the claim's answer/evidence — never reported as `failed`, because a missing data source is not proof a claim is false. Splitting `unavailable` into its own status would be a schema change and is not part of v0.1.

---

## Attestation — what signing does and does not prove

Every Trace is hashed with SHA-256 over a canonical JSON encoding and signed with Ed25519. The signature and public key are stored in `trace.attestation`.

- **By default** a fresh ephemeral keypair is generated per process. The Trace is genuinely signed and tamper-evident, but `attestation.signer.identity` says `self-signed (ephemeral key; no on-chain identity bound)`.
- **Stable key:** run `npm run keygen`, then set `ANDRINX_TRACE_PRIVATE_KEY` to the printed PKCS8 PEM. The same key fingerprint will then appear in every Trace. Keep it secret.
- **Verify:** `npm run verify-trace -- <trace.json>` recomputes the payload hash and checks the signature. Changing any field invalidates it.
- **What it does not prove:** who controls the key. Binding the signing key to an ERC-8004 agent identity is a separate, not-yet-done step. Until then, do not describe a Trace as "identity-verified".

---

## What the Tracers do **not** do

- No token, presale, airdrop or points.
- No wallet connection, no private-key handling, no contracts holding funds, no checkout or purchasing.
- Not a security audit; no assessment of team intent, roadmap, social claims, off-chain promises or code beyond the listed checks.
- Burn audit does not count custom burn events, supply reductions without a Transfer to `0x0`/`0xdead`, or other burn wallets, and does not check whether burned tokens can be re-minted.
- Sentinel is not an audit, safety verdict or threat score. Its verified-source claims match function names, a fixed fee/tax identifier list and common access modifiers only; they do not read bytecode logic, honeypot/tax behaviour, proxy implementation code, role holders or custom pause/blacklist/ownership events. It does not monitor, schedule or alert yet. Wallet approvals cover one token's ERC-20 `Approval` events only (no other tokens, NFT operator approvals, off-chain permits or native ETH).
- No LLM API required: the checks are deterministic reads and arithmetic. Nothing is "AI magic".
- No invented metrics, partnerships or users. If a check cannot run, it is reported `unverifiable`.

---

## Cost — genuinely $0 to run

| Need | Free option used here | Paid alternative (not required) |
|---|---|---|
| Chain reads | Public RPC `https://rpc.mainnet.chain.robinhood.com` | Alchemy / QuickNode / Chainstack (optional via `ANDRINX_RPC_URL`) |
| Market data | Keyless GeckoTerminal + DexScreener APIs | Paid market-data APIs |
| LLM | None needed | Any LLM can call the MCP tools, but the checks are deterministic |
| Web demo | Zero-dependency Node server: local mode + limited public-demo mode | Vercel project `andtrinx-tracer` (`ANDRINX_APP=tracer`, live), or self-hosted with the Render Blueprint in `render.yaml` / any Docker host |
| Signing | Local Ed25519 key | None |
| Testing | `npm test` offline; `npm run smoke` live | None |

Known free-tier constraints: the public RPC allows at most 10M blocks and 10,000 logs per `eth_getLogs` call when a contract address and one value per topic position are supplied (topic OR-arrays are capped at 100,000 blocks and scans with no address filter at 30,000 blocks), and it is aggressively rate-limited (HTTP 429; retries use capped exponential backoff; Burn Tracer uses one plain Transfer scan for the whole token and only falls back to sequential per-burn-address scans when the token exceeds the log cap); GeckoTerminal's keyless API is rate-limited (market responses are cached for 60s per process). An `inspect_token` run typically takes **15–40 seconds** and an `audit_burns` run **20–60 seconds** when the public RPC is responsive, because both walk full token history. `sentinel_token_check` makes **four** full-history scans (60 `eth_getLogs` queries at ~147M blocks) and took about **2 minutes** live on 26 Dec 2026; `sentinel_wallet_approvals` makes one full-history Approval scan plus one `allowance()` call per distinct spender (about **28 seconds** live). Under heavy rate limiting (HTTP 429) the retry/backoff can stretch a run to several minutes — a live NOMAD burn audit took about 7 minutes on 25 Dec 2026 — and if retries are exhausted the affected claims are reported as `unverifiable` with the RPC error in evidence. Running several Tracer processes at once can exhaust the public rate limit.

Environment variables (all optional — see [`.env.example`](.env.example); the project does not load `.env` automatically):

| Variable | Purpose |
|---|---|
| `ANDRINX_RPC_URL` | Use a different Robinhood Chain RPC |
| `ANDRINX_TRACE_PRIVATE_KEY` | Stable Ed25519 PKCS8 PEM for signing (supports `\n` escapes) |
| `ANDRINX_SIGNER_IDENTITY` | Human note stored in `attestation.signer.identity` |
| `ANDRINX_DISABLE_SIGNING=1` | Disable signing in the MCP server |
| `PORT` / `HOST` | Web demo bind address (default `127.0.0.1:8787` locally, `0.0.0.0:8787` in public mode) |
| `DEMO_MODE` | `public` enables the public-demo limits (same as `--public` / `npm run web:public`) |
| `TRUST_PROXY` | `1` = use the first `X-Forwarded-For` hop as the visitor IP (behind a host/proxy) |
| `ANDRINX_APP`, `HEAVY_PER_IP`, `HEAVY_WINDOW_MIN`, `VERIFY_PER_IP`, `VERIFY_WINDOW_MIN`, `DAILY_SCAN_CAP`, `MAX_QUEUE`, `QUEUE_WAIT_SEC`, `CACHE_TTL_SEC`, `DEMO_ALLOWED_TOKENS` | Tracer app selection and public-demo limits (built-in defaults 3 / 15 / 20 / 15 / 200 / 6 / 120 / 600; the live demo sets 0 / 15 / 0 / 15 / 0 / 30 / 180 / 600 in the Vercel project and the same values in `render.yaml` — no caps; `ANDRINX_APP=tracer` selects the Tracer app on Vercel) — see [`docs/04-demo-hosting.md`](docs/04-demo-hosting.md) §4 |
| `SENTINEL_DEMO_MODE`, `SENTINEL_SCANS_PER_IP`, `SENTINEL_SCAN_WINDOW_MIN`, `SENTINEL_DAILY_SCAN_CAP`, `SENTINEL_MAX_QUEUE`, `SENTINEL_QUEUE_WAIT_SEC`, `SENTINEL_CACHE_TTL_SEC`, `SENTINEL_ALLOWED_TOKENS` | Sentinel's own separate demo limits (port 8791 locally) — see [`docs/04-demo-hosting.md`](docs/04-demo-hosting.md) §8 |
| `SITE_ADMIN_USER`, `SITE_ADMIN_PASSWORD` (10+ chars), `SITE_SESSION_SECRET` (32+ chars; shared cookie key for Vercel), `SITE_SESSION_HOURS`, `SITE_CONTENT_FILE`, `SITE_GITHUB_TOKEN`, `SITE_GITHUB_REPO`, `SITE_GITHUB_BRANCH`, `SITE_GITHUB_PATH` | Main site + admin (port 8790 locally) — see [`docs/06-site.md`](docs/06-site.md) §2 and §5 |

---

## Roadmap

The full roadmap — ecosystem vision, Tracer capability audit, shared proof engine, planned future agents, phase-by-phase plan, the honest list of what will be hard, and the token gate — lives in [`docs/03-roadmap.md`](docs/03-roadmap.md). The ordered next update (agent #3 + Tracer/Sentinel functions, with acceptance checks and launch checklist) is in [`docs/07-next-update-plan.md`](docs/07-next-update-plan.md).

**Done (24–27 Dec 2026, hosting updates 1 Jan 2027):**

**Direction (updated 2 Jan 2027):** build the next update (shared check engine, Tracer Claim Checker + watch panel/notifications, Sentinel Liquidity Guard + Pulse watch rules, then **Deployer & Funding Trace as separate agent #3**), and once agent #3 is up and running push the ANDTRINX token (owner direction). No token date is promised, and no ticker or contract address is published before a real contract is deployed; the §8 gate still applies. See [`docs/07-next-update-plan.md`](docs/07-next-update-plan.md).

**Phase 1 — stabilise Tracer and Burn Tracer (now → freeze 31 Dec 2026):** bug fixes, tests and docs only; publish repo + commit history; deploy the web demo on a free host/domain; stable signing key and ERC-8004 testnet identity (46630); run and publish several real Traces including failed/unverifiable examples; collect feedback from Robinhood Chain traders; tighten copy and docs. No new agents or features after the freeze.

**Phases 2–3 — publish and prove (27 Dec 2026 → ongoing):** pinned launch thread with live links on 2 Jan 2027 (a product reveal, not a token launch); free hosted demo (now uncapped per visitor via `render.yaml`, one scan at a time with a shared queue); stable signing key; real audit cases with signed Traces.

**Phase 4 — feedback and token preparation (3 Jan 2027 onward; gated, no date):** publish aggregate verifiable activity only; measure cost per report and willingness to pay; gather actual user feedback; prepare the token against the §8 gate (utility spec, supply/treasury, legal review, contract + audit if it holds funds, liquidity, security/ops, squatter check). No token launch date is promised in advance.

**Phase 5 — ANDTRINX token launch (after Tracer; only when the gate is cleared):** deploy and verify the contract first, then announce ticker/contract address. Candidate roles only — not promises — are in [`docs/01-narrative.md`](docs/01-narrative.md); the gate is in [`docs/03-roadmap.md`](docs/03-roadmap.md) §8. The date never overrides readiness; if the gate stalls, Tracer keeps improving and the token waits.

**Phase 6 — planned capabilities (direction updated 2 Jan 2027):** no new standalone agents except **Deployer & Funding Trace (agent #3)**. Claim Checker is a Tracer mode; Holder Delta is a parked Tracer option; Liquidity Guard and Pulse are Sentinel watch rules; Sentinel's hosted monitor deploy is pending on the owner. **Already shipped:** Sentinel v0.1 (26 Dec 2026, agent #2), extended 1 Jan 2027 with watch mode + per-device Web Push code, and the Sentinel demo is live on its own Vercel site. Ordered plan: [`docs/07-next-update-plan.md`](docs/07-next-update-plan.md). Each item needs offline tests, a live sample Trace, docs and limitations.

---

## Repository layout

```
andtrinx/
├─ src/
│  ├─ chain.mjs              RPC + retry/backoff, ABI helpers, free market-data clients, known addresses
│  ├─ cli.mjs                inspect / burns / verify / sentinel / verify-trace CLI
│  ├─ mcp-server.mjs         MCP stdio server (inspect_token, verify_transfer, audit_burns, sentinel_token_check, sentinel_wallet_approvals)
│  ├─ web-server.mjs         zero-dependency Tracer demo server (local + limited public-demo mode; Tracer tools only — Sentinel stays separate)
│  ├─ sentinel-web-server.mjs  Sentinel's own separate demo server (port 8791; local + public mode; own SENTINEL_* limits, job queue, 2 saved results)
│  ├─ site-server.mjs        ANDTRINX main site + admin server (port 8790; static allow-list, strict CSP, content API, password admin, GitHub sync)
│  ├─ site-content.mjs       editable site content: defaults, limits, validation, lenient load, patch helpers
│  └─ tracer/
│     ├─ trace.mjs           Trace model + status rules + ecosystem PROOF_STATUS mapping + renderer
│     ├─ attest.mjs          canonical JSON, SHA-256 digest, Ed25519 sign/verify
│     ├─ scan.mjs            shared full-history event log scanner (Transfer, Approval, mints, ownership/pause topics)
│     ├─ inspect.mjs         Tracer v0.1 — inspect_token + holder reconstruction
│     ├─ verify.mjs          Tracer v0.1 — verify_transfer
│     ├─ burns.mjs           Tracer burn audit (Burn Tracer function) — audit_burns
│     └─ sentinel.mjs        Sentinel v0.1 (agent #2) — checkTokenSecurity + checkWalletApprovals
├─ web/index.html            self-contained Tracer demo UI (landing layout: tool picker, saved results, how-it-works; embedded fonts + 3D emblem)
├─ web/sentinel/index.html   self-contained Sentinel demo UI (2 tools, 2 saved Sentinel results, scope section; never linked from the Tracer page)
├─ web/site/                 ANDTRINX main website: index.html, site.css, scene.js (canvas 3D), app.js, fonts.css, admin.html/css/js, brand/ (owner's logo + Tracer icon, byte-identical)
├─ web/FONT-LICENSES.md      SIL OFL 1.1 notices for the embedded fonts (Inter, Space Grotesk, JetBrains Mono)
├─ test/                     offline unit tests (incl. web-server.test.mjs + sentinel-web-server.test.mjs + site-server.test.mjs) + live smoke + MCP smoke
├─ scripts/keygen.mjs        generate a stable Ed25519 signing key
├─ docs/                     narrative, Tracer architecture, roadmap, demo hosting, Sentinel design + build record, main site guide + test report (`06-site.md`), print HTML
├─ brand/                    X copy, Tracer logo lockup + avatar, assets (see brand/README.md)
├─ traces/                   sample signed Traces from live runs (also served as saved results)
├─ render.yaml               Render Blueprint for the Tracer public demo (fallback; live hosting is Vercel project `andtrinx-tracer`)
├─ render-sentinel.yaml      Render Blueprint for Sentinel's separate demo (`andtrinx-sentinel-demo`)
├─ render-site.yaml          Render Blueprint for the ANDTRINX main site + admin (`andtrinx-site`) — not deployed yet
├─ Dockerfile                Tracer public demo container (any container host)
├─ deploy/cloudflare-worker.js  Render fallback Worker front door for Tracer (ORIGIN onrender.com)
├─ deploy/cloudflare-worker-tracer-vercel.js  live Tracer Worker front door (ORIGIN and-tracer-site.vercel.app)
├─ deploy/cloudflare-worker-site-vercel.js     live main-site Worker front door (ORIGIN andtrinxsite.vercel.app)
├─ deploy/cloudflare-worker-sentinel.js  Sentinel's own Worker front door → andtrinx-sentinel-demo.onrender.com
├─ deploy/cloudflare-worker-site.js      Render fallback Worker front door for the main site → andtrinx-site.onrender.com
├─ .env.example              optional environment variables
└─ README.md
```

See [`docs/02-tracer.md`](docs/02-tracer.md) for architecture, algorithms and operational notes.

---

## Sources (addresses and behaviour)

- Robinhood Chain network configuration — https://docs.robinhood.com/chain/connecting/
- Uniswap v4 deployments (PoolManager on Robinhood Chain) — https://developers.uniswap.org/deployments
- Pons v2 contract addresses and launch-locker roles — https://docs.ponsfamily.com/developers/contracts
- GeckoTerminal API — https://www.geckoterminal.com/dex-api
- DexScreener API — https://docs.dexscreener.com/api/reference
- Robinhood Chain explorer (Blockscout) — https://robinhoodchain.blockscout.com

Known addresses used for labels and exclusions:

| Label | Address |
|---|---|
| Uniswap v4 PoolManager | `0x8366a39cc670b4001a1121b8f6a443a643e40951` |
| Pons launch locker | `0x267444d099b10fb5ed7c3cc7b7c767adca574952` |
| Pons v2 launch factory | `0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e` |
| Burn / dead address | `0x000000000000000000000000000000000000dead` |

---

## License

MIT — see [`LICENSE`](LICENSE).

*Not financial advice. No token is deployed. Nothing in this repository is a promise of token launch, price, yield, buyback or burn.*
