/* ANDTRINX — "The Evidence Lattice": one evolving, machined-metal 3D structure drawn with
   Canvas 2D (zero dependencies, no WebGL requirement).

   Story per chapter (all driven by one shared state):
     0  intro     a wireframe structure resolves into metal
     1  problem   scattered fragments align into a coherent keystone
     2  vision    the structure unfolds into a network of modules (one active, rest abstract)
     3  tracer    the active module separates and becomes the focal point
     4  method    the structure recedes; a measured four-stage flow line takes over
     5  ecosystem the active module reconnects; quiet outline modules appear
     6  close     everything folds back into one composed structure

   This file is deliberately separate from the HTML copy and from app.js. */
(function () {
  "use strict";

  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (t) => {
    t = clamp(t, 0, 1);
    return t * t * (3 - 2 * t);
  };
  const seg = (c, a, b) => clamp((c - a) / (b - a), 0, 1);

  function sampleKeys(keys, c) {
    const cc = clamp(c, 0, keys.length - 1);
    const i = Math.floor(cc);
    const j = Math.min(keys.length - 1, i + 1);
    return lerp(keys[i], keys[j], smooth(cc - i));
  }

  // ---- tiny 3D toolkit ----------------------------------------------------

  function mulberry(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function scatterFor(seed, scale) {
    const rnd = mulberry(seed);
    return {
      x: (rnd() * 2 - 1) * scale,
      y: (rnd() * 2 - 1) * scale,
      z: (rnd() * 2 - 1) * scale,
      rx: (rnd() * 2 - 1) * 0.95,
      ry: (rnd() * 2 - 1) * 0.95,
      rz: (rnd() * 2 - 1) * 1.15,
    };
  }

  function eulerMatrix(rx, ry, rz) {
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const cz = Math.cos(rz), sz = Math.sin(rz);
    return {
      a: cy * cz, b: -cy * sz, c: sy,
      d: cx * sz + sx * sy * cz, e: cx * cz - sx * sy * sz, f: -sx * cy,
      g: sx * sz - cx * sy * cz, h: sx * cz + cx * sy * sz, i: cx * cy,
    };
  }

  function applyM(m, x, y, z) {
    return {
      x: m.a * x + m.b * y + m.c * z,
      y: m.d * x + m.e * y + m.f * z,
      z: m.g * x + m.h * y + m.i * z,
    };
  }

  function rotZ2(x, y, a) {
    const c = Math.cos(a), s = Math.sin(a);
    return { x: x * c - y * s, y: x * s + y * c };
  }

  // Newell normal of a polygon, normalised.
  function normalOf(pts) {
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      nx += (p.y - q.y) * (p.z + q.z);
      ny += (p.z - q.z) * (p.x + q.x);
      nz += (p.x - q.x) * (p.y + q.y);
    }
    const len = Math.hypot(nx, ny, nz) || 1;
    return { x: nx / len, y: ny / len, z: nz / len };
  }

  // Extrude a convex 2D polygon (CCW, array of [x, y]) along Z through thickness.
  // Faces are oriented outward from the prism's own centroid.
  function prismFaces(poly, thickness) {
    const zf = thickness / 2, zb = -thickness / 2;
    const n = poly.length;
    const front = poly.map((p) => ({ x: p[0], y: p[1], z: zf }));
    const back = poly.map((p) => ({ x: p[0], y: p[1], z: zb }));
    const faces = [
      { pts: front.slice(), kind: "cap" },
      { pts: back.slice().reverse(), kind: "cap" },
    ];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      faces.push({ pts: [front[i], front[j], back[j], back[i]], kind: "side" });
    }
    let cx = 0, cy = 0, cz = 0, count = 0;
    for (const f of faces) {
      for (const p of f.pts) {
        cx += p.x; cy += p.y; cz += p.z; count++;
      }
    }
    cx /= count; cy /= count; cz /= count;
    for (const f of faces) {
      let fx = 0, fy = 0, fz = 0;
      for (const p of f.pts) { fx += p.x; fy += p.y; fz += p.z; }
      fx /= f.pts.length; fy /= f.pts.length; fz /= f.pts.length;
      const nrm = normalOf(f.pts);
      if (nrm.x * (fx - cx) + nrm.y * (fy - cy) + nrm.z * (fz - cz) < 0) {
        f.pts.reverse();
      }
    }
    return faces;
  }

  // A chamfered bar with square ends from p1 to p2 in the XY plane.
  function barPoly(p1, p2, width, chamfer) {
    const dx = p2[0] - p1[0], dy = p2[1] - p1[1];
    const L = Math.hypot(dx, dy);
    const ux = dx / L, uy = dy / L;
    const nx = -uy, ny = ux;
    const hw = width / 2, c = chamfer;
    const uv = [
      [c, -hw], [L - c, -hw], [L, -hw + c], [L, hw - c],
      [L - c, hw], [c, hw], [0, hw - c], [0, -hw + c],
    ];
    return uv.map(([u, v]) => [p1[0] + ux * u + nx * v, p1[1] + uy * u + ny * v]);
  }

  // ---- static geometry (object space) -------------------------------------

  const KEY_BARS = [
    { faces: prismFaces(barPoly([-0.62, -0.58], [-0.05, 0.64], 0.2, 0.06), 0.2), z: 0, delay: 0.3, tone: 1.02, scatter: scatterFor(11, 0.34) },
    { faces: prismFaces(barPoly([0.62, -0.58], [0.05, 0.64], 0.2, 0.06), 0.2), z: 0, delay: 0.38, tone: 0.97, scatter: scatterFor(23, 0.34) },
    { faces: prismFaces(barPoly([-0.3, -0.1], [0.3, -0.1], 0.15, 0.05), 0.17), z: 0.02, delay: 0.34, tone: 1.07, scatter: scatterFor(37, 0.34) },
  ];

  const RINGS = [
    { R: 0.96, w: 0.06, th: 0.05, a0: 0.35, arc: TAU * 0.78, tilt: { rx: 1.12, ry: 0.18, rz: 0 }, delay: 0.1, tone: 0.98, scatter: scatterFor(51, 0.6) },
    { R: 1.12, w: 0.07, th: 0.055, a0: 2.1, arc: TAU * 0.72, tilt: { rx: -0.62, ry: 0.55, rz: 0.9 }, delay: 0.18, tone: 1.05, scatter: scatterFor(67, 0.6) },
    { R: 1.26, w: 0.05, th: 0.045, a0: 4.0, arc: TAU * 0.8, tilt: { rx: 0.32, ry: -0.95, rz: 0.25 }, delay: 0.26, tone: 0.9, scatter: scatterFor(83, 0.6) },
  ];

  const BLADE_POLY = [
    [-0.34, 0], [-0.2, -0.085], [0.22, -0.075], [0.34, 0], [0.22, 0.075], [-0.2, 0.085],
  ];
  const MODULE_FACES = prismFaces(BLADE_POLY, 0.075);
  const GHOST_FACES = prismFaces(BLADE_POLY.map(([x, y]) => [x * 1.15, y * 1.25]), 0.05);

  const MODULES = Array.from({ length: 7 }, (_, i) => ({
    angle: (i * TAU) / 7 + 0.28,
    delay: 0.04 + i * 0.045,
    tone: i === 0 ? 1.12 : 0.86,
    scatter: scatterFor(101 + i * 17, 0.82),
  }));

  // Screen-space anchors sampled at c = 0..7 (integer c = a settled chapter state).
  const LAYOUT = {
    desktop: {
      // index = chapter coordinate: 0 intro, 1 problem, 2 vision, 3 tracer, 4 method, 5 ecosystem, 6 close, 7 tail
      x: [0.5, 0.715, 0.275, 0.715, 0.5, 0.275, 0.5, 0.5],
      y: [0.55, 0.5, 0.5, 0.49, 0.56, 0.5, 0.5, 0.5],
      s: [0.63, 0.72, 0.8, 0.92, 0.82, 0.8, 0.82, 0.8],
    },
    mobile: {
      // Same left/right alternation as desktop: the emblem slides to the right for
      // even chapters and to the left for odd ones, so phones get the same motion.
      x: [0.5, 0.7, 0.3, 0.7, 0.5, 0.3, 0.5, 0.5],
      y: [0.405, 0.24, 0.2, 0.2, 0.2, 0.2, 0.19, 0.2],
      s: [0.58, 0.64, 0.74, 0.7, 0.72, 0.7, 0.72, 0.72],
    },
  };

  function elementProgress(input, delay) {
    return smooth(clamp((input - delay * 0.3) / (1 - delay * 0.3), 0, 1));
  }

  function elementSolid(prog) {
    return smooth(clamp((prog - 0.15) / 0.7, 0, 1));
  }

  function createScene(canvas, options) {
    options = options || {};
    let ctx = null;
    try {
      ctx = canvas.getContext("2d", { alpha: true });
    } catch (err) {
      ctx = null;
    }
    if (!ctx) return null;

    const target = {
      mode: "intro", c: 0, chapter: 0, flow: 0, flowFocus: null, intro: 0,
      reduced: false, pointerX: 0, pointerY: 0,
    };
    const view = { c: 0, intro: 0, flow: 0, px: 0, py: 0 };
    let width = 0, height = 0, mobile = false, dpr = 1, quality = 2;
    let rafId = 0, lastNow = 0, running = false, dirty = true;
    let ema = 16, slowFrames = 0, verySlowFrames = 0;
    const ctxRef = ctx;

    function resize() {
      width = Math.max(1, window.innerWidth || 1);
      height = Math.max(1, window.innerHeight || 1);
      mobile = width < 821;
      const cap = mobile ? [1.5, 1.1, 0.85][quality] : [2, 1.3, 1][quality];
      dpr = Math.min(window.devicePixelRatio || 1, cap);
      const pw = Math.max(1, Math.round(width * dpr));
      const ph = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== pw) canvas.width = pw;
      if (canvas.height !== ph) canvas.height = ph;
      ctxRef.setTransform(dpr, 0, 0, dpr, 0, 0);
      dirty = true;
    }

    // ---- one frame --------------------------------------------------------

    function render(now, dt) {
      if (!width || !height) resize();
      const reduced = target.reduced;
      const t = reduced ? 0 : now / 1000;
      const introMode = target.mode === "intro";

      // Smooth the scroll-driven coordinate so state changes ease instead of snapping.
      if (introMode) {
        view.c += (0 - view.c) * Math.min(1, dt * 6);
      } else {
        const dest = reduced ? target.chapter + 1 : target.c;
        view.c += (dest - view.c) * Math.min(1, dt * (reduced ? 16 : 5.5));
        if (Math.abs(dest - view.c) < 0.0005) view.c = dest;
      }
      view.intro = reduced ? 1 : target.intro;
      if (reduced || introMode) view.flow = introMode ? 0 : target.flow;
      else view.flow += (target.flow - view.flow) * Math.min(1, dt * 8);
      view.px += (target.pointerX - view.px) * Math.min(1, dt * 5);
      view.py += (target.pointerY - view.py) * Math.min(1, dt * 5);

      const c = introMode ? 0 : view.c;
      const introReveal = clamp(target.intro, 0, 1);

      // story parameters, all continuous functions of the chapter coordinate c (0..7).
      // Each chapter's settled look is reached as its top arrives (integer c) and keeps
      // breathing through its scroll range, so anchor jumps land on the right composition.
      const align = smooth(seg(c, 1.1, 1.9));
      const alignInput = introMode ? introReveal : align;
      const unfold = smooth(seg(c, 2.04, 2.8));
      const sep = smooth(seg(c, 2.84, 3.12)) * (1 - smooth(seg(c, 3.84, 4.1)));
      const flowFocus = introMode
        ? 0
        : typeof target.flowFocus === "number"
        ? clamp(target.flowFocus, 0, 1)
        : smooth(seg(c, 4.0, 4.2)) * (1 - smooth(seg(c, 5.0, 5.16)));
      const outlines = smooth(seg(c, 4.72, 5.12));
      const links = smooth(seg(c, 4.74, 5.14));
      const compose = smooth(seg(c, 5.7, 6.15));
      const flow = introMode ? 0 : clamp(target.flow, 0, 1);
      const structAlpha = (1 - 0.87 * flowFocus) * (1 - 0.5 * compose);

      // layout + camera
      const L = mobile ? LAYOUT.mobile : LAYOUT.desktop;
      const cx = sampleKeys(L.x, c) * width;
      const cy = sampleKeys(L.y, c) * height;
      const unit = (mobile ? width * 0.33 : Math.min(width * 0.27, height * 0.31)) * sampleKeys(L.s, c) * (1 - 0.22 * flowFocus);
      const spin = reduced ? 0 : t * 0.1;
      const px = reduced ? 0 : view.px;
      const py = reduced ? 0 : view.py;
      const yaw = lerp(-0.35 + 0.46 * c + spin, 0.34, compose * 0.92) + px * 0.18;
      const breathe = reduced ? 0 : Math.sin(t * 0.3) * 0.025;
      const pitch = lerp(-0.36 + 0.05 * c + breathe, -0.14, compose * 0.9) + py * 0.13;
      const G = eulerMatrix(pitch, yaw, 0);

      // directional light; pointer slightly steers the specular highlight (desktop detail)
      const lx = -0.42 + px * 0.55, ly = 0.68 + py * 0.36, lz = 0.6;
      const lLen = Math.hypot(lx, ly, lz) || 1;
      const Lx = lx / lLen, Ly = ly / lLen, Lz = lz / lLen;
      const hx = Lx, hy = Ly, hz = Lz + 1;
      const hLen = Math.hypot(hx, hy, hz) || 1;
      const Hx = hx / hLen, Hy = hy / hLen, Hz = hz / hLen;

      const camD = 0.155;

      function project(p) {
        const k = 1 / Math.max(0.35, 1 - p.z * camD);
        return { x: cx + p.x * unit * k, y: cy - p.y * unit * k, k, z: p.z };
      }

      function toCam(w) {
        return {
          x: G.a * w.x + G.b * w.y + G.c * w.z,
          y: G.d * w.x + G.e * w.y + G.f * w.z,
          z: G.g * w.x + G.h * w.y + G.i * w.z,
        };
      }

      function shade(n, tone) {
        const diff = Math.max(0, n.x * Lx + n.y * Ly + n.z * Lz);
        const spec = Math.pow(Math.max(0, n.x * Hx + n.y * Hy + n.z * Hz), 30);
        const rim = Math.pow(1 - Math.min(1, Math.abs(n.z)), 1.8);
        // Chrome reads as a sky/ground reflection across the face plus a tight highlight.
        const reflY = clamp(1.9 * n.z * n.y, -1, 1);
        const sky = clamp((reflY + 0.62) / 1.25, 0, 1);
        const band = sky * sky * (3 - 2 * sky);
        let lum = 0.04 + 0.15 * diff + 0.52 * band + 1.25 * spec + 0.1 * rim;
        lum = clamp(lum * tone, 0, 1);
        const g = Math.pow(lum, 0.92);
        return "rgb(" + Math.round(11 + 244 * g) + "," + Math.round(13 + 242 * g) + "," + Math.round(18 + 237 * g) + ")";
      }

      ctxRef.clearRect(0, 0, width, height);

      // soft silver halo behind the structure
      const haloR = Math.max(unit * 2.7, 180);
      const halo = ctxRef.createRadialGradient(cx, cy, 0, cx, cy, haloR);
      halo.addColorStop(0, "rgba(168,176,196," + (0.13 * (0.35 + 0.65 * structAlpha) * (1 - 0.4 * flowFocus)).toFixed(3) + ")");
      halo.addColorStop(0.55, "rgba(120,128,148," + (0.05 * (1 - 0.5 * flowFocus)).toFixed(3) + ")");
      halo.addColorStop(1, "rgba(5,5,6,0)");
      ctxRef.fillStyle = halo;
      ctxRef.fillRect(0, 0, width, height);

      // perspective floor grid (desktop) — architecture, not a particle field
      if (!mobile && quality >= 1 && flowFocus < 0.75) {
        const fa = 0.085 * (1 - flowFocus / 0.75) * (1 - 0.55 * compose) * (introMode ? 0.55 : 1);
        if (fa > 0.004) {
          const FG = eulerMatrix(0.2 + py * 0.08, 0.35 + px * 0.3, 0);
          const fp = (x, z) => {
            const p = applyM(FG, x, -1.12, z);
            const k = 1 / Math.max(0.35, 1 - p.z * camD);
            return { x: cx + p.x * unit * k, y: cy - p.y * unit * k, z: p.z };
          };
          ctxRef.save();
          ctxRef.lineWidth = 1;
          const floorSegs = 7;
          const fline = (x0, z0, x1, z1) => {
            let prev = fp(x0, z0);
            for (let s = 1; s <= floorSegs; s++) {
              const u = s / floorSegs;
              const cur = fp(lerp(x0, x1, u), lerp(z0, z1, u));
              const fade = 0.35 + 0.65 * (1 - Math.min(1, Math.abs((prev.z + cur.z) / 2 + 0.2) / 2.6));
              ctxRef.strokeStyle = "rgba(196,202,216," + (fa * fade).toFixed(3) + ")";
              ctxRef.beginPath();
              ctxRef.moveTo(prev.x, prev.y);
              ctxRef.lineTo(cur.x, cur.y);
              ctxRef.stroke();
              prev = cur;
            }
          };
          for (let i = -4; i <= 4; i++) fline(i * 0.62, -2.6, i * 0.62, 2.2);
          for (let i = -2; i <= 2; i++) fline(-2.5, i * 0.62, 2.5, i * 0.62);
          ctxRef.restore();
        }
      }

      // ---- modules: positions first (connectors and faces share them) ----
      const mods = [];
      for (let i = 0; i < 7; i++) {
        const mod = MODULES[i];
        const prog = elementProgress(alignInput, mod.delay);
        const solid = elementSolid(prog);
        const e = 1 - smooth(clamp(prog / 0.82, 0, 1));
        const ang = mod.angle + (reduced ? 0 : spin * 0.25) + 0.14 * unfold + 0.06 * compose;
        const r = 0.62 + 0.54 * unfold - 0.1 * compose;
        let x = Math.cos(ang) * r;
        let y = Math.sin(ang) * r;
        let z = (i % 2 ? 0.085 : -0.085) * (1 - 0.65 * compose);
        let rot = ang;
        let sc = 1;
        let tone = mod.tone;
        let alpha = 1;
        if (i === 0) {
          x = lerp(x, 0.0, sep);
          y = lerp(y, 0.07, sep);
          z = lerp(z, 0.56, sep);
          rot = lerp(rot, -0.16, sep);
          sc = 1 + 0.32 * sep;
          tone += 0.05 * sep;
        } else {
          const out = sep * 0.22;
          x += Math.cos(ang) * out;
          y += Math.sin(ang) * out;
          z -= 0.2 * sep;
          tone -= 0.14 * sep;
          alpha *= 1 - 0.34 * sep;
        }
        const sct = mod.scatter;
        mods.push({
          x: x + sct.x * e, y: y + sct.y * e, z: z + sct.z * e * 0.8,
          rot: rot + sct.rz * e, ang, r, sc, tone, alpha, solid,
        });
      }

      // ---- connector lines (drawn under the solid faces) ----
      const lineAlpha = unfold * structAlpha * (1 - flowFocus);
      if (lineAlpha > 0.01) {
        ctxRef.save();
        ctxRef.lineWidth = 1;
        for (let i = 0; i < 7; i++) {
          if (i === 0 && sep > 0.02) continue;
          const mod = MODULES[i];
          const ang = mod.angle + (reduced ? 0 : spin * 0.25) + 0.14 * unfold + 0.06 * compose;
          const r = 0.62 + 0.54 * unfold - 0.1 * compose;
          const inner = r - 0.3;
          const pa = project(toCam({ x: Math.cos(ang) * 0.34, y: Math.sin(ang) * 0.34, z: 0 }));
          const pb = project(toCam({
            x: Math.cos(ang) * inner, y: Math.sin(ang) * inner,
            z: (i % 2 ? 0.085 : -0.085) * (1 - 0.65 * compose),
          }));
          const al = lineAlpha * 0.42 * (i === 0 ? 1 - sep : 1);
          ctxRef.strokeStyle = "rgba(212,218,232," + al.toFixed(3) + ")";
          ctxRef.beginPath();
          ctxRef.moveTo(pa.x, pa.y);
          ctxRef.lineTo(pb.x, pb.y);
          ctxRef.stroke();
          ctxRef.fillStyle = "rgba(238,241,248," + (al * 1.5).toFixed(3) + ")";
          ctxRef.fillRect(pb.x - 1.5, pb.y - 1.5, 3, 3);
        }
        ctxRef.restore();
      }

      // ---- quiet link arcs (chapter 5: the active module reconnects) ----
      const arcAlpha = links * (1 - compose) * structAlpha * (1 - flowFocus);
      if (arcAlpha > 0.01) {
        ctxRef.save();
        ctxRef.lineWidth = 1;
        ctxRef.setLineDash([2, 5]);
        const orbit = (reduced ? 0 : spin * 0.25) + 0.14 * unfold;
        const r = 0.62 + 0.54 * unfold - 0.1 * compose;
        for (let i = 0; i < 7; i++) {
          const upto = clamp(links * 1.45 - i * 0.06, 0, 1);
          if (upto <= 0) continue;
          const a0 = (i * TAU) / 7 + 0.28 + orbit;
          const a1 = ((i + 1) * TAU) / 7 + 0.28 + orbit;
          const am = (a0 + a1) / 2;
          const rr = r - 0.3, rc = r + 0.32;
          const p0 = { x: Math.cos(a0) * rr, y: Math.sin(a0) * rr, z: 0 };
          const pc = { x: Math.cos(am) * rc, y: Math.sin(am) * rc, z: 0.12 };
          const p1 = { x: Math.cos(a1) * rr, y: Math.sin(a1) * rr, z: 0 };
          const steps = 16;
          const n = Math.max(1, Math.round(steps * upto));
          ctxRef.strokeStyle = "rgba(214,220,234," + (arcAlpha * 0.5).toFixed(3) + ")";
          ctxRef.beginPath();
          for (let s = 0; s <= n; s++) {
            const u = s / steps;
            const iu = 1 - u;
            const w = {
              x: iu * iu * p0.x + 2 * iu * u * pc.x + u * u * p1.x,
              y: iu * iu * p0.y + 2 * iu * u * pc.y + u * u * p1.y,
              z: iu * iu * p0.z + 2 * iu * u * pc.z + u * u * p1.z,
            };
            const q = project(toCam(w));
            if (s === 0) ctxRef.moveTo(q.x, q.y);
            else ctxRef.lineTo(q.x, q.y);
          }
          ctxRef.stroke();
        }
        ctxRef.restore();
      }

      // ---- faces ----
      const faces = [];

      function avgZ(pts) {
        let sum = 0;
        for (let i = 0; i < pts.length; i++) sum += pts[i].z;
        return sum / pts.length;
      }

      function pushPoly(worldPts, meta, kind) {
        const camPts = new Array(worldPts.length);
        for (let i = 0; i < worldPts.length; i++) camPts[i] = toCam(worldPts[i]);
        faces.push({
          cam: camPts,
          n: normalOf(camPts),
          tone: meta.tone * (kind === "side" ? 0.86 : 1),
          alpha: meta.alpha,
          solid: meta.solid,
          wire: meta.wire || false,
          line: meta.line || 0,
          z: avgZ(camPts),
        });
      }

      function pushFaces(srcFaces, transform, meta) {
        for (let fi = 0; fi < srcFaces.length; fi++) {
          const src = srcFaces[fi];
          const worldPts = new Array(src.pts.length);
          for (let pi = 0; pi < src.pts.length; pi++) worldPts[pi] = transform(src.pts[pi]);
          pushPoly(worldPts, meta, src.kind);
        }
      }

      // keystone: three chamfered bars forming the faceted arch
      for (let bi = 0; bi < KEY_BARS.length; bi++) {
        const bar = KEY_BARS[bi];
        const prog = elementProgress(alignInput, bar.delay);
        const solid = elementSolid(prog);
        const e = 1 - smooth(clamp(prog / 0.82, 0, 1));
        const sct = bar.scatter;
        const ox = sct.x * e, oy = sct.y * e, oz = sct.z * e * 0.8 + bar.z;
        const rz = sct.rz * e;
        pushFaces(bar.faces, (p) => {
          const r = rotZ2(p.x, p.y, rz);
          return { x: r.x + ox, y: r.y + oy, z: p.z + oz };
        }, { tone: bar.tone, alpha: structAlpha, solid });
      }

      // gimbal rails: three open machined arcs on separate tilts
      const ringSteps = quality >= 2 ? (mobile ? 14 : 22) : quality === 1 ? (mobile ? 10 : 16) : 9;
      for (let ri = 0; ri < RINGS.length; ri++) {
        const ring = RINGS[ri];
        const prog = elementProgress(alignInput, ring.delay);
        const solid = elementSolid(prog);
        const e = 1 - smooth(clamp(prog / 0.82, 0, 1));
        const sct = ring.scatter;
        const wob = reduced ? 0 : Math.sin(t * 0.22 + ri * 1.7) * 0.045;
        const rx = ring.tilt.rx + wob + sct.rx * e * 1.1;
        const ry = ring.tilt.ry + wob * 0.8 + sct.ry * e * 1.1;
        const rz = ring.tilt.rz + sct.rz * e * 0.8 + (reduced ? 0 : Math.sin(t * 0.13 + ri) * 0.04) + spin * 0.45;
        const M = eulerMatrix(rx, ry, rz);
        const ox = sct.x * e * 0.85, oy = sct.y * e * 0.85, oz = sct.z * e * 0.85;
        const arc = ring.arc * (1 - 0.3 * e);
        const R = ring.R, w2 = ring.w / 2, t2 = ring.th / 2;
        const P = (rad, ang, z) => {
          const q = applyM(M, rad * Math.cos(ang), rad * Math.sin(ang), z);
          return { x: q.x + ox, y: q.y + oy, z: q.z + oz };
        };
        const meta = { tone: ring.tone, alpha: structAlpha, solid };
        for (let s = 0; s < ringSteps; s++) {
          const a = ring.a0 + (arc * s) / ringSteps;
          const b = ring.a0 + (arc * (s + 1)) / ringSteps;
          const ofA = P(R + w2, a, t2), ifA = P(R - w2, a, t2), ofB = P(R + w2, b, t2), ifB = P(R - w2, b, t2);
          const obA = P(R + w2, a, -t2), ibA = P(R - w2, a, -t2), obB = P(R + w2, b, -t2), ibB = P(R - w2, b, -t2);
          pushPoly([ofA, ofB, ifB, ifA], meta, "side");
          pushPoly([obA, ibA, ibB, obB], meta, "side");
          pushPoly([ofA, obA, obB, ofB], meta, "side");
          pushPoly([ifA, ifB, ibB, ibA], meta, "side");
          if (s === 0) pushPoly([ofA, ifA, ibA, obA], meta, "cap");
          if (s === ringSteps - 1) pushPoly([ofB, obB, ibB, ifB], meta, "cap");
        }
      }

      // modules: seven unlabelled blades around the keystone
      for (let i = 0; i < 7; i++) {
        const m = mods[i];
        pushFaces(MODULE_FACES, (p) => {
          const r = rotZ2(p.x * m.sc, p.y * m.sc, m.rot);
          return { x: r.x + m.x, y: r.y + m.y, z: p.z * m.sc + m.z };
        }, { tone: m.tone, alpha: structAlpha * m.alpha, solid: m.solid });
      }

      // ghost outlines: quiet, unlabelled directions in the ecosystem chapter
      const ghostAlpha = outlines * (1 - compose) * structAlpha * (1 - flowFocus) * 0.62;
      if (ghostAlpha > 0.015) {
        for (let g = 0; g < 5; g++) {
          const ga = (g * TAU) / 5 + 0.95 + (reduced ? 0 : spin * 0.14);
          const gr = 1.44 + 0.06 * unfold;
          const gx = Math.cos(ga) * gr, gy = Math.sin(ga) * gr, gz = g % 2 ? 0.07 : -0.07;
          pushFaces(GHOST_FACES, (p) => {
            const r = rotZ2(p.x, p.y, ga + 0.06);
            return { x: r.x + gx, y: r.y + gy, z: p.z + gz };
          }, { tone: 1, alpha: ghostAlpha, solid: 0, wire: true, line: 1 });
        }
      }

      // ---- depth-sort and paint ----
      faces.sort((a, b) => a.z - b.z);
      ctxRef.lineJoin = "round";
      for (let i = 0; i < faces.length; i++) {
        const f = faces[i];
        if (f.alpha <= 0.01) continue;
        const pts = f.cam;
        const q0 = project(pts[0]);
        let minX = q0.x, maxX = q0.x, minY = q0.y, maxY = q0.y;
        ctxRef.beginPath();
        ctxRef.moveTo(q0.x, q0.y);
        for (let pi = 1; pi < pts.length; pi++) {
          const q = project(pts[pi]);
          ctxRef.lineTo(q.x, q.y);
          if (q.x < minX) minX = q.x;
          if (q.x > maxX) maxX = q.x;
          if (q.y < minY) minY = q.y;
          if (q.y > maxY) maxY = q.y;
        }
        if (maxX < -60 || minX > width + 60 || maxY < -60 || minY > height + 60) continue;
        ctxRef.closePath();
        if (f.wire) {
          ctxRef.setLineDash(f.line ? [3, 6] : []);
          ctxRef.strokeStyle = "rgba(224,229,240," + (f.alpha * 0.62).toFixed(3) + ")";
          ctxRef.lineWidth = 1;
          ctxRef.stroke();
          continue;
        }
        const solid = f.solid;
        if (solid > 0.05) {
          ctxRef.fillStyle = shade(f.n, f.tone);
          ctxRef.globalAlpha = clamp(solid * f.alpha, 0, 1);
          ctxRef.fill();
          ctxRef.globalAlpha = 1;
        }
        const wireA = (1 - solid) * 0.72 + solid * 0.17;
        ctxRef.strokeStyle = "rgba(236,240,248," + (wireA * f.alpha).toFixed(3) + ")";
        ctxRef.lineWidth = solid > 0.5 ? 0.8 : 1;
        ctxRef.stroke();
      }
      ctxRef.setLineDash([]);

      // engineering reticle around the separated active module
      const activeAlpha = sep * structAlpha * (1 - flowFocus);
      if (activeAlpha > 0.02) {
        const m0 = mods[0];
        const center = project(toCam({ x: m0.x, y: m0.y, z: m0.z }));
        const rPix = unit * 0.44 * (1 + 0.22 * sep) * center.k;
        ctxRef.save();
        ctxRef.translate(center.x, center.y);
        ctxRef.rotate(reduced ? 0.35 : t * 0.22);
        ctxRef.lineWidth = 1;
        ctxRef.strokeStyle = "rgba(236,240,248," + (activeAlpha * 0.5).toFixed(3) + ")";
        for (let a = 0; a < 2; a++) {
          const start = a * Math.PI + 0.32;
          ctxRef.beginPath();
          ctxRef.arc(0, 0, rPix, start, start + Math.PI - 0.64);
          ctxRef.stroke();
        }
        const b = rPix + 10, tick = 7;
        ctxRef.strokeStyle = "rgba(236,240,248," + (activeAlpha * 0.8).toFixed(3) + ")";
        for (let sx = -1; sx <= 1; sx += 2) {
          for (let sy = -1; sy <= 1; sy += 2) {
            ctxRef.beginPath();
            ctxRef.moveTo(sx * b, sy * b - sy * tick);
            ctxRef.lineTo(sx * b, sy * b);
            ctxRef.lineTo(sx * b - sx * tick, sy * b);
            ctxRef.stroke();
          }
        }
        ctxRef.restore();
      }

      // ---- chapter 4 flow overlay (explanatory motion graphics, no fake data) ----
      if (flowFocus > 0.01) {
        ctxRef.save();
        ctxRef.globalAlpha = flowFocus;
        const x0 = width * (mobile ? 0.1 : 0.165);
        const x1 = width * (mobile ? 0.9 : 0.835);
        const y = height * (mobile ? 0.575 : 0.545);
        const span = x1 - x0;
        const fp = flow;
        const xp = x0 + span * fp;

        // calibration ticks
        for (let i = 0; i <= 36; i++) {
          const tx = x0 + (span * i) / 36;
          const major = i % 9 === 0;
          ctxRef.strokeStyle = "rgba(224,229,240," + (major ? 0.34 : 0.13) + ")";
          ctxRef.lineWidth = 1;
          ctxRef.beginPath();
          ctxRef.moveTo(tx, y + 16);
          ctxRef.lineTo(tx, y + 16 + (major ? 9 : 4));
          ctxRef.stroke();
        }

        // base hairline
        ctxRef.strokeStyle = "rgba(224,229,240,0.26)";
        ctxRef.lineWidth = 1;
        ctxRef.beginPath();
        ctxRef.moveTo(x0, y);
        ctxRef.lineTo(x1, y);
        ctxRef.stroke();

        // measured progress line
        if (fp > 0.0005) {
          const grad = ctxRef.createLinearGradient(x0, 0, Math.max(xp, x0 + 1), 0);
          grad.addColorStop(0, "#7b8190");
          grad.addColorStop(1, "#ffffff");
          ctxRef.strokeStyle = grad;
          ctxRef.lineWidth = 2;
          ctxRef.shadowColor = "rgba(226,231,242,0.55)";
          ctxRef.shadowBlur = 14;
          ctxRef.beginPath();
          ctxRef.moveTo(x0, y);
          ctxRef.lineTo(xp, y);
          ctxRef.stroke();
          ctxRef.shadowBlur = 0;
        }

        // four stage nodes
        const nodeR = mobile ? 8 : 10;
        for (let i = 0; i < 4; i++) {
          const nx = x0 + (span * i) / 3;
          const reached = fp >= i / 3 - 0.0001;
          // corner brackets
          ctxRef.strokeStyle = "rgba(224,229,240," + (reached ? 0.72 : 0.3) + ")";
          ctxRef.lineWidth = 1;
          const b = nodeR + 9, tick = 5;
          for (let sx = -1; sx <= 1; sx += 2) {
            for (let sy = -1; sy <= 1; sy += 2) {
              ctxRef.beginPath();
              ctxRef.moveTo(nx + sx * b, y + sy * b - sy * tick);
              ctxRef.lineTo(nx + sx * b, y + sy * b);
              ctxRef.lineTo(nx + sx * b - sx * tick, y + sy * b);
              ctxRef.stroke();
            }
          }
          // ring
          ctxRef.beginPath();
          ctxRef.arc(nx, y, nodeR, 0, TAU);
          ctxRef.strokeStyle = reached ? "rgba(247,248,251,0.95)" : "rgba(224,229,240,0.42)";
          ctxRef.lineWidth = reached ? 1.6 : 1;
          ctxRef.stroke();
          if (reached) {
            const cg = ctxRef.createRadialGradient(nx - 2, y - 2, 0, nx, y, nodeR - 3.5);
            cg.addColorStop(0, "#ffffff");
            cg.addColorStop(1, "#8e94a3");
            ctxRef.fillStyle = cg;
            ctxRef.beginPath();
            ctxRef.arc(nx, y, nodeR - 3.6, 0, TAU);
            ctxRef.fill();
          }
        }

        // pulse on the stage being measured
        if (!reduced && fp < 1) {
          const cur = clamp(Math.floor(fp * 4), 0, 3);
          const nx = x0 + (span * cur) / 3;
          for (let k = 0; k < 2; k++) {
            const ph = (t * 0.55 + k * 0.5) % 1;
            ctxRef.beginPath();
            ctxRef.arc(nx, y, nodeR + 5 + ph * 18, 0, TAU);
            ctxRef.strokeStyle = "rgba(240,242,247," + ((1 - ph) * 0.36).toFixed(3) + ")";
            ctxRef.lineWidth = 1;
            ctxRef.stroke();
          }
        }

        // travelling progress tip
        ctxRef.save();
        ctxRef.translate(xp, y);
        ctxRef.rotate(Math.PI / 4);
        ctxRef.fillStyle = "#fbfbfd";
        ctxRef.shadowColor = "rgba(236,240,248,0.8)";
        ctxRef.shadowBlur = 10;
        ctxRef.fillRect(-3.5, -3.5, 7, 7);
        ctxRef.restore();

        ctxRef.restore();
      }
    }

    function loop(now) {
      if (!running) return;
      rafId = requestAnimationFrame(loop);
      const dtRaw = lastNow ? (now - lastNow) / 1000 : 0.016;
      lastNow = now;
      const dt = clamp(dtRaw, 0.001, 0.05);
      if (target.reduced && !dirty) return;
      try {
        render(now, dt);
        dirty = false;
      } catch (err) {
        stop();
        if (options.onError) options.onError(err);
        return;
      }
      // Adaptive quality: step detail/DPI down on slow devices. Only fall back to the static
      // art if the lightest setting is still genuinely unusable (averaging under ~12 fps for
      // several seconds) — a slow laptop should get a simpler scene, not lose the story.
      if (!target.reduced && document.visibilityState !== "hidden") {
        const frameMs = dtRaw * 1000;
        if (frameMs < 250) {
          ema = ema * 0.92 + frameMs * 0.08;
          if (ema > 46) slowFrames++;
          else slowFrames = Math.max(0, slowFrames - 2);
          if (quality > 0 && slowFrames > 48) {
            slowFrames = 0;
            quality--;
            resize();
            dirty = true;
          } else if (quality === 0) {
            if (ema > 88) verySlowFrames++;
            else verySlowFrames = Math.max(0, verySlowFrames - 2);
            if (verySlowFrames > 150 && options.onFallback) {
              stop();
              options.onFallback();
            }
          }
        }
      }
    }

    function start() {
      if (running) return;
      running = true;
      lastNow = 0;
      rafId = requestAnimationFrame(loop);
    }

    function stop() {
      running = false;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
    }

    function update(patch) {
      if (!patch) return;
      for (const key of Object.keys(patch)) {
        if (key === "pointer" && patch.pointer) {
          target.pointerX = clamp(Number(patch.pointer.x) || 0, -1, 1);
          target.pointerY = clamp(Number(patch.pointer.y) || 0, -1, 1);
        } else if (key === "pointerX" || key === "pointerY") {
          target[key] = clamp(Number(patch[key]) || 0, -1, 1);
        } else if (key in target) {
          target[key] = patch[key];
        }
      }
      dirty = true;
    }

    window.addEventListener("resize", resize, { passive: true });
    document.addEventListener("visibilitychange", () => {
      lastNow = 0;
    });
    resize();

    return {
      update,
      start,
      stop,
      resize,
      canvas,
      get quality() {
        return quality;
      },
    };
  }

  window.AndtrinxScene = { create: createScene };
})();
