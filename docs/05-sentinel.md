# Sentinel — design, build record and limitations

Status: **v0.1 built (26 Dec 2026), verified-source claims added 1 Jan 2027, watch mode (local watch list + webhook alerts) added 1 Jan 2027, hosted watch monitor Worker built (1 Jan 2027: cron tick + KV baselines + webhook, `deploy/cloudflare-worker-sentinel-monitor.js`), per-device Web Push alerts built (1 Jan 2027: watch UI on the Sentinel page + service worker + VAPID-gated `/api/push/*` on the monitor Worker, §3.10) — CLI + MCP + its own separate demo, live on its own Vercel project `andtrinx-sentinel` (<https://and-sentinel-site.vercel.app>). Never part of the Tracer web demo. Both Cloudflare Worker files (`sentinel-monitor` for the hosted watch cron + push API, `sentinel` for the front door) still need the owner's dashboard deploy, and the push notifications only send once VAPID keys are set on `sentinel-monitor` and the page is opened through an origin that reaches its `/api/push/*`; watch mode can already run from the user's own scheduler.**

> **Separation rule (owner direction, 27 Dec 2026 UTC):** Sentinel must **not** be merged into the Tracer
> site/demo. It has its own separate demo. An earlier attempt on 27 Dec UTC that added a Sentinel tab to the
> Tracer web demo (commit `2a36413`) was reverted the same day; the Tracer web demo is back to its three Tracer
> tabs and six saved results and stays Tracer-only. Sentinel's standalone demo is a separate app: its own server
> (`src/sentinel-web-server.mjs`), its own page (`web/sentinel/index.html`), its own tests, its own Render
> blueprint (`render-sentinel.yaml`, fallback only) and its own Cloudflare Worker file
> (`deploy/cloudflare-worker-sentinel-vercel.js`, Worker name `sentinel` → `https://sentinel.devolxxa1.workers.dev`).
> Hosting moved to Vercel + Worker (Option V, mirroring Tracer, 1 Jan 2027): project `andtrinx-sentinel`
> (`ANDRINX_APP=sentinel`, public mode, uncapped: 0 per-visitor / 0 daily cap, queue 30, wait 180 s, cache 600 s)
> serves <https://and-sentinel-site.vercel.app> (§5.1–§5.3, steps in `docs/04-demo-hosting.md` §8). The published
> page is the owner's `web/sentinel/index.html` (not committed until the owner says so), served as-is by the
> Vercel function.
>
> **Planned Sentinel updates (2 Jan 2027):** Liquidity Guard (watch rule: token liquidity drops/changes,
> pool disappears, Pons lock changes) and Pulse (wallet-watch rule, old "Watchtower") — both as watch rules
> on the existing engine, not new agents. Ordered plan and launch checklist:
> [`07-next-update-plan.md`](07-next-update-plan.md).
Name adopted 26 Dec 2026 (see `docs/03-roadmap.md` §3 F). The owner asked for the build to start immediately on
26 Dec 2026; the previously scheduled 10 Jan 2027 build was cancelled. This file is the design draft plus the
as-built record: what exists, what was validated on real Robinhood Chain data, and what was cut.

**Public rule stays:** say "Sentinel v0.1 — one-shot token security-surface check (on-chain + verified source names) and wallet approvals (CLI + MCP + its own separate demo)". Never call it an audit, a safety verdict, a threat score, a rug/honeypot detector, or monitoring until scheduled monitoring actually ships. A token date is never announced; the token readiness gate (`docs/03-roadmap.md` §8) is unchanged.

---

## 1. Purpose

Sentinel is the **security and threat monitoring** agent: watch tokens, contracts and wallets on
Robinhood Chain for security-relevant changes and warning signs, and report each finding as a Trace claim
with evidence and a status — never as a verdict.

It is the security-focused sibling of **Pulse** (planned): Pulse watches the wallets and activity
you choose; Sentinel watches for changes that are security-relevant on tokens, contracts and wallets.

**What shipped in v0.1 (26 Dec 2026, extended 1 Jan 2027):** two one-shot, read-only checks —
`sentinel_token_check` (`token_security_check` Trace: 6 on-chain RPC claims + 7 verified-source claims from
Blockscout) and `sentinel_wallet_approvals` (`wallet_approvals` Trace: 4 RPC claims) — plus **watch mode**
(1 Jan 2027, §3.8): a persistent local watch list, re-runs on demand, deterministic change rules with
evidence, alert history, dedupe and webhook delivery (`src/tracer/watch.mjs`, `watch` CLI commands), run by
your own scheduler (cron / Windows Task Scheduler) — plus the **hosted watch monitor Worker** (1 Jan 2027,
§3.9): one self-contained file (`deploy/cloudflare-worker-sentinel-monitor.js`) run by a Cloudflare Cron
Trigger with baselines + alert history in a KV namespace, so no computer needs to stay on — plus
**per-device alerts** (1 Jan 2027, §3.10): a "Watch mode" panel and a "Watch + alert me" button on every
receipt in the Sentinel page, a service worker + manifest + icons, and Web Push (RFC 8291 aes128gcm + VAPID)
from the same Worker to each device's own browser subscription. No accounts: each browser holds a random
device key. The Worker is built and tested but needs the owner to paste it into a Cloudflare Worker named
`sentinel-monitor`, bind KV and set the VAPID variables. Per-device email/Telegram bots are **not** built (§7).

## 2. What Sentinel is not

- **Not an audit**, not a "safe / unsafe" rating, not a honeypot or rug detector, not a "threat score".
- **Not a predictor.** It reports what the chain shows happened (or what a source reports), with a status.
- **Not a transaction signer or blocker.** Read-only, no wallet, no keys, no funds-holding contracts.
- **No paid APIs, no LLM API, no generic chatbot.** Free sources only; if a source is missing or blocked the
  claim is `unverifiable`, never `failed` and never guessed.
- **No identity accusations.** "Approved address X" or "interacted with address X" is an observation; common
  ownership or intent is never asserted unless the chain data proves it.
- **It does not audit source code or bytecode logic.** Since 1 Jan 2027 the token check reads verified source
  and ABI from Blockscout, but only to match function names, a fixed fee/tax identifier list and common
  access-control modifiers in function headers (see §3.2). Honeypots, transfer taxes in practice, hidden or
  renamed mint logic, proxy implementation code and custom events are out of scope.

## 3. As-built v0.1 scope (26 Dec 2026)

### 3.1 Data-source validation done before coding (26 Dec 2026)

- **RPC `eth_getLogs` limits observed on the public RPC `https://rpc.mainnet.chain.robinhood.com`:** with a
  contract `address` filter and **one value per topic position**, the allowed range is **10,000,000 blocks**.
  A topic OR-array (`[[topicA, topicB]]`) is capped at **100,000 blocks**, and a scan with **no address
  filter** is capped at **30,000 blocks** (RPC error text: "query spans … blocks, but only 100000 / 30000 are
  allowed … narrow the block range, or send one value per position / add an address filter"). Every Sentinel
  scan therefore filters one contract address and uses one value per topic position. This is why each event
  type is scanned separately instead of OR-ing topics, and why `wallet_approvals` is scoped to one wallet and
  one token per call.
- **Standard event topics need no ABI.** `Transfer`, `Approval`, `OwnershipTransferred`, `Paused` and
  `Unpaused` topic hashes are keccak-256 constants in `src/chain.mjs`; the topic filters were exercised on
  live token logs (MEMORIA mints, ownership, pause topics and Approval-by-owner scans all returned valid
  responses or zero logs as expected).
- **Verified source / ABI lookup — revisited 1 Jan 2027.** On 26 Dec 2026 the Blockscout v2 API
  (`https://robinhoodchain.blockscout.com/api/v2/smart-contracts/<address>`) answered the dev PC with a
  Cloudflare challenge (`403`, "Just a moment…"), so ABI-dependent claims were cut from the first build. On
  1 Jan 2027 Blockscout answered browsers/PowerShell with the full JSON (MEMORIA: `PonsV2LauncherToken`,
  `is_verified: true`, 28 ABI entries, ~3.4 KB source, not a proxy, compiler 0.8.35), while Node's own `fetch`
  is still challenged with a 403 HTML page. `src/tracer/explorer.mjs` therefore requests the Blockscout URL
  directly and, only when that is challenged, re-fetches the same URL through the keyless `r.jina.ai` reader
  (plain-text JSON; whitespace is collapsed by the reader, identifiers are unchanged). Sourcify returns 404
  for this contract and is not used. Any lookup failure makes the 7 source claims `unverifiable`, never
  `failed` and never guessed. `owner()` and standard events are still read directly over RPC; `owner()`
  reverting is reported `unverifiable`, not as "no owner exists".
- **Real subjects used for the live sample Traces:** the MEMORIA token
  `0xc84b411cae3b86eec20e9699256be7c43b17bd35`, and one wallet with outstanding approvals on MEMORIA found
  during probing (`0xfbbb13b8b0c74078a9250fcde7d2f536434aac99`).

### 3.2 `token_security_check` — 13 claims (6 RPC + 7 verified source)

First 6 claims: on-chain RPC reads. Next 7 claims: verified source / ABI matches on Blockscout (added 1 Jan 2027); all 7 are `unverifiable` when the Blockscout lookup fails.

| # | Claim id | Question | Rule | Outcomes |
|---|---|---|---|---|
| 1 | `contract_exists` | Does the address contain contract bytecode on Robinhood Chain? | `eth_getCode` at latest | `confirmed` bytecode present; `failed` no bytecode (EOA/unused; Trace stops, no scans run); `unverifiable` RPC failure (stops) |
| 2 | `event_history_scanned` | Was full event history from block 0 to the latest block scanned for mints, ownership changes and pause events? | Four sequential `scanLogs` full-history walks (one per claim below) | `confirmed` all four scans reached block 0 with parseable logs; `unverifiable` any scan failed, hit a cap or returned unparseable logs (per-scan detail in evidence) |
| 3 | `mint_events_observed` | Do Transfer logs show any tokens minted from the zero address (`0x0`)? | `eth_getLogs` `topics = [Transfer, 0x0]`; non-removed logs only | `confirmed` ≥ 1 mint; `failed` full history has none; `unverifiable` scan/parse failed. Evidence: count, total, largest, first and last mint (block, tx, amount raw + formatted) |
| 4 | `ownership_active` | Does the contract have an active owner address returned by `owner()`? | `eth_call owner()` | `confirmed` non-zero address; `failed` zero address (renounced or never set); `unverifiable` revert/not implemented, or RPC failure (`evidence.rpcFailure`) |
| 5 | `ownership_transfers` | Do logs show any `OwnershipTransferred` events? | `eth_getLogs` `topics = [OwnershipTransferred]` | `confirmed` ≥ 1 event; `failed` none in full history; `unverifiable` scan/parse failed. Evidence: count, first, last, 10 most recent |
| 6 | `pause_events_observed` | Have standard `Paused` or `Unpaused` events been emitted? | Two `eth_getLogs` walks: `topics = [Paused]` and `topics = [Unpaused]` | `confirmed` ≥ 1 event; `failed` none in full history; `unverifiable` either scan failed. Evidence: counts, latest event, last Paused, last Unpaused |
| 7 | `verified_source_available` | Are verified contract source code and ABI available on Blockscout? | Blockscout v2 `/api/v2/smart-contracts/<address>` (direct, reader-relay fallback when challenged); `verified` = `is_verified` + non-empty ABI + non-empty source | `confirmed` verified source + ABI present; `failed` Blockscout has no verified source; `unverifiable` lookup failed. Evidence: contract name, ABI function count, source chars, compiler version, verifiedAt |
| 8 | `proxy_contract` | Does Blockscout report this contract as a proxy with a separate implementation? | Blockscout `proxy_type` / `implementations` on the verified contract | `confirmed` proxy type or implementation present; `failed` none; `unverifiable` source not verified |
| 9 | `source_owner_restricted_functions` | Do functions in the verified source use a common access-control modifier? | Regex over function headers in the verified source for `onlyOwner`, `onlyAdmin`, `onlyRole(`, `onlyMinter`, `onlyManager`, `onlyOperator`, `onlyController` | `confirmed` ≥ 1 match (function + modifier listed); `failed` none matched; `unverifiable` source not verified. Custom / renamed checks are not matched |
| 10 | `source_mint_function` | Does the verified ABI list a callable mint-style function? | ABI function names equal to `mint`, `mintTo`, `mintBatch`, `issue`, `issueTo` (case-insensitive) | `confirmed` ≥ 1 match; `failed` none; `unverifiable` source not verified |
| 11 | `source_blacklist_function` | Does the verified ABI list a callable blacklist / blocklist / denylist function? | ABI function name contains `blacklist`, `blocklist` or `denylist` | `confirmed` ≥ 1 match; `failed` none; `unverifiable` source not verified |
| 12 | `source_pause_function` | Does the verified ABI list a callable pause / unpause function? | ABI function names `pause`, `unpause` | `confirmed` ≥ 1 match; `failed` none; `unverifiable` source not verified |
| 13 | `source_fee_or_tax_logic` | Does the verified source or ABI mention fee or tax logic? | ABI function name contains `fee` or `tax`, or verified source text contains one of: `transferTax`, `sellFee`, `buyFee`, `_taxFee`, `taxFee`, `feeBps`, `setFees`, `setFee`, `maxTxAmount`, `_maxTxAmount`, `maxWalletAmount`, `_maxWalletAmount`, `feeReceiver`, `marketingFee`, `liquidityFee` | `confirmed` ≥ 1 function name or source identifier matched; `failed` none; `unverifiable` source not verified. Does not say how much is charged, when, or to whom |

Limitations attached to every `token_security_check` Trace: **not an audit / no safety verdict**; on-chain
claims cover only bytecode, `owner()`, ERC-20 metadata and the standard events above (honeypots, transfer
taxes in practice, hidden mint logic, proxy implementation code and privileged functions that never emit these
events are not covered); verified-source claims are text heuristics on what Blockscout lists — function names,
a fixed fee/tax identifier list and common access-control modifiers in function headers — so `confirmed` means
the name or identifier was found (not that the behaviour is dangerous) and `failed` means it was not found
(not that it does not exist); renamed, custom or obfuscated logic, role holders and unverified implementations
are not covered; mint events include the initial supply mint, so "a mint was observed" does not by itself mean
new tokens were created after launch; ownership checks rely on `owner()` and OpenZeppelin-style
`OwnershipTransferred` (AccessControl roles, multisigs, proxy admins and custom events are not covered); pause
detection counts only standard `Paused(address)` / `Unpaused(address)` events (custom pause/blacklist events
are not covered, and their absence does not prove such a function does not exist); free public RPC and
Blockscout dependencies — an unavailable Blockscout makes the source claims `unverifiable`, never `failed`;
decimals fallback limitation when `decimals()` is unreadable.

### 3.3 `wallet_approvals` — 4 claims, one wallet + one token, RPC only

Inputs: `wallet` (owner) and `token` (ERC-20 contract).

| # | Claim id | Question | Rule | Outcomes |
|---|---|---|---|---|
| 1 | `approval_history_scanned` | Was this wallet's full ERC-20 Approval history on this token scanned from block 0 to the latest block? | `eth_getLogs` address = token, `topics = [Approval, wallet]` | `confirmed` reached block 0 with parseable logs; `unverifiable` scan failed, hit a cap or hit a malformed/wrong-owner log. Evidence: chunks, queries, logs inspected, distinct spenders |
| 2 | `approvals_found` | Has this wallet ever set an ERC-20 Approval on this token? | Parsed non-removed `Approval` logs for this owner | `confirmed` ≥ 1 event; `failed` none in full history; `unverifiable` scan/parse failed. Evidence: count, distinct spenders, first, most recent, 10 most recent |
| 3 | `outstanding_approvals` | Does the wallet still have a non-zero allowance to any spender that appears in its Approval history for this token? | For each distinct spender (latest Approval event), read live `allowance(wallet, spender)` | `confirmed` at least one readable allowance > 0; `failed` no Approval events, or all readable allowances are 0 with no failed reads; `unverifiable` scan failed, or no readable allowance > 0 but at least one read failed. Evidence: one row per spender with last Approval block/tx/value, current allowance raw + formatted, `unlimited`, read error |
| 4 | `unlimited_approvals` | Does the wallet have any outstanding unlimited approval (allowance ≥ 2^255) to a spender from its Approval history for this token? | Same live `allowance()` reads; `unlimited` means raw allowance ≥ `2^255` (`UNLIMITED_THRESHOLD`) | `confirmed` at least one readable allowance ≥ 2^255; `failed` no Approval events, or no readable allowance ≥ 2^255 with no failed reads; `unverifiable` scan failed, or no readable unlimited allowance but at least one read failed |

Rules: only spenders that appear in the wallet's Approval history on the specified token are checked; other
tokens, ERC-721/ERC-1155 operator approvals, Permit2 signatures / off-chain permits and native ETH are **not**
included. An allowance set without an Approval event (non-standard token) is not discovered. `2^255 - 1` is
reported as finite; `2^255` and above as unlimited. The unlimited answer says plainly that this is a risk
signal, not proof of loss or malicious intent; Sentinel does not evaluate the spender or whether the wallet
trusts it.

### 3.4 Shared scan and parsing rules (both tasks)

- All log scans use `scanLogs` in `src/tracer/scan.mjs`: 10,000,000-block chunks from the latest block back to
  block 0; adaptive halving only when the RPC reports a log/range limit (never on rate-limit or
  backend-endpoint errors); caps `maxLogs` 30,000, `maxQueries` 120, `maxChunks` 20; `getLogs` retries up to 7
  attempts with capped exponential backoff. If block 0 is not reached within the caps, the affected scan is
  reported as not complete and its claims become `unverifiable` — never guessed from partial history.
- Logs with `removed: true` (reorged out) are ignored. Logs that cannot be parsed (missing topics, non-hex
  amount, wrong event topic, wrong owner) make that scan `unverifiable`; they are never silently dropped.
- Any RPC failure (timeouts, HTTP 429, "failed to call backend endpoint", etc.) is `unverifiable`. `failed`
  means the recorded observation contradicts the claim, and is a finding about the subject, not a tool error.
- `wallet_approvals` reads no allowances at all when the Approval scan is incomplete or unparseable.

### 3.5 Candidate claims cut from v0.1

| Candidate (draft §3) | Why cut |
|---|---|
| `owner_privileges` / `privileged_functions_in_abi` (privileged functions in verified ABI) | Cut on 26 Dec 2026 when no verified source worked. On 1 Jan 2027 the narrower `source_owner_restricted_functions` claim was added (common modifier names in verified source text, function names listed). It does NOT resolve roles, role holders, multisig control or whether a restricted function is dangerous — those remain cut |
| Non-standard pause/blacklist events via verified ABI | Still cut. 1 Jan 2027 added name-only `source_pause_function` / `source_blacklist_function` from the verified ABI plus `source_mint_function` and `source_fee_or_tax_logic`. `pause_events_observed` still covers only the standard `Paused`/`Unpaused` topics; custom event logs are not decoded |
| Reconciling mints with `totalSupply()` | Total-supply reconciliation is not needed for the question asked ("do Transfer logs show mints from 0x0?"); keeping the claim narrower avoids implying supply integrity |
| Wallet-wide approvals across all tokens (`approvals_found` across token/spender pairs) | An unfiltered scan across tokens is capped at 30,000 blocks per query, i.e. hundreds of queries for full history on the public RPC. v0.1 scopes `wallet_approvals` to one token per call; a multi-token wallet review is future work (§7) |

### 3.6 Cost and latency observed (26 Dec 2026, public RPC)

- `token_security_check`: 4 sequential full-history scans = **60 `eth_getLogs` queries** at ~147.1M blocks.
  The live MEMORIA run took about **2 minutes** on the public RPC. (An earlier attempt during a transient RPC
  outage returned an honest Trace with only `contract_exists` `unverifiable`; no claims were guessed.)
- `wallet_approvals`: 1 full-history Approval scan (15 queries for the sample wallet) plus one `allowance()`
  call per distinct spender; the live run took about **28 seconds**.
- **MCP client timeout caveat:** the MCP SDK client's default request timeout is 60 seconds, so a
  `sentinel_token_check` call through MCP times out on the client unless a longer timeout is passed (e.g.
  `client.callTool(params, undefined, { timeout: 300000 })`); the server itself finishes the scan. The live
  SDK client check with raised timeouts passed both Sentinel tools on 26 Dec 2026 (wallet check 4 confirmed;
  token check 3 confirmed / 2 failed / 1 unverifiable; invalid input rejected).
- No paid plan, API key, card, wallet, LLM call or funds-holding contract is involved.

### 3.7 Live sample Traces (`traces/`, verify with `npm run verify-trace -- <file>`)

| File | Task | Live result (26 Dec 2026) |
|---|---|---|
| `sentinel-memoria-token-check.json` | `token_security_check` (MEMORIA) | Re-run 1 Jan 2027: 4 confirmed · 8 failed · 1 unverifiable (13 claims). Confirmed: bytecode (3,248 bytes), full history from block 0 scanned to block 151,111,382, 1 mint from `0x0` of 1,000,000,000 MEMORIA at block 117,090,764 (initial supply), verified source + ABI on Blockscout (`PonsV2LauncherToken`, 18 ABI functions). Failed: no standard `OwnershipTransferred` events, no standard `Paused`/`Unpaused` events, not a proxy, no common access modifier, no mint/blacklist/pause function names, no fee/tax identifiers. Unverifiable: `owner()` reverted. (First run 26 Dec 2026 was 3/2/1 with the 6 RPC claims.) |
| `sentinel-memoria-wallet-approvals.json` | `wallet_approvals` (wallet `0xfbbb…aac99`, token MEMORIA) | 4 confirmed. 15 queries to block 147,078,833, 8 Approval events, 2 spenders: one unlimited allowance (`2^256 - 1`) to `0xb300…028d` (last approved block 144,555,177) and one finite outstanding allowance of 13,990,811.869610500668715876 MEMORIA to `0x0000…8ba3` |

### 3.8 Watch mode — re-runs, deterministic changes, webhook alerts (added 1 Jan 2027)

`src/tracer/watch.mjs` + `node src/cli.mjs watch ...` (`npm run watch -- ...`). This is the monitoring
piece that was missing from the original plan, built local-first: no cloud storage or scheduler dependency.

- **Watch list:** one JSON store (default `sentinel-watches.json`, `--store` or `SENTINEL_WATCH_STORE`
  overrides; git-ignored). `watch add token <address> [--label name]` or `watch add wallet <wallet> --token
  <token>`. Duplicate kind+addresses returns the existing watch. `watch list`, `watch remove <id>`,
  `watch alerts [--id id]`.
- **Baseline:** `watch run` runs each watch's normal Sentinel check (signed Trace), compares it with the
  stored baseline snapshot (claim statuses + evidence), then replaces the baseline. The first run only
  records a baseline — no alert. `--id <watch-id>` runs one watch. A failed check keeps the old baseline,
  sets `lastRunStatus: "error"` and exits non-zero (the other watches still run).
- **Change rules — token_security_check** (each change: `{ rule, claimIds, summary, evidence }`):
  - `contract_removed` — bytecode was present, now absent.
  - `new_mint_events` — both scans complete and `mintCount` increased (summary carries delta, total minted
    before → after, largest/last mint with tx).
  - `ownership_transferred` — both scans complete and `OwnershipTransferred` count increased.
  - `owner_changed` — `owner()` readable before and after: address changed, became zero address
    (renounced), or returned from zero to an address. Not fired when either read errored.
  - `pause_event` / `unpause_event` — both scans complete and Paused / Unpaused count increased.
  - `source_verified` — verified source/ABI confirmed now and not confirmed in the baseline;
    `source_verification_lost` — confirmed before, now `failed`. `unverifiable` never fires.
  - `proxy_reported` — proxy claim confirmed now and not confirmed before.
  - `restricted_functions_detected`, `mint_function_detected`, `blacklist_function_detected`,
    `pause_function_detected`, `fee_or_tax_detected` — matched names in the verified source/ABI; fires
    when names are newly matched relative to the baseline (evidence lists the added names). Name matches
    only — `confirmed` means the name is present, not that behaviour is dangerous.
- **Change rules — wallet_approvals** (only when both the baseline and the new Approval scan are complete):
  - `new_approval_events` — `approvalEvents` increased (delta, spenders, most recent approval).
  - `new_outstanding_approval` / `new_unlimited_approval` — a spender that was not in the baseline
    history now has a non-zero / unlimited (≥ 2^255) allowance.
  - `unlimited_approval_granted` — an existing spender's allowance went from finite to unlimited.
  - `allowance_increased` — an existing spender's finite allowance increased.
  - Revocations / allowance decreases are not alerted; a baseline allowance read that failed is never
    treated as an increase.
- **Silence on incomplete data:** any rule whose scan/lookup/source was incomplete or `unverifiable` does
  not fire. Status-only transitions (e.g. `ownership_active` unverifiable → confirmed) are shown by
  `watch run` under `status:` but are not alerts.
- **Alerts:** stored per watch (`alerts[]`, max 50, never deleted on delivery), with id, timestamp, traceId,
  trace summary, fingerprint, `changes` (including evidence), plain-English `text`, `delivered`,
  `deliveredAt`, `attempts`, `lastError`. Dedupe: a change set whose fingerprint equals the watch's last
  alert fingerprint is not recorded again.
- **Delivery:** generic webhook POST (`--webhook <url>` or `SENTINEL_ALERT_WEBHOOK`; `--no-deliver` skips).
  Payload: `{ source: "andtrinx-sentinel-watch", event: "sentinel.watch.alert", alertId, at, watch: { id,
  kind, label, subject }, traceId, traceSummary, text, content, changes }`. `content` duplicates `text` so
  a Discord webhook URL works as-is. Any 2xx is delivered; a failure is stored on the alert and retried on
  every later run until it succeeds. With no webhook configured, alerts stay stored and undelivered.
- **Wording rule:** every alert ends "This is a change receipt, not an audit or safety verdict." Rule
  names and summaries state observations only — no "threat", "suspicious", "safe" or "scam" labels.
- **Not built:** per-device email/Telegram bots, multi-token approval sweeps, blocklist feeds,
  balance-drain rules, ownership/role history. Hosted scheduling/state is §3.9 (Worker, owner deploy
  pending); per-device Web Push + watch UI on the Sentinel page is §3.10.

### 3.9 Hosted watch monitor Worker (built 1 Jan 2027)

`src/tracer/watch-rules.mjs` holds the pure change-detection rules (no imports, no Node built-ins), shared
by the CLI (`src/tracer/watch.mjs` re-exports them, so existing imports keep working) and the Worker.
`scripts/build-sentinel-worker.mjs` (`npm run build:sentinel-worker`) inlines the rules + the glue in
`src/tracer/sentinel-worker.template.js` into `deploy/cloudflare-worker-sentinel-monitor.js` — one
self-contained Worker file, no imports, no npm.

- **Cron tick** (`scheduled`): for each watch in the `SENTINEL_WATCHES` env var (JSON array of
  `{kind:"token",address,label?}` or `{kind:"wallet",wallet,token,label?}`), it calls the Sentinel API on
  `SENTINEL_ORIGIN` (default `https://and-sentinel-site.vercel.app`): `POST /api/sentinel/token|wallet`,
  then polls `GET /api/sentinel/jobs/:id` until the signed Trace is done. The fresh Trace is diffed against
  the baseline stored in KV (`SENTINEL_KV`, key `sentinel:watch-state`) using the exact same rules as the
  CLI (§3.8); first run stores a baseline; a rule hit stores an alert (max 50 per watch, dedupe by
  fingerprint) and the baseline is replaced. A failed check keeps the old baseline and records
  `lastRunStatus: "error"`; other watches still run. Only a different task from the baseline resets it
  (no cross-task diffs).
- **Delivery:** pending alerts are POSTed to `SENTINEL_ALERT_WEBHOOK` (same payload/text as the CLI:
  `source: "andtrinx-sentinel-watch"`, `content` for Discord); delivery failures stay on the alert and are
  retried on the next tick until they succeed. With no webhook, alerts stay stored and undelivered.
- **Watch list sync:** the stored watches are synced to `SENTINEL_WATCHES` each tick — kept watches keep
  their baseline/alerts (label refreshed), new ones start empty, removed ones are dropped. An empty/absent
  `SENTINEL_WATCHES` keeps the stored list (a typo cannot wipe baselines). Invalid entries are skipped.
- **`GET /api/watch`:** JSON watch list with subject, baseline time, last run status/error, and alert
  history (delivered / attempts). `503 { ok:false, error }` when the KV binding is missing.
- **Every other request** is proxied to the Sentinel Vercel origin (front door), forwarding
  `CF-Connecting-IP` as `X-Andtrinx-Visitor-IP` + `X-Forwarded-For`; unreachable origin returns `502`.
- **Deploy (owner, dashboard only):** Workers & Pages → Create Worker → name `sentinel-monitor` → paste
  the file → create KV namespace → bind it as `SENTINEL_KV` → set `SENTINEL_WATCHES`,
  `SENTINEL_ALERT_WEBHOOK` (and optionally `SENTINEL_ORIGIN`) → add a Cron Trigger (e.g. `*/15 * * * *`).
  Header comment in the generated file repeats these steps.
- **Tests:** `test/sentinel-worker.test.mjs` (20 offline tests, part of `npm test`): build is in sync and
  self-contained; `runCheck` done/queued-poll/error/HTTP-failure/timeout; `applyTraceToWatch` baseline,
  new mint + evidence, dedupe, history cap, task switch; `runTick` first tick, alert + webhook payload,
  retry after webhook failure, no webhook, one failing watch keeps baseline, env sync/drop/keep/invalid;
  `/api/watch` 200 + 503; proxy headers + 502; `scheduled` swallows missing-KV errors and logs a real tick.
  Since §3.10 the same `scheduled` handler also runs the per-device push tick and the Worker serves
  `/api/push/*` (see §3.10).

### 3.10 Per-device alerts — watch list + Web Push on the Sentinel page (built 1 Jan 2027)

No accounts. Each browser/device gets a random device id (`d_` + 16 hex) and secret (48 hex) at
registration, kept only in that browser's `localStorage` (`sentinel.device.v1`); the Worker stores them in
KV with the device record. Anyone who has that secret can change that device's watches, so it never leaves
the device except to the Worker it registered with. Clearing site data forgets the key.

- **Page UI** (`web/sentinel/index.html`, owner's redesign, still uncommitted): a "Watch mode · device
  alerts" section (`#watch`) with status line and buttons — *Enable alerts on this device* (asks the browser
  for notification permission once, subscribes, registers), *Send test notification*, *Turn off alerts on
  this device* (deletes the device + its watches and unsubscribes the browser) — and the device's watch list
  (label/subject, baseline time, last check, latest change + whether its notification was sent, Remove).
  Every token and wallet receipt gets a **Watch + alert me** button (becomes "Watching on this device").
  The panel states plainly that checks run on a schedule, not in real time, and that notifications are
  change receipts, not an audit or safety verdict.
- **PWA files** in `web/sentinel/`: `sw.js` (push → `showNotification` with title/body from the payload,
  tag per alertId, icon `/icon-192.png`; `notificationclick` → focus or open `/#watch`; no caching, no
  offline shell, no background sync), `manifest.webmanifest` (name/short_name, `start_url: "/"`,
  standalone, icons 192 + 512), `icon-192.png`, `icon-512.png`, `apple-touch-icon.png` (generated by
  `scripts/build-sentinel-icons.mjs`, `npm run build:sentinel-icons`; PNG via `node:zlib`, no deps).
  `src/sentinel-web-server.mjs` serves them at the site root (`SENTINEL_PWA_FILES`, `sw.js` with
  `cache-control: no-cache` + `service-worker-allowed: /`, icons `max-age=86400`) and its CSP adds
  `worker-src 'self'; manifest-src 'self'`. `scripts/build-vercel-site.mjs` copies the five files to
  `public/` for `app: "sentinel"` only, so the Vercel site serves `/sw.js`, `/manifest.webmanifest` and the
  icons from the CDN root with no rewrite. The page HTML links the manifest + apple-touch-icon.
- **Crypto** (`src/tracer/webpush.mjs`, pure WebCrypto, no imports; inlined into the Worker):
  RFC 8291 `aes128gcm` single-record encryption (ECDH P-256 + HKDF-SHA-256 with the receiver auth secret,
  CEK 16 bytes / nonce 12 bytes, record delimiter `0x02`, header `salt(16) | rs=4096(4) | idlen=65(1) |
  ephemeral public key(65)`); RFC 8292 VAPID ES256 JWT (`Authorization: vapid t=<jwt>, k=<pub>`,
  `aud` = push endpoint origin, `exp` 12 h capped at 24 h); `sendWebPush` POSTs `TTL`, `Urgency`,
  `Content-Encoding: aes128gcm`, `Content-Type: application/octet-stream` and reports `gone` on 404/410.
  `decryptPushPayload` exists only for tests.
- **VAPID keys:** `npm run vapid-keys` prints `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (secret) and a
  placeholder `VAPID_SUBJECT`. Changing the keys later means every device has to subscribe again.
- **Worker endpoints** (`sentinel-monitor`, handled before the front-door proxy; JSON, `no-store`):
  - `GET /api/push/config` → `{ ok, enabled, publicKey }`; `enabled` only when `VAPID_PUBLIC_KEY`,
    `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` are all set. Needs no KV.
  - `POST /api/push/register` `{ subscription }` → `201 { deviceId, deviceSecret }`. Subscription must be
    `https`, `p256dh` 65 bytes, `auth` 16 bytes. With a valid `deviceId` + `deviceSecret` it re-attaches
    the new browser subscription to the same device (keeps watches, baselines, alerts) → `200`,
    `reattached: true`; wrong credentials fall through to a fresh device. Cap 5,000 devices (`503`).
  - `GET /api/push/watches` (headers `x-sentinel-device-id`, `x-sentinel-device-secret`) →
    `{ deviceId, pushEnabled, watches: [{ id, kind, label, subject, baselineAt, lastRunAt, lastRunStatus,
    lastError, alerts: [{ id, at, traceId, changes, text, pushed, pushedAt, pushError }] }] }` (latest 20
    alerts, newest first).
  - `POST /api/push/watches` `{ add: { kind: "token", address, label? } | { kind: "wallet", wallet, token,
    label? } }` (dedupes by id, 25 watches per device max), `{ remove: "<watchId>" }` or `{ remove: true }`.
  - `POST /api/push/test` → one test notification; `503` without VAPID keys, `400` when the device has no
    subscription.
  - `POST /api/push/unsubscribe` `{}` clears the device's subscription (device + watches kept, no more
    scans); `{ delete: true }` deletes the device and its watches.
  - Missing/wrong credentials → `401`; unknown `/api/push/*` → `404` JSON (never proxied). `GET /api/watch`
    (§3.9) is unchanged.
- **KV:** `sentinel:devices` → `{ version: 1, updatedAt, devices: { <id>: { id, secret, createdAt,
  subscription: { endpoint, keys: { p256dh, auth } } | null, subscriptionGoneAt?, watches: [...] } } }`.
  Stored watch records use the same shape as §3.9 (baseline, `lastAlertFingerprint`, alerts).
- **Push tick** (`runPushTick`, run by `scheduled` after `runTick`): each tick scans every unique watch id
  across devices that have a subscription **once** (two devices watching one token = one Sentinel check,
  two pushes); each device's watch is diffed against its own baseline with the shared §3.8 rules and its
  own label. First run stores a baseline. A new alert sends JSON
  `{ title: "Sentinel watch: <label or subject>", body: alert.text, alertId, at, traceId, url: "/#watch" }`
  (body trimmed so the JSON stays under 3,600 characters — one aes128gcm record). Failed pushes stay on
  the alert (`pushError`, `pushAttempts`) and retry on the next tick, delivered exactly once; at most 10
  push attempts per device per tick (the rest say "queued for the next tick"). `404`/`410` clears the
  device's subscription and marks its pending alerts `pushGone`; the device is not scanned until it
  re-registers. Missing VAPID keys still record alerts, mark them `pushed: false` with the reason, and send
  them once the keys exist. A failed scan keeps that watch's baseline and sets `lastRunStatus: "error"`.
- **Deploy (owner, dashboard):** same `sentinel-monitor` Worker as §3.9 plus `VAPID_PUBLIC_KEY` (plain),
  `VAPID_PRIVATE_KEY` (secret), `VAPID_SUBJECT` (plain, `mailto:` or `https:`), and a Cron Trigger
  (`*/15 * * * *` recommended; Cloudflare's minimum is every minute). The Sentinel page must be opened
  through an origin that reaches the Worker's `/api/push/*` same-origin (the `sentinel` front door with
  `SENTINEL_ORIGIN` set to the `sentinel-monitor` Worker URL, or the Worker URL itself). On the bare Vercel
  site (and on the local Sentinel server) `/api/push/config` returns a JSON `404` and the panel says alerts
  are not switched on at that address; receipts and checks still work.
- **Honest limits:** checks run on the Cron schedule — a change is reported on the next run, **not
  real-time**, not block-by-block indexing. Cloudflare's free-plan tick budget (subrequests, wall time) and
  the public RPC limits bound how many unique watches one tick can scan (each token/wallet check polls the
  Sentinel API for ~30–120 s), so this fits a small audience, not a public firehose. iOS/iPadOS needs
  16.4+ and the page added to the Home Screen (manifest + icons are in place). One browser profile = one
  device. No per-device email/SMS/Telegram. Alert text is a change receipt with evidence, never an audit
  or safety verdict.
- **Tests:** `test/webpush.test.mjs` (8: b64url, subscription validation, aes128gcm encrypt/decrypt
  round-trip, random salt + ephemeral key, wrong receiver/auth secret rejected, VAPID JWT verified with the
  public key + tamper rejected + `exp` capped at 24 h + input validation, `sendWebPush` headers/body,
  404/410 → gone, network error, invalid input); `test/sentinel-push.test.mjs` (17: config on/off, register
  validation + KV, device auth 401s, watch add/dedupe/validation/remove/limit 25, first tick baseline then
  change → decryptable push → dedupe, failed push retried exactly once, 410 drops the subscription and
  stops scanning, re-attach keeps watches + baseline and pushes to the new endpoint (wrong secret cannot),
  missing VAPID keys record-only then deliver, shared subject = one scan / two pushes with per-device
  labels, wallet alert vs failed token scan keeping its baseline, payload trim under 3,600 chars, test
  notification, soft unsubscribe + delete, unknown path 404 not proxied, `scheduled` runs both ticks and
  logs missing-KV failures); `test/sentinel-web-server.test.mjs` (+2: sw/manifest/icons routes + CSP;
  `/api/push/*` JSON 404 on the local origin); `test/vercel-sentinel.test.mjs` (2 updated: the five PWA
  files are copied to `public/` for the real sources).

## 4. Design principles (non-negotiable)

1. **Every claim needs a question, status, answer, evidence, source, timestamp** (Trace schema v0.1, unchanged).
2. **`failed` = evidence contradicts the claim; missing/blocked source = `unverifiable`.** Never `failed` for a
   source outage, rate limit or Cloudflare challenge.
3. **Rules are deterministic and written down before they are coded.** No "suspicious" or "threat" label
   without the stated rule and the data behind it. No LLM in the verification path.
4. **Reuse the shared proof engine:** `chain.mjs` (RPC retry/backoff, ABI helpers, failure classification),
   `scan.mjs` (log walker), `trace.mjs` (claims + `PROOF_STATUS`), `attest.mjs` (Ed25519 attestation).
5. **$0 and read-only:** public RPC + free data sources only, no paid plan, no card, no wallet, no API key.
6. **Limitations are part of the output:** every Trace carries a `limitations[]` written for a non-expert.

## 5. Files as built

| Where | What |
|---|---|
| `src/tracer/sentinel.mjs` (new) | `checkTokenSecurity(address, options)` → `token_security_check` Trace; `checkWalletApprovals({ wallet, token }, options)` → `wallet_approvals` Trace. Dependency-injected (`getCodeFn`, `getBlockNumberFn`, `getLogsFn`, `ethCallFn`, `scan` overrides) like `inspect.mjs` / `burns.mjs`; agent stamp `Andtrinx Sentinel` v`0.1.0` |
| `src/tracer/scan.mjs` (generalised) | `scanLogs(address, { topics, label, … })` core walker with single-value topic filters; `scanTransferLogs(token, { recipient })` kept as a wrapper. Existing behaviour and tests unchanged; used for mints, ownership, pause and Approval-by-owner scans |
| `src/chain.mjs` (extended) | `APPROVAL_TOPIC`, `OWNERSHIP_TRANSFERRED_TOPIC`, `PAUSED_TOPIC`, `UNPAUSED_TOPIC` constants; `SELECTORS.allowance`; `allowance(token, owner, spender)` helper |
| `src/cli.mjs` | `npm run sentinel -- <token>` (token check) and `npm run sentinel -- --wallet <wallet> --token <token>` (wallet approvals); same `--json`, `--out`, `--no-sign` flags |
| `src/mcp-server.mjs` | New read-only MCP tools `sentinel_token_check` (`address`) and `sentinel_wallet_approvals` (`wallet`, `token`) alongside the existing three tools |
| `test/sentinel.test.mjs` (new) | 18 offline tests: every claim's confirmed / failed / unverifiable branch, owner revert vs RPC failure, EOA, `eth_getCode` failure, per-topic scan failure, log cap, history-window cap, malformed / removed / wrong-owner logs, decimals fallback, unlimited boundary (2^255 − 1 vs 2^255), revoked and no-history wallets, failed allowance reads, incomplete scan never reading allowances, invalid inputs rejected before RPC |
| `test/scan.test.mjs` | New regression test for the generalised `scanLogs` topic filter (Approval by owner, mint label + log cap, empty-topics rejection) |
| `traces/sentinel-*.json` (new) | Two real signed live Traces (§3.7) |
| `docs/05-sentinel.md`, `docs/02-tracer.md`, `docs/03-roadmap.md`, `README.md` | Build record, architecture, capability audit and limitations |
| `src/sentinel-web-server.mjs` (new, standalone demo server) | Own zero-dependency Node server for Sentinel's separate demo: `GET /`, `/index.html`, `/api/health`, `/api/usage`, `/api/samples`, `/api/samples/:id`, `POST /api/sentinel/token`, `POST /api/sentinel/wallet`, `GET /api/sentinel/jobs/:id`. Serves only `web/sentinel/index.html`; never imports `src/web-server.mjs` and exposes no Tracer endpoints. Public-mode limits use their own `SENTINEL_*` env vars (plus `PORT`, `HOST`, `TRUST_PROXY`) |
| `web/sentinel/index.html` (new, standalone demo page) | Single self-contained Sentinel page (embedded fonts + emblem copied from the shared design system, dark + light theme, inline CSS/JS under a strict CSP): hero, two tool cards (Token check, Wallet approvals), "What Sentinel does not see" scope section, two saved results, how-it-works, signed-Trace viewer with mint and approvals tables. Zero Tracer mentions, tabs, links or endpoints |
| `test/sentinel-web-server.test.mjs` (new) | 10 offline tests: page is standalone / self-contained / Sentinel-only; config parsing; the two saved Traces are served unchanged; job validation, local token + wallet jobs, polling, cached reuse, error + retry; public quota, allowlist, in-flight join, cache TTL, window reset, full-queue `503` + refund, wait-timeout refund, daily cap + UTC reset, proxy visitor IP |
| `render-sentinel.yaml` (new) | Render Blueprint for the separate `andtrinx-sentinel-demo` service (`node src/sentinel-web-server.mjs`, `/api/health`, free plan, public-mode `SENTINEL_*` env vars) |
| `deploy/cloudflare-worker-sentinel.js` (new) | Sentinel's own Cloudflare Worker front door → `https://andtrinx-sentinel-demo.onrender.com`; forwards `CF-Connecting-IP` as `X-Andtrinx-Visitor-IP` |
| `package.json` | Scripts `web:sentinel` (local, port 8791) and `web:sentinel:public`; the new test file is part of `npm test` (117 tests total) |
| `src/tracer/watch.mjs` (new, 1 Jan 2027) | Local watch mode: watch store, `addWatch`/`removeWatch`, `runWatches`, webhook delivery, formatting (`watch` CLI commands) |
| `src/tracer/watch-rules.mjs` (new, 1 Jan 2027) | Pure, dependency-free change rules + snapshots + alert text/payload, shared by the CLI and the Worker monitor |
| `src/tracer/sentinel-worker.template.js` (new, 1 Jan 2027) | Worker glue for the hosted monitor (cron tick, KV state, `/api/watch`, front-door proxy) |
| `scripts/build-sentinel-worker.mjs` (new, 1 Jan 2027) | `npm run build:sentinel-worker` → builds `deploy/cloudflare-worker-sentinel-monitor.js`; fails if a source contains imports/`require` |
| `deploy/cloudflare-worker-sentinel-monitor.js` (new, 1 Jan 2027) | Generated self-contained Worker: Cron Trigger + KV + webhook + `/api/watch` + front door (owner deploy pending) |
| `test/watch.test.mjs`, `test/sentinel-worker.test.mjs` (new) | 20 + 20 offline tests (npm test now 198) |
| `src/tracer/webpush.mjs` (new, 1 Jan 2027) | Pure-WebCrypto Web Push: RFC 8291 aes128gcm encryption, RFC 8292 VAPID JWT, `sendWebPush`, subscription validation; inlined into the Worker |
| `scripts/gen-vapid-keys.mjs` (new, 1 Jan 2027) | `npm run vapid-keys` → raw base64url `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` |
| `scripts/build-sentinel-icons.mjs` (new, 1 Jan 2027) | `npm run build:sentinel-icons` → `web/sentinel/icon-192.png`, `icon-512.png`, `apple-touch-icon.png` |
| `web/sentinel/sw.js`, `manifest.webmanifest`, `icon-*.png`, `apple-touch-icon.png` (new, 1 Jan 2027) | Service worker (push → notification, click → `/#watch`), web manifest and icons; served at the site root by the Sentinel server and copied to `public/` by `buildVercelPublic({ app: "sentinel" })` |
| `test/webpush.test.mjs`, `test/sentinel-push.test.mjs` (new, 1 Jan 2027) | 8 + 17 offline tests for Web Push crypto and the per-device push API/tick |
| `web/index.html` + `src/web-server.mjs` (Tracer demo) | **Unchanged by the standalone Sentinel demo** — the Tracer demo still serves only the three Tracer tools and six Tracer saved results; `SAVED_SAMPLES` there has no Sentinel entries |

### 5.1 Standalone Sentinel demo (built 27 Dec 2026 UTC)

- **Own app, never merged:** `src/sentinel-web-server.mjs` + `web/sentinel/index.html`. It imports the Sentinel
  functions (`checkTokenSecurity`, `checkWalletApprovals`), `isAddress` and the Trace attestation path only; it
  does not import or modify the Tracer web server, page, Worker or Render blueprint.
- **Two checks, two saved results:** Token check (`POST /api/sentinel/token { address }`) and Wallet approvals
  (`POST /api/sentinel/wallet { wallet, token }`); saved results are `memoria-sentinel-token` and
  `memoria-sentinel-approvals` (served unchanged, attestations still verify).
- **Polled jobs:** because a token check walks four full event histories and can take minutes, each live check
  starts an in-memory job (`202` + `Location: /api/sentinel/jobs/:id`; `200` with the finished job when an
  identical cached result exists) and the page polls the job (`queued` / `running` / `done` / `error`). Jobs are
  kept for 15 minutes, at most 200; nothing is written to disk.
- **Own `SENTINEL_*` env vars and limits** (defaults in public mode): 3 live checks per visitor per 15 min
  (`SENTINEL_SCANS_PER_IP`, `SENTINEL_SCAN_WINDOW_MIN`), 60 live checks per UTC day (`SENTINEL_DAILY_SCAN_CAP`;
  lower than the Tracer demo's 200 because a token check is ~60 RPC queries), one check at a time with a queue of
  4 (`SENTINEL_MAX_QUEUE`, `SENTINEL_QUEUE_WAIT_SEC=120`), 10-minute cache (`SENTINEL_CACHE_TTL_SEC=600`),
  optional token allowlist (`SENTINEL_ALLOWED_TOKENS`), mode via `SENTINEL_DEMO_MODE=public` or `--public`, `PORT`
  (default 8791), `HOST`, `TRUST_PROXY`. Saved results are free and unlimited. Local mode has no live-check limits.
- **Refusing honestly:** visitor / daily limits return `429` + `Retry-After`; a check that cannot even wait for
  the single slot returns `503` + `Retry-After: 60` and refunds its quota; a job that times out while waiting
  reports `error` and refunds its quota; failed jobs are not cached and can be retried.
- **Page honesty (owner's redesigned page, edited 1 Jan 2027 for clarity):** the page says "Not an audit" and
  "never a safety verdict" above the fold, has a "What Sentinel does not see" section (4 cards: not an audit /
  source checks match names only / standard events and owner() only / one check, one snapshot), shows the
  public-demo quota banner in public mode, labels saved results as saved, and lists the Trace limitations. The
  Sentinel mark from the film is the logo (header, hero, footer, favicon). The illustrative stream panel and DNA
  canvas background were removed as clutter. The token tool card lists the 13 questions (6 on-chain + 7 verified
  source). No Tracer mentions, tabs, links or endpoints appear in it.
- **Deployment (1 Jan 2027):** own Vercel project `andtrinx-sentinel` (`ANDRINX_APP=sentinel`; production env
  `SENTINEL_DEMO_MODE=public`, `TRUST_PROXY=1`, `SENTINEL_SCANS_PER_IP=0`, `SENTINEL_DAILY_SCAN_CAP=0`,
  `SENTINEL_MAX_QUEUE=30`, `SENTINEL_QUEUE_WAIT_SEC=180`, `SENTINEL_CACHE_TTL_SEC=600`), production alias
  `https://and-sentinel-site.vercel.app`, Vercel Authentication off. Front door file
  `deploy/cloudflare-worker-sentinel-vercel.js` → Worker `sentinel` → `https://sentinel.devolxxa1.workers.dev`
  (the Worker has to be created in the owner's Cloudflare dashboard). Deploys are CLI-only (`vercel --prod`) so
  the owner's uncommitted page is served without committing it. `render-sentinel.yaml` and
  `deploy/cloudflare-worker-sentinel.js` remain as the old Render fallback and are unused.

### 5.2 Verified for the standalone demo (27 Dec 2026 UTC, local machine)

- `npm test`: **117 offline tests pass** (107 previous + 10 new in `test/sentinel-web-server.test.mjs`).
- Local mode (`node src/sentinel-web-server.mjs`, port 8791): `/` `200` with CSP; `/api/health` → service
  `andtrinx-sentinel`, mode `local`; `/api/samples` → exactly 2 Sentinel saved Traces; the Tracer sample ids
  (`memoria-inspect`) and Tracer endpoints (`/api/inspect`, `/api/burns`, `/api/verify`) → `404`; invalid
  addresses → `400`.
- Public mode (`SENTINEL_DEMO_MODE=public`, port 8792): `/api/usage` → 3 live checks / visitor / 15 min, 60 / UTC
  day, queue 4, cache 600 s, one check at a time. A fresh **wallet approvals** job for the sample wallet on
  MEMORIA finished in **6.0 s** (4 confirmed, Ed25519-signed; quota 3 → 2, daily 60 → 59; a repeat returned `200`
  with the same job and used no extra quota). A fresh **token check** for MEMORIA finished in **21.2 s** (trace
  `9a60697c-c2a1-42b1-bb4c-5c7243f99838`, 3 confirmed / 2 failed / 1 unverifiable — same claim statuses as the
  saved Trace; full history to block 147,412,952, 60 `eth_getLogs` queries; quota 1 → 0, daily 58 → 57).
- Headless Chrome (CDP) against the public-mode local server: dark default; light toggle saved in `localStorage`
  and applied on reload; 2 tool cards, 2 saved cards, 6 scope cards; the saved token Trace renders 6 claims
  (3 confirmed / 2 failed / 1 unverifiable) with the mint table; the saved wallet Trace renders 4 claims with the
  approvals tables ("Unlimited (≥ 2^255)", finite allowance, last approved block); a fresh live wallet check for
  another wallet (`0x195627f0…76c8ee`) ran through the page in **7.6 s** (2 confirmed / 2 failed,
  Ed25519-signed, not a saved result; quota 2 → 1); an invalid address shows the inline error; 390 px mobile has
  no horizontal overflow (tables scroll inside their box); **zero console errors, zero external requests** — only
  same-origin API calls, `data:` fonts/emblem and Blockscout links.
- Not yet done: deploying this demo (Render service + Cloudflare Worker) and verifying it over its public Worker
  URL; an X post for Sentinel; a custom domain. The Tracer demo was not touched or redeployed for this.

### 5.3 Verified-source claims + Vercel deploy (1 Jan 2027)

- **Blockscout from Node:** `fetch` to `robinhoodchain.blockscout.com` gets a Cloudflare 403 challenge; the
  keyless `r.jina.ai` reader returns the same JSON (whitespace collapsed, identifiers identical). Live MEMORIA
  lookup: `PonsV2LauncherToken`, verified, 18 ABI functions, 28 ABI entries, not a proxy, compiler 0.8.35.
- **Live MEMORIA token check** (CLI + through the local Sentinel server): 13 claims — 4 confirmed
  (`contract_exists`, `event_history_scanned`, `mint_events_observed` 1,000,000,000 MEMORIA initial mint,
  `verified_source_available`), 8 failed (`ownership_transfers`, `pause_events_observed`, `proxy_contract`,
  `source_owner_restricted_functions`, `source_mint_function`, `source_blacklist_function`,
  `source_pause_function`, `source_fee_or_tax_logic`), 1 unverifiable (`ownership_active`: `owner()` reverted).
  Signed Trace saved to `traces/sentinel-memoria-token-check.json` (replaces the 6-claim 26 Dec sample served by
  the demo). Live wallet check through the local server: 4/4 confirmed, signed, ~18 s.
- **Vercel origin verified via the reader relay:** `/api/health` → `andtrinx-sentinel`, mode `public`;
  `/api/usage` → 0 per-visitor / 0 daily cap, queue 30, cache 600 s; `/api/samples/memoria-sentinel-token` serves
  the 13-claim Trace; Tracer routes (`/api/inspect`, `memoria-inspect`) → not found; deployed page contains the
  Sentinel logo (`--emblem: url("data:image/svg+xml;base64,...")`, hero logo) and "Answers 13 questions".
- **Not yet verified:** the Worker URL `https://sentinel.devolxxa1.workers.dev` (needs the owner to create Worker
  `sentinel` with `deploy/cloudflare-worker-sentinel-vercel.js`) and a live job through the Vercel origin.
- `npm test`: **158/158 pass** after adding `test/vercel-sentinel.test.mjs` and the source-claim tests.

## 6. Build order from the plan — what was done

1. Baseline checked: `git status` clean, `main == origin/main`, `npm test` 88/88. ✅
2. Data sources validated on real Robinhood Chain data (§3.1). ✅
3. Scope cut to what is provable (§3.2–§3.5). ✅
4. Implemented + offline unit tests, then CLI, then MCP tools (§5). ✅
5. Live sample Traces saved to `traces/` and verified with `verify-trace` (tamper check). ✅
6. Docs + honest capability audit updated (`docs/02-tracer.md`, `docs/03-roadmap.md`, `README.md`, this file). ✅
7. Separate Sentinel demo — **built 27 Dec 2026 UTC as its own app, deliberately not part of the Tracer web
   demo** (owner direction: Sentinel must live on its own demo, separate from Tracer, not merged into the Tracer
   site): own server, page, tests, Render blueprint and Cloudflare Worker, verified locally (§5.1–§5.2). The
   Tracer demo and its Worker were not touched. ✅ build / ✅ Vercel origin deployed 1 Jan 2027 / ⏳ Cloudflare
   Worker `sentinel` front door (owner dashboard step).
8. Public mention — not posted yet. The Sentinel demo origin is live (`https://and-sentinel-site.vercel.app`);
   say "CLI + MCP + its own separate demo" and give the Worker URL `https://sentinel.devolxxa1.workers.dev` once
   the Worker `sentinel` exists. The Tracer demo and Worker contain no Sentinel.

### Definition of done (core v0.1)

- [x] Every claim has a deterministic rule, a source and an `unverifiable` path.
- [x] `npm test` green, including the sentinel tests (117 tests: 88 existing + 18 sentinel + 1 scan + 10 standalone web demo).
- [x] Real signed Traces in `traces/`, verified with `verify-trace` (two live Traces, §3.7).
- [x] CLI + MCP tools working against mainnet (4663) — live runs 26 Dec 2026.
- [x] Docs/README/roadmap updated; limitations written plainly.
- [x] No paid service, no wallet, no funds-holding contract, no LLM in the verification path.
- [x] Public copy keeps qualifiers; no "safe", "audited", "threat score" or "rug detector" claims.
- [x] Separate Sentinel demo **built** — its own standalone surface (token check + wallet approvals, two saved
      Traces), own server / page / tests / Render blueprint / Cloudflare Worker, **not** merged into the Tracer
      web demo (owner direction, 27 Dec 2026 UTC); verified locally 27 Dec 2026 UTC (§5.2).
- [x] Separate Sentinel demo **deployed on its own Vercel project** (`andtrinx-sentinel`) and verified through
      the Vercel origin (§5.3).
- [ ] Public Worker URL `https://sentinel.devolxxa1.workers.dev` verified (owner creates Worker `sentinel` and
      pastes `deploy/cloudflare-worker-sentinel-vercel.js`).
- [ ] Public "Sentinel is live" mention (pending the Worker URL verification).

### 5.4 Watch mode verification (1 Jan 2027)

- `npm test`: **178/178 pass** including new `test/watch.test.mjs` (20 tests: every token/wallet diff rule,
  incomplete-scan silence, store add/dedupe/remove/round-trip, baseline → no change → change → alert flow,
  webhook success payload, delivery failure + retry, no-webhook and `--no-deliver`, fingerprint dedupe,
  check-error keeps baseline, `--id` selection, alert text/payload, CLI add/list/remove/alerts).
- Live end-to-end (local temp store, real RPC + Blockscout): `watch add` + `watch run` recorded baselines
  for a MEMORIA token watch and a sample wallet watch. Re-running against an edited older baseline (mint
  count 0, 7 approval events, no unlimited spender) produced `new_mint_events` (1 new mint, 0 → 1,000,000,000
  MEMORIA) and for the wallet `new_approval_events` (7 → 8) + `new_unlimited_approval` (spender
  `0xb300000b72deaeb607a12d5f54773d1c19c7028d`); both alerts were POSTed to a local webhook receiver
  (`event: sentinel.watch.alert`, plain-English `text` + structured `changes` with evidence) and marked
  delivered. This simulates an older baseline — no real on-chain change occurred during the test.

## 7. Later (not in v0.1)

- **Sentinel demo Worker + custom domain:** the demo is live on Vercel (§5.3); creating Cloudflare Worker
  `sentinel` (`deploy/cloudflare-worker-sentinel-vercel.js`) and optionally attaching a domain are owner steps
  (`docs/04-demo-hosting.md` §8). It stays separate from the Tracer demo.
- **Monitoring / alerts:** core built 1 Jan 2027 as local-first watch mode (§3.8): persistent watch list,
  re-runs, deterministic rules with evidence, alert history, dedupe and webhook delivery. Still later:
  hosted scheduling and shared state (Vercel functions / Cloudflare Worker + cron + KV/D1), a watch UI on
  the Sentinel demo (add/remove watch, alert feed), built-in Telegram/email delivery, and reuse of the
  watch plumbing by Pulse. Note: a hosted scheduler needs a storage binding and owner dashboard setup, so
  it was not added to the current Vercel origin.
- **Deeper source analysis:** 1 Jan 2027 added name/modifier-only verified-source claims (§3.2). Still later:
  reading role holders and access control (AccessControl, multisig), decoding non-standard pause/blacklist
  events, proxy implementation checks and behavioural simulation (honeypot / tax in practice).
- **Multi-token wallet approvals:** scan a wallet's approvals across many tokens, with address filters and
  separate scans per token to respect the public RPC's range limits.
- **Blocklist interactions:** only with a clearly labelled public blocklist source, stated as an observation
  ("interacted with address X, which appears on list Y as of date Z"), never as an unlabelled accusation.
- **Cross-agent composition:** Claim Checker mapping a project's security claims to Sentinel checks.

## 8. Open decisions for the owner (non-blocking)

- Alert channel: generic webhook is built (1 Jan 2027) and Discord webhook URLs work as-is; a dedicated
  Telegram bot or email sender is still open. Who schedules `watch run` (local cron / Task Scheduler vs a
  hosted scheduler) is the owner's call.
- Deploying the standalone Sentinel demo (when, and whether to post about it) — the build and deploy files are
  ready (§5.1); the Tracer demo stays untouched, and Sentinel will not be merged into it.
- Whether Token-2022-like extensions or only ERC-20-style contracts are in scope (v0.1: EVM / Robinhood Chain).

## 9. Never say (about Sentinel)

- "Sentinel audits contracts", "Sentinel keeps your wallet safe", "honeypot/rug detector", "AI security agent",
  "blocks threats", "real-time protection", "hosted monitoring service", "threat score", or
  anything implying Sentinel audits code, reads bytecode logic or verifies behaviour. It does read verified
  source/ABI from Blockscout since 1 Jan 2027 — say only that it matches function names, fee/tax identifiers
  and common access modifiers, and that `confirmed` means the name was found, not that the code is unsafe.
- Anything about Sentinel being live on the web before the standalone Sentinel demo is actually deployed and
  verified through its own URL; once it is, say "CLI + MCP + its own separate demo". Never describe Sentinel as
  part of the Tracer web demo or as a tab/section of the Tracer site.
