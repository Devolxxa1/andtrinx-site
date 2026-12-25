# Brand assets — Andtrinx & Tracer

## Tracer logo (added 25 Dec 2026)

| File | Size | Use |
|---|---|---|
| `tracer-logo.html` | 1600×560 source | Horizontal lockup: Andtrinx emblem on the left, then ANDRINX / TRACER / "Proof, not promises." |
| `assets/tracer-logo.png` | 1600×560 | Rendered lockup for X posts, headers and docs |
| `tracer-avatar.html` | 1024×1024 source | Square avatar (ANDRINX + emblem + TRACER), kept inside the circular crop |
| `assets/tracer-avatar.png` | 1024×1024 | Rendered avatar for a profile/bot picture |
| `assets/andtrinx-mark.png` | 984×714 | Andtrinx "A" emblem cropped from `assets/pfp-mark-1254.png` (black background) |
| `assets/andtrinx-mark-transparent.png` | 984×714 RGBA | Same emblem keyed to transparency (background pixels at brightness ≤ 8 are transparent, 8–26 ramp) |

The live site (`web/index.html`) embeds the transparent emblem as two WebP data URIs generated from
`assets/andtrinx-mark-transparent.png`: a 680 px payload for the layered 3D hero emblem and page watermark
(`--emblem`), and a 160 px payload for the 44 px header mark and footer mark (`--emblem-sm`). The header
pairs it with the ANDRINX / TRACER lockup, and the favicon is a silver-square "A" inline SVG data URI. The
site is still self-contained: no external images, fonts, CDNs or trackers. The three fonts (Inter, Space
Grotesk, JetBrains Mono) are embedded as base64 `woff2` data URIs under the SIL OFL 1.1 — see
`web/FONT-LICENSES.md`.

**Rebuild the renders** (Chrome headless; no build tooling):

```bash
chrome --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
  --window-size=1600,560 --virtual-time-budget=3000 \
  --screenshot=brand/assets/tracer-logo.png "file:///<repo>/brand/tracer-logo.html"
# avatar: --window-size=1024,1024 and brand/tracer-avatar.html
```

## Existing assets

- `assets/pfp.png`, `assets/pfp-mark-1254.png` — Andtrinx PFP artwork and its circular crop (source of the emblem).
- `assets/x-banner-1500x500.png`, `assets/x-main-card-1600x900.png` — intro-thread visuals.
- `assets/tracer-capabilities-card.jpg` (from `tracer-capabilities-card.html`) — "Six checks" card.
- `assets/trace-memoria-burns.jpg`, `assets/trace-memoria-holders.jpg`, `assets/trace-native-verify.jpg` — renders of real saved Traces.

## Copy files

- `x-tracer-thread.md` — the "What Tracer Actually Does" thread (7 posts, all ≤280).
- `x-feedback-post.md` — next post inviting remarks on Tracer (linkless + live-link versions).
- `x-first-post-kit.md`, `x-launch-posts.md` — earlier intro/launch kits (historical notes at top).
