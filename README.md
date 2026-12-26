---
title: Andtrinx Tracer Demo
emoji: 🛡️
colorFrom: gray
colorTo: indigo
sdk: docker
app_port: 8787
short_description: Verification-first on-chain diligence for Robinhood Chain
pinned: false
---

# Andtrinx Tracer — public demo (Hugging Face Spaces build)

The same read-only Tracer demo as the main deployment: In **Tracer** you can run a live token
inspect (holders, Pons LP lock, owner check, liquidity), run a full-history burn audit, or verify a
payment / burn transaction; saved results load instantly.

- Source code and full docs: <https://github.com/Devolxxa1/andtrinx-tracer>
- Read-only, no wallet, no API key, no token, no funds held.
- **Limited public demo:** 3 live scans per visitor every 15 minutes, 20 payment verifications per
  visitor every 15 minutes, one live scan at a time, 200 live scans per UTC day, saved results
  unlimited. Free CPU instance: it sleeps after a long quiet period, so the first load may take
  30–60 s to wake.
- Every claim shows its status (`confirmed` / `failed` / `unverifiable`), answer, evidence and
  source. Missing or rate-limited data sources stay `unverifiable`; they are never guessed.
- Scope limits: LP-lock verification is Pons graduation only (GeckoTerminal + locker balance);
  ownership checks `owner()` only; liquidity comes from GeckoTerminal + DexScreener as reported;
  holder distribution is a top-10 snapshot; Burn Tracer counts ERC-20 `Transfer` events to
  `0x0` / `0xdead`.

Not financial advice. No token is deployed. This Space is a mirror deployment of the same
zero-dependency Node server (`src/web-server.mjs`) in `DEMO_MODE=public`.
