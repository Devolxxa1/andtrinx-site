# Andtrinx — next X post: "Your remarks on Tracer" (drafted 25 Dec 2026; demo LIVE 26 Dec 2026)

> Follow-up to the "What Tracer Actually Does" thread (`brand/x-tracer-thread.md`). One main post that
> invites people to drop remarks/feedback on Tracer, plus two optional replies describing what feedback is
> most useful and what we'll do with it. Post the main post + optional reply 1/ + optional reply 2/ as a
> short 3-post thread. **Do not post both main versions** — pick ONE.

**Two versions of the main post:**

- **Linkless main (266 chars)** — postable any time; no link, nothing to go stale.
- **With-link main (260 X chars with the URL counted as 23; 282 raw)** — **now cleared to post**, after you
  have opened the live demo yourself once. Live URL: **https://andtrinx-tracer.devolxxa1.workers.dev**
  (free Cloudflare Worker front door → free Render origin; verified 26 Dec 2026 through the Worker —
  `docs/04-demo-hosting.md` §5–§6). X counts any URL as 23 characters no matter how long it is, but check
  the counter is green before posting.

No ticker, no contract address, no price/buy talk, no token date, no "earn rewards"/points, no promised
features, no fake stats — in the post, the replies, or any answer to comments. The token order stays
**Tracer → ANDTRINX token (gated, no date) → specialised agents**; if asked, use the token reply in §5.

---

## 1. MAIN POST — linkless version (266 chars) — postable now

> Tracer v0.1 is real and runs today on Robinhood Chain: burn audit, holder distribution, Pons LP lock, owner check, liquidity, payment verification.
>
> We want your remarks before the 2 Jan reveal. What would you check first? What claim do you see that nobody verifies?

No image needed. If you want a visual, reuse `brand/assets/tracer-capabilities-card.jpg` with its alt text
from `brand/x-tracer-thread.md` §2 — but it is not required, and the post works as plain text.

---

## 1b. MAIN POST — with-link version (260 X chars / 282 raw) — DEMO LIVE, postable

> Tracer runs today on Robinhood Chain: burn audit, holder distribution, Pons LP lock, owner check, liquidity, payment verification.
>
> Limited public demo, no wallet: https://andtrinx-tracer.devolxxa1.workers.dev
>
> What would you check first? What claim do you see that nobody verifies?

- The URL is live (verified 26 Dec 2026 through the Cloudflare Worker front door, from the owner's own PC:
  `/api/health` → `"ok": true, "mode": "public"`; saved result, live inspect, payment verification, the
  per-visitor quota moving 3 → 2 → 1 → 0 and the 4th-scan `429` refusal with `Retry-After` are recorded in
  `docs/04-demo-hosting.md` §5). If the host or custom domain changes, update the post and re-check the counter.
- **Free Render origin behind the Worker:** it sleeps when idle, so the first load after a quiet period can
  take 30–90 s to wake (one cold live scan took ~88 s). If someone replies "it doesn't load", tell them to
  give it a minute and retry. The Worker itself has no cold start; never post the Render origin URL or the
  temporary tunnel — share the `workers.dev` link.
- Only post after **you** have opened the page yourself and run a saved result + one live check. The link must
  come from the project account, not a third party.
- "Limited public demo" is deliberate: 3 live scans per visitor per 15 min, one scan runs at a time, 200 live
  scans per UTC day; saved results are unlimited. Do not call it "unlimited", "free forever" or "no limits".
- "No wallet" is accurate: read-only, no wallet connection, no API key. No ticker, no contract, no token date.

---

## 2. Optional replies (post as replies to your chosen main post)

### 1/ (254 chars) — what feedback helps most

> Most useful feedback right now:
> – a check you'd run that Tracer doesn't do yet
> – a public claim you think nobody verifies
> – anything in a Trace that's unclear or wrong
>
> Specific beats vague: "this number looks off because X" helps more than "looks good".

### 2/ (196 chars) — what we'll do with it

> Tracer v0.1 freezes on 31 Dec. We won't promise every request becomes a feature — we'll say what we changed and why, or that we didn't.
>
> If a check looks wrong, show us the receipt and we'll look.

Both replies are optional. Reply 1/ works alone; reply 2/ makes sense right after it. Do not attach images
to the replies.

---

## 3. Rules before posting

- **≤280 characters per post.** Counts above are the final copy (code points; no emoji). Confirm X's counter
  is green before posting — one added word or emoji can push a post over.
- **Pick ONE main version.** Linkless now, or with-link after the demo is verified live. Don't post both.
- **No ticker (`$ANDRX`), no contract address, no token date, no price/buy/100x language, no airdrop /
  points / "earn rewards".** Nothing is announced until it exists.
- **No fake engagement** (no bought likes, no "boost" apps, no bot replies). Don't promise features, dates,
  prices, audits or partnerships in replies.
- **Don't say "audited", "safe", "unlimited", or "hosted demo is live"** unless that is literally true at
  the moment you post. Tracer is a verification tool, not a code audit.
- **Remarks come from real replies.** If nobody replies, do not invent feedback or quote "users"; wait and
  ask again later with a concrete example.
- **Grok / any rewrite:** keep every qualifier ("v0.1", "Pons", "limited", "runs today"), keep the two
  questions and the 2 Jan date, keep it ≤280, and never let it add a ticker, contract, token date, price
  talk, link (unless it is the verified live URL in the with-link version) or promised feature. Re-check the
  character count after any rewrite; if in doubt, use the copy in this file.

---

## 4. Why the wording is careful

- **"is real and runs today" / "runs today"** — Tracer v0.1 exists in this repo and has produced the signed
  Traces in `traces/` (MEMORIA, NOMAD). It runs through the CLI, MCP server and web demo. That is true now;
  do not upgrade it to "live product", "launched", "audited" or "production-ready".
- **The six checks** — same scope qualifiers as the thread: burn audit (ERC-20 `Transfer` events to `0x0` /
  `0xdead` only), holder distribution (snapshot, top 10 eligible, fixed 25% test line), Pons LP lock (Pons
  launches only, locker balance, no bytecode/unlock/LP-NFT audit), owner check (`owner()` only, no proxy/
  roles/timelock), liquidity (pools reported by GeckoTerminal + DexScreener, not on-chain reserves),
  payment verification (one tx, native ETH top-level value or ERC-20 Transfer logs, no internal transfers
  or bridges). In short replies, keep the qualifier with the check — never "LP locked forever" or "holders
  are safe".
- **"before the 2 Jan reveal"** — the public reveal target is 2 Jan 2027. It is not a token date; the post
  must not imply a token, ticker or airdrop arrives then.
- **"What claim do you see that nobody verifies?"** — an invitation for remarks, not a claim that no one
  verifies anything. Don't turn replies into "nobody checks anything" marketing.
- **"Limited public demo"** (with-link version) — per-visitor live-scan limit (3 per 15 min by default),
  one live scan at a time with a bounded queue, daily cap (200 per UTC day by default), 10-minute cache;
  saved results are unlimited and static. If you changed the limits, the demo page banner shows the real
  numbers — don't contradict it.
- **"freezes on 31 Dec"** — Tracer v0.1 scope freeze is 31 Dec 2026 (`docs/03-roadmap.md` Phase 1). It
  means the v0.1 scope stops changing, not that the project or demo shuts down. Don't write "shutting down"
  or "final version".
- **"We won't promise every request becomes a feature — we'll say what we changed and why, or that we
  didn't."** — a process commitment only. It does not promise that any specific request will be built, or
  by when.
- **"show us the receipt"** — the core rule: if an agent (or a critic) makes a claim, it should be able to
  show evidence. A reply saying a number looks off should point to the Trace field or evidence; if it turns
  out Tracer was wrong, say so, fix it with a regression test, and say what changed.

---

## 5. Short replies for common questions (optional, only if asked)

- **"Where can I try it?"**
  - Live: "It's here (read-only, no wallet): https://andtrinx-tracer.devolxxa1.workers.dev — free instance,
    so the first load may take 30–90 s to wake. Live scans are limited per visitor, one at a time; saved
    results load instantly. Code: https://github.com/Devolxxa1/andtrinx-tracer"
  - Never paste the old temporary tunnel URL; never claim a host or domain that isn't live.
- **"When token?"** → "Order: Tracer first, then the ANDTRINX token, then more agents. No date, no ticker,
  no contract until contracts, legal, liquidity and security are ready. We'll only announce with a real
  contract."
- **"Is Tracer an audit?"** → "No. It's a verification tool: each claim shows source, evidence and status
  (confirmed / failed / unverifiable). It doesn't audit contract code."
- **"Why did a check say failed / unverifiable?"** → "`failed` means evidence contradicts the claim (e.g.
  top-10 holders above 25%), not that the tool broke. A missing or blocked source is `unverifiable`, never
  `failed`."
- **"Can I request X / will you build Y?"** → "Drop it in the replies. Tracer v0.1 scope freezes 31 Dec;
  after that we'll rank requests and say what we changed and why — or that we didn't."

---

## 6. Posting checklist

1. Pick ONE main post: linkless (266 chars) or with-link (282 raw / 260 X chars with
   `https://andtrinx-tracer.devolxxa1.workers.dev`) — open the live page yourself once first, then post one.
2. Paste as a new post (not a reply to the old thread). Confirm the X counter is green: 266 for linkless,
   282 raw for with-link (X may show 260 once it counts the URL as 23).
3. Optional: reply with 1/ (254 chars), then 2/ (196 chars). Confirm counters.
4. No images required. No ticker/CA/date/price in any reply.
5. Save the post URL. Check replies over the next days; answer with Traces/evidence, and log real remarks
   (what was asked, what was wrong, what was fixed and why) — no need to quote answers that contain
   unfounded price/token speculation.
