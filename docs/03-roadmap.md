# Andtrinx Roadmap & Hard Problems

> Status: 25 December 2026. Companion to [`01-narrative.md`](01-narrative.md) and
> [`02-tracer.md`](02-tracer.md). If code and this document disagree, code in `src/` wins.
> Public reveal target: **2 January 2027**. Nothing here overrides the honesty rules:
> no invented numbers, no promised price/yield/buybacks, no "launch" claim without the thing being live.

---

## 1. Where Andtrinx actually is today (25 Dec 2026)

**Built, tested, and live against Robinhood Chain mainnet (4663):**

| What | Evidence |
|---|---|
| Tracer v0.1 — `inspect_token` | 6 claims per token; holder balances rebuilt from full Transfer history and reconciled with `totalSupply()` + live `balanceOf()`; live Traces for MEMORIA and NOMAD in `traces/` |
| Tracer v0.1 — `verify_transfer` | Native ETH and ERC-20 payment/burn verification; live Traces in `traces/` |
| Burn Tracer (agent #2) — `audit_burns` | Full-history reconstruction of supply sent to `0x0` / `0xdead`, reconciled with live `balanceOf()`, optional claimed-minimum-burn test; live Traces in `traces/` |
| Trace format + attestation | `planned / attempted / confirmed / failed / unverifiable`; Ed25519 signature over SHA-256 of canonical JSON; `verify-trace` detects tampering |
| Interfaces | CLI (`inspect`, `burns`, `verify`, `verify-trace`), MCP server (3 tools), local web demo (3 tabs, zero dependencies) |
| Tests | 64 offline unit tests (`npm test`), live smoke (`npm run smoke`), live MCP smoke (`npm run mcp:smoke`) |
| Shared scanner | `src/tracer/scan.mjs` — full-history `eth_getLogs` walk with adaptive splitting, caps, capped exponential retry/backoff |

**Not built (do not claim as existing):**

- Token contract, supply/treasury design, liquidity, presale, airdrop, points — **nothing deployed**.
- Public website/domain, public GitHub repo, X account assets beyond the local brand kit.
- ERC-8004 on-chain identity for any signing key (currently ephemeral self-signed keys by default).
- Any other Tracer/agent: no research agent, no automation/alerts, no task network, no bounties, no marketplace, no user-created agents, no LLM-driven agents.
- Paid tier (x402/USDG), hosted API, SLA.

---

## 2. What will prove difficult (honest list)

Ordered roughly by how likely each is to kill the project.

### 2.1 Distribution and attention — the hardest problem, and it is not code

Shipping working code does not create users. There is no audience yet, no marketing budget, and no bought engagement (no "boost" apps, no fake followers). The Robinhood Chain community already has diligence tools (HEY Research, BeforeApe, Larpcheck, PocketCoin, FomoLens), so "another tool" gets ignored unless it is **visibly different** and **useful on a real question** someone is already asking.

- **What makes it survivable:** post real Traces (not hype), answer real token questions with them, make every claim independently checkable, and let people run the tool themselves for free. One genuinely useful audit seen by 200 right people beats 10,000 impressions.
- **What will not work:** posting generic "AI + crypto + token" threads and expecting usage; we should not pretend otherwise.

### 2.2 Reliable data at $0

The entire free stack has sharp edges we already hit in practice:

- Public RPC: max 10M blocks per `eth_getLogs` query, max 10,000 logs per query, no historical `eth_getCode`, and **aggressive HTTP 429 rate limits** (running two full-history scans concurrently gets both rejected; back-to-back scans in one smoke run can exhaust the window, and `eth_call`/`eth_getLogs` can be throttled independently).
- Blockscout explorer API returns 403 to server-side requests — we do not depend on it.
- GeckoTerminal / DexScreener keyless APIs are rate-limited and can disagree; market figures are cached 60s.
- Full-history scans cost 15–17 `eth_getLogs` calls for a plain Transfer scan (and up to ~30 in Burn Tracer's filtered fallback for dense tokens). On the public RPC they take **15–45 seconds** per token when responsive — measured 19s for MEMORIA and 22s for NOMAD after the plain-scan-first change — and **several minutes under heavy 429 throttling** (the earlier 30-query NOMAD burn audit took about 7 minutes on 25 Dec 2026). That is acceptable for a demo and bad for a product.
- **Mitigation now:** shared scanner, plain-scan-first burn audit (filtered per-burn-address scans only as a fallback for dense tokens), recursive splitting for dense ranges, capped exponential backoff that also retries JSON-RPC-level throttling, 30s web cache, and honest `unverifiable` instead of guesses (RPC failures during metadata reads are `unverifiable`, not `failed`).
- **Mitigation later (costs money):** dedicated archive RPC or self-hosted indexer for fast reads; only when usage justifies paying for it.

### 2.3 Identity and trust in signatures

Today a Trace is signed with an **ephemeral per-process key** (or a key in an env var) and the signer identity says "no on-chain identity bound". That is tamper-evident but it does **not** prove who signed.

- Needs: a stable signing key held safely (secret), then binding it to an **ERC-8004** agent identity on Robinhood Chain testnet (46630) / mainnet — which requires a wallet and a little gas.
- Until that is done, public copy must say "self-signed" and never "identity-verified".

### 2.4 Correctness across weird tokens

Real tokens are non-standard: rebasing, reflections, fee-on-transfer, proxies, custom `burn()` events that do not send to `0x0`, privileged mint/rescue roles. A confident wrong answer is worse than "unverifiable".

- Current guards: every holder/burn figure is reconciled against `totalSupply()` and live `balanceOf()`; mismatches become `unverifiable`; remints after a burn are not detectable from current state alone and are stated in limitations.
- Hard part: expanding claims (proxy upgradeability, unlock schedules, fee detection) without silently lowering the evidence bar. Each new claim needs tests against real counterexamples, not just happy-path tokens.

### 2.5 Scope creep: the narrative promises an ecosystem, the code has two agents

The current brand narrative lists AI agents, automation, research and real task execution. Each of those is a product-sized project. Shipping one Tracer that works and is used is worth more than five half-built agents with impressive READMEs.

- **Rule:** one agent at a time, each must ship with tests, a live sample Trace, docs and limitations before the next begins.
- **Freeze features before 31 Dec 2026** so the reveal shows only things that work.

### 2.6 The token

An honest token launch is not a copy-paste. It needs a real utility design (what the token is actually used for), supply/treasury transparency, legal review (securities, consumer protection, marketing rules), a security review/audit of contracts, liquidity arrangements, a launch mechanism (Pons V2 was the only candidate), and protection against ticker/contract squatters.

- As of 25 Dec 2026: **none of this exists** — no contract, no audit, no legal review, no liquidity.
- With $0 and 8 days, a Jan 2 token launch cannot be done honestly. Rushing it would break the core promise of the project.
- **Rule:** no public ticker/contract address until a real contract is deployed; the date never overrides readiness. The token gate is in §5.

### 2.7 Sustainability (money and time)

Free hosting, free RPC and free APIs are fine for the demo, not for a service. A single founder also has limited hours; over-promising scope causes burnout and broken dates.

- Path: keep the $0 stack for the reveal, measure real usage, and only then add a small paid tier (e.g. USDG via x402) or paid RPC when the demand is proven. No treasury-funded spending before a treasury exists.

### 2.8 LLM agents: expensive and prone to confident nonsense

Adding a language model "brain" costs API money per call and can invent facts. Tracers are deliberately deterministic; an LLM is optional orchestration through the MCP server, not the source of truth.

- If a research agent is ever added (Phase 4+), its output must still be a Trace with evidence for every checkable claim, and it must be labeled as an LLM-assisted step.

---

## 3. Roadmap

### Phase 0 — Foundation (done: 24–25 Dec 2026)

Narrative and brand kit; Tracer v0.1 (`inspect_token`, `verify_transfer`); Burn Tracer (`audit_burns`); shared scanner; CLI; MCP server; local web demo; 64 offline tests; live smoke tests; sample signed Traces; roadmap and docs.

### Phase 1 — Pre-reveal hardening (26–31 Dec 2026)

| Date | Work | Needs |
|---|---|---|
| 26 Dec | Docs and copy synced; full offline + live smoke tests green; browser test of the 3-tab demo; commit everything | assistant |
| 27 Dec | Publish repo on GitHub (clean history, MIT licence, README); deploy the web demo on a free host and confirm it works from another network | user accounts (GitHub, host); assistant supports deploy |
| 28 Dec | Generate a stable signing key; register it / the agent on ERC-8004 testnet (46630); record the real identity or state clearly that it is not registered | user wallet + a little testnet ETH |
| 29 Dec | Run both Tracers on 3–5 real Robinhood Chain tokens (include at least one `failed` and one `unverifiable` example); save Traces; draft short "how to verify a Trace" post | assistant runs, user posts |
| 30 Dec | Collect feedback from real traders/builders; fix bugs only; no new features | user |
| 31 Dec | Freeze. Final checklist: every public link live, every claim checkable, every X post ≤280 chars, no token promise without readiness | user + assistant |
| 1 Jan | Buffer / rest; no launches on holidays | — |

### Phase 2 — Public reveal (2 Jan 2027)

- Publish the pinned launch thread with links to the live site, repo and real Traces.
- Demonstrate a live audit; publish what exists and what does not (status table from README).
- Answer questions with Traces, not adjectives.
- **Do not** claim a token launch, listing, price, airdrop or points on Jan 2.

### Phase 3 — Prove usage (3–31 Jan 2027)

- Free hosted demo with rate limiting and uptime monitoring.
- Publish aggregate, verifiable activity only (number of Traces generated, status breakdown, links to example evidence); never invented user numbers.
- Track cost per report and what people actually ask to audit.
- Weekly feedback loop; decide the next agent from demand.
- If hosting/usage costs appear, evaluate a small USDG/x402 paid tier (no token required).

### Phase 4 — Next Tracers (Feb 2027+, only after Phase 3 feedback)

Candidates, easiest and most deterministic first — **none are built yet**:

1. **Liquidity Watch Tracer** — track pool/locker balances and lock-address changes for a token over time; flags when locked liquidity or a pool position moves.
2. **Holder Delta Tracer** — compare top-holder balances between two blocks (the scanner already rebuilds balances from full history); shows accumulation/distribution changes.
3. **Deployer & Funding Trace** — where the deployer wallet was funded from and what else it deployed, strictly from on-chain data.
4. **Claim Checker** — takes a project's specific numeric claims ("1% burned", "2-year LP lock") and maps each to the matching Tracer check; unresolvable claims stay `unverifiable`.
5. **Scheduled audits / alerts** — re-run selected Traces on a schedule and publish diffs (needs hosting/cron, still no LLM required).
6. **LLM research assistant** — optional orchestration over MCP tools with every checkable claim backed by a Trace; costs API money, so last.
7. **Task/bounty network, user-created agents, x402/USDG payments** — only after real usage and legal clarity; this is where the original "task-execution network" narrative would actually begin.

Each of the above needs: tests (offline), a live sample Trace, documented limitations, and a public statement of what it cannot see.

### Phase 5 — Token (gated; no date promise)

Only when the §5 gate is cleared. Candidate roles remain candidates, not promises (from `docs/01-narrative.md` §5): paying for tasks/bounties, minting/crediting Traces, escrow staking, treasury-funded verifier bounties. Never promised: price appreciation, yield, revenue share, scheduled buybacks, or that burns raise price.

---

## 4. Immediate next actions (owner split)

**User:**
1. Create/choose GitHub remote and push the local repo (or authorize assistant to prepare commands for you to authenticate).
2. Choose free hosting for the web demo (or a tunnel) and a domain if any.
3. Provide a wallet for ERC-8004 testnet registration (small testnet ETH for gas).
4. Confirm the public wording on the token: "planned with no date promise" vs any specific claim — before more public posts.
5. Post only live links; keep every post ≤280 chars (no blue tick).

**Assistant:**
1. Keep tests, docs and Traces in sync; support deployment/hosting; run live audits for sample tokens.
2. Fix any bug or counterexample found during feedback, with regression tests.
3. Prepare the ERC-8004 registration script/instructions once a wallet is available.

---

## 5. Token gate (all must be true before any public launch claim)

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

## 6. Anti-goals (what we refuse to do)

- Buy followers, engagement, or "boosts"; fabricate metrics, users, partnerships, revenue or audits.
- Promise price, yield, buybacks, burns-as-price-support, or "guaranteed" anything.
- Announce a token contract/ticker before it exists or launch a token to satisfy a date.
- Ship a claim without a source, timestamp and status.
- Build a generic chatbot, or contracts holding user funds for Jan 2.
- Hide failures: `failed` and `unverifiable` findings are part of the product.
