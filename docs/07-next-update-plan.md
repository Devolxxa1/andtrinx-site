# 07 — Next update plan: agent #3 + Tracer/Sentinel updates

Status: **planned, nothing in this file is built yet** (written 2 Jan 2027).
Owner direction recorded here so no piece gets dropped. For what exists today see
`docs/02-tracer.md`, `docs/03-roadmap.md` and `docs/05-sentinel.md`.

## 1. Where we are

- **Built:** Tracer (inspect token, audit burns / Burn Tracer function, verify payment) and
  **Sentinel v0.1, agent #2** (one-shot security checks + wallet approvals, watch mode, per-device
  Web Push code, own separate site).
- **Pending on the owner's side:** deploy the `sentinel-monitor` Cloudflare Worker, bind KV
  `sentinel-watch`, set the VAPID keys and the Cron Trigger, then send a real test notification
  (`docs/04-demo-hosting.md` §8).
- **Direction (2 Jan 2027):** no new standalone agents for things an existing agent can do as a
  function or watch rule. Everything except **Deployer & Funding Trace** lives inside Tracer or
  Sentinel.

## 2. Agent #3 — Deployer & Funding Trace (separate new agent)

No existing agent does this job, so it is built as **agent #3**, separate, and not folded into Tracer.

**Question it answers:** who deployed this token contract, when, and where did the deployer wallet
get its funding (as observed transactions only)?

**Input:** one token contract address on Robinhood Chain (4663). Button: **Trace deployer**.

**Output:** a signed receipt (same shape/statuses as Tracer/Sentinel traces).

| Claim | Meaning | Failure state |
|---|---|---|
| `contract_exists` | bytecode is present | `failed` |
| `deployer_identified` | deployer address + creation tx found | `unverifiable` (never guessed) |
| `deployment_confirmed` | creation transaction succeeded and created this contract | `failed` / `unverifiable` |
| `deployer_funding_observed` | direct incoming transfers to the deployer before deployment, with tx, from, amount | `unverifiable` or "none in scanned range" |
| `other_contracts_by_deployer` | bounded list of other contracts created by the same wallet | `unverifiable` if the source cannot list them |
| `linked_wallets_observed` | wallets that funded / interacted with the deployer, each with tx evidence | `unverifiable` |

**Hard rules:**
- Observed transactions only. Say "funded by", "funded", "interacted with". Never "same owner",
  "team wallet", "linked to the team", scammer, rug, safe or threat.
- Missing data is `unverifiable`, never proof of anything.
- State the scanned range; exchange/bridge internal transfers and off-chain funding are invisible.

**Real work / risks:**
- The free public RPC has no historical `eth_getCode` / creation lookup; finding the deployer needs
  an explorer/indexer or a careful log scan. Decide the source and cache the result.
- Bounded funding traversal (max hops / max tx per wallet) with explicit "scan truncated" notes.
- Needs its own offline tests, a live sample Trace, docs and limitations before it is called built.
- UI/UX: empty state, checking steps, result (summary + simple map + claims), partial result,
  rate-limited message, copy/download JSON, explorer links. No "same owner" arrows.

**Sample copy (placeholder, not real data):**
> Deployer `0xabc…` created this token in tx `0x123…` at block 145,000,000. That wallet received
> `0.25 ETH` from `0xdef…` in tx `0x456…` before deployment. No other contracts from this wallet
> were seen in the scanned range. _This shows observed transactions only — it does not prove who
> controls either wallet._

**Done when:** CLI + MCP + its own page work, offline tests pass, a real token Trace is saved,
limits are written, docs `02`/`03`/`04` + main site updated.

## 3. Shared check engine (build first)

One registry: each check declares what it applies to (token / wallet / tx / pool), how it computes
claims, and optionally how it compares two results.

- Tracer runs checks on demand.
- CLI and MCP list the same checks automatically.
- Sentinel runs the same checks on a schedule and uses the compare rules for alerts.

Rule: no new scanner, server, Worker or page per feature. Adding a feature = one check file
(+ optional compare rule) + registration.

## 4. Tracer updates

1. **Watch panel + notifications on the Tracer site** — reuse Sentinel's existing watch + push
   engine (same API, device key, VAPID). One engine, two pages. No new notification system.
2. **Claim Checker mode** — you give it a claim, Tracer picks the right existing check:
   - burn claim → `audit_burns` (optional minimum burned %)
   - payment claim → `verify_transfer`
   - "liquidity locked" claim → `lp_locked_pons` (Pons graduation only)
   - anything it cannot test → `unverifiable` with the reason.
   Not a new scanner; it is a front door over existing checks.
3. **Holder Delta** — **parked for now** (owner: "we will settle holding delta later"). When picked
   up: an option on Inspect token — save the holder snapshot (top holders, balances, top-10 share,
   time), then on the next check show what changed. If alerts are wanted later, Sentinel reuses
   the same comparison as a watch rule.
4. **Layout rule:** no new tab per feature. Claim Checker is a mode inside the tools, Holder Delta
   is an extra section in the token receipt, watch is one panel. Do not let the page become
   cluttered.

## 5. Sentinel updates

1. **Hosted monitor switched on (owner step)** — deploy `sentinel-monitor`, KV `sentinel-watch`,
   VAPID keys, Cron Trigger; real phone test notification before announcing anything.
2. **Liquidity Guard watch rule** — re-check a token's pools on the schedule, save the first
   result, compare, alert when liquidity drops, a pool disappears or the Pons lock changes.
   Reuses Tracer's `liquidity_present` + `lp_locked_pons` claims. Tracer keeps the on-demand
   snapshot; no history or alert there.
3. **Pulse wallet-watch rule** (old "Watchtower") — saved wallets, scheduled re-check, change
   receipt, alert on large transfers / notable token movements. Reuses the watch engine.

Both are watch rules on the same engine, not new agents or new pages.

## 6. Order to build and ship

1. Shared check engine.
2. Tracer: watch panel + notifications, then Claim Checker mode.
3. Sentinel: Liquidity Guard rule, then Pulse rule. (Owner: Worker deploy + real phone test.)
4. **Agent #3: Deployer & Funding Trace** (needs new data work, so last).
5. Holder Delta stays parked unless the owner unpark it.
6. Each step: tests, docs, main site + Tracer/Sentinel site wording updated.

## 7. Launch checklist for the update

- [ ] All tests green (`npm test`), new tests for each new check/watch rule.
- [ ] Tracer site redeployed; claim mode and watch panel checked live.
- [ ] Sentinel site redeployed; Worker tick verified; real test notification received on a phone.
- [ ] Agent #3 live on its own route/page; one real token Trace saved.
- [ ] Docs (`README.md`, `02`–`07`) and main site roadmap match what is actually built.
- [ ] No demo samples, no "live" wording for things that are not verified, no audit/safety/rug
      claims.
- [ ] Then announce the update.

## 8. Token note (owner direction, 2 Jan 2027)

Owner: the moment agent #3 (Deployer & Funding Trace) is up and running, and the planned functions
above have **not** been integrated, the ANDTRINX token is pushed. That is the owner's decision and
is recorded here as such.

The token gate in `docs/03-roadmap.md` §8 still applies: nothing is announced as launched, and no
ticker or contract address is published, before the contract is actually deployed and verified;
no date, price, yield or buyback is promised. The gate boxes stay unchecked until each is really
done.
