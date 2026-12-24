# Tracer v0.1 — Architecture & Operations

> Companion to [`01-narrative.md`](01-narrative.md). This document describes what is actually implemented, how each claim is produced, and where the edges are. If code and docs disagree, the code in `src/` is the truth and this file should be fixed.

## 1. Shape

```
CLI (src/cli.mjs) ─┐
MCP server ────────┼──► inspectToken()  ──► Trace (claims) ──► attestTrace() ──► signed Trace
Web demo ──────────┘    verifyTransfer()        │
                                                ├── chain.mjs  (RPC, ABI, market APIs, known addresses)
                                                └── trace.mjs  (model, status rules, renderer)
```

No database, no backend service, no wallet, no LLM call. Every run is a fresh deterministic read of live sources. Market responses are cached in-process for 60 seconds; the web server caches completed token inspections for 30 seconds (in-flight requests are shared).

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

## 3. `inspect_token` (`src/tracer/inspect.mjs`)

Order of checks:

1. **Contract bytecode** — `eth_getCode`. If the address is an EOA, the Trace stops after this claim. If the RPC call itself fails, the claim is `unverifiable`.
2. **ERC-20 metadata** — `name()`, `symbol()`, `decimals()`, `totalSupply()` in parallel. All four readable → `confirmed`; none → `failed`; partial → `unverifiable`. Dynamic strings and bytes32 names/symbols are both decoded.
3. **Ownership** — `owner()`. Zero address → `confirmed` (renounced). Non-zero → `failed` (active owner). Revert → `unverifiable`; the Tracer does not guess that a missing `owner()` means renounced.
4. **Market data** — GeckoTerminal token endpoint, GeckoTerminal pools endpoint, DexScreener token endpoint in parallel. Each source is kept separate in evidence; numbers are never blended. At least one live pool with positive reported reserve → `confirmed`; sources replied but no live pool → `failed`; every source failed → `unverifiable`.
5. **Pons graduation / LP lock** — reads GeckoTerminal `launchpad_details`, plus `balanceOf` at the Pons launch locker and Uniswap v4 PoolManager. Confirmed only if graduation is reported completed **and** the locker holds a positive balance. GeckoTerminal metadata missing → `unverifiable`. Locker bytecode is not audited; this limitation is always attached.
6. **Top-10 concentration** — see below.

### 3.1 Holder reconstruction

Inputs: token address and `totalSupplyRaw` from `totalSupply()`.

1. Get latest block `L`.
2. Walk backwards in logical chunks of `10,000,000` blocks (`[max(0, end-9,999,999), end]`) until block 0 is included. The public RPC rejects wider ranges.
3. Each chunk is fetched with `eth_getLogs({ address: token, topics: [Transfer] })`. If the RPC rejects the range because it matches more than 10,000 logs, split the range in half recursively. Abort as `unverifiable` if:
   - more than **30,000** Transfer logs are found, or
   - more than **120** RPC queries are needed, or
   - block 0 is not reached within **20** logical chunks (about 200M blocks).
4. Apply every non-removed log: `balance[from] -= value`, `balance[to] += value`. Mint logs have `from = 0x0`, so the zero address carries the negative of supply.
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

On the keyless public RPC a MEMORIA inspection takes roughly 15–40 seconds (most of it in 15 `eth_getLogs` calls). The web demo caches completed inspections for 30 seconds. A dedicated archive RPC via `ANDRINX_RPC_URL` would be faster and is the first scaling step, but is not required.

## 4. `verify_transfer` (`src/tracer/verify.mjs`)

Inputs: `txHash`, optional `recipient`, optional `token`, optional `minAmount`.

1. Fetch transaction and receipt in parallel.
2. No receipt → `tx_confirmed` is `unverifiable` (pending/unknown/RPC failure); dependent claims are also `unverifiable`.
3. Receipt status `0x0` (reverted) → `tx_confirmed` is `failed`; transfer, recipient and minimum claims are `failed` with "reverted" answers.
4. Success:
   - **Native (no `token`)**: uses `tx.value` and top-level `tx.to`. `transfer_observed` is `confirmed` if value > 0. `recipient_received` requires `tx.to == recipient` and value > 0. `min_amount_received` compares the matched amount with `parseUnits(minAmount, 18)`.
   - **ERC-20 (`token` given)**: reads `symbol()` and `decimals()` (defaults to 18 with a limitation if unreadable). Parses `Transfer` logs from that token contract only: `topics[1]` → from, `topics[2]` → to, `data` → value. Sums transfers to `recipient` (or all transfers of the token when no recipient is given). `recipient_received` requires a positive sum. `min_amount_received` compares using the token's decimals. Zero and dead addresses are described as burn addresses.

Amounts are always reported as exact raw integer strings plus human-formatted decimal strings. `minAmount` with more decimal places than the token supports produces an `unverifiable` claim, not a crash.

Not covered: internal ETH transfers, bridge messages, off-chain payments, or the purpose of a payment. A confirmed transfer proves funds moved to the address; it does not prove what they were for.

## 5. Attestation (`src/tracer/attest.mjs`)

- Canonical JSON: recursively sorted object keys, arrays keep order, `undefined` object properties omitted, no whitespace.
- Payload: the Trace **without** `attestation`. Digest: `sha256(canonicalPayload)` hex.
- Signature: Ed25519 over `canonicalPayload`, base64. `attestation.signer.publicKeyPem` is SPKI PEM; `keyFingerprint` is SHA-256 of the SPKI DER bytes.
- Key selection: `ANDRINX_TRACE_PRIVATE_KEY` (PKCS8 PEM, literal `\n` accepted) if set, otherwise an ephemeral keypair generated for the process.
- `signer.identity` records the truth: ephemeral keys and environment keys without a bound on-chain identity say `no on-chain identity bound`.
- `verifyAttestation()` recomputes the digest, checks key fingerprint and verifies the signature with the embedded public key. Any tampering invalidates the Trace.

Limitation: this is self-signing until the public key is bound to an ERC-8004 identity. Do not market it as identity verification yet.

## 6. Failure behaviour

- Invalid addresses/hashes/amounts are rejected before any RPC call (CLI exits non-zero; MCP returns `isError`).
- RPC or data-source failures during an inspection are captured inside the relevant claim as `unverifiable` with the error in evidence, not thrown as a crash — except invalid input or a failed signature setup, which surface as errors.
- Signing failures do not discard the Trace: it is returned unsigned with a limitation explaining why.
- A Trace can be `completed` while one or more claims are `failed` or `unverifiable`. Consumers must read claim statuses, not just `trace.status`.

## 7. MCP server (`src/mcp-server.mjs`)

- SDK: `@modelcontextprotocol/sdk` 1.x, stdio transport.
- Tools: `inspect_token` (`address`), `verify_transfer` (`txHash`, optional `recipient`, `token`, `minAmount`).
- Each returns human-readable rendering plus the full signed JSON Trace in a text content block.
- Tool annotations mark both as read-only, non-destructive.
- Logs go to stderr only.

## 8. Web demo (`src/web-server.mjs`, `web/index.html`)

- Zero runtime dependencies; Node `http`.
- GET `/` serves the single-file UI; GET `/api/health`; GET `/api/inspect`; POST `/api/verify`.
- Inputs are validated server-side; bodies are capped at 16 KB; static serving is limited to the one HTML file (no path traversal surface).
- Bind address defaults to `127.0.0.1:8787`. For public hosting, put it behind a free host or tunnel and add rate limiting/observability before promoting it widely.

## 9. Verification status

- `npm test`: offline unit tests covering ABI helpers, Trace model, canonicalisation, signing/tamper detection, holder reconstruction (normal, adaptive split, mismatch, scan-window and log-cap failures), and verify_transfer (ERC-20, native, burn, revert, pending, RPC failure, metadata fallback, precision errors, invalid inputs).
- `npm test`: 40 offline tests.
- `npm run smoke`: live test of `inspect_token(MEMORIA)`, an ERC-20 transfer verification, and a native ETH transfer verification, including attestation checks.
- `npm run mcp:smoke`: starts the real MCP server over stdio, lists the tools, calls `verify_transfer` and `inspect_token` through the official SDK client, checks attestations, and checks that invalid input is rejected.
- Sample signed Traces from live runs live in `traces/` (ephemeral self-signed keys — verify with `npm run verify-trace -- <file>`).

## 10. Remaining work before 2 January 2027

1. Publish the repository (public GitHub, clean commit history, README screenshots optional).
2. Deploy the web demo to a free host and attach a domain if available.
3. Create/populate the X account and pin the launch thread; link only live URLs.
4. Register Tracer identity/signing key on ERC-8004 testnet (46630); then mention identity binding accurately.
5. Run the Tracer on several real tokens and publish the Traces (including an `unverifiable` example if one occurs).
6. Collect feedback from Robinhood Chain traders; log what they ask for.
7. Decide whether a paid USDG/x402 tier is justified before considering any token.

Not on the list: token deployment, presale, airdrop, points, contracts holding funds.
