# Andtrinx Roadmap — Ecosystem Vision, Tracer Capabilities & Hard Problems

> Status: 26 December 2026. Companion to [`01-narrative.md`](01-narrative.md) and
> [`02-tracer.md`](02-tracer.md). If code and this document disagree, code in `src/` wins.
>
> **Core principle: "If an agent makes a claim, it must be able to show evidence."**
>
> Public reveal target: **2 January 2027**. Nothing here overrides the honesty rules:
> no invented numbers, no promised price/yield/buybacks, no "launch" claim without the thing
> being live, and no future agent described as built until its code and tests exist.

---

## 1. The vision (target state)

**ANDTRINX is a verification-first crypto AI ecosystem.** Specialised verification agents investigate
tokens, wallets, liquidity and crypto-related claims, and every agent produces evidence-backed reports
through a shared proof engine. The product prioritises accuracy, transparency and verifiable results over
the number of features or agents. We build one reliable capability at a time.

Today the ecosystem is one product line, **Tracer** (which includes the Burn Tracer burn-audit function,
`audit_burns` — not a separate agent), plus the first built agent outside it, **Sentinel v0.1**
(26 Dec 2026, CLI + MCP + its own separate standalone demo built 27 Dec 2026 UTC and not deployed yet).
Two agents share the proof layer in `src/`: Tracer v0.1 (`inspect_token`, `verify_transfer`,
`audit_burns`) and Sentinel (`sentinel_token_check`, `sentinel_wallet_approvals`, agent #2). Everything
else in this document is a plan, not a shipped product.

**Planned order (set 25 Dec 2026): Tracer → ANDTRINX token (gated, no date) → specialised agents.** The
token is planned to launch after Tracer is live and proven; the other agents follow after the token. No
launch date is promised, and no ticker or contract address is announced before a real contract exists.

---

## 2. Current product: Tracer — what is actually implemented (25–26 Dec 2026)

### 2.1 Capability audit

The wider vision lists six Tracer capabilities. The table records what the code and tests confirm
today; "Implemented" always means **v0.1 scope**, never a complete audit of the subject.

| Capability | Where it lives | Status | What the code actually checks | Known gaps / not claimed |
|---|---|---|---|---|
| **LP-lock verification** | `inspect_token` → `lp_locked_pons` | **Partial — Pons only** | GeckoTerminal `launchpad_details.completed === true` **and** a positive `balanceOf()` at the documented Pons launch locker; reports Pons-locker and Uniswap v4 PoolManager shares | Not a generic LP-lock verifier: no locker bytecode audit, no unlock schedule/expiry, no LP-NFT ownership check, no non-Pons lockers. Completed graduation with a zero or unreadable locker balance → `unverifiable`. Permanence is per Pons documentation. |
| **Burn Tracer** | `audit_burns` — tool and Trace `agent` identity "Andtrinx Burn Tracer" | **Implemented — v0.1 scope** | Full Transfer history from block 0 to the zero (`0x0`) and dead (`0xdead`) addresses, reconciled with live `balanceOf()`; burned raw/formatted supply and share; optional `minBurnedPct` / `--min-share` claim test | Counts only ERC-20 `Transfer` events emitted by the token contract that credit `0x0` or `0xdead`. Custom burn events, direct supply reduction, other burn wallets and later re-minting are not detected. |
| **Holder distribution** | `inspect_token` → `top10_concentration` | **Implemented — v0.1 scope** | Rebuilds every balance from full Transfer history, reconciles with `totalSupply()` and live `balanceOf()`, excludes PoolManager / Pons locker / dead address, reports top-10 share against a fixed 25% threshold | Snapshot only. No holder-count history, deltas or large-holder accumulation/distribution tracking (that is the planned Holder Delta agent), no wallet clustering/Sybil detection. The 25% threshold is a Tracer v0.1 heuristic, not a safety line. |
| **Contract ownership** | `inspect_token` → `ownership_renounced` | **Partial** | `owner()` returns the zero address → renounced; non-zero → active owner; revert or RPC failure → `unverifiable` with the reason stated | Only `owner()`. No proxy admin, `pendingOwner`, role-based access control (`hasRole`), timelock/multisig detection or renouncement history. A missing or reverted `owner()` does **not** mean there is no privileged control. |
| **Liquidity checks** | `inspect_token` → `liquidity_present` | **Partial** | Whether GeckoTerminal and/or DexScreener report at least one pool with positive reserves; each source is kept separate in evidence (never blended) | Uses market-data-reported reserves, not independently verified on-chain LP positions or reserves. No lock expiry, withdrawal history or LP movement monitoring (that is the planned Liquidity Guard agent). If no pool-data source responds, the claim is `unverifiable`, even when the token lookup succeeded. |
| **Payment verification** | `verify_transfer` | **Implemented — v0.1 scope** | One transaction: receipt success/revert, native ETH top-level value and recipient, or ERC-20 `Transfer` logs emitted by the specified token contract; optional recipient (zero/dead address = burn claim) and minimum amount | Does not inspect internal ETH transfers, bridge messages, off-chain payments or the purpose of a payment. ERC-20 `decimals()`/`symbol()` fallback to 18/`TOKEN` with a limitation when unreadable. |
| Supporting claims | `contract_exists`, `token_metadata` (in both token Tracers) | **Implemented** | `eth_getCode` and ERC-20 `name()/symbol()/decimals()/totalSupply()` reads; RPC failures are `unverifiable`, reverts/empty results are `failed` | — |

**Status legend:** **Implemented** = works against mainnet data and is covered by offline tests and a live signed
Trace; **Partial** = works for a defined subset and states its limits; **Planned** = not built.

Notes:

- Burn Tracer is a **Tracer function**, not a separate agent (owner direction, 2 Jan 2027). It shares the
  same proof layer and interfaces and lives inside the Tracer product. It is emitted with its own tool
  name and Trace agent identity (`Andtrinx Burn Tracer`, task `audit_burns`) for compatibility; that
  label is a tool identity, not a separate agent.
- Sentinel v0.1 (agent #2, built 26 Dec 2026) is **not** one of the six Tracer capabilities above; its two
  one-shot checks are recorded in §2.2 and §3 F.
- None of the six capabilities is a security audit of contract code, and none assesses team intent,
  roadmap or social claims.

### 2.2 What is built and verified

| What | Evidence |
|---|---|
| Tracer v0.1 — `inspect_token` | 6 claims per token; holder balances rebuilt from full Transfer history and reconciled with `totalSupply()` + live `balanceOf()`; live Traces for MEMORIA and NOMAD in `traces/` |
| Tracer v0.1 — `verify_transfer` | Native ETH and ERC-20 payment/burn verification; live Traces in `traces/` |
| Tracer — `audit_burns` (Burn Tracer function) | 6 claims; full-history reconstruction of supply sent to `0x0` / `0xdead`, reconciled with live `balanceOf()`; live Traces in `traces/` |
| Sentinel v0.1 (agent #2) — `sentinel_token_check` | 6 claims, RPC only: bytecode, full history scanned, mints from `0x0`, `owner()` status, standard `OwnershipTransferred` and `Paused`/`Unpaused` events; not an audit and no verified ABI/source is read; live Trace in `traces/` (MEMORIA: 3 confirmed · 2 failed · 1 unverifiable) |
| Sentinel v0.1 (agent #2) — `sentinel_wallet_approvals` | 4 claims, RPC only, one wallet + one token: full `Approval` history scanned, approvals found, current `allowance()` per spender, outstanding and unlimited (≥ 2^255) approvals; live Trace in `traces/` (4 confirmed) |
| Trace format + attestation | `planned / attempted / confirmed / failed / unverifiable`; Ed25519 signature over SHA-256 of canonical JSON; `verify-trace` detects tampering; canonical ecosystem status mapping in `PROOF_STATUS` (`src/tracer/trace.mjs`) |
| Interfaces | CLI (`inspect`, `burns`, `verify`, `sentinel`, `verify-trace`), MCP server (5 tools: `inspect_token`, `verify_transfer`, `audit_burns`, `sentinel_token_check`, `sentinel_wallet_approvals`), Tracer web demo (three Tracer tools; **Sentinel is never in the Tracer web demo**, light + dark theme, zero dependencies): local mode and a limited public-demo mode (`npm run web:public`) with deploy files `render.yaml` + `Dockerfile` — **live at <https://tracer.devolxxa1.workers.dev>** (free Cloudflare Worker front door; origin moved from Render to Vercel <https://and-tracer-site.vercel.app> on 1 Jan 2027). **Sentinel's own separate demo** (own server `src/sentinel-web-server.mjs`, page `web/sentinel/index.html`: 2 tools, 2 saved Sentinel results, scope section; own `SENTINEL_*` limits, job queue, `render-sentinel.yaml`, `deploy/cloudflare-worker-sentinel.js`) — **built + verified locally 27 Dec 2026 UTC, not deployed yet** |
| Tests | 117 offline unit tests (`npm test`, including `test/web-server.test.mjs`, `test/sentinel.test.mjs` and the new `test/sentinel-web-server.test.mjs`), live smoke (`npm run smoke`), live MCP smoke (`npm run mcp:smoke`), headless-browser UI checks (Tracer + Sentinel demos) |
| Shared scanner | `src/tracer/scan.mjs` — full-history `eth_getLogs` walk with single-value topic filters (Transfer, mints from `0x0`, Approval by owner, ownership/pause events), adaptive splitting, caps, capped exponential retry/backoff, no splitting on rate-limit errors |

### 2.3 Not built (do not claim as existing)

- **Liquidity Guard, Holder Delta, Deployer & Funding Trace, Claim Checker, Pulse** — no code.
- **Sentinel** — verified-source claims (Blockscout) and local watch mode (watch list, re-runs, deterministic
  change rules with evidence, dedupe, webhook alerts) shipped 1 Jan 2027; demo live on Vercel. Hosted
  watch monitor Worker built 1 Jan 2027 (Cron Trigger + KV baselines + webhook + per-device Web Push endpoints,
  `deploy/cloudflare-worker-sentinel-monitor.js`), awaiting owner dashboard deploy (VAPID keys needed for push).
  Per-device alerts built 1 Jan 2027: watch panel + "Watch + alert me" on the Sentinel page, service worker +
  manifest + icons, `src/tracer/webpush.mjs` (RFC 8291 aes128gcm + VAPID), `/api/push/*` on the Worker
  (`docs/05-sentinel.md` §3.10). Still no code: per-device Telegram/email bots, blocklist checks,
  multi-token wallet approvals, role history.
- Hosted scheduled re-runs, notification integrations (Telegram/email), historical snapshot storage.
- LLM research assistant, user-created agents, task/bounty network, marketplace, paid tier (x402/USDG),
  hosted API, SLA.
- Stable public signing identity / ERC-8004 on-chain identity for any signing key (ephemeral self-signed
  keys are the default).
- Custom domain, stable public signer, X account assets beyond the local brand kit. (The public demo is live
  through a free Cloudflare Worker front door in front of a free Render instance at
  <https://tracer.devolxxa1.workers.dev>; the source repo is public at
  <https://github.com/Devolxxa1/andtrinx-site>. Go-live checks and limits: `docs/04-demo-hosting.md`.)
- Token contract, supply/treasury design, liquidity, presale, airdrop, points, legal review, audit —
  **nothing deployed**.

---

## 3. Future specialised agents (Sentinel v0.1 built; the rest planned)

> These are planned capabilities, not completed products, with one exception: **Sentinel v0.1** shipped on
> 26 Dec 2026 as a deliberately small set of one-shot checks in the CLI + MCP, with its own separate demo
> built and verified locally on 27 Dec 2026 UTC (not deployed yet; never in the Tracer web demo).
> Sentinel's monitoring/alert capabilities and every other agent in this section are still plans. Some may
> eventually become modules inside Tracer rather than standalone agents. Actual user demand and architecture
> decide.
>
> **Naming note (26 Dec 2026):** the owner adopted **Sentinel** (security and threat monitoring) and
> **Liquidity Guard** (previously written here as "Liquidity Watch") from the ecosystem roadmap discussion.
> Sentinel v0.1 shipped the same day (`docs/05-sentinel.md`); its monitoring and alert features below are
> still planned. Liquidity Guard and the other agents are planned names only — no code exists for them.
> Burn Tracer is a Tracer function (the Audit burns tool), **not** a separate agent; Sentinel is agent #2.
>
> **Pulse (31 Dec 2026):** the wallet/activity monitoring agent previously called "Watchtower"
> is now named **Pulse** (owner, 31 Dec 2026). It is still planned - no code exists for it yet.
> **One-product direction (2 Jan 2027, corrected):** capabilities live inside Tracer as functions or watch
> rules, except where nothing existing does the job. Built: Tracer (including Burn Tracer) and Sentinel
> v0.1. Still to build: Holder Delta (on hold, Tracer option), Claim Checker (Tracer mode), Liquidity
> Guard (Sentinel watch rule) and Pulse (Sentinel wallet-watch rule). **Deployer & Funding Trace is a
> separate new agent (owner direction, 2 Jan 2027)** - no existing agent does that job, so it is not
> folded into Tracer.
>
> **Next update plan (2 Jan 2027):** full ordered plan, acceptance checks and launch checklist live in
> [`07-next-update-plan.md`](07-next-update-plan.md). Agent #3 = Deployer & Funding Trace; Tracer gets
> Claim Checker + watch panel/notifications; Sentinel gets Liquidity Guard + Pulse watch rules; Holder
> Delta stays parked. Owner direction: once agent #3 is up and running, push the ANDTRINX token
> (§8 gate still applies).
>
> **Holder Delta (2 Jan 2027):** deferred as a separate agent. Tracer's Inspect token already rebuilds
> holders and reports top-10 concentration as a one-time snapshot; the missing piece is only the
> before/after comparison. When picked up, the plan is to add that comparison as an option inside
> Tracer's Inspect token (save a baseline, compare the next run against it) and later reuse it as a
> Sentinel watch rule for alerts - not to build another standalone agent. Nothing is built for it yet.

| Agent | Purpose | Status | Main building blocks needed |
|---|---|---|---|
| **Liquidity Guard** | Monitor token liquidity pools and changes | **Planned (2 Jan 2027: a Sentinel watch rule; Tracer keeps the on-demand snapshot)** — no code | Historical liquidity snapshots/comparison; on-chain LP/reserve reads; scheduled or two-block runs |
| **Holder Delta** | Understand how token ownership changes over time | **Deferred (2 Jan 2027) — no code; likely a Tracer Inspect option + later Sentinel watch rule, not a separate agent** | Balance reconstruction at two blocks or snapshot storage; diff logic; thresholds tested on real tokens |
| **Deployer & Funding Trace** | Investigate deployers and wallet funding relationships | **Planned as a separate new agent (2 Jan 2027)** — no existing agent does this; no code | Contract-creation discovery; bounded funding-graph traversal; careful labelling of relationships |
| **Claim Checker** | Check claims made by crypto projects against evidence | **Planned as a Tracer mode (2 Jan 2027: not a separate agent)**; the checks it routes to already exist in Tracer | Claim-to-check mapping; existing `audit_burns`, `verify_transfer`, `lp_locked_pons`; explicit `unverifiable` for unresolvable claims |
| **Pulse** | Monitor selected wallets and important activity | **Planned (2 Jan 2027: a Sentinel wallet-watch rule, not a separate agent)** — no code | Persistent watch lists, scheduled polling or an indexer/webhook feed, alert delivery, dedupe, hosting budget |
| **Sentinel** | Security-surface checks and observable-change watch mode for tokens and one-token wallet approvals | **v0.1 built (26 Dec 2026), extended 1 Jan 2027** — one-shot CLI + MCP with 13 token claims (6 RPC + 7 Blockscout verified-source) and 4 wallet claims; own separate demo live on Vercel (`andtrinx-sentinel`, never merged into the Tracer web demo); local watch mode (watch list, re-runs, deterministic change rules with evidence, dedupe, webhook alerts); hosted monitor Worker + per-device Web Push alerts + watch panel on the Sentinel page built + tested (needs owner Worker deploy and VAPID keys) | Remaining: Cloudflare Worker `sentinel` front door, owner deploy of `sentinel-monitor` with KV + VAPID keys, per-device Telegram/email bots, blocklist feed, multi-token wallet approvals, role history |

### A. Liquidity Guard

**Purpose:** monitor a token's liquidity pools.

**Planned capabilities:** liquidity changes; pool activity; liquidity withdrawals; significant liquidity
movements; historical liquidity comparisons.

**Where it stands (updated 2 Jan 2027):** the monitoring half belongs to **Sentinel** — Liquidity Guard is a
Sentinel watch rule that re-checks a token's pools on a schedule and alerts when liquidity changes or drops.
Tracer keeps the on-demand snapshot: `liquidity_present` (pools reported by GeckoTerminal / DexScreener)
and `lp_locked_pons` (Pons graduation + locker balance). Neither is a history or an alert, and the market
data is not an on-chain reserve verification. Still needed: historical liquidity data, comparison logic and
tested thresholds for "significant".

### B. Holder Delta

**Purpose:** understand how token ownership changes over time.

**Planned capabilities:** holder concentration; top-holder changes; large holder accumulation; large holder
distribution; historical holder comparisons.

**Where it stands (updated 2 Jan 2027):** deferred — not being built as a separate agent now. The shared
scanner already rebuilds balances from full Transfer history at one latest block, and `top10_concentration`
reports a single-snapshot concentration, so the expensive part already runs on every Inspect token. If
picked up, the comparison belongs inside Tracer as an option on Inspect token (save a holder baseline, then
compare a later run against it: top-10 share change, top-holder entries/exits, largest accumulation and
distribution) — with a clear "no earlier snapshot" answer on the first run. A later step could reuse that
comparison as a Sentinel watch rule for alerts. Still needs: snapshot storage (browser-local or server),
diff logic, and tested thresholds for "large" movements.

### C. Deployer & Funding Trace

**Purpose:** investigate token deployers and wallet funding relationships.

**Planned capabilities:** deployer wallet identification; funding transaction tracing; related wallet
activity; funding-source evidence; relevant wallet connections.

**Status (2 Jan 2027):** a separate new agent — no existing agent does deployer/funding tracing, and it is
not folded into Tracer.

**Hard rule:** interacting wallets are **not** assumed to have the same owner. Output states observed
relationships ("funded by tx …", "interacted with tx …") with evidence, never an identity conclusion the
chain data cannot prove. Contract-creation discovery also needs care because the public RPC has no historical
`eth_getCode`.

### D. Claim Checker

**Purpose:** investigate claims made by crypto projects.

**Example claims:** has a claimed token burn actually happened? Was a payment received? Is the claimed
liquidity lock verifiable? Does the contract support the advertised features? Does the evidence support the
project's announcement?

**Where it stands (updated 2 Jan 2027):** folded into **Tracer** as a claim-check mode, not a separate
agent. Several checks already exist inside Tracer and can be used
today — `audit_burns` (burn claim, with optional claimed minimum share), `verify_transfer` (payment claim) and
`lp_locked_pons` (Pons-graduation lock claim, Pons-only). A Claim Checker must map each claim to a check that
can actually test it; anything else (marketing statements, roadmap promises, off-chain claims) stays
`unverifiable` rather than being called false.

### E. Pulse

**Purpose:** monitor selected blockchain wallets and important activity.

**Planned capabilities:** large transfers; unusual wallet activity; important token movements; configurable
alerts; wallet activity history.

**Where it stands (updated 2 Jan 2027):** Pulse is the old "Watchtower" wallet monitor. It is **not a
separate agent** — it is a Sentinel wallet-watch rule on the shared watch engine (saved wallets, scheduled
re-check, change receipt, alert). Still requires persistent watch lists, scheduled polling (or an
indexer/webhook feed), alert delivery, deduplication and a hosting budget. "Unusual" must be defined by
deterministic, testable rules before it can become a claim.

### F. Sentinel

**Purpose:** security and threat monitoring — watch tokens, contracts and wallets for security-relevant
changes and warning signs.

**Built in v0.1 (26 Dec 2026): CLI + MCP + its own separate standalone demo** (own server, page, Render
blueprint and Cloudflare Worker; the demo is now live on its own Vercel project `andtrinx-sentinel` at
<https://and-sentinel-site.vercel.app> — 1 Jan 2027; never in the Tracer web demo — owner direction 27 Dec
2026 UTC):

- `token_security_check` (`sentinel_token_check`) — 13 claims: 6 RPC claims (contract bytecode, full-history
  event scan, mints from `0x0`, `owner()` status, standard `OwnershipTransferred` events, standard
  `Paused`/`Unpaused` events) + 7 verified-source claims from Blockscout (verified source/ABI available,
  proxy, common access-restricted functions, mint / blacklist / pause function names, fee/tax identifiers;
  name and modifier matches only — added 1 Jan 2027).
- `wallet_approvals` (`sentinel_wallet_approvals`) — 4 RPC claims for one wallet and one token: full
  `Approval` history scan, approvals found, outstanding allowances from live `allowance()` reads, unlimited
  approvals (≥ 2^255).
- **Watch mode** (CLI, added 1 Jan 2027) — local watch list (token or wallet+token), baseline snapshot,
  deterministic change rules with evidence (new mints, ownership/pause events, `owner()` change, source
  verified/lost, proxy reported, newly matched source names; new Approval events, new/increased/unlimited
  approvals), fingerprint dedupe, alert history (max 50/watch) and webhook POST delivery with retry. Run by
  the user's own scheduler (cron / Task Scheduler), or hosted 24/7 by the `sentinel-monitor` Cloudflare
  Worker (built + tested 1 Jan 2027: Cron Trigger tick, KV state, `SENTINEL_WATCHES`/`SENTINEL_ALERT_WEBHOOK`,
  `GET /api/watch`; paste `deploy/cloudflare-worker-sentinel-monitor.js` once in the dashboard).
- **Per-device alerts** (built 1 Jan 2027, `docs/05-sentinel.md` §3.10) — watch panel on the Sentinel page,
  "Watch + alert me" on every receipt, no accounts (random device key in the browser), service worker +
  manifest + icons, and Web Push (RFC 8291 aes128gcm + VAPID, `src/tracer/webpush.mjs`) from the
  `sentinel-monitor` Worker (`/api/push/config|register|watches|test|unsubscribe`, per-device push tick).
  Runs on the Cron schedule (every few minutes, not real-time); needs the owner deploy + VAPID keys and the
  page opened through an origin that reaches the Worker's `/api/push/*`.

Full rules, data-source validation, live sample Traces and cut candidates: [`05-sentinel.md`](05-sentinel.md).
Sentinel is not an audit and gives no safety verdict or threat score; source claims do not audit code.

**Still planned (not built):** per-device Telegram/email bots, ownership / admin-role history, large or unusual approvals across
many tokens, sudden balance drains from monitored wallets, interactions with addresses on a clearly
labelled public blocklist (never an unlabelled "scam" claim). Sentinel is the security-focused sibling of
Pulse: Pulse watches selected wallets and activity you choose; Sentinel watch mode watches for observable
changes on tokens and one-token wallet approvals. Both share the same plumbing direction (watch lists,
re-runs, deduplication, alert delivery, evidence with every alert). Every rule is deterministic and
testable; "threat" or "suspicious" is never asserted without a stated rule and the data behind it.

The owner asked on 26 Dec 2026 for the Sentinel build to start immediately (the earlier 10 Jan 2027
scheduled build was cancelled), and v0.1 shipped the same day.

Each future agent or capability, when it is actually built, must ship with: offline tests, a live sample
Trace, documented limitations, and a public statement of what it cannot see. Sentinel (including watch
mode) and the Burn Tracer function have shipped alongside Tracer; Liquidity Guard, Holder Delta, Deployer & Funding
Trace, Claim Checker and Pulse have no code today. Burn Tracer shipped as a Tracer function, not as its
own agent.

---

## 4. Shared Proof Engine

Every agent must eventually use the same evidence infrastructure. This section separates what the proof
layer already does from what is still a target.

### 4.1 What already exists (Trace schema v0.1)

| Proof-engine need | Status today |
|---|---|
| Standardised evidence reports | **Done** — every Trace has `task`, `subject`, `subjectType`, `chain`, `agent`, `createdAt`, `finalizedAt`, `status`, `summary`, `claims[]`, `limitations[]` |
| Per-claim evidence, answer, source and timestamp | **Done** — `id`, `question`, `status`, `answer`, `evidence`, `source`, `retrievedAt` |
| Blockchain and block references | **Done where applicable** — chain name, chain id and explorer in every Trace; block numbers, log indices, transaction hashes and raw integer amounts in evidence where relevant |
| Cryptographic report signing | **Done, self-signed** — Ed25519 over canonical JSON, SHA-256 payload hash, signer fingerprint; a stable key can be supplied via env var, ERC-8004 binding is not done |
| Tamper detection | **Done** — `verify-trace` recomputes the digest and verifies the signature |
| Known limitations | **Done** — per-Trace `limitations[]`; every claim also states failures and unknowns in its answer |
| Consistent verification statuses | **Partial** — see §4.2; `UNAVAILABLE` is folded into `unverifiable` in v0.1 |
| Shared chain-reading code | **Done for existing tools** — `chain.mjs` (RPC retry/backoff, ABI helpers, data-source failure classification), `scan.mjs` (full-history Transfer scanner), `attest.mjs`, `trace.mjs` |

### 4.2 Status vocabulary

Ecosystem-level proof statuses and their v0.1 Trace status (exported as `PROOF_STATUS` in
`src/tracer/trace.mjs`):

| Ecosystem status | Meaning | v0.1 claim status | Notes |
|---|---|---|---|
| **VERIFIED** | Evidence supports the claim | `confirmed` | — |
| **FAILED** | Evidence contradicts the claim | `failed` | A finding about the subject, not a tool error |
| **UNVERIFIED** | The check could not settle the claim | `unverifiable` | Never silently treated as passed |
| **UNAVAILABLE** | A required source or check could not be reached or run | `unverifiable` **with the error recorded** in answer/evidence | A missing data source is **never** proof the claim is false. A separate `unavailable` status would be a schema change and is not part of v0.1 |

`planned` and `attempted` are non-terminal lifecycle states inside a Trace (check defined but not run /
no terminal observation yet); they are not ecosystem verdicts.

Current failure-classification rules that implement this:

- RPC/transport failures during `eth_getCode`, ERC-20 metadata, `owner()` or pool-data lookups produce
  `unverifiable` with the error, never `failed` (evidence contradicts).
- A successful GeckoTerminal token lookup is not evidence of liquidity; `liquidity_present` is `failed`
  only when a pool-data source actually responded with no live pool.
- Burn totals are `unverifiable` unless the full history scan completed and burn-address `balanceOf()`
  reconciles.
- Holder concentration is `unverifiable` unless log-derived balances sum to `totalSupply()` and live
  `balanceOf()` spot checks agree.

### 4.3 Gaps to close before / while adding agents (none built yet)

- Split `UNAVAILABLE` into its own status field (schema v0.2 candidate with migration) while keeping the
  rule that it is never treated as `failed`.
- Stable public signing key and ERC-8004 identity binding, so a Trace proves who signed it.
- Snapshot/history storage for time-based agents (Liquidity Guard, Holder Delta, Sentinel).
- Scheduled execution, deduplication and alert delivery (Pulse, Sentinel, scheduled audits).
- A shared, bounded wallet/funding traversal module (Deployer & Funding Trace).
- A per-agent release checklist: offline tests, live sample Trace, documented limitations, no regression
  in existing tools.

---

## 5. What will prove difficult (honest list)

Ordered roughly by how likely each is to kill the project.

### 5.1 Distribution and attention — the hardest problem, and it is not code

Shipping working code does not create users. There is no audience yet, no marketing budget, and no bought
engagement (no "boost" apps, no fake followers). The Robinhood Chain community already has diligence tools
(HEY Research, BeforeApe, Larpcheck, PocketCoin, FomoLens), so "another tool" gets ignored unless it is
**visibly different** and **useful on a real question** someone is already asking.

- **What makes it survivable:** post real Traces (not hype), answer real token questions with them, make
  every claim independently checkable, and let people run the tool themselves for free. One genuinely useful
  audit seen by 200 right people beats 10,000 impressions.
- **What will not work:** posting generic "AI + crypto + token" threads and expecting usage; we should not
  pretend otherwise.

### 5.2 Reliable data at $0

The entire free stack has sharp edges we already hit in practice:

- Public RPC: max 10M blocks per `eth_getLogs` query, max 10,000 logs per query, no historical
  `eth_getCode`, and **aggressive HTTP 429 rate limits** (running two full-history scans concurrently gets
  both rejected; back-to-back scans in one smoke run can exhaust the window, and `eth_call`/`eth_getLogs`
  can be throttled independently).
- Blockscout explorer API returns 403 to server-side requests — we do not depend on it.
- GeckoTerminal / DexScreener keyless APIs are rate-limited and can disagree; market figures are cached 60s.
- Full-history scans cost 15–17 `eth_getLogs` calls for a plain Transfer scan (and up to ~30 in Burn
  Tracer's filtered fallback for dense tokens). On the public RPC they take **15–45 seconds** per token when
  responsive — measured 19s for MEMORIA and 22s for NOMAD after the plain-scan-first change — and **several
  minutes under heavy 429 throttling** (the earlier 30-query NOMAD burn audit took about 7 minutes on
  25 Dec 2026). That is acceptable for a demo and bad for a product.
- **Mitigation now:** shared scanner, plain-scan-first burn audit (filtered per-burn-address scans only as a
  fallback for dense tokens), recursive splitting for dense ranges, capped exponential backoff that also
  retries JSON-RPC-level throttling, 30s web cache, and honest `unverifiable` instead of guesses — RPC
  failures during metadata/ownership checks are `unverifiable`, pool-data source failures do not become
  "no liquidity", and a completed graduation with an unreadable locker balance is not reported as a zero
  balance.
- **Mitigation later (costs money):** dedicated archive RPC or self-hosted indexer for fast reads; only when
  usage justifies paying for it.

### 5.3 Identity and trust in signatures

Today a Trace is signed with an **ephemeral per-process key** (or a key in an env var) and the signer
identity says "no on-chain identity bound". That is tamper-evident but it does **not** prove who signed.

- Needs: a stable signing key held safely (secret), then binding it to an **ERC-8004** agent identity on
  Robinhood Chain testnet (46630) / mainnet — which requires a wallet and a little gas.
- Until that is done, public copy must say "self-signed" and never "identity-verified".

### 5.4 Correctness across weird tokens

Real tokens are non-standard: rebasing, reflections, fee-on-transfer, proxies, custom `burn()` events that do
not send to `0x0`, privileged mint/rescue roles. A confident wrong answer is worse than "unverifiable".

- Current guards: every holder/burn figure is reconciled against `totalSupply()` and live `balanceOf()`;
  mismatches become `unverifiable`; remints after a burn are not detectable from current state alone and are
  stated in limitations. Ownership checks only read `owner()` and say so.
- Hard part: expanding claims (proxy upgradeability, unlock schedules, fee detection, funding graphs) without
  silently lowering the evidence bar. Each new claim needs tests against real counterexamples, not just
  happy-path tokens.

### 5.5 Scope creep: the narrative promises an ecosystem; the code has one product

The current narrative lists AI agents, automation, research and real task execution; each of those is a
product-sized project, and five of the six agents in §3 still have no code (only Sentinel v0.1, a deliberately
small one-shot RPC check set, shipped on 26 Dec 2026). Shipping one Tracer that works and is used is worth
more than six half-built agents with impressive READMEs.

- **Rule:** one reliable capability at a time. Each must ship with tests, a live sample Trace, docs and
  limitations before the next begins.
- **Freeze features before 31 Dec 2026** so the reveal shows only things that work.
- Future agents wait for the ANDTRINX token launch (Phase 5) and for Phase 4 feedback (§6); they are not a
  backlog to rush.

### 5.6 The token

An honest token launch is not a copy-paste. It needs a real utility design (what the token is actually used
for), supply/treasury transparency, legal review (securities, consumer protection, marketing rules), a
security review/audit of contracts, liquidity arrangements, a launch mechanism (Pons V2 was the only
candidate), and protection against ticker/contract squatters.

- **Order (25 Dec 2026):** the token is planned to launch **after Tracer**, before the specialised agents.
  It is not a Jan 2 item: Tracer's reveal on 2 Jan 2027 is not a token launch.
- As of 25 Dec 2026: **none of this exists** — no contract, no audit, no legal review, no liquidity.
- With $0 and 8 days, a Jan 2 token launch cannot be done honestly. Rushing it would break the core promise
  of the project. The token launches only after Tracer is live and the §8 gate is cleared — with no date
  promised and no public ticker/contract address before a real contract is deployed.

### 5.7 Sustainability (money and time)

Free hosting, free RPC and free APIs are fine for the demo, not for a service. A single founder also has
limited hours; over-promising scope causes burnout and broken dates.

- Path: keep the $0 stack for the reveal, measure real usage, and only then add a small paid tier (e.g.
  USDG via x402) or paid RPC when the demand is proven. No treasury-funded spending before a treasury exists.

### 5.8 LLM agents: expensive and prone to confident nonsense

Adding a language model "brain" costs API money per call and can invent facts. Tracers are deliberately
deterministic; an LLM is optional orchestration through the MCP server, not the source of truth.

- If an LLM-assisted research/orchestration step is ever added (after the Phase 6 specialised agents), its
  output must still be a Trace with evidence for every checkable claim, and it must be labelled as an
  LLM-assisted step.

---

## 6. Development order

Order (set 25 Dec 2026): **stabilise Tracer → publish → identity and real audit cases → feedback and token
preparation → ANDTRINX token when the gate is cleared (no date) → specialised agents follow.** Phases 2–3
run alongside the tail of Phase 1; the 2 January reveal happens after the Phase 1 freeze. The token is the
next milestone after Tracer, and the other agents come after the token — but no date is promised for the
token, and the date never overrides readiness.

### Phase 1 — Stabilise existing Tracer and Burn Tracer (now → freeze 31 Dec 2026)

Bug fixes, tests and documentation only: no new agents, no rewrites of working functionality, no mandatory
paid APIs, free infrastructure preserved, limitations documented.

| Date | Work | Needs |
|---|---|---|
| 26 Dec | Capability audit, roadmap and docs synced with code; public-demo mode + deploy files built and tested locally; Worker front door live; Sentinel v0.1 built early at the owner's request (CLI + MCP only at first, two live signed Traces; 107 tests then); live smoke, MCP smoke and browser demo check green; commit everything | assistant |
| 27 Dec | (Done 26 Dec) Publish repo on GitHub (clean history, MIT licence, README); Tracer web demo live on Render + Cloudflare Worker. Sentinel separated back out of the Tracer demo (`424e5f5`); Sentinel's own standalone demo built + verified locally (own server, page, 117 tests, `render-sentinel.yaml`, `deploy/cloudflare-worker-sentinel.js`) — not deployed yet | assistant; owner deploys Sentinel via `docs/04-demo-hosting.md` §8 |
| 28 Dec | Generate a stable signing key; register it / the agent on ERC-8004 testnet (46630); record the real identity or state clearly that it is not registered | user wallet + a little testnet ETH |
| 29 Dec | Run Tracer + Burn Tracer on 3–5 real Robinhood Chain tokens (include at least one `failed` and one `unverifiable` example); save Traces; draft short "how to verify a Trace" post | assistant runs, user posts |
| 30 Dec | Collect feedback from real traders/builders; fix bugs only; no new features | user |
| 31 Dec | Freeze. Final checklist: every public link live, every claim checkable, every X post ≤280 chars, no token promise without readiness | user + assistant |
| 1 Jan | Buffer / rest; no launches on holidays | — |

**Phase 1 exit gate:** all tests green; README, roadmap and `02-tracer.md` agree with code; limitations
documented; no new agent or feature merged after 31 Dec.

### Phase 2 — Publish repository and deploy public demo (27 Dec 2026 → live at 2 Jan reveal)

- Public GitHub repo with real commit history, MIT licence and README.
- Free-hosted web demo (three tabs + saved results) in public-demo mode: per-visitor live-scan limits,
  one scan at a time with a bounded queue, daily scan cap (see `docs/04-demo-hosting.md`). Before it is
  promoted widely, a limited demo should already be reachable so people can try it and leave feedback.
- Publish the pinned launch thread on **2 Jan 2027** with links to the live site, repo and real Traces.
- Demonstrate a live audit; publish what exists and what does not (capability audit above).
- Answer questions with Traces, not adjectives.
- **Do not** claim a token launch, listing, price, airdrop or points on Jan 2.

### Phase 3 — Stable signing identity and real-world audit cases (28 Dec 2026 → ongoing through Jan 2027)

- Stable signing key held as a secret; register the agent/signing key on ERC-8004 testnet (46630) once a
  wallet and testnet gas are available. Until registered, every Trace says self-signed / no on-chain identity
  bound.
- Run real audit cases on actual Robinhood Chain tokens and claims; save signed Traces, including failed and
  unverifiable findings.
- Fix issues found with regression tests; document each new counterexample and limitation.

### Phase 4 — Gather feedback and prepare the ANDTRINX token (3 Jan 2027 onward; gated, no date)

- Free hosted demo with rate limiting and uptime monitoring; keep improving Tracer from real usage.
- Publish aggregate, verifiable activity only (number of Traces generated, status breakdown, links to example
  evidence); never invented user numbers.
- Track cost per report and what people actually ask to audit.
- Weekly feedback loop; rank the candidate capabilities in §3 by demonstrated demand and technical
  feasibility; decide whether any should be a Tracer module instead of a separate agent. This list informs
  Phase 6, it does not start any agent early.
- Prepare the token against the §8 gate: utility spec, supply/treasury/emission design, legal review,
  contract written/tested/audited (if it holds funds), liquidity arrangements, security/ops and the
  ticker/contract squatter check. Progress is reported as gate items actually cleared — never as a promise
  that the rest will be.
- If hosting/usage costs appear, evaluate a small USDG/x402 paid tier (no token required).
- **No token launch date is promised in advance.** A date is set only once the gate is actually cleared.

### Phase 5 — Launch the ANDTRINX token when the gate is cleared (after Tracer; no date)

- Only when every §8 box is checked. If the gate stalls, Tracer keeps improving and the token waits.
- Deploy and verify the contract first; announce the public ticker/contract address only after deployment.
  Liquidity, treasury and security arrangements are in place and documented; legal review is done.
- Candidate roles remain candidates, not promises (from `docs/01-narrative.md` §5): paying for
  tasks/bounties, minting a Tracer, paying for signed Traces/credits, escrow staking, treasury-funded
  verifier bounties. Never promised: price appreciation, yield, revenue share, scheduled buybacks, or that
  burns raise price.
- **Do not let the token launch date override product readiness.**

### Phase 6 — Specialised agents follow the token launch (timing set by demand and technical feasibility)

> **Superseded in part (2 Jan 2027):** see [`07-next-update-plan.md`](07-next-update-plan.md). No new
> standalone agents except **Deployer & Funding Trace** (agent #3); Liquidity Guard and Pulse become
> Sentinel watch rules, Claim Checker a Tracer mode, Holder Delta a parked Tracer option. Owner
> direction: the token is pushed once agent #3 is up and running.

After the token launch and the Phase 4 evidence. Candidate capabilities (order set by feedback, not by this
list). **Exception already shipped early at the owner's request (26 Dec 2026):** Sentinel v0.1 — two
one-shot RPC-only checks (token security surface, wallet approvals for one token) in the CLI + MCP, plus its
own separate standalone demo built 27 Dec 2026 UTC (not deployed yet); its monitoring and alert features below
remain in Phase 6.

1. **Liquidity Guard** — pool/locker balances, withdrawals and liquidity changes over time.
2. **Holder Delta** — top-holder and concentration changes between blocks/snapshots.
3. **Deployer & Funding Trace** — deployer wallet, funding sources and related wallet activity, strictly from
   on-chain evidence and without assuming common ownership.
4. **Claim Checker** — maps specific project claims to checks that can actually test them; unresolvable
   claims stay `unverifiable`.
5. **Pulse** — configurable wallet/token activity monitoring and alerts.
6. **Sentinel** — v0.1 one-shot checks shipped 26 Dec 2026 (token security surface, wallet approvals for one
   token; CLI + MCP + own separate demo built and verified locally 27 Dec 2026 UTC, not deployed yet). Remaining:
   deploying the separate demo, monitoring for ownership/admin-role changes over time, large approvals
   across tokens, supply and pause/blacklist events, balance drains, alerts with evidence for every alert,
   sharing alert plumbing with Pulse.

Rules for every new agent: modular and independently testable; own offline tests, live sample Trace, docs and
limitations; no regression in Tracer or Burn Tracer; free infrastructure where practical; no mandatory paid
API without approval. An optional LLM research assistant (orchestration over MCP, claims backed by Traces,
labelled as LLM-assisted) and any task/bounty network, user-created agents or x402/USDG payments come after
these and only with real usage and legal clarity.

---

## 7. Immediate next actions (owner split)

**User:**
1. Create/choose the GitHub remote and push the local repo (or authorize the assistant to prepare commands
   for you to authenticate).
2. Choose free hosting for the web demo (or a tunnel) and a domain if any.
3. Provide a wallet for ERC-8004 testnet registration (small testnet ETH for gas).
4. Token order is decided (Tracer → ANDTRINX token → specialised agents, no date promised, gate in §8);
   decide when to say more publicly. No ticker/contract address or launch promise before a real contract
   exists.
5. Post only live links; keep every post ≤280 chars (no blue tick).

**Assistant:**
1. Keep tests, docs, roadmap and Traces in sync with code; finish Phase 1 stabilisation; fix bugs and
   counterexamples with regression tests.
2. Support deployment/hosting; run live audits for sample tokens.
3. Prepare the ERC-8004 registration script/instructions once a wallet is available.
4. Work the next update plan in [`07-next-update-plan.md`](07-next-update-plan.md): shared check
   engine, Tracer Claim Checker + watch panel, Sentinel Liquidity Guard + Pulse rules, then agent #3
   (Deployer & Funding Trace). Holder Delta stays parked. Nothing starts until the owner says go.

---

## 8. Token gate (all must be true before any public launch claim)

**Order (set 25 Dec 2026): Tracer first → ANDTRINX token (this gate) → specialised agents.** The token is
planned to launch after Tracer, with no date promised. Nothing is announced as launched, and no ticker or
contract address is published, before the box "Contract actually deployed, verified on-chain" is checked.

- [ ] Utility spec written: what the token pays for / unlocks, and why a token is needed instead of USDG.
- [ ] Supply, allocation, treasury and emission design published (no hidden allocations, no promised returns).
- [ ] Legal review completed for the launch jurisdiction and target users.
- [ ] Contract written, tested, and independently reviewed/audited; no funds-holding contract without an audit.
- [ ] Liquidity arrangements funded and documented; launch mechanism (Pons V2 or other) verified.
- [ ] Security/ops checks: key management, multisig/treasury controls, incident plan, squatter check on ticker/contract.
- [ ] Contract actually deployed, verified on-chain, and public ticker/CA announced only after deployment.
- [ ] Token roles described honestly as utility, not as price support.

**Status of every box: unchecked (25 Dec 2026).**

---

## 9. Anti-goals (what we refuse to do)

- Buy followers, engagement, or "boosts"; fabricate metrics, users, partnerships, revenue or audits.
- Promise price, yield, buybacks, burns-as-price-support, or "guaranteed" anything.
- Announce a token contract/ticker before it exists or launch a token to satisfy a date; let a token launch
  date override product readiness.
- Ship a claim without a source, timestamp and status.
- Describe a planned Sentinel capability (hosted scheduling, watch UI, multi-token approvals, blocklist checks) or a future agent
  (Liquidity Guard, Holder Delta, Deployer & Funding Trace, Claim Checker, Pulse) as built or available
  when it has no code; or describe Sentinel v0.1 as an audit, a safety verdict, a threat score or a
  honeypot/rug detector.
- Treat a missing data source as proof that a claim is false.
- Build a generic chatbot, or contracts holding user funds for Jan 2.
- Hide failures: `failed` and `unverifiable` findings are part of the product.
