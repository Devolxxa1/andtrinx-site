# Andtrinx — X Thread: "What Tracer Actually Does" (25 Dec 2026)

> Follow-up to the pinned intro thread. That thread introduced Andtrinx and Tracer; this one shows
> **what Tracer actually checks** — with real results from MEMORIA and NOMAD, and the limits spelled out.
> **7 posts total (main + 6 replies).** Every post is under X's 280-character limit (no blue tick needed).

The last post states the plan decided on 25 Dec 2026: **Tracer first → ANDTRINX token → more agents.**
It deliberately has no ticker, no contract, no launch date and no price talk — keep it that way in replies.

---

## 0. Rules before posting

- Post this as a **new thread**. Leave the pinned intro post pinned; this thread is the follow-up. (The
  pinned thread's post 5 says "if one ever launches" — that was the earlier wording. This thread states
  the current plan, Tracer → ANDTRINX token → more agents. Don't edit the old post; use the §5 reply if
  someone asks about the token.)
- **No ticker (`$ANDRX`), no contract address, no token date, no price/buy language, no links** (nothing is
  public yet), no airdrop/points/"earn rewards", no bought engagement or "boost" apps.
- Every post must be **≤280 characters**. The counts below are from the final copy (code points; no emoji,
  no URLs). Check the X counter is green before posting; adding one word or emoji can push a post over 280.
- The `~` before the MEMORIA / NOMAD burn figures marks rounded display numbers for X. Exact values are in
  `traces/memoria-burns-trace.json` and `traces/nomad-burns-trace.json` (see §3).
- Attach **one image per selected post** (main, 1/, 2/, 5/). Alt-text suggestions are in §2.
- Post order: main → reply 1/ → 2/ → 3/ → 4/ → 5/ → 6/. Don't delete and repost for timing.

---

## 1. Thread copy (final, 7 posts)

### MAIN POST (278 chars) — attach `brand/assets/tracer-capabilities-card.jpg`

> You've seen Andtrinx. Here's what Tracer actually does.
>
> 6 checks on Robinhood Chain:
> – burn audit
> – holder distribution
> – LP lock (Pons)
> – owner check
> – liquidity
> – payment verification
>
> Every claim: source, evidence, status. Confirmed, failed or unverifiable. Real runs below.

### 1/ (276 chars) — attach `brand/assets/trace-memoria-burns.jpg`

> 1/ Burn audit.
>
> Claim: "we burned X." Burn Tracer scans every Transfer from block 0, sums transfers to 0x0/0xdead, then checks live balanceOf().
>
> Live runs: MEMORIA ~4,705,385.77 (0.4705% of supply) · NOMAD ~7,278,918.53 (0.7278%).
>
> ERC-20 transfers to those 2 addresses only.

### 2/ (277 chars) — attach `brand/assets/trace-memoria-holders.jpg`

> 2/ Holder distribution.
>
> Rebuilds balances from full Transfer history, checks totalSupply() + live balanceOf(), reports top 10 — minus PoolManager, Pons locker, dead.
>
> MEMORIA 27.9844% · NOMAD 32.1448%. Snapshot; above the 25% test line, so "failed" is a finding, not an error.

### 3/ (268 chars)

> 3/ LP lock (Pons).
>
> Checks GeckoTerminal's Pons graduation data, then reads on-chain balances. For MEMORIA the Pons launch locker holds 8.1632% of supply; Uniswap v4 PoolManager holds 49.8435%.
>
> Pons only. No locker bytecode audit, unlock schedule or LP-NFT check yet.

### 4/ (268 chars)

> 4/ Owner check + liquidity.
>
> Owner: does owner() return 0x0? Yes = renounced, no = active owner, revert/unreadable = unverifiable. owner() only — no proxy, roles or timelock checks.
>
> Liquidity: live pools reported by GeckoTerminal + DexScreener, not on-chain reserves.

### 5/ (271 chars) — attach `brand/assets/trace-native-verify.jpg`

> 5/ Payment verification.
>
> Got a tx hash? Tracer checks the receipt, then native ETH sent or the ERC-20 Transfer logs from the token you name — with optional recipient and minimum.
>
> Example: 0.075 ETH verified against a 0.05 ETH minimum.
>
> No internal transfers or bridges.

### 6/ (274 chars)

> 6/ What's next: Tracer first. Then the ANDTRINX token, once contracts, legal, liquidity and security are ready. Then more agents.
>
> No token date promises. No ticker until a real contract exists.
>
> Tracer isn't a code audit; unsettled checks stay unverifiable, never "passed".

---

## 1b. Alternate main post (pick ONE)

If you prefer a question hook, use this instead of the main post above — **do not post both**.
Attach the same `tracer-capabilities-card.jpg`.

### ALT MAIN (249 chars)

> "What does Tracer actually do?"
>
> 6 checks on Robinhood Chain:
> – burn audit
> – holder distribution
> – LP lock (Pons)
> – owner check
> – liquidity
> – payment verification
>
> Real runs below — and the limits, spelled out. Every claim: source, evidence, status.

The replies 1/–6/ are unchanged.

---

## 2. Images and alt text

| File | Size | Use on | What it is |
|---|---|---|---|
| `brand/assets/tracer-capabilities-card.jpg` | 1600×900 | MAIN (or ALT MAIN) | Overview card: six checks with their scope qualifiers + status legend. Built from `brand/tracer-capabilities-card.html` (local HTML + Chrome headless). |
| `brand/assets/trace-memoria-burns.jpg` | 1140×838 | Reply 1/ | Real saved MEMORIA burn Trace (`traces/memoria-burns-trace.json`), rendered in demo style: 6 confirmed, `burned_supply` claim, exact table, scan stats, reconciliation, limits. |
| `brand/assets/trace-memoria-holders.jpg` | 1140×838 | Reply 2/ | Existing real MEMORIA inspect Trace: `failed` `top10_concentration` (27.9844%), top-10 table, excluded balances (PoolManager 49.8435%, Pons locker 8.1632%). Already used in the intro thread — reuse is fine, or drop the image on 2/ if you want only new visuals. |
| `brand/assets/trace-native-verify.jpg` | 1140×838 | Reply 5/ | Real saved native ETH verification Trace (`traces/native-verify-trace.json`), rendered in demo style: 4 confirmed claims, 0.075 ETH, block 145,556,571, scope footnote. |

No attachment is needed on 3/, 4/ or 6/ — the posts work standalone.

**Alt text (paste into X's "Add description"):**

- Capabilities card: `Andtrinx Tracer card: "Six checks. Receipts attached." 01 Burn audit: full Transfer history to 0x0 / 0xdead, reconciled with live balanceOf(). 02 Holder distribution: top-10 snapshot rebuilt from full history, reconciled against supply, 25% test line. 03 LP lock: Pons graduation + on-chain locker balance, Pons launches only. 04 Owner check: does owner() return 0x0? owner() only, no roles or proxy checks. 05 Liquidity: pools reported by GeckoTerminal + DexScreener, not on-chain reserves. 06 Payment verification: one tx, native ETH or ERC-20 Transfer logs, with optional minimum amount. Every claim: source, evidence, status. Product reveal 02.01.2027. No token on Jan 2.`
- Burn Trace image: `Burn Tracer Trace for MEMORIA: completed, 6 confirmed, 0 failed, 0 unverifiable. Claim burned_supply: Yes — 4,705,385.772794559687802871 MEMORIA (0.4705% of total supply) sits at recognized burn addresses. Table: zero address 0 transfers, 0 MEMORIA, 0 percent; dead address 1 transfer, 4,705,385.772794559687802871 MEMORIA, 0.4705 percent. Full Transfer history scanned: block 0 to 146,285,549, 15 eth_getLogs queries, 12,559 transfers inspected. Live balanceOf() matches. Second claim burn_balances_reconciled confirmed. Signed with an ephemeral self-signed Ed25519 key. Limits note: counts ERC-20 Transfer events emitted by the token that credit 0x0 or 0xdead only; not a code audit.`
- Holders image: `Token Trace for MEMORIA: top10_concentration FAILED — the top 10 eligible holders control 27.9844% of supply, at or above the 25% threshold. Table of 10 holders; excluded balances: Uniswap v4 PoolManager 49.8435%, Pons launch locker 8.1632%.`
- Native verify image: `Transaction Trace for a native ETH transfer: completed, 4 confirmed. Included in block 145556571; 0.075 ETH attached from 0x3e50…7182 to 0x1cbaf…a149; recipient received 0.075 ETH; meets the 0.05 ETH minimum. Scope: one transaction, top-level native ETH only, no internal transfers or bridges.`

---

## 3. Fact check — where every number comes from

| Claim in the thread | Source | Notes |
|---|---|---|
| MEMORIA burn `~4,705,385.77` = `0.4705%` of supply | `traces/memoria-burns-trace.json` → `burned_supply` / `burn_transfers_observed` | Exact: `4705385.772794559687802871` of `1000000000` supply. 1 Transfer to `0xdead`, 0 to `0x0`; live `balanceOf()` reconciled. Scan: block `0 → 146285549`, 15 `eth_getLogs` queries, 12,559 transfers. |
| NOMAD burn `~7,278,918.53` = `0.7278%` of supply | `traces/nomad-burns-trace.json` → `burned_supply` | Exact: `7278918.532457706729123362`. 16 Transfers to `0xdead`, 0 to `0x0`; reconciled. Scan: block `0 → 146285722`, 17 queries, 24,622 transfers. |
| MEMORIA top-10 `27.9844%` | `traces/memoria-trace.json` → `top10_concentration` | `failed` because the claim tested is "top 10 < 25%". PoolManager (49.8435%) and Pons locker (8.1632%) excluded and reported separately. |
| NOMAD top-10 `32.1448%` | `traces/nomad-trace.json` → `top10_concentration` | Same 25% v0.1 test line. |
| MEMORIA Pons locker `8.1632%`, v4 PoolManager `49.8435%` | `traces/memoria-trace.json` → `lp_locked_pons` | Rounded from 8.163265…% and 49.843537…% (4-decimal display used by Tracer). GeckoTerminal graduation `completed 2026-11-24T10:21:22.000Z`. |
| `owner()` yes/no/unverifiable | `src/tracer/inspect.mjs` (`assessOwnership`) | Zero address → renounced; non-zero → active owner; revert/not implemented or RPC failure → `unverifiable` with distinct wording. |
| `0.075 ETH`, `0.05 ETH minimum` | `traces/native-verify-trace.json` | tx `0xecaf9ed25764b84e123383458f738cb844d768b821d19c7b4ed090ece4ea4096`, block `145556571`; from `0x3e50…7182` to `0x1cbaf…a149`; 4/4 confirmed. |

All six Traces verify with `verify-trace` (Ed25519 attestation). The burn and native-verify images
are renders of those saved JSON Traces — the data is real, not a mockup. The holder image is a real
screenshot of the local demo.

---

## 4. Why the wording is careful — do not "upgrade" these claims

- **Burn audit:** "ERC-20 transfers to those 2 addresses only." Burn Tracer counts standard ERC-20
  `Transfer` events emitted by the token that credit `0x0` or `0xdead`. Custom burn events, other burn
  wallets, direct supply reduction and later re-mints are not detected. It is not proof no other burn happened.
- **Holder distribution:** "Snapshot" — no holder deltas or history exist yet; Holder Delta is planned,
  **not built**. The 25% line is a fixed Tracer v0.1 test line, not a safety score.
- **LP lock:** "(Pons)" and "Pons only". It combines GeckoTerminal Pons graduation metadata with
  `balanceOf()` at the documented Pons launch locker and the Uniswap v4 PoolManager. It does **not** audit
  locker bytecode, unlock schedules or LP-NFT ownership, and says nothing about non-Pons locks. Never
  write "locked forever", "safe liquidity" or "fully audited".
- **Owner check:** "owner() only — no proxy, roles or timelock checks." A reverted `owner()` is
  `unverifiable`, not "no owner" and not "renounced".
- **Liquidity:** pools/reserves **reported by GeckoTerminal and DexScreener**, not on-chain reserve
  verification, not TVL, not lock permanence. If both pool-data sources fail, the claim is `unverifiable`.
- **Payment verification:** one transaction only; top-level native ETH or ERC-20 `Transfer` logs from the
  specified token; no internal ETH transfers, bridge messages or off-chain payments; it does not judge the
  purpose of a payment. If token symbol/decimals cannot be read, ERC-20 defaults to 18 decimals and adds a
  limitation.
- **Final post:** the token order is now decided (Tracer → ANDTRINX token → more agents), but the token
  has **no date**, **no ticker announcement** and **no contract**. Never add `$ANDRX`, a date, a CA or
  "soon" in replies; rules are in `docs/03-roadmap.md` §8 and `docs/01-narrative.md` §5/§7.
- **"unverifiable, never passed":** a missing data source is never reported as `failed`; it is
  `unverifiable` with the error recorded (UNAVAILABLE is folded into `unverifiable` in v0.1).

---

## 5. Short replies for common questions (optional, only if asked)

- **"Where can I see a full Trace?"** → When the repo/demo are public (planned for the 2 Jan reveal),
  every Trace here ships as JSON with its Ed25519 signature. Today the demo runs locally (`npm run web`).
  Don't claim the site or repo is live before it is.
- **"When token?"** → "Order: Tracer first, then the ANDTRINX token, then more agents. No date, no ticker,
  no contract until contracts, legal, liquidity and security are ready. We'll only announce with a real
  contract."
- **"Is Tracer live now?"** → "Tracer v0.1 works today through the CLI, MCP server and local web demo.
  The public demo + repo are planned for the 2 Jan reveal." Don't say "hosted demo is live" until it is.
- **"Why did a check say failed?"** → "`failed` means evidence contradicts the claim (e.g. top-10 holders
  are above 25%), not that the tool broke. Tool or data-source failures are `unverifiable`."

**Follow-up post ideas (later, one at a time):** a `failed` / `unverifiable` finding explained; "how to
verify a Trace"; a holder-delta / burn example on another token. Each needs the same accuracy pass.

---

## 6. Posting checklist (5 minutes)

1. Compose the MAIN post, attach `brand/assets/tracer-capabilities-card.jpg`, add alt text, confirm the
   counter is green (278), post.
2. Reply 1/ with `brand/assets/trace-memoria-burns.jpg` (alt text), 2/ with
   `brand/assets/trace-memoria-holders.jpg` (alt text).
3. Reply 3/ and 4/ (text only).
4. Reply 5/ with `brand/assets/trace-native-verify.jpg` (alt text), then 6/ (text only).
5. Leave the pinned intro post pinned. Save the thread URL. Do not repost for timing.
