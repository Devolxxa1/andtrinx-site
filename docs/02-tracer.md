# Tracer v0.1 — Architecture & Operations

> Companion to [`01-narrative.md`](01-narrative.md). This document describes what is actually implemented, how each claim is produced, and where the edges are. If code and docs disagree, the code in `src/` is the truth and this file should be fixed.

## 1. Shape

```
CLI (src/cli.mjs) ───────────┐
MCP server ──────────────────┼──► inspectToken()    ──┐
Web demo (Tracer + Sentinel) ──┘    verifyTransfer()   ├──► Trace (claims) ──► attestTrace() ──► signed Trace
                                   auditBurns()       │        │
Sentinel v0.1 (CLI + MCP + web) ─► checkTokenSecurity()       ├── chain.mjs  (RPC + retry/backoff, ABI + event-topic constants, market APIs)
                                   checkWalletApprovals()     ├── trace.mjs  (model, status rules, renderer)
                                                              ├── scan.mjs   (shared full-history event log scanner: Transfer, Approval, mints, ownership/pause topics)
                                                              └── agent checks / limits (inspect.mjs, burns.mjs, sentinel.mjs)
```

Agents today: **Tracer v0.1** (`inspectToken`, `verifyTransfer`), **Burn Tracer** (`auditBurns`, agent #2) and **Sentinel v0.1** (`checkTokenSecurity`, `checkWalletApprovals`, agent #3 — CLI, MCP and the web demo's polled jobs). `createTrace({ agent })` lets each Tracer stamp its own name/version on the Trace. No other agent exists in code; the future agents (Liquidity Guard, Holder Delta, Deployer & Funding Trace, Claim Checker, Watchtower) and Sentinel's monitoring/alert features are planned in [`03-roadmap.md`](03-roadmap.md) §3 and the Tracer capability audit is in §2 there.

No database, no backend service, no wallet, no LLM call. Every run is a fresh deterministic read of live sources. Market responses are cached in-process for 60 seconds; the web server caches completed inspections and burn audits for 30 seconds (in-flight requests are shared; burn audits keyed by address + threshold), and reuses finished Sentinel jobs for the same TTL (local 30 s, public 10 min; in-flight Sentinel jobs are joined).

## 2. Trace model (`src/tracer/trace.mjs`)

Top-level fields: `traceId`, `schema` (`andtrinx.trace/v0.1`), `task`, `subject`, `subjectType`, `chain`, `agent`, `createdAt`, `finalizedAt`, `status`, `summary`, `claims[]`, `limitations[]`, optional `attestation`.

Each claim:

```json
{
  "id": "top10_concentration",
  "question": "Do the top 10 non-pool, non-locker holders control less than 25% of total supply?",
  "status": "failed",
  "answer": "No — the top 10 eligible holders control 27.9844% of supply ...",
  "evidence": { "...": "structured data used for the answer" },
  "source": { "name": "Robinhood Chain RPC", "url": "https://rpc.mainnet.chain.robinhood.com", "method": "eth_getLogs (Transfer) + eth_call (balanceOf, totalSupply)" },
  "retrievedAt": "2026-12-24T09:57:20.630Z"
}
```

- `confirmed`: evidence supports the claim.
- `failed`: evidence contradicts the claim. This is a **finding about the subject**, not a tool error.
- `unverifiable`: the check could not run or the evidence cannot settle the claim. Never silently treated as passed.
- A Trace is `completed` when it has at least one claim and no claim is `planned`/`attempted`.

Ecosystem status mapping (`PROOF_STATUS` in `trace.mjs`): `confirmed` = **VERIFIED**, `failed` = **FAILED**, `unverifiable` = **UNVERIFIED**. **UNAVAILABLE** (a required source or check could not be reached or run) is currently recorded as `unverifiable` with the error in the claim's answer/evidence — never as `failed`, because a missing data source is not proof the claim is false. Splitting `unavailable` into its own status is a future schema change, not part of v0.1.

## 3. `inspect_token` (`src/tracer/inspect.mjs`)

`inspectToken(address, options)` accepts injectable chain/market functions for offline tests — `getCodeFn`, `ethCallFn`, `getLogsFn`, `getBlockNumberFn`, `balanceOfFn`, `fetchGeckoTokenFn`, `fetchGeckoPoolsFn`, `fetchDexScreenerPairsFn` — defaulting to the live functions from `chain.mjs` (the same pattern as `auditBurns`).

Order of checks:

1. **Contract bytecode** — `eth_getCode`. Bytecode present → `confirmed`; no bytecode (EOA/unused) → `failed` and the Trace stops after this claim; RPC failure → `unverifiable` and no further checks run.
2. **ERC-20 metadata** — `name()`, `symbol()`, `decimals()`, `totalSupply()` in parallel. All four readable → `confirmed`; none readable with only reverts/empty results → `failed`; none readable but at least one call failed with an RPC/transport error → `unverifiable` (the contract was not actually tested); partial → `unverifiable`. Dynamic strings and bytes32 names/symbols are both decoded.
3. **Ownership** — `owner()`. Zero address → `confirmed` (renounced). Non-zero → `failed` (active owner). Revert/not implemented → `unverifiable` ("owner() reverted or is not implemented"); RPC/transport failure → `unverifiable` with a distinct RPC-failure answer and `evidence.rpcFailure = true`. Only `owner()` is checked — no proxy admin, `pendingOwner`, roles or renouncement history; a missing `owner()` never implies no privileged control.
4. **Market data** — GeckoTerminal token endpoint, GeckoTerminal pools endpoint, DexScreener token endpoint in parallel. Each source is kept separate in evidence; numbers are never blended. At least one live pool with positive reported reserve → `confirmed`; at least one **pool-data** source (GeckoTerminal pools or DexScreener) replied with no live pool → `failed`; both pool-data sources failed → `unverifiable`, even when the GeckoTerminal token lookup succeeded. Token metadata is not evidence about liquidity.
5. **Pons graduation / LP lock** — reads GeckoTerminal `launchpad_details`, plus `balanceOf` at the Pons launch locker and Uniswap v4 PoolManager. **Pons only**; non-Pons locks, unlock schedules and LP-NFT ownership are not assessed. `confirmed` only if graduation is reported completed **and** the locker balance is > 0. `failed` if graduation is reported not completed. `unverifiable` when: launchpad metadata is missing (the answer distinguishes a failed GeckoTerminal lookup from a successful lookup that returned no Pons metadata); graduation is completed but the locker balance could not be read (RPC error stated — never reported as a zero balance); or graduation is completed with a zero locker balance and PoolManager could not be read. Locker bytecode is not audited; this limitation is attached whenever launchpad metadata exists.
6. **Top-10 concentration** — see below.

### 3.1 Holder reconstruction

Inputs: token address and `totalSupplyRaw` from `totalSupply()`.

1. Get latest block `L`.
2. Call the shared scanner (`src/tracer/scan.mjs`, `scanTransferLogs(token)`). It walks backwards in logical chunks of `10,000,000` blocks (`[max(0, end-9,999,999), end]`) until block 0 is included. The public RPC rejects wider ranges.
3. Each chunk is fetched with `eth_getLogs({ address: token, topics: [Transfer] })`. If the RPC rejects the range (range too wide / too many logs), split the range in half recursively. Abort as `unverifiable` if:
   - more than **30,000** Transfer logs are found, or
   - more than **120** RPC queries are needed, or
   - block 0 is not reached within **20** logical chunks (about 200M blocks), or
   - the RPC still fails after `chain.mjs` retries (capped exponential backoff, 7 attempts for `eth_getLogs`).
4. Apply every non-removed log: `balance[from] -= value`, `balance[to] += value`. Mint logs have `from = 0x0`; outgoing mints subtract from the zero address, incoming burns add to it, so the zero address nets to its burned balance.
5. Reconcile: sum of all strictly positive balances must equal `totalSupplyRaw`. If not (rebasing, reflection, non-standard burn accounting, missed logs), report `unverifiable`.
6. Exclude from concentration and report separately:
   - `0x8366a39cc670b4001a1121b8f6a443a643e40951` — Uniswap v4 PoolManager (holds pool liquidity for all v4 pools),
   - `0x267444d099b10fb5ed7c3cc7b7c767adca574952` — Pons launch locker (holds locked supply; 4/49 of supply at graduation),
   - `0x0000000000000000000000000000000000000000` — zero address (never in the positive list),
   - `0x000000000000000000000000000000000000dead` — dead/burn address.
7. Sort remaining positive balances descending; take top 10; compute `top10Pct` with BigInt basis-point math (4 decimal places).
8. Spot-check live `balanceOf()` for the top 5 eligible holders plus PoolManager and Pons locker. Any mismatch → `unverifiable`.

Claim status: `confirmed` if `top10Pct < 25`, else `failed`. The 25% threshold is a fixed Tracer v0.1 heuristic, not a universal safety line.

Why full history from block 0 instead of stopping at the first empty chunk: an inactive token can have no transfers in recent chunks and still hold balances from earlier ones. Stopping early would produce false `unverifiable` results.

### 3.2 Cost of the holder scan

On the keyless public RPC a MEMORIA inspection takes roughly 15–40 seconds (most of it in 15 `eth_getLogs` calls). The web demo caches completed inspections for 30 seconds in local mode (10 minutes in public-demo mode, where cache hits use no visitor quota). A dedicated archive RPC via `ANDRINX_RPC_URL` would be faster and is the first scaling step, but is not required.

## 4. Burn Tracer — `audit_burns` (`src/tracer/burns.mjs`)

Agent #2. Deterministic burned-supply audit for a token: how much supply sits at recognized burn addresses, built from full Transfer history and reconciled against live `balanceOf()`.

Inputs: token address; optional `minBurnedPct` (0–100, at most 4 decimals; CLI `--min-share`) to test a minimum-burn claim. Output Trace has `task: "audit_burns"`, `subjectType: "token"`, `agent: { name: "Andtrinx Burn Tracer", version: "0.1.0" }`.

Checks in order:

1. **`contract_exists`** — `eth_getCode`. If the address has no bytecode, the Trace stops after this claim. RPC failure → `unverifiable`.
2. **`token_metadata`** — `name()`, `symbol()`, `decimals()`, `totalSupply()`. Status as in `inspect_token`. `decimals` + `totalSupply` are required for the rest; if either is unreadable, the remaining four claims are `unverifiable` and no log scan runs. `symbol` falls back to `"TOKEN"` for formatting if only `symbol()` is missing.
3. **`burn_history_scanned`** — first run one **plain** `scanTransferLogs(token)` (all `Transfer` logs for the token, ~15 `eth_getLogs` queries) and filter the parsed transfers to `to == 0x0` or `to == 0xdead`. If the plain scan fails because the token exceeds the log cap (`maxLogs`, default 30,000) or emits malformed Transfer logs, fall back to one **filtered** scan per burn address (`0x0`, then `0xdead`) with `topics = [Transfer, null, padAddress(recipient)]`, run **sequentially** (not `Promise.all`): the public RPC applies a much tighter block-range limit to OR-ed topic arrays, and concurrent double scans trigger HTTP 429. An RPC failure of the plain scan is not retried with filtered scans (that would only spend more rate-limit budget); the claims become `unverifiable`. Confirmed only when the scan(s) reach block 0. Evidence holds `mode` (`all_transfers` or `recipient_filtered`) and per-address chunks/queries/log counts.
4. **`burn_transfers_observed`** — parse non-removed `Transfer` logs (`topics[0] == Transfer`, `topics[1]` → from, `topics[2]` → to, `data` → value), sum values by burn address. `confirmed` if any burn transfer exists, `failed` if full history shows none, `unverifiable` if a scan failed. Evidence: per-address transfer count, total raw/formatted, first / last / largest burn with tx hash and block.
5. **`burn_balances_reconciled`** — read live `balanceOf(0x0)` and `balanceOf(0xdead)` and compare with log-derived balances. `confirmed` only if both reads succeeded and both match; otherwise `unverifiable` with the mismatch/error in the answer and evidence. A revert at `balanceOf(0x0)` is not guessed around.
6. **`burned_supply`** — the headline. Reported (`confirmed` / `failed`) only when scans completed and burn figures reconcile, where "reconcile" allows an unreadable live balance at an address whose log-derived balance is `0` (it contributes nothing, and a limitation notes the unreadable call). Otherwise `unverifiable` with the reason.
   - Without threshold: question "Has any supply been sent to recognized burn addresses?" → `confirmed` if burned > 0, `failed` if 0.
   - With `minBurnedPct`: question "Has at least X% of total supply been sent…?" → compare in basis points (`burnedBps = burnedRaw * 1,000,000 / totalSupply`, floored; threshold parsed with 4 decimals to raw units). `confirmed` if `burnedBps >= thresholdBps`, else `failed`.
   - Evidence: burned raw/formatted/pct/bps, totalSupply, per-address amounts and shares, threshold.

**Semantics and limits (always attached as limitations):**

- Counts only `Transfer` events emitted by the token contract that credit `0x0` or `0xdead`. Custom burn events, direct supply reduction without a Transfer to these addresses, and other burn wallets are not counted.
- Treats tokens at those addresses as burned because no known private key controls them; does not audit bytecode for rescue logic; does not detect later re-minting.
- Non-standard mechanics (rebasing, reflections, fee-on-transfer, custom mint/burn) may fail reconciliation → `unverifiable`.
- A burn is supply removal, not a demand mechanism; no statement about price, liquidity, holders or team intent.
- Rate limits: on the public RPC a live audit runs about 15 `eth_getLogs` queries (one plain Transfer scan; up to 30 in the fallback path) and typically takes 20–60s when the RPC is responsive. Under heavy throttling (HTTP 429, or JSON-RPC errors such as "failed to call backend endpoint" that the public RPC returns inside HTTP 200 responses) `chain.mjs` retries with capped exponential backoff (up to 7 attempts for `eth_getLogs`), which can stretch a run to several minutes — a live NOMAD audit took about 7 minutes on 25 Dec 2026. If retries are exhausted, the scan claims become `unverifiable` with the RPC error (never a guessed total); in the fallback path the second burn address is not scanned once the first scan has failed.

## 5. Sentinel v0.1 — `sentinel_token_check` / `sentinel_wallet_approvals` (`src/tracer/sentinel.mjs`)

Agent #3, built 26 Dec 2026. Two independent, read-only, **RPC-only** one-shot checks. Not an audit, no safety verdict, no threat score, no monitoring or alerts. Full build record and cut candidates: [`05-sentinel.md`](05-sentinel.md).

`checkTokenSecurity(address, options)` → `task: "token_security_check"`, `subjectType: "token"`, `agent: { name: "Andtrinx Sentinel", version: "0.1.0" }`. Claims in order:

1. **`contract_exists`** — `eth_getCode`. Bytecode → `confirmed`; no bytecode → `failed` and the Trace stops (only this claim); RPC failure → `unverifiable` and stops.
2. **`event_history_scanned`** — four sequential full-history `scanLogs` walks (mints, OwnershipTransferred, Paused, Unpaused), one topic0 each. `confirmed` only if all four reached block 0 with parseable logs; otherwise `unverifiable` with per-scan detail in `evidence.scans`.
3. **`mint_events_observed`** — `topics = [Transfer, 0x0]`. `confirmed` if ≥ 1 non-removed mint; `failed` if full history has none; `unverifiable` if the scan failed or a log was malformed. Evidence: count, total raw/formatted, largest, first and last mint.
4. **`ownership_active`** — `owner()`: non-zero → `confirmed`; zero address → `failed` (renounced or never set); revert/not implemented → `unverifiable`; RPC failure → `unverifiable` with `evidence.rpcFailure = true`. Only `owner()` is read; roles, proxies and custom access control are not checked.
5. **`ownership_transfers`** — `topics = [OwnershipTransferred]`: ≥ 1 event → `confirmed`; none → `failed`; scan failure → `unverifiable`.
6. **`pause_events_observed`** — separate `topics = [Paused]` and `topics = [Unpaused]` walks: any event → `confirmed`; none → `failed`; either scan failed → `unverifiable`.

`checkWalletApprovals({ wallet, token }, options)` → `task: "wallet_approvals"`, `subjectType: "wallet"`, same agent stamp. One wallet + one token:

1. **`approval_history_scanned`** — `eth_getLogs` address = token, `topics = [Approval, padAddress(wallet)]`. `confirmed` only when full history from block 0 is reached and every returned log is a valid Approval for this owner; otherwise `unverifiable` (and no allowance reads run).
2. **`approvals_found`** — ≥ 1 event → `confirmed`; none → `failed`; scan failure → `unverifiable`.
3. **`outstanding_approvals`** — for each distinct spender in the history (latest Approval event), read live `allowance(wallet, spender)`. `confirmed` if any readable allowance > 0 (the answer notes failed reads); `failed` if there are no Approval events or all readable allowances are 0 with no failed reads; `unverifiable` on scan failure or when nothing readable is > 0 but some read failed.
4. **`unlimited_approvals`** — same reads; "unlimited" = raw allowance ≥ 2^255 (`UNLIMITED_THRESHOLD`; `2^255 - 1` is reported finite). `confirmed` if any readable allowance is unlimited; `failed` if no events or none readable is unlimited with no failed reads; `unverifiable` on scan failure or none readable is unlimited with some read failed.

Scan/parse rules (both): the shared `scanLogs` walker — 10M-block chunks back to block 0, adaptive split only on log/range-limit errors, caps 30,000 logs / 120 queries / 20 chunks, retries via `chain.mjs`; removed logs ignored; malformed logs, wrong topics/owners or incomplete history make the affected scan `unverifiable`; RPC/transport failures are always `unverifiable`, never `failed`. Cost: `token_security_check` makes 4 full-history scans (60 queries at ~147M blocks; ~2 min live on the public RPC); `wallet_approvals` makes 1 scan plus one `allowance()` call per distinct spender (~28 s live for the sample wallet).

What it does not cover (attached as limitations): no verified source/ABI, bytecode logic, honeypot/transfer-tax/hidden-mint/proxy analysis; mints counted only as `Transfer` from `0x0` (initial supply included); ownership only via `owner()` and standard `OwnershipTransferred`; pause only via standard `Paused`/`Unpaused`; wallet approvals only ERC-20 `Approval` events emitted by the specified token (no other tokens, NFT operator approvals, off-chain permits or native ETH); an allowance ≥ 2^255 is a risk signal, not proof of loss or malicious intent; free public RPC dependency. In the web demo both run as one-shot polled jobs (see §10), never as continuous monitoring.

## 6. `verify_transfer` (`src/tracer/verify.mjs`)

Inputs: `txHash`, optional `recipient`, optional `token`, optional `minAmount`.

1. Fetch transaction and receipt in parallel.
2. No receipt → `tx_confirmed` is `unverifiable` (pending/unknown/RPC failure); dependent claims are also `unverifiable`.
3. Receipt status `0x0` (reverted) → `tx_confirmed` is `failed`; transfer, recipient and minimum claims are `failed` with "reverted" answers.
4. Success:
   - **Native (no `token`)**: uses `tx.value` and top-level `tx.to`. `transfer_observed` is `confirmed` if value > 0. `recipient_received` requires `tx.to == recipient` and value > 0. `min_amount_received` compares the matched amount with `parseUnits(minAmount, 18)`.
   - **ERC-20 (`token` given)**: reads `symbol()` and `decimals()` (defaults to 18 with a limitation if unreadable). Parses `Transfer` logs from that token contract only: `topics[1]` → from, `topics[2]` → to, `data` → value. Sums transfers to `recipient` (or all transfers of the token when no recipient is given). `recipient_received` requires a positive sum. `min_amount_received` compares using the token's decimals. Zero and dead addresses are described as burn addresses.

Amounts are always reported as exact raw integer strings plus human-formatted decimal strings. `minAmount` with more decimal places than the token supports produces an `unverifiable` claim, not a crash.

Not covered: internal ETH transfers, bridge messages, off-chain payments, or the purpose of a payment. A confirmed transfer proves funds moved to the address; it does not prove what they were for.

## 7. Attestation (`src/tracer/attest.mjs`)

- Canonical JSON: recursively sorted object keys, arrays keep order, `undefined` object properties omitted, no whitespace.
- Payload: the Trace **without** `attestation`. Digest: `sha256(canonicalPayload)` hex.
- Signature: Ed25519 over `canonicalPayload`, base64. `attestation.signer.publicKeyPem` is SPKI PEM; `keyFingerprint` is SHA-256 of the SPKI DER bytes.
- Key selection: `ANDRINX_TRACE_PRIVATE_KEY` (PKCS8 PEM, literal `\n` accepted) if set, otherwise an ephemeral keypair generated for the process.
- `signer.identity` records the truth: ephemeral keys and environment keys without a bound on-chain identity say `no on-chain identity bound`.
- `verifyAttestation()` recomputes the digest, checks key fingerprint and verifies the signature with the embedded public key. Any tampering invalidates the Trace.

Limitation: this is self-signing until the public key is bound to an ERC-8004 identity. Do not market it as identity verification yet.

## 8. Failure behaviour

- Invalid addresses/hashes/amounts are rejected before any RPC call (CLI exits non-zero; MCP returns `isError`).
- RPC or data-source failures during an inspection are captured inside the relevant claim as `unverifiable` with the error in the answer/evidence and a source-specific reason (RPC failure vs revert, pool-data lookup failure vs no pool, locker balance unreadable vs zero), never as `failed` and never thrown as a crash — except invalid input or a failed signature setup, which surface as errors.
- Signing failures do not discard the Trace: it is returned unsigned with a limitation explaining why.
- A Trace can be `completed` while one or more claims are `failed` or `unverifiable`. Consumers must read claim statuses, not just `trace.status`.

## 9. MCP server (`src/mcp-server.mjs`)

- SDK: `@modelcontextprotocol/sdk` 1.x, stdio transport.
- Tools: `inspect_token` (`address`), `verify_transfer` (`txHash`, optional `recipient`, `token`, `minAmount`), `audit_burns` (`address`, optional `minBurnedPct`), `sentinel_token_check` (`address`), `sentinel_wallet_approvals` (`wallet`, `token`).
- Each returns human-readable rendering plus the full signed JSON Trace in a text content block.
- Tool annotations mark all five as read-only, non-destructive.
- Logs go to stderr only.
- **Long-running tool caveat:** `sentinel_token_check` takes about 2 minutes on the public RPC (four full-history scans; longer under rate limiting). The MCP SDK client's default request timeout is 60 seconds, so callers must pass a longer timeout for that tool (e.g. `client.callTool(params, undefined, { timeout: 300000 })`); otherwise the client reports `MCP error -32001: Request timed out` while the server finishes the scan. `sentinel_wallet_approvals` takes about 30 seconds.

## 10. Web demo (`src/web-server.mjs`, `web/index.html`)

- Zero runtime dependencies; Node `http`.
- GET `/` serves the single-file UI; GET `/api/health`; GET `/api/usage`; GET `/api/samples`; GET `/api/samples/:id`; GET `/api/inspect`; GET `/api/burns`; POST `/api/verify`; POST `/api/sentinel/token`; POST `/api/sentinel/wallet`; GET `/api/sentinel/jobs/:id`.
- Inputs are validated server-side (including `minBurnedPct`: 0–100, at most 4 decimals, and EVM addresses for Sentinel `address` / `wallet` / `token`); bodies are capped at 16 KB; static serving is limited to the one HTML file and a fixed list of saved Traces (no path traversal surface).
- Four tabs: Inspect token, Audit burns, Verify payment / burn, Sentinel check (with Token check and Wallet approvals modes). The UI renders claims, evidence tables (top holders, burn transfers by address, Sentinel mints from `0x0`, outstanding/unlimited approvals), JSON evidence, attestation and limitations. A **Saved results** section loads eight real signed Traces from `traces/` unchanged, labelled "Saved Trace — captured … live state may have changed since" (`SAVED_SAMPLES` is a fixed allow-list of six Tracer Traces + two Sentinel Traces in `src/web-server.mjs`).
- **Sentinel jobs** (added 26 Dec 2026 Pacific / 27 Dec UTC): `POST /api/sentinel/token { address }` and `POST /api/sentinel/wallet { wallet, token }` return `202` `{ id, task, status: "queued", createdAt }` with `Location: /api/sentinel/jobs/:id`; `GET /api/sentinel/jobs/:id` returns `queued | running | done | error` plus `trace` when done (and `error` / optional `retryAfterSeconds` on error). Jobs are in memory (15 min retention after finish, cap 200; lost on restart → `404`), run on the shared serial `queue` (public mode) or immediately (local mode), and are carried out by the injectable `sentinelTokenFn` / `sentinelWalletFn` (defaults `checkTokenSecurity` / `checkWalletApprovals`, signed). Polling exists because the token check can take minutes — too long for one HTTP request behind free proxies. A queued/running job for the same key is joined (same id, no quota); a finished job is reused within the cache TTL (no quota); a job that never starts reports `error` and refunds its visitor + daily quota in public mode; failed scans are not cached. Validation `400`, allow-list `403`, quota/daily `429` with `Retry-After` happen at POST time before any job is created.
- **Local mode** (`npm run web`): binds `127.0.0.1:8787`, no scan limits, 30 s cache; Sentinel jobs run immediately.
- **Public-demo mode** (`npm run web:public` / `DEMO_MODE=public` / `--public`): live scans limited per visitor (default 3 per 15 min), payment verification 20 per 15 min, one live scan at a time with a bounded queue (6 waiting, 120 s max wait), 200 live scans per UTC day, 10-minute cache, optional `DEMO_ALLOWED_TOKENS` allowlist. **Sentinel jobs count against the same live-scan quota, daily cap, queue and cache; `DEMO_ALLOWED_TOKENS` applies to the token address; no new limits were added.** Refusals are `429`/`503` with a readable message and `Retry-After`. Cache hits and joined in-flight scans use no quota; requests (or jobs) that never ran (queue full or wait timeout) refund theirs. The page shows a banner with the visitor's remaining quota. Deploy files: `render.yaml` (Render Blueprint) and `Dockerfile`; the full guide is [`04-demo-hosting.md`](04-demo-hosting.md).

## 11. Verification status

- `npm test`: offline unit tests covering ABI helpers, Trace model + `PROOF_STATUS` mapping, canonicalisation, signing/tamper detection, the shared scanner (`scan.mjs`: full-history chunking, single-recipient and general single-value topic filters, no splitting on rate-limit/backend errors, adaptive split on log-limit errors, chunk/log/query caps), holder reconstruction (normal, adaptive split, mismatch, scan-window and log-cap failures), `inspect_token` end-to-end with injected dependencies (healthy token; `eth_getCode` RPC failure; EOA; `owner()` revert / RPC failure / renounced; pool-data source failures vs empty pools; Pons lock confirmed, locker balance unreadable, zero locker with unreadable PoolManager, GeckoTerminal lookup failure, no launchpad metadata), verify_transfer (ERC-20, native, burn, revert, pending, RPC failure, metadata fallback, precision errors, invalid inputs), Burn Tracer (`audit_burns`: totals + reconciliation + signing, threshold met/missed, zero burns, live mismatch, unreadable zero-address balance, removed logs, incomplete history, unreadable metadata, EOA, invalid inputs, decimals formatting), Sentinel (`test/sentinel.test.mjs`: every token-check and wallet-approval claim's confirmed / failed / unverifiable branch, `owner()` revert vs RPC failure, EOA, `eth_getCode` failure, per-topic scan failure, log cap, history-window cap, malformed / removed / wrong-owner logs, decimals fallback, unlimited boundary 2^255 − 1 vs 2^255, revoked and no-history wallets, failed allowance reads, incomplete scan never reading allowances, invalid inputs rejected before RPC), and the web demo server (`test/web-server.test.mjs`: config parsing; local page/health/validation/caching/verify wiring; visitor limit + `Retry-After`; shared in-flight scans; serial queue, full-queue `503` and refunds; queue-wait timeout; daily cap across visitors via `X-Forwarded-For` with UTC-midnight reset; allowlist; verification limit + cache; saved samples served unchanged with valid attestations; Sentinel page surface, validation, local job wiring + cached reuse, scan error + retry, public quota/cache/allow-list/in-flight join, queue-wait-timeout error job + quota refund; 8 saved samples incl. the two Sentinel Traces).
- `npm test`: 111 offline tests (~1.3s).
- Live Sentinel web verification through the public Worker (27 Dec 2026 ~01:49 UTC): wallet job done in ~4 s (4 confirmed), token job done in ~19 s (3 confirmed / 2 failed / 1 unverifiable), both traces Ed25519-valid; cached repeat `200` with same id; bad input `400`; unknown job `404`; quota 3 → 1 and daily 200 → 198. Headless-Chrome UI check: 13/13 (4 tabs, Sentinel modes, saved Sentinel traces with tables and `/address/` links, light theme, 390 px mobile, live wallet job through the page's polling flow, no console/page errors).
- `npm run smoke`: live test of `inspect_token(MEMORIA)`, `audit_burns(MEMORIA)`, an ERC-20 transfer verification, and a native ETH transfer verification, including attestation checks. It pauses 15s before the burn scan and retries it (up to 3 attempts, 60s apart) if the public RPC rate-limits the scan; a rate-limited scan is reported `unverifiable`, never as a failed claim. (Not updated to run Sentinel yet.)
- `npm run mcp:smoke`: starts the real MCP server over stdio, asserts all five tool names, calls the three Tracer tools through the official SDK client, checks attestations, and checks that invalid input is rejected. Same pause/retry for the burn scan. Sentinel's two MCP tools (`sentinel_token_check`, `sentinel_wallet_approvals`) were verified against mainnet (4663) on 26 Dec 2026 with a separate live SDK client run (real signed Traces, tool names and read-only annotations checked); editing the smoke script to call them too is optional follow-up.
- RPC failures are classified with `isRpcFailure()` (`src/chain.mjs`): if every ERC-20 metadata call fails because of an RPC/transport error, `token_metadata` is `unverifiable` (the contract was not actually tested) rather than `failed`; only reverts/empty results make it `failed`. The same distinction is applied to `contract_exists`, `ownership_renounced`, the pool-data sources behind `liquidity_present`, the Pons locker/lookup reads behind `lp_locked_pons`, and every Sentinel claim — a source failure is never turned into a negative finding about the token or wallet.
- Sample signed Traces from live runs live in `traces/` (ephemeral self-signed keys — verify with `npm run verify-trace -- <file>`): `memoria-trace.json`, `nomad-trace.json`, `erc20-verify-trace.json`, `native-verify-trace.json`, `memoria-burns-trace.json`, `nomad-burns-trace.json`, `sentinel-memoria-token-check.json` (3 confirmed · 2 failed · 1 unverifiable), `sentinel-memoria-wallet-approvals.json` (4 confirmed). All eight are the web demo's saved results (the six original Tracer Traces + the two Sentinel Traces, added 26 Dec 2026 Pacific / 27 Dec UTC).

## 12. Remaining work before 2 January 2027

See [`03-roadmap.md`](03-roadmap.md) for the full phase-by-phase plan, owner split and hard-problems analysis. Summary: publish repo + deploy demo; stable signing key and ERC-8004 testnet identity; run and publish real Traces (including failed/unverifiable examples); collect feedback; freeze on 31 Dec; reveal on 2 Jan. Planned order (set 25 Dec 2026): Tracer → ANDTRINX token (only when the readiness gate is cleared, no date promised) → specialised agents. Sentinel v0.1 (two one-shot RPC checks) was built early on 26 Dec 2026 at the owner's request and its Sentinel tab is live in the web demo (deployed 27 Dec UTC); its monitoring/alert features and the other agents remain planned. Not on the list: token deployment before the gate, presale, airdrop, points, contracts holding funds.
