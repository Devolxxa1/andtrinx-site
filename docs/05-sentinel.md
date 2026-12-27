# Sentinel — design, build record and limitations

Status: **v0.1 built (26 Dec 2026) — CLI + MCP + limited web demo (Sentinel tab, deployed and live-verified through the Worker 27 Dec 2026 UTC / 26 Dec Pacific). No monitoring, scheduling or alerts.**
Name adopted 26 Dec 2026 (see `docs/03-roadmap.md` §3 F). The owner asked for the build to start immediately on
26 Dec 2026; the previously scheduled 10 Jan 2027 build was cancelled. This file is the design draft plus the
as-built record: what exists, what was validated on real Robinhood Chain data, and what was cut.

**Public rule stays:** say "Sentinel v0.1 — one-shot token security-surface check and wallet approvals (CLI,
MCP and the limited web demo)". Never call it an audit, a safety verdict, a threat score, a rug/honeypot
detector, or monitoring until scheduled monitoring actually ships. A token date is never announced; the token
readiness gate (`docs/03-roadmap.md` §8) is unchanged.

---

## 1. Purpose

Sentinel is the **security and threat monitoring** agent: watch tokens, contracts and wallets on
Robinhood Chain for security-relevant changes and warning signs, and report each finding as a Trace claim
with evidence and a status — never as a verdict.

It is the security-focused sibling of **Watchtower** (planned): Watchtower watches the wallets and activity
you choose; Sentinel watches for changes that are security-relevant on tokens, contracts and wallets.

**What shipped in v0.1 (26 Dec 2026):** two one-shot, read-only checks over RPC only —
`sentinel_token_check` (`token_security_check` Trace) and `sentinel_wallet_approvals` (`wallet_approvals`
Trace). Persistent monitoring, scheduled re-runs and alert delivery are **not** built (§7).

## 2. What Sentinel is not

- **Not an audit**, not a "safe / unsafe" rating, not a honeypot or rug detector, not a "threat score".
- **Not a predictor.** It reports what the chain shows happened (or what a source reports), with a status.
- **Not a transaction signer or blocker.** Read-only, no wallet, no keys, no funds-holding contracts.
- **No paid APIs, no LLM API, no generic chatbot.** Free sources only; if a source is missing or blocked the
  claim is `unverifiable`, never `failed` and never guessed.
- **No identity accusations.** "Approved address X" or "interacted with address X" is an observation; common
  ownership or intent is never asserted unless the chain data proves it.
- **It does not read verified source code or ABIs** in v0.1 (see §3.1). Honeypots, transfer taxes, hidden
  mint logic, proxies and privileged functions that never emit the standard events below are out of scope.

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
- **Verified source / ABI lookup is unproven and is not used.** On 26 Dec 2026 the Blockscout v2 API
  (`https://robinhoodchain.blockscout.com/api/v2/smart-contracts/<address>`) answered the dev PC with a
  Cloudflare challenge (`403`, "Just a moment…"), and a Sourcify v2 request failed locally at the TLS
  certificate-revocation check (`CRYPT_E_REVOCATION_OFFLINE`, no HTTP response). No free verified-ABI source
  was confirmed working from the dev PC, so ABI-dependent candidate claims were **cut from v0.1 rather than
  guessed**. No scraping around the challenge and no paid key were added. `owner()` and standard events are
  read directly over RPC; `owner()` reverting is reported `unverifiable`, not as "no owner exists".
- **Real subjects used for the live sample Traces:** the MEMORIA token
  `0xc84b411cae3b86eec20e9699256be7c43b17bd35`, and one wallet with outstanding approvals on MEMORIA found
  during probing (`0xfbbb13b8b0c74078a9250fcde7d2f536434aac99`).

### 3.2 `token_security_check` — 6 claims, RPC only

| # | Claim id | Question | Rule | Outcomes |
|---|---|---|---|---|
| 1 | `contract_exists` | Does the address contain contract bytecode on Robinhood Chain? | `eth_getCode` at latest | `confirmed` bytecode present; `failed` no bytecode (EOA/unused; Trace stops, no scans run); `unverifiable` RPC failure (stops) |
| 2 | `event_history_scanned` | Was full event history from block 0 to the latest block scanned for mints, ownership changes and pause events? | Four sequential `scanLogs` full-history walks (one per claim below) | `confirmed` all four scans reached block 0 with parseable logs; `unverifiable` any scan failed, hit a cap or returned unparseable logs (per-scan detail in evidence) |
| 3 | `mint_events_observed` | Do Transfer logs show any tokens minted from the zero address (`0x0`)? | `eth_getLogs` `topics = [Transfer, 0x0]`; non-removed logs only | `confirmed` ≥ 1 mint; `failed` full history has none; `unverifiable` scan/parse failed. Evidence: count, total, largest, first and last mint (block, tx, amount raw + formatted) |
| 4 | `ownership_active` | Does the contract have an active owner address returned by `owner()`? | `eth_call owner()` | `confirmed` non-zero address; `failed` zero address (renounced or never set); `unverifiable` revert/not implemented, or RPC failure (`evidence.rpcFailure`) |
| 5 | `ownership_transfers` | Do logs show any `OwnershipTransferred` events? | `eth_getLogs` `topics = [OwnershipTransferred]` | `confirmed` ≥ 1 event; `failed` none in full history; `unverifiable` scan/parse failed. Evidence: count, first, last, 10 most recent |
| 6 | `pause_events_observed` | Have standard `Paused` or `Unpaused` events been emitted? | Two `eth_getLogs` walks: `topics = [Paused]` and `topics = [Unpaused]` | `confirmed` ≥ 1 event; `failed` none in full history; `unverifiable` either scan failed. Evidence: counts, latest event, last Paused, last Unpaused |

Limitations attached to every `token_security_check` Trace: **not an audit / no safety verdict**; only
bytecode, `owner()`, ERC-20 metadata and these standard events are read (no verified source, ABI or bytecode
logic; honeypots, transfer taxes, hidden mint logic, proxies and privileged functions that never emit these
events are not covered); mint events include the initial supply mint, so "a mint was observed" does not by
itself mean new tokens were created after launch; ownership checks rely on `owner()` and OpenZeppelin-style
`OwnershipTransferred` (AccessControl roles, multisigs, proxy admins and custom events are not covered);
pause detection counts only standard `Paused(address)` / `Unpaused(address)` events (custom pause/blacklist
events are not covered, and their absence does not prove such a function does not exist); free public RPC
dependency; decimals fallback limitation when `decimals()` is unreadable.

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
| `owner_privileges` / `privileged_functions_in_abi` (privileged functions in verified ABI) | No free verified source/ABI was confirmed working (§3.1). v0.1 reports the narrower RPC-only `ownership_active` instead and says plainly that it covers only `owner()` |
| Non-standard pause/blacklist events via verified ABI | Same — no verified ABI. `pause_events_observed` covers only the standard `Paused`/`Unpaused` topics |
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
| `sentinel-memoria-token-check.json` | `token_security_check` (MEMORIA) | 3 confirmed · 2 failed · 1 unverifiable. Confirmed: bytecode (3,248 bytes), full history scanned to block 147,078,612 (60 queries, 1 event inspected), 1 mint from `0x0` of 1,000,000,000 MEMORIA at block 117,090,764 (initial supply). Failed: no standard `OwnershipTransferred` events, no standard `Paused`/`Unpaused` events. Unverifiable: `owner()` reverted (not implemented or different access-control model) |
| `sentinel-memoria-wallet-approvals.json` | `wallet_approvals` (wallet `0xfbbb…aac99`, token MEMORIA) | 4 confirmed. 15 queries to block 147,078,833, 8 Approval events, 2 spenders: one unlimited allowance (`2^256 - 1`) to `0xb300…028d` (last approved block 144,555,177) and one finite outstanding allowance of 13,990,811.869610500668715876 MEMORIA to `0x0000…8ba3` |

### 3.8 Web demo surface (added 26 Dec 2026 Pacific; live via the Worker 27 Dec 2026 UTC)

The public demo page (`https://andtrinx-tracer.devolxxa1.workers.dev`) now has a fourth tool tab,
**Sentinel check**, with two modes: **Token check** (one token address) and **Wallet approvals** (wallet +
one token). Both Sentinel Traces are also served as saved results (8 saved results total; the two new ones
are `memoria-sentinel-token` and `memoria-sentinel-approvals`), rendered with the same claims/evidence/JSON
layout plus two evidence tables: mints from `0x0` (first/last observed) and open/unlimited approvals (spender,
current live allowance, unlimited flag, last approved block).

- **Async jobs + polling, not one long HTTP request.** The token check runs four full-history scans (about
  2 minutes in the CLI, ~20 s in the live Worker run below) — too long to keep one request open behind free
  proxies. `POST /api/sentinel/token { address }` and `POST /api/sentinel/wallet { wallet, token }` return
  `202` with `{ id, task, status: "queued", createdAt }` and a `Location: /api/sentinel/jobs/:id` header;
  `GET /api/sentinel/jobs/:id` returns the same shape with `status` `queued | running | done | error`, plus
  `trace` when `done` or `error` (+ `retryAfterSeconds` when relevant). The page polls every 2.5 s until done
  or error (20-minute client-side safety stop). Jobs are in memory: a Render restart loses them; the page
  then shows "unknown or expired job".
- **Same rules as Tracer scans.** Validation is server-side (`address` / `wallet` / `token` must be EVM
  addresses; lower-cased before any work); `DEMO_ALLOWED_TOKENS` allow-lists the token address for both
  modes (`403` otherwise); in public mode each new job takes one unit of the existing heavy-scan quota
  (3 per visitor / 15 min) and the daily cap (200 per UTC day) — no new limits; jobs run on the same single
  serial scan queue (`maxQueue` 6, `queueWaitMs` 120 s). An identical request while one is queued/running
  **joins** that job (same id, no extra quota); a finished job is reused for the cache TTL (10 min public,
  30 s local) with no quota; a job that never starts (queue full or wait timeout) reports `error` on the job
  and **refunds** the visitor + daily quota; failed scans are not cached and can be retried. Jobs are kept
  15 min after finishing (cap 200). Local mode (`npm run web`) runs jobs immediately with no quota.
- **Live verification through the public Worker (27 Dec 2026 ~01:49 UTC):** `POST /api/sentinel/wallet`
  → `202`, polled → `done` in ~4 s, 4 confirmed, attestation valid; `POST /api/sentinel/token` → `202`,
  polled 5× → `done` in ~19 s, 3 confirmed / 2 failed / 1 unverifiable (same as the saved sample),
  attestation valid; cached repeat → `200` with the same job id; bad address → `400`; unknown job → `404`;
  usage went 3 → 1 visitor scans and 200 → 198 daily. (The 19 s run was a warm RPC afternoon; expect
  ~2 minutes or more when the public RPC is slow or rate-limiting.)
- **Headless-browser check (local server, same page bytes as deployed):** 13/13 — 4 tabs, Sentinel tab
  opens with token form by default, wallet toggle works, both saved Sentinel Traces render (mint table,
  approval tables, `/address/` explorer links, agent "Andtrinx Sentinel"), light theme, 390 px mobile with
  no horizontal overflow, and one live wallet-approvals run completing through the page's polling flow;
  no console or page errors.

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
| `src/web-server.mjs` (extended 26 Dec 2026) | Imports `checkTokenSecurity` / `checkWalletApprovals`; injectable `sentinelTokenFn` / `sentinelWalletFn`; in-memory job board (`startSentinelJob`, `publicSentinelJob`, `pruneSentinelJobs`); routes `POST /api/sentinel/token`, `POST /api/sentinel/wallet`, `GET /api/sentinel/jobs/:id`; `SAVED_SAMPLES` +2 (now 8); shares the existing queue, heavy limiter, daily cap, cache TTL and allow-list |
| `web/index.html` (extended 26 Dec 2026) | Fourth tab "Sentinel check" (`tab-btn-sentinel`, `pane-sentinel`) with segmented Token check / Wallet approvals forms; polling loop with queued/running loading notes; Sentinel evidence tables (`mint_events_observed`, `outstanding_approvals`, `unlimited_approvals`); wallet subjects link to `/address/`; trace titles per task; 2×2 tab grid under 980 px; `.saved-kind.sentinel` styling light/dark; `SAMPLE_KIND` entries for both Sentinel tasks; no external assets added |
| `test/web-server.test.mjs` (extended) | 4 new tests (15 server tests total): Sentinel page surface + validation + local job wiring + cached reuse; scan error on job + retry; public quota/cache/allow-list/in-flight join with 429; queue wait-timeout error job + quota refund; saved-samples expectations updated to the 8 ids |

**Commit:** `2a36413` — "Add Sentinel tab to the web demo with polled scan jobs" (3 files, +676/−10), pushed to `main`; Render auto-deployed; live-verified through the Worker (§3.8).

## 6. Build order from the plan — what was done

1. Baseline checked: `git status` clean, `main == origin/main`, `npm test` 88/88. ✅
2. Data sources validated on real Robinhood Chain data (§3.1). ✅
3. Scope cut to what is provable (§3.2–§3.5). ✅
4. Implemented + offline unit tests, then CLI, then MCP tools (§5). ✅
5. Live sample Traces saved to `traces/` and verified with `verify-trace` (tamper check). ✅
6. Docs + honest capability audit updated (`docs/02-tracer.md`, `docs/03-roadmap.md`, `README.md`, this file). ✅
7. Web demo surface + deploy — **done 26 Dec 2026 Pacific (27 Dec UTC)**. Sentinel tab + two modes + two
   saved results, async jobs polled by the page, sharing the existing heavy-scan quota and daily cap; limits
   and Worker front door unchanged. Live-verified through the Worker (§3.8).
8. Public mention — **not posted yet**. When posted, phrase it as "Sentinel v0.1 is available in the CLI, MCP
   and the limited web demo; here is what it checks and what it cannot see." Never as an audit or safety
   verdict.

### Definition of done (core v0.1)

- [x] Every claim has a deterministic rule, a source and an `unverifiable` path.
- [x] `npm test` green, including new sentinel tests (107 tests: 88 existing + 18 sentinel + 1 scan; now 111
      with the 4 Sentinel web-demo tests).
- [x] Real signed Traces in `traces/`, verified with `verify-trace` (two live Traces, §3.7).
- [x] CLI + MCP tools working against mainnet (4663) — live runs 26 Dec 2026.
- [x] Docs/README/roadmap updated; limitations written plainly.
- [x] No paid service, no wallet, no funds-holding contract, no LLM in the verification path.
- [x] Public copy keeps qualifiers; no "safe", "audited", "threat score" or "rug detector" claims.
- [x] Web demo surface + deploy (Sentinel tab live behind the Worker, verified 27 Dec 2026 UTC, §3.8).
- [ ] Public "Sentinel is live" mention (not posted yet; wording must include "not an audit" and what it
      cannot see).

## 7. Later (not in v0.1)

- **Monitoring / alerts:** persistent watch lists, scheduled runs, dedupe and alert delivery (this is where
  Sentinel and Watchtower share plumbing). Needs a free scheduler/storage decision and a hosting budget
  review; not part of the one-shot v0.1.
- **Verified source / ABI reads:** only if a free, reliable source works from the deployment environment —
  would enable privileged-function/ABI claims and non-standard pause/blacklist events. Blocked on the dev PC
  on 26 Dec 2026 (Cloudflare challenge / TLS revocation check).
- **Multi-token wallet approvals:** scan a wallet's approvals across many tokens, with address filters and
  separate scans per token to respect the public RPC's range limits.
- **Blocklist interactions:** only with a clearly labelled public blocklist source, stated as an observation
  ("interacted with address X, which appears on list Y as of date Z"), never as an unlabelled accusation.
- **Cross-agent composition:** Claim Checker mapping a project's security claims to Sentinel checks.

## 8. Open decisions for the owner (non-blocking)

- Alert channel later (Telegram/Discord/webhook/email) — v0.1 does not need one.
- Whether the Sentinel web tab should stay capped by the same 3-per-visitor live-scan quota or get its own
  allowance (v0.1 keeps one shared quota so no new limits were introduced).
- Whether Token-2022-like extensions or only ERC-20-style contracts are in scope (v0.1: EVM / Robinhood Chain).

## 9. Never say (about Sentinel)

- "Sentinel audits contracts", "Sentinel keeps your wallet safe", "honeypot/rug detector", "AI security agent",
  "blocks threats", "real-time protection" (until scheduled monitoring actually ships), "threat score", or
  anything implying Sentinel reads verified source/ABI in v0.1.
- Anything implying Sentinel watches, monitors or alerts continuously; the web tab is one-shot checks with a
  polled job, nothing runs in the background. Do not call the web check a "scanner app", "security score" or
  "protection". Say "Sentinel v0.1 is in the CLI, MCP server and limited web demo; it is not an audit and
  cannot see verified source code, honeypots, transfer taxes or custom admin functions."
