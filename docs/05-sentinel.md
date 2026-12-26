# Sentinel — design draft and build plan

Status: **planned — no code yet.** Name adopted 26 Dec 2026 (see `docs/03-roadmap.md` §3 F). This file is a
docs-only design draft so the build can start immediately when triggered; it is not a claim that Sentinel
exists or works. On 26 Dec 2026 the owner asked for the Sentinel build to start on **10 Jan 2027** without
waiting for further instructions; a scheduled automation in the OpenCode project (`Sentinel build — scheduled
start`, 10 Jan 2027 09:00 WAT) carries that prompt. If the app is not running at that time, it fires on the
next launch.

**Public rule stays:** nothing is announced as built until it ships with offline tests, a live sample Trace,
docs and a written list of limitations. In public copy Sentinel is "planned" until then. A token date is
never announced; the token readiness gate (`docs/03-roadmap.md` §8) is unchanged.

---

## 1. Purpose

Sentinel is the planned **security and threat monitoring** agent: watch tokens, contracts and wallets on
Robinhood Chain for security-relevant changes and warning signs, and report each finding as a Trace claim
with evidence and a status — never as a verdict.

It is the security-focused sibling of **Watchtower** (planned): Watchtower watches the wallets and activity
you choose; Sentinel watches for changes that are security-relevant on tokens, contracts and wallets.

## 2. What Sentinel is not

- **Not an audit**, not a "safe / unsafe" rating, not a honeypot or rug detector, not a "threat score".
- **Not a predictor.** It reports what the chain shows happened (or what a source reports), with a status.
- **Not a transaction signer or blocker.** Read-only, no wallet, no keys, no funds-holding contracts.
- **No paid APIs, no LLM API, no generic chatbot.** Free sources only; if a source is missing or blocked the
  claim is `unverifiable`, never `failed` and never guessed.
- **No identity accusations.** "Interacted with address X" is an observation; common ownership or intent is
  never asserted unless the chain data proves it.

## 3. Candidate v0.1 scope (one-shot checks → a signed Trace)

Same shape as Tracer and Burn Tracer: deterministic checks against live data, returning a signed Trace with
per-claim status, answer, evidence, source and timestamp. Candidate tasks — **to be validated against real
Robinhood Chain data before any code is written**:

### `token_security_check` (working name) — 6 candidate claims

| # | Candidate claim | Question | Primary source | Likely outcome rules |
|---|---|---|---|---|
| 1 | `contract_exists` | Is bytecode deployed at the address? | RPC `eth_getCode` | confirmed / failed (EOA) — reused from Tracer |
| 2 | `mint_events_observed` | Were new tokens minted after deployment? | RPC `eth_getLogs` for `Transfer(0x0 → *)` | count + largest mint, reconciled with `totalSupply()`; confirmed = mints found, failed = none found in full history |
| 3 | `owner_privileges` | Does the contract expose owner-only / privileged controls? | `owner()` call + verified ABI / source (best-effort) | `unverifiable` when no verified ABI/source is available; never guessed from bytecode patterns alone |
| 4 | `ownership_changes` | Has ownership moved since deployment? | RPC logs for `OwnershipTransferred(address,address)` | count + latest block; confirmed / failed; `unverifiable` when the event never appears and no source confirms the contract uses it |
| 5 | `pause_or_blacklist_events` | Has the contract paused activity or blacklisted addresses? | RPC logs for standard `Paused`/`Unpaused` topics + verified ABI for non-standard events | standard events: deterministic count; non-standard: `unverifiable` without verified ABI |
| 6 | `privileged_functions_in_abi` | Which privileged functions does the verified ABI expose (mint, pause, blacklist, fee, upgrade)? | verified ABI (best-effort) | list with source; `unverifiable` if no verified ABI |

### `wallet_approvals` (working name) — 4 candidate claims

| # | Candidate claim | Question | Primary source | Likely outcome rules |
|---|---|---|---|---|
| 1 | `approvals_found` | Has this wallet set ERC-20 approvals? | RPC `eth_getLogs` for `Approval(owner → *)` (topic-filtered by owner) | count of distinct token/spender pairs |
| 2 | `unlimited_approvals` | Are any outstanding approvals unlimited? | `allowance(owner, spender)` for each pair | confirmed = any allowance ≥ 2^255; failed = none; `unverifiable` if a token call fails |
| 3 | `outstanding_spenders` | Which spenders can still move this wallet's tokens? | `allowance()` per pair | table of token, spender, raw allowance; zero allowances excluded |
| 4 | `recent_approval_events` | When was the last approval set / revoked? | Approval logs | block + tx hash |

Notes for validation before coding:

- The shared scanner (`src/tracer/scan.mjs`) currently filters Transfer logs by one recipient; mint scans
  need filtering by `from = 0x0`, and Approval scans by `topic1 = owner`. Generalise the filter carefully
  (with tests) rather than forking the walker.
- **Verified source / ABI source is unproven.** On 26 Dec 2026 the Blockscout v2 API
  (`https://robinhoodchain.blockscout.com/api/v2/smart-contracts/<address>`) answered this dev PC with a
  Cloudflare challenge (`403`, "Just a moment…"). Try the v1 API / Sourcify / an explorer HTML path at build
  time. If no free, reliable source exists, claims 3, 5 (non-standard) and 6 stay `unverifiable` by design,
  and v0.1 keeps only the RPC-only claims. Do not scrape around a challenge or add a paid key.
- Topic hashes for standard events (`Transfer`, `Approval`, `OwnershipTransferred`, `Paused`, `Unpaused`) are
  computable locally (keccak-256); no ABI needed for those.
- Everything above is a **candidate**. Anything that cannot be stated as a clear question with a
  deterministic, testable evidence rule gets cut.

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

## 5. Architecture sketch (what files would be added)

| Where | What |
|---|---|
| `src/tracer/sentinel.mjs` (new) | The Sentinel checks (token security + wallet approvals), dependency-injected like `inspect.mjs` / `burns.mjs` so every branch is unit-testable offline |
| `src/tracer/scan.mjs` (extend) | Optional log filter by `from` topic / `topic1`, with regression tests for existing behaviour |
| `src/chain.mjs` (extend) | Helper for reading verified ABI/source, with failure classification → `unverifiable` |
| `src/cli.mjs` | `npm run sentinel -- <address>` (and wallet mode) |
| `src/mcp-server.mjs` | New MCP tool(s) alongside `inspect_token`, `audit_burns`, `verify_transfer` |
| `web/index.html` + `src/web-server.mjs` | Only after core + CLI + MCP pass; new tab/saved result, heavy-scan quota applies |
| `test/sentinel.test.mjs` (new) | Offline tests: each claim's confirmed / failed / unverifiable branches, RPC failures, malformed logs, EOA, missing ABI, unlimited vs finite approvals, full-history caps |
| `traces/sentinel-*.json` (new) | One real live sample Trace (captured after go-live checks, including a failed/unverifiable example if naturally present) |
| `docs/03-roadmap.md`, `README.md`, `docs/02-tracer.md` | Flip Sentinel from "Planned — no code" to "Working" only when the checklist below is true |

Agent stamp on Traces: `Andtrinx Sentinel` v`0.1.0` (self-signed ephemeral key by default, same as Tracer).

## 6. Build order when the trigger fires

1. **Check baseline:** `git status` clean, `main == origin/main`, `npm test` passes (88+ at time of writing).
2. **Validate data sources:** RPC `eth_getLogs` for the candidate topics on real tokens; test verified-source
   endpoints (Blockscout v1/v2, Sourcify); record what works and what is blocked in this doc.
3. **Cut scope to what is provable:** keep claims whose sources are free and reliable; drop or mark the rest
   `unverifiable` with a clear answer.
4. **Implement + unit tests first** (offline, injected deps), then CLI, then MCP tool.
5. **Live sample Trace** saved to `traces/` and verified with `verify-trace` (tamper check).
6. **Docs + honest capability audit:** update `docs/02-tracer.md`, `docs/03-roadmap.md` (§2 table and §3 F),
   `README.md`; keep "no audit / no threat score / no safety verdict" wording.
7. **Only then** the web demo surface and deploy (demo limits and Worker front door unchanged; Sentinel live
   scans count toward the existing heavy-scan quota and daily cap).
8. **Only then** any public mention: "Sentinel is live, here is what it checks and what it cannot see."

### Definition of done

- [ ] Every claim has a deterministic rule, a source and an `unverifiable` path.
- [ ] `npm test` green, including new sentinel tests (all branches).
- [ ] One real signed Trace in `traces/`, verified with `verify-trace`.
- [ ] CLI + MCP tool working against mainnet (4663).
- [ ] Docs/README/roadmap updated; limitations written plainly.
- [ ] No paid service, no wallet, no funds-holding contract, no LLM in the verification path.
- [ ] Public copy keeps qualifiers; no "safe", "audited", "threat score" or "rug detector" claims.

## 7. Later (not in v0.1)

- **Monitoring / alerts:** persistent watch lists, scheduled runs, dedupe and alert delivery (this is where
  Sentinel and Watchtower share plumbing). Needs a free scheduler/storage decision and a hosting budget
  review; not part of the one-shot v0.1.
- **Blocklist interactions:** only with a clearly labelled public blocklist source, stated as an observation
  ("interacted with address X, which appears on list Y as of date Z"), never as an unlabelled accusation.
- **Cross-agent composition:** Claim Checker mapping a project's security claims to Sentinel checks.

## 8. Open decisions for the owner (non-blocking — the build starts either way)

- Alert channel later (Telegram/Discord/webhook/email) — v0.1 does not need one.
- Whether the web demo gets a Sentinel tab immediately or after feedback.
- Whether Token-2022-like extensions or only ERC-20-style contracts are in scope (v0.1: EVM / Robinhood Chain).

## 9. Never say (about Sentinel)

- "Sentinel audits contracts", "Sentinel keeps your wallet safe", "honeypot/rug detector", "AI security agent",
  "blocks threats", "real-time protection" (until scheduled monitoring actually ships), or any threat score.
- Anything about Sentinel being live before the definition of done above is fully checked.
