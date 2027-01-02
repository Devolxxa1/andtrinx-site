# Andtrinx — Founding Narrative (v1)

> Status: working document. This is the single source of truth for brand, product scope,
> and what we are allowed to say publicly. Everything else (website, X, litepaper, docs)
> is derived from this file. If a claim is not in here, we do not make it.

---

## 1. Identity

- **Name:** Andtrinx
- **Ticker (reserved, not yet deployed):** $ANDRX
- **Chain:** Robinhood Chain (chain ID 4663; testnet 46630; ETH gas; USDG stablecoin)
- **Launchpad (only if/when a token is justified):** Pons V2
- **Category:** AI task-execution network — verifiable on-chain work for agents
- **One-liner:** Andtrinx is an AI task-execution network where every completed job ships with a receipt: a signed report and the on-chain evidence to check it.
- **Tagline options:** "Proof, not promises." / "Every agent action, traceable." / "Agents that show their receipts."

**Name meaning (internal, not for marketing copy):** Andtrinx ≈ "and trace" + "matrix" — a network where agent work leaves a trace. `$ANDRX` reads as "And-RX" (receipt).

**Why the name works:** zero exact-name collisions at time of search; unique enough for Fomo's unique name/symbol rule; avoids `$ANDX` (live US trademark by ANDX US in crypto classes), `ANTRIX`/`$ATRX`/`$ANTRX` (existing tokens/validators), and anything `$ANT*` (Anthropic tokenized stock is live and heavily traded on Robinhood Chain).

---

## 2. The problem

AI agents have become excellent at *sounding* finished. They say "done", "checked", "verified", and "sent" without anyone being able to confirm it happened. In crypto this is worse than useless: trading decisions, due-diligence reports and community claims are built on outputs nobody can audit.

On Robinhood Chain alone, traders already pay attention to — and argue over — whether a token's liquidity is locked, who holds the supply, whether claimed payments reached a treasury, whether a "verified builder" actually ships. Today that work is manual, inconsistent, and buried in screenshots.

**Andtrinx exists to make agent work checkable.** Not a chatbot that talks about work. A network where work is executed through real tools, and the result is recorded as confirmed, failed, or unverifiable — with the evidence attached.

---

## 3. What Andtrinx is (plain version)

1. A user or protocol assigns a task with a clear, checkable answer.
2. A **Tracer** (an Andtrinx agent) plans the task, calls the tools needed to answer it, and pulls its facts from live sources (Robinhood Chain RPC, explorer, market data).
3. The result is written as a **Trace**: a signed, timestamped report where every claim links to its source and a transaction hash where one exists.
4. Every step carries an explicit state: `planned` → `attempted` → `confirmed` / `failed` / `unverifiable`. Nothing is ever shown as "done" until a source confirms it.
5. At launch, Andtrinx publishes only aggregate, privacy-preserving activity: task counts, status breakdown, and the public tx hashes that back confirmed results. No personal data, no invented numbers.

**Tracers shipping today:** Tracer v0.1 does on-chain diligence for Robinhood Chain tokens and claims — Pons LP-lock evidence (Pons graduation only), top-10 holder concentration, an `owner()` check, market-data-reported liquidity, and whether a claimed payment or burn transaction actually landed at the stated address. **Burn Tracer** is a function inside Tracer (not a separate agent) that audits a token's burned supply from full Transfer history — how much sits at `0x0` / `0xdead`, reconciled against live `balanceOf()`, with an optional minimum-burned threshold to test a claim. **Sentinel v0.1** (agent #2, built 26 Dec 2026; CLI + MCP + its own separate standalone demo built and verified locally 27 Dec 2026 UTC, not deployed yet — never merged into the Tracer web demo) adds two one-shot RPC checks: a token security-surface check (bytecode, mints from `0x0`, `owner()` status, standard ownership and pause events) and one wallet's ERC-20 approvals on one token (outstanding and unlimited allowances). It is not an audit, reads no verified source or ABI, and does not monitor or alert yet. The capability audit in [`03-roadmap.md`](03-roadmap.md) §2 records which parts are implemented, partial or planned.

Everything else is planned, not built. **Order (set 25 Dec 2026): Tracer first, then the ANDTRINX token (only once the readiness gate in [`03-roadmap.md`](03-roadmap.md) is cleared), then the specialised agents** — Liquidity Guard, Holder Delta, Deployer & Funding Trace, Claim Checker, Pulse, Sentinel. Sentinel v0.1 (two one-shot checks) was built early at the owner's request on 26 Dec 2026, and its own separate demo was built and verified locally on 27 Dec 2026 UTC (not deployed yet); its monitoring and alert features and the other five agents are still planned. The broader task network, user-created agents and paid bounties come later. No token launch date is promised, and no ticker or contract address is announced before a real contract exists.

---

## 4. Why now / why this chain

- **Robinhood Chain** (Arbitrum L2 on Ethereum, ETH gas, Blockscout explorer) has a live, fast-growing token ecosystem with a real due-diligence culture (HEY Research, BeforeApe, Larpcheck, PocketCoin, FomoLens).
- The infrastructure for verifiable agents already exists here: **ERC-8004** identity/reputation registries, **x402 + USDG** payments, **Memoria** signed memory, **TOLLA** payment gateways, **AIDEN** agent directories.
- **What we learned from NOMAD and MEMORIA:** shipped code + on-chain receipts + verifiable payments created attention, but tiny paid usage (~380K $MEMORIA in early payments) and ~2.45 ETH of creator fees moved out showed that payment-only utility is not enough. Demand must come from people needing the work done.

---

## 5. The token question (honest version)

**Tracer first, then the ANDTRINX token, then the specialised agents (set 25 Dec 2026).** Andtrinx works without a token, and the token must earn its place: it is planned to launch **after Tracer** is live and proven, and only once the readiness gate in [`03-roadmap.md`](03-roadmap.md) §8 is cleared. No launch date is promised; contracts, legal review, liquidity and security come before any announcement, and no ticker or contract address is published before a real contract is deployed. The specialised agents follow after the token.

Candidate role for `$ANDRX` — only after real usage and only with legal/security review:

- **Post a task / bounty** in `$ANDRX` (optionally alongside USDG via x402).
- **Mint a Tracer** for a fixed fee, modelled on NOMAD's published design: $5 in token, **20% burned, 80% treasury**. Not yet a promise — a candidate.
- **Pay for signed Traces / credits**; basic public checks stay free or USDG-priced.
- **Stake for task escrow**, refunded on confirmed completion.
- **Treasury-funded developer bounties** for new verifiers/tools, each payout published as a tx hash.

Not promised, ever: price appreciation, staking yield, revenue share, buybacks on a schedule, or that burns raise price.

---

## 6. Principles (non-negotiable)

- No fake AI activity. No fake users. No fabricated transactions, revenue, or partnerships.
- No product claim without a source, a timestamp, and a status.
- Basic functionality stays usable without holding a token.
- Purchases, transfers and any spend require explicit user approval and enforced caps.
- A burn is permanent supply removal, not a demand mechanism. Treasury, revenue, liquidity and volume are always reported separately.
- Nothing ships as "verified" because we say so — if a check cannot run, it is reported as `unverifiable`, not passed.

---

## 7. What ships on January 2, 2027 (product reveal — not a token promise)

**In scope**
- Public website with the Andtrinx narrative, Tracer demo, docs, and status legend.
- One Tracer with functions: token diligence, payment/burn verification and the Burn Tracer burned-supply audit, exposed via CLI, MCP server + simple web demo.
- Free read-only demo key anyone can test without a wallet.
- Trace format with `planned / attempted / confirmed / failed / unverifiable` states and source/tx-hash evidence.
- Public repo (licence, README, tests, real commit history).
- ERC-8004 agent identity on Robinhood Chain testnet (46630).
- X account, pinned thread, public roadmap with what is and isn't done.

**Out of scope for Jan 2**
- Token deployment, presale, airdrop, points.
- Contracts holding user funds. Any checkout or purchasing.
- A general-purpose task marketplace, user-created agents, bounties.
- Discord/community management, paid marketing.

**Token launch rule:** the ANDTRINX token is planned after Tracer, and launches only once contracts, legal review, liquidity arrangements and security checks are genuinely ready. No launch date is promised; the date never overrides readiness. Jan 2 is a product reveal, not a token launch.

---

## 8. Copy guidelines

**We say:** Tracer, Trace, receipt, evidence, status, source, timestamp, confirmed, unverifiable, planned.
**We never say:** "guaranteed", "risk-free", "audited" (unless it is), "partnership" (unless signed), "autonomous profit", "AI that never fails", "verified" for unverified checks, or any price/target talk.

**X bio (draft)**
> Verifiable work layer for AI agents. Tracers do real on-chain research and show their receipts. Built on Robinhood Chain. Product reveal Jan 2, 2027.

**60-second pitch**
> AI agents say "done" and nobody checks. Andtrinx is a task-execution network for verifiable work: a Tracer runs real on-chain diligence for Robinhood Chain tokens, and returns a signed Trace where every claim has a source and a tx hash — marked confirmed, failed, or unverifiable. Free to test. Tracer first; the token comes after, when it earns it, then more agents.

**Pinned thread (draft)**
1. Introducing Andtrinx — the verifiable work layer for AI agents, built on Robinhood Chain. Product reveal Jan 2, 2027.
2. The problem: agents say "done" without proof. In crypto that's how people get hurt.
3. What a Tracer does: runs real checks through real tools — LP lock, holder spread, owner permissions, whether a claimed payment actually landed.
4. Every Trace ships with a status: planned, attempted, confirmed, failed, or unverifiable — plus the evidence. No source, no claim.
5. What we're shipping Jan 2 (and what we're not): free Tracer demo, public repo, docs. No token on Jan 2 — Tracer first, the token after when it's ready. No promises. Everything verifiable in the repo.

---

## 9. Open items

- Final PFP/cover description (to confirm visual identity fits "trace / receipt" — pending a text description or a vision-capable model review).
- Confirm `andtrinx.xyz` / `.com`, `@andtrinx`, GitHub org; run USPTO Classes 9/36/42/35 check before spending on branding.
- Re-check Pons/Fomo ticker collision on launch day.
- Lock the 9-day schedule and assign each task.
