# Andtrinx — Tracer v0.1

**Proof, not promises.** Andtrinx is a verifiable-work layer for AI agents on Robinhood Chain. The first product is a **Tracer**: it does real, read-only on-chain diligence and returns a **Trace** where every claim has a status, an answer, evidence and a source.

> **Status: 24 December 2026 — working code, not a token launch.**
> Tracer v0.1 is built and tested against live Robinhood Chain data. No token is deployed. No contracts hold funds. No wallet or paid API key is required.
> Public product reveal target: **2 January 2027**. Token launch: only if and when contracts, legal review, liquidity and security are genuinely ready.

---

## What is real today

| Component | Status | Notes |
|---|---|---|
| `inspect_token` Tracer | **Working** | Live against Robinhood Chain mainnet (4663) |
| `verify_transfer` Tracer | **Working** | Native ETH and ERC-20 payments / burn claims |
| Trace format + statuses | **Working** | `planned / attempted / confirmed / failed / unverifiable` |
| Trace attestation | **Working** | Ed25519 signature + SHA-256 payload hash; self-signed by default (see below) |
| CLI | **Working** | `npm run trace`, `npm run inspect`, `npm run verify`, `npm run verify-trace` |
| MCP server | **Working** | `npm run mcp` — give any MCP-capable agent the Tracer |
| Local web demo | **Working** | `npm run web` → http://127.0.0.1:8787 |
| Offline tests | **Passing** | `npm test` — 40 tests, ~0.3s, no network |
| Live smoke test | **Passing** | `npm run smoke` (hits real RPC + market APIs) |
| MCP smoke test | **Passing** | `npm run mcp:smoke` (real stdio MCP client calls both tools) |
| Public website / domain | Not deployed | Use the local demo; free-host deploy is on the Jan 2 checklist |
| ERC-8004 on-chain identity | Not registered | Next step on Robinhood Chain testnet (46630) |
| `$ANDRX` token / contracts | **Not deployed** | No presale, no airdrop, no points, no promises |

---

## Quickstart (free — no API keys)

Requirements: **Node.js 20+** (developed on Node 24). Everything uses Node's built-in `fetch` and BigInt.

```bash
cd andtrinx
npm install          # only two dependencies, for the MCP server
npm test             # offline unit tests (~0.3s, 40 tests)
npm run smoke        # live end-to-end test (network; ~20–60s)
npm run mcp:smoke    # live MCP client test over stdio (~35s)
npm run trace        # inspect MEMORIA live
npm run web          # local demo at http://127.0.0.1:8787
```

---

## Use it

### 1. CLI

```bash
# Inspect a token (human-readable Trace)
npm run inspect -- 0xc84b411cae3b86eec20e9699256be7c43b17bd35

# Save the signed Trace as JSON
node src/cli.mjs inspect 0x14c0a77e792f6c9818888630e95c50cf3b48c979 --out traces/nomad-trace.json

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

# Verify a saved Trace's attestation
npm run verify-trace -- traces/memoria-trace.json
```

Useful options: `--json` prints raw JSON; `--out <file>` writes the Trace JSON; `--no-sign` skips signing.

### 2. MCP server (plug the Tracer into any MCP client)

```bash
npm run mcp
```

The server speaks MCP over stdio and exposes two read-only tools: `inspect_token` and `verify_transfer`. Example client configuration (use an absolute path; on Windows, forward slashes work):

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

### 3. Local web demo

```bash
npm run web
# http://127.0.0.1:8787
```

The page calls the same Tracer code through two read-only endpoints:

- `GET /api/inspect?address=0x…`
- `POST /api/verify` with `{ "txHash": "0x…", "recipient": "0x…", "token": "0x…", "minAmount": "…" }`
- `GET /api/health`

Completed inspections are cached in memory for 30 seconds. Set `PORT` / `HOST` to change the bind address. The UI is a single self-contained HTML file with no external fonts, CDNs or trackers.

---

## The two tools

### `inspect_token` — on-chain diligence

For a token address on Robinhood Chain (4663), Tracer records these claims:

| Claim id | Question | How it is checked |
|---|---|---|
| `contract_exists` | Does the address contain contract bytecode? | `eth_getCode` |
| `token_metadata` | Is there readable ERC-20 `name`, `symbol`, `decimals`, `totalSupply`? | `eth_call` |
| `ownership_renounced` | Does `owner()` return the zero address? | `eth_call`; a revert is reported `unverifiable`, never guessed |
| `liquidity_present` | Is there a live pool with reported reserves? | GeckoTerminal + DexScreener free APIs |
| `lp_locked_pons` | Did the token graduate on Pons, with liquidity held under the documented Pons lock? | GeckoTerminal launchpad metadata + on-chain balances of the Pons launch locker and Uniswap v4 PoolManager |
| `top10_concentration` | Do the top 10 non-pool, non-locker holders control **less than 25%** of supply? | Full Transfer-log reconstruction, reconciled against `totalSupply()` and live `balanceOf()` calls |

**Holder scan details**

- Scans ERC-20 `Transfer` logs in 10M-block chunks from the latest block back to **block 0** (the public RPC caps each `eth_getLogs` at 10M blocks and 10,000 logs).
- Dense ranges are split automatically in half when the RPC reports the 10,000-log limit.
- Refuses to report concentration (`unverifiable`) if logs exceed the safety caps, full history is not reached, log-derived balances do not sum to `totalSupply()`, or a live `balanceOf()` disagrees with the log-derived balance.
- Excludes and reports separately: **Uniswap v4 PoolManager** `0x8366a39c…43e40951` (pool liquidity, not a wallet), **Pons launch locker** `0x267444d0…574952` (locked supply, 4/49 at graduation), the **zero address**, and the **dead address** `0x…dEaD`.

**LP-lock honesty:** `lp_locked_pons` is `confirmed` only when GeckoTerminal reports completed Pons graduation **and** the documented Pons launch locker actually holds a token balance. Tracer does not audit locker bytecode; permanence is per Pons documentation. This is stated in every Trace's limitations.

### `verify_transfer` — payments and burns

Inputs: `txHash`, optional `recipient`, optional `token` (omit for native ETH), optional `minAmount` (human units).

Claims produced:

- `tx_confirmed` — receipt exists, block included, status success (`failed` if reverted, `unverifiable` if no receipt yet).
- `transfer_observed` — at least one matching asset transfer exists in the transaction.
- `recipient_received` — the claimed recipient actually received the asset (zero / dead address = burn check).
- `min_amount_received` — observed amount is at least `minAmount` (only when provided).

Native ETH checks inspect the top-level transaction value and recipient. ERC-20 checks sum `Transfer` events emitted by the specified token contract in the receipt. Internal transfers and bridge messages are **not** inspected — this is stated in the Trace limitations.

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

---

## Attestation — what signing does and does not prove

Every Trace is hashed with SHA-256 over a canonical JSON encoding and signed with Ed25519. The signature and public key are stored in `trace.attestation`.

- **By default** a fresh ephemeral keypair is generated per process. The Trace is genuinely signed and tamper-evident, but `attestation.signer.identity` says `self-signed (ephemeral key; no on-chain identity bound)`.
- **Stable key:** run `npm run keygen`, then set `ANDRINX_TRACE_PRIVATE_KEY` to the printed PKCS8 PEM. The same key fingerprint will then appear in every Trace. Keep it secret.
- **Verify:** `npm run verify-trace -- <trace.json>` recomputes the payload hash and checks the signature. Changing any field invalidates it.
- **What it does not prove:** who controls the key. Binding the signing key to an ERC-8004 agent identity is a separate, not-yet-done step. Until then, do not describe a Trace as "identity-verified".

---

## What Tracer v0.1 does **not** do

- No token, presale, airdrop or points.
- No wallet connection, no private-key handling, no contracts holding funds, no checkout or purchasing.
- Not a security audit; no assessment of team intent, roadmap, social claims, off-chain promises or code beyond the listed checks.
- No LLM API required: the checks are deterministic reads and arithmetic. Nothing is "AI magic".
- No invented metrics, partnerships or users. If a check cannot run, it is reported `unverifiable`.

---

## Cost — genuinely $0 to run

| Need | Free option used here | Paid alternative (not required) |
|---|---|---|
| Chain reads | Public RPC `https://rpc.mainnet.chain.robinhood.com` | Alchemy / QuickNode / Chainstack (optional via `ANDRINX_RPC_URL`) |
| Market data | Keyless GeckoTerminal + DexScreener APIs | Paid market-data APIs |
| LLM | None needed | Any LLM can call the MCP tools, but the checks are deterministic |
| Web demo | Local Node server, zero dependencies | Free static/Node hosting tiers or a Cloudflare quick tunnel |
| Signing | Local Ed25519 key | None |
| Testing | `npm test` offline; `npm run smoke` live | None |

Known free-tier constraints: the public RPC allows at most 10M blocks and 10,000 logs per `eth_getLogs` call and is rate-limited; GeckoTerminal's keyless API is rate-limited (Tracer caches responses for 60s per process). An inspection typically takes **15–40 seconds** on the public RPC because the holder scan walks the token's full history.

Environment variables (all optional — see [`.env.example`](.env.example); the project does not load `.env` automatically):

| Variable | Purpose |
|---|---|
| `ANDRINX_RPC_URL` | Use a different Robinhood Chain RPC |
| `ANDRINX_TRACE_PRIVATE_KEY` | Stable Ed25519 PKCS8 PEM for signing (supports `\n` escapes) |
| `ANDRINX_SIGNER_IDENTITY` | Human note stored in `attestation.signer.identity` |
| `ANDRINX_DISABLE_SIGNING=1` | Disable signing in the MCP server |
| `PORT` / `HOST` | Web demo bind address (default `127.0.0.1:8787`) |

---

## Roadmap to 2 January 2027

**Done (24 Dec 2026):** narrative, X launch copy, working Tracer (`inspect_token`, `verify_transfer`), Trace format, attestation, CLI, MCP server, local web demo, offline tests, live smoke test, sample Traces.

**Before reveal:** publish repo + commit history; deploy the web demo on a free host/domain; create X account and pin launch thread; run and publish several real Traces; register the Tracer's signing key/identity on ERC-8004 testnet (46630); collect feedback from Robinhood Chain traders; tighten copy and docs.

**After real usage:** measure cost per completed report and willingness to pay; add x402/USDG paid tier; publish aggregate activity (counts, statuses, tx hashes only); consider external integrators.

**Token rule:** `$ANDRX` is **not deployed** and may never be. A launch requires real usage, legal review, audited contracts (if any hold funds), liquidity arrangements and security checks. The date never overrides that. Candidate roles only — not promises — are described in [`docs/01-narrative.md`](docs/01-narrative.md).

---

## Repository layout

```
andtrinx/
├─ src/
│  ├─ chain.mjs              RPC, ABI helpers, free market-data clients, known addresses
│  ├─ cli.mjs                inspect / verify / verify-trace CLI
│  ├─ mcp-server.mjs         MCP stdio server (inspect_token, verify_transfer)
│  ├─ web-server.mjs         zero-dependency local demo server
│  └─ tracer/
│     ├─ trace.mjs           Trace model + status rules + renderer
│     ├─ attest.mjs          canonical JSON, SHA-256 digest, Ed25519 sign/verify
│     ├─ inspect.mjs         inspect_token + holder reconstruction
│     └─ verify.mjs          verify_transfer
├─ web/index.html            self-contained demo UI
├─ test/                     offline unit tests + live smoke + MCP smoke
├─ scripts/keygen.mjs        generate a stable Ed25519 signing key
├─ docs/                     narrative, Tracer architecture, print HTML
├─ brand/                    X launch copy
├─ traces/                   sample signed Traces from live runs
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
