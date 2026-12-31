/* ANDTRINX main site — progressive enhancement and motion control.
   - Meaningful HTML is already in the page; this file fetches the editable content, runs the
     scroll-driven chapter state, the honest countdown, the menu and the intro. */
(function () {
  "use strict";

  const doc = document;
  const root = doc.documentElement;
  root.classList.add("js");

  const qs = (sel, ctx) => (ctx || doc).querySelector(sel);
  const qsa = (sel, ctx) => Array.from((ctx || doc).querySelectorAll(sel));
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = (t) => {
    t = clamp(t, 0, 1);
    return t * (2 - t);
  };
  const reducedQuery = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  const prefersReduced = () => Boolean(reducedQuery && reducedQuery.matches);

  const FALLBACK = {
    countdown: {
      enabled: true,
      label: "PUBLIC REVEAL TARGET",
      date: "2027-01-02T00:00:00-05:00",
      note: "A product reveal — not a token launch.",
    },
    notice: { enabled: false, text: "" },
    links: {
      tracerDemo: "",
      sentinelDemo: "",
      repo: "https://github.com/Devolxxa1/andtrinx-tracer",
      docs: "https://github.com/Devolxxa1/andtrinx-tracer/tree/main/docs",
    },
  };

  const CAP_LABELS = { live: "AVAILABLE", limited: "LIMITED SCOPE", "in-development": "IN DEVELOPMENT", planned: "PLANNED" };
  const ROAD_LABELS = { live: "LIVE", limited: "LIMITED SCOPE", "in-development": "IN DEVELOPMENT", planned: "PLANNED" };
  const STATUS_GLYPHS = { live: "●", limited: "◐", "in-development": "◌", planned: "○" };
  const OUTCOME_KEYS = ["confirmed", "failed", "unverifiable"];
  const CHAPTER_NAMES = { 1: "THE PROBLEM", 2: "THE VISION", 3: "TRACER", 4: "THE METHOD", 5: "THE ECOSYSTEM", 6: "CLOSE" };
  const CHAPTER_IDS = { problem: 1, ecosystem: 2, tracer: 3, method: 4, roadmap: 5, close: 6 };
  const SAFE_URL = /^(https:\/\/[^\s"'<>]+|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?(?:\/[^\s"'<>]*)?|#[A-Za-z0-9_-]+|\/[A-Za-z0-9_\-./#?=&%]*)$/;

  // ---- DOM references -------------------------------------------------------

  const body = doc.body;
  const world = qs("#world");
  const canvas = qs("#world-canvas");
  const intro = qs("#intro");
  const introMeter = qs(".intro-meter");
  const introBar = qs("#intro-bar");
  const introStatus = qs("#intro-status");
  const introEnterBtn = qs("#intro-enter");
  const introSkipBtn = qs("#intro-skip");
  const header = qs("#site-header");
  const progressBar = qs("#scroll-progress-bar");
  const chapterNow = qs("#chapter-now");
  const chapterName = qs("#chapter-name");
  const chapterEls = {
    1: qs("#problem"),
    2: qs("#ecosystem"),
    3: qs("#tracer"),
    4: qs("#method"),
    5: qs("#roadmap"),
    6: qs("#close"),
  };
  const methodPin = qs("#method-pin");
  const stages = qsa("#flow-stages .stage");
  const state = { content: null };

  // ---- content application --------------------------------------------------

  function resolvePath(obj, path) {
    return path.split(".").reduce((acc, key) => (acc && typeof acc === "object" ? acc[key] : undefined), obj);
  }

  function makeStatus(status, labels) {
    const span = doc.createElement("span");
    span.className = "status status--" + status + " mono";
    const glyph = doc.createElement("span");
    glyph.className = "status-glyph";
    glyph.setAttribute("aria-hidden", "true");
    glyph.textContent = STATUS_GLYPHS[status] || "○";
    span.appendChild(glyph);
    span.appendChild(doc.createTextNode(labels[status] || String(status).toUpperCase()));
    return span;
  }

  function applyCopy(chapters) {
    qsa("[data-copy]").forEach((el) => {
      const value = resolvePath(chapters, el.getAttribute("data-copy"));
      if (typeof value === "string") el.textContent = value;
    });
  }

  function applyFlow(flow) {
    if (!flow || !Array.isArray(flow.stages) || !Array.isArray(flow.outcomes)) return;
    stages.forEach((stage, i) => {
      const source = flow.stages[i];
      if (!source) return;
      const title = qs(".stage-title", stage);
      const text = qs(".stage-text", stage);
      if (title) title.textContent = source.title;
      if (text) text.textContent = source.text;
    });
    qsa("#flow-outcomes .outcome").forEach((outcome, i) => {
      const source = flow.outcomes[i];
      if (!source) return;
      const title = qs(".outcome-title", outcome);
      const text = qs(".outcome-text", outcome);
      if (title) title.textContent = source.title;
      if (text) text.textContent = source.text;
      outcome.setAttribute("data-outcome", OUTCOME_KEYS[i] || "");
    });
    lastStageIdx = -1;
    lastFlow = -1;
  }

  function renderCapabilities(items) {
    const list = qs("#cap-list");
    if (!list || !Array.isArray(items)) return;
    list.textContent = "";
    if (!items.length) {
      list.hidden = true;
      return;
    }
    list.hidden = false;
    items.forEach((item) => {
      const li = doc.createElement("li");
      li.className = "cap";
      li.setAttribute("data-status", item.status);
      const top = doc.createElement("div");
      top.className = "cap-top";
      const label = doc.createElement("span");
      label.className = "cap-label";
      label.textContent = item.label;
      top.appendChild(label);
      top.appendChild(makeStatus(item.status, CAP_LABELS));
      li.appendChild(top);
      if (item.note) {
        const note = doc.createElement("p");
        note.className = "cap-note";
        note.textContent = item.note;
        li.appendChild(note);
      }
      list.appendChild(li);
    });
  }

  function renderRoadmap(items) {
    const list = qs("#roadmap-list");
    if (!list || !Array.isArray(items)) return;
    list.textContent = "";
    items.forEach((item) => {
      const li = doc.createElement("li");
      li.className = "road";
      li.setAttribute("data-status", item.status);
      const top = doc.createElement("div");
      top.className = "road-top";
      const name = doc.createElement("span");
      name.className = "road-name";
      name.textContent = item.name;
      top.appendChild(name);
      top.appendChild(makeStatus(item.status, ROAD_LABELS));
      li.appendChild(top);
      if (item.note) {
        const note = doc.createElement("p");
        note.className = "road-note";
        note.textContent = item.note;
        li.appendChild(note);
      }
      list.appendChild(li);
    });
  }

  // ---- countdown (public reveal target — never a token launch) --------------

  const countdownBlocks = qsa("[data-countdown]");
  let countdownTarget = NaN;
  let countdownTimer = 0;
  let countdownKey = "";

  // The target is shown in Canada Eastern Time (Toronto / Ottawa), whatever timezone the visitor is in.
  const SITE_TIME_ZONE = "America/Toronto";
  const MONTHS_SHORT = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

  function formatTarget(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    let day, mon, year, hh, mm, zone;
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: SITE_TIME_ZONE,
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        timeZoneName: "short",
      }).formatToParts(d);
      const part = (type) => {
        const found = parts.find((p) => p.type === type);
        return found ? found.value : "";
      };
      day = String(parseInt(part("day"), 10));
      mon = part("month").toUpperCase();
      year = part("year");
      hh = part("hour");
      mm = part("minute");
      zone = part("timeZoneName");
      if (!zone || /^GMT/.test(zone)) zone = "ET";
    } catch (err) {
      // Older engines without Intl time zones: Canada Eastern Time is UTC-5 in January.
      const e = new Date(d.getTime() - 5 * 3600000);
      day = String(e.getUTCDate());
      mon = MONTHS_SHORT[e.getUTCMonth()];
      year = String(e.getUTCFullYear());
      hh = String(e.getUTCHours()).padStart(2, "0");
      mm = String(e.getUTCMinutes()).padStart(2, "0");
      zone = "ET";
    }
    return {
      text: day + " " + mon + " " + year + " \u00b7 " + hh + ":" + mm + " " + zone,
      iso: d.toISOString(),
    };
  }

  function paintCountdown() {
    const remaining = Number.isFinite(countdownTarget) ? countdownTarget - Date.now() : 0;
    const left = Math.max(0, remaining);
    const d = Math.floor(left / 86400000);
    const h = Math.floor((left % 86400000) / 3600000);
    const m = Math.floor((left % 3600000) / 60000);
    const s = Math.floor((left % 60000) / 1000);
    const values = {
      d: String(d).padStart(2, "0"),
      h: String(h).padStart(2, "0"),
      m: String(m).padStart(2, "0"),
      s: String(s).padStart(2, "0"),
    };
    const reached = remaining <= 0;
    countdownBlocks.forEach((block) => {
      qsa("[data-cd]", block).forEach((cell) => {
        const unit = cell.getAttribute("data-cd");
        if (cell.textContent !== values[unit]) cell.textContent = values[unit];
      });
      const cells = qs(".countdown-cells", block);
      if (cells) {
        const label = reached
          ? "Target date reached"
          : "Time until the public reveal target: " + d + " days, " + h + " hours, " + m + " minutes, " + s + " seconds";
        if (cells.getAttribute("aria-label") !== label) cells.setAttribute("aria-label", label);
      }
      block.classList.toggle("is-reached", reached);
    });
  }

  function applyCountdown(countdown) {
    const enabled = Boolean(countdown && countdown.enabled && Number.isFinite(Date.parse(countdown.date)));
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = 0;
    }
    if (!enabled) {
      countdownBlocks.forEach((block) => {
        block.hidden = true;
      });
      return;
    }
    countdownTarget = Date.parse(countdown.date);
    const formatted = formatTarget(countdown.date);
    const label = String(countdown.label || "PUBLIC REVEAL TARGET");
    countdownBlocks.forEach((block) => {
      block.hidden = false;
      const labelEl = qs("[data-countdown-label]", block);
      if (labelEl) labelEl.textContent = label;
      const noteEl = qs("[data-countdown-note]", block);
      if (noteEl) noteEl.textContent = String(countdown.note || "");
      if (noteEl) noteEl.hidden = !countdown.note;
      const timeEl = qs("[data-countdown-date]", block);
      if (timeEl && formatted) {
        timeEl.textContent = formatted.text;
        timeEl.setAttribute("datetime", formatted.iso);
      }
    });
    paintCountdown();
    countdownTimer = window.setInterval(paintCountdown, 250);
    countdownKey = countdown.date + "|" + label;
  }

  // ---- notice, links --------------------------------------------------------

  const noticeEl = qs("#notice");
  const noticeText = qs("#notice-text");
  const noticeClose = qs("#notice-close");

  function applyNotice(notice) {
    if (!noticeEl) return;
    if (!notice || !notice.enabled || !notice.text) {
      noticeEl.hidden = true;
      return;
    }
    let dismissed = null;
    try {
      dismissed = sessionStorage.getItem("andtrinx.notice.dismissed");
    } catch (err) {
      dismissed = null;
    }
    if (dismissed === notice.text) {
      noticeEl.hidden = true;
      return;
    }
    noticeText.textContent = notice.text;
    noticeEl.hidden = false;
  }

  if (noticeClose) {
    noticeClose.addEventListener("click", () => {
      noticeEl.hidden = true;
      try {
        sessionStorage.setItem("andtrinx.notice.dismissed", noticeText.textContent || "");
      } catch (err) {
        /* session storage unavailable — dismissal lasts for this page view */
      }
    });
  }

  function applyLinks(links) {
    if (!links) return;
    qsa("a[data-link]").forEach((a) => {
      const url = typeof links[a.getAttribute("data-link")] === "string" ? links[a.getAttribute("data-link")].trim() : "";
      if (!url || !SAFE_URL.test(url)) {
        a.hidden = true;
        a.removeAttribute("href");
        return;
      }
      a.hidden = false;
      a.setAttribute("href", url);
      if (/^https?:\/\//.test(url)) {
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
      } else {
        a.removeAttribute("target");
        a.removeAttribute("rel");
      }
    });
  }

  function applyContent(content) {
    state.content = content;
    applyCopy(content.chapters);
    applyFlow(content.flow);
    renderCapabilities(content.capabilities);
    renderRoadmap(content.roadmap);
    applyCountdown(content.countdown);
    applyLinks(content.links);
    applyNotice(content.notice);
    lastActive = -1;
    lastSceneKey = "";
  }

  async function loadContent() {
    try {
      const res = await fetch("/api/content", { headers: { accept: "application/json" }, cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      return data && data.content ? data.content : null;
    } catch (err) {
      return null;
    }
  }

  // ---- menu overlay (designed navigation for mobile + secondary links) -----

  const menuOverlay = qs("#menu-overlay");
  const menuOpenBtn = qs("#menu-open");
  const menuCloseBtn = qs("#menu-close");
  let menuReturnFocus = null;
  let menuHideTimer = 0;

  function menuFocusables() {
    if (!menuOverlay) return [];
    return qsa("a[href], button:not([disabled])", menuOverlay).filter(
      (el) => !el.hidden && el.getClientRects().length > 0
    );
  }

  function openMenu() {
    if (!menuOverlay || !menuOverlay.hidden) return;
    if (menuHideTimer) {
      clearTimeout(menuHideTimer);
      menuHideTimer = 0;
    }
    menuReturnFocus = doc.activeElement;
    menuOverlay.hidden = false;
    // next frame so the opacity transition runs from the hidden state
    window.requestAnimationFrame(() => {
      menuOverlay.classList.add("is-open");
    });
    body.classList.add("menu-open");
    if (menuOpenBtn) menuOpenBtn.setAttribute("aria-expanded", "true");
    const first = menuFocusables()[0];
    if (first) first.focus({ preventScroll: true });
  }

  function closeMenu(restoreFocus) {
    if (!menuOverlay || menuOverlay.hidden) return;
    menuOverlay.classList.remove("is-open");
    body.classList.remove("menu-open");
    if (menuOpenBtn) menuOpenBtn.setAttribute("aria-expanded", "false");
    const hide = () => {
      menuOverlay.hidden = true;
      menuHideTimer = 0;
    };
    if (prefersReduced()) hide();
    else {
      menuHideTimer = window.setTimeout(hide, 360);
    }
    if (restoreFocus && menuReturnFocus && typeof menuReturnFocus.focus === "function") {
      menuReturnFocus.focus({ preventScroll: true });
    }
    menuReturnFocus = null;
  }

  if (menuOpenBtn) menuOpenBtn.addEventListener("click", openMenu);
  if (menuCloseBtn) menuCloseBtn.addEventListener("click", () => closeMenu(true));
  if (menuOverlay) {
    qsa("a[href]", menuOverlay).forEach((a) => {
      a.addEventListener("click", () => closeMenu(false));
    });
    menuOverlay.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeMenu(true);
        return;
      }
      if (e.key !== "Tab") return;
      const list = menuFocusables();
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (e.shiftKey && doc.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && doc.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    });
  }

  // ---- the scene (with graceful fallback to the static SVG composition) ----

  const worldEl = world;
  let scene = null;
  let sceneAlive = false;
  let sceneReady = false;
  let fallbackMode = false;
  let sceneStart = 0;

  function useFallback() {
    fallbackMode = true;
    sceneAlive = false;
    sceneReady = true;
    if (worldEl) {
      worldEl.classList.remove("has-canvas", "is-ready");
    }
  }

  function setupScene() {
    if (!worldEl || !canvas || !window.AndtrinxScene) {
      useFallback();
      return;
    }
    try {
      scene = window.AndtrinxScene.create(canvas, {
        onFallback: useFallback,
        onError: useFallback,
      });
    } catch (err) {
      scene = null;
    }
    if (!scene) {
      useFallback();
      return;
    }
    sceneAlive = true;
    scene.update({ mode: "intro", c: 0, chapter: 0, flow: 0, flowFocus: 0, intro: 0, reduced: prefersReduced() });
    scene.start();
    worldEl.classList.add("has-canvas");
    // First painted frame → reveal the canvas and finish the intro loader.
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (!sceneAlive) return;
        sceneReady = true;
        worldEl.classList.add("is-ready");
      });
    });
  }

  // ---- intro / entry --------------------------------------------------------

  const introState = { locked: false, entered: false, load: 0, target: 0, status: "", raf: 0, last: 0 };

  const behindIntro = [
    header,
    qs(".chapter-rail"),
    qs(".chapter-tag"),
    menuOverlay,
    qs("main"),
    qs(".site-footer"),
    qs(".skip-link"),
  ].filter(Boolean);

  function setBehindInert(on) {
    behindIntro.forEach((el) => {
      if ("inert" in el) el.inert = on;
    });
  }

  function easeOut(t) {
    t = clamp(t, 0, 1);
    return 1 - Math.pow(1 - t, 3);
  }

  function paintIntro(load) {
    introState.load = clamp(load, 0, 1);
    if (introBar) introBar.style.setProperty("--load", introState.load.toFixed(3));
    const pct = Math.round(introState.load * 100);
    const status = pct >= 100
      ? (fallbackMode ? "STATIC VIEW READY · 100%" : "STRUCTURE READY · 100%")
      : "INITIALISING STRUCTURE · " + pct + "%";
    if (status !== introState.status && introStatus) {
      introState.status = status;
      introStatus.textContent = status;
    }
    const introDisplay = introState.locked ? introState.load : 1;
    if (sceneAlive && scene) scene.update({ intro: introDisplay, mode: introState.locked ? "intro" : "scroll" });
  }

  function introTick(now) {
    if (!introState.locked) return;
    introState.raf = window.requestAnimationFrame(introTick);
    const dt = introState.last ? Math.min(0.05, (now - introState.last) / 1000) : 0.016;
    introState.last = now;
    const elapsed = (now - sceneStart) / 1000;
    let target;
    if (prefersReduced()) {
      target = sceneReady ? 1 : 0.6;
      paintIntro(Math.max(introState.load, target));
    } else {
      // Progress is honest: it stalls at 72% while the structure is still being prepared,
      // then completes once the first frame (or the static fallback) is ready.
      target = sceneReady ? 1 : 0.72;
      const speed = sceneReady ? 1.55 : 1.1;
      const next = introState.load + (target - introState.load) * Math.min(1, dt * speed * 2.4);
      paintIntro(Math.max(next, Math.min(0.72, elapsed * 0.62)));
    }
    if (introState.load >= 0.999) {
      paintIntro(1);
      window.cancelAnimationFrame(introState.raf);
      introState.raf = 0;
      introState.last = 0;
    }
  }

  function enterSite(targetSelector, options) {
    if (introState.entered) return;
    introState.entered = true;
    introState.locked = false;
    entered = true;
    if (introState.raf) {
      window.cancelAnimationFrame(introState.raf);
      introState.raf = 0;
    }
    body.classList.remove("intro-locked");
    body.classList.add("site-entered");
    setBehindInert(false);
    if (intro) {
      intro.setAttribute("aria-hidden", "true");
      if ("inert" in intro) intro.inert = true;
    }
    try {
      sessionStorage.setItem("andtrinx.entered", "1");
    } catch (err) {
      /* private mode / storage disabled — intro simply shows again next load */
    }
    if (sceneAlive && scene) {
      scene.update({ mode: "scroll", intro: 1, reduced: prefersReduced() });
    }
    refreshScroll(true);
    if (targetSelector) {
      const targetEl = qs(targetSelector);
      if (targetEl) {
        if (!targetEl.hasAttribute("tabindex") && targetEl.tagName !== "A" && targetEl.tagName !== "BUTTON") {
          targetEl.setAttribute("tabindex", "-1");
        }
        const behavior = prefersReduced() || (options && options.instant) ? "auto" : "smooth";
        targetEl.scrollIntoView({ behavior, block: "start" });
        try {
          history.replaceState(null, "", targetSelector);
        } catch (err) {
          /* file:// or sandboxed contexts may refuse — navigation still works */
        }
        if (options && options.focus) {
          try {
            targetEl.focus({ preventScroll: true });
          } catch (err) {
            /* focus is an enhancement only */
          }
        }
      }
    }
  }

  if (introEnterBtn) {
    introEnterBtn.addEventListener("click", () => enterSite("#problem", { focus: true }));
  }
  if (introSkipBtn) {
    introSkipBtn.addEventListener("click", () => enterSite("#problem", { focus: true }));
  }

  // Wheel / touch / keyboard affordances while the intro is locked.
  window.addEventListener(
    "wheel",
    (e) => {
      if (!introState.locked) return;
      e.preventDefault();
      if (Math.abs(e.deltaY) > 4 && e.deltaY > 0) enterSite("#problem");
    },
    { passive: false }
  );

  let touchStartY = null;
  window.addEventListener(
    "touchstart",
    (e) => {
      if (!introState.locked || !e.touches || !e.touches.length) return;
      touchStartY = e.touches[0].clientY;
    },
    { passive: true }
  );
  window.addEventListener(
    "touchend",
    (e) => {
      if (!introState.locked || touchStartY === null) return;
      const endY = e.changedTouches && e.changedTouches.length ? e.changedTouches[0].clientY : touchStartY;
      const dy = touchStartY - endY;
      touchStartY = null;
      if (dy > 34) enterSite("#problem");
    },
    { passive: true }
  );

  window.addEventListener("keydown", (e) => {
    if (menuOverlay && !menuOverlay.hidden) return;
    if (!introState.locked) return;
    const tag = e.target && e.target.tagName ? e.target.tagName : "";
    if (tag === "BUTTON" || tag === "A" || tag === "INPUT" || tag === "TEXTAREA") return;
    if (e.key === "Enter" || e.key === "ArrowDown" || e.key === "PageDown" || e.key === " ") {
      e.preventDefault();
      enterSite("#problem", { focus: true });
    } else if (e.key === "Escape") {
      e.preventDefault();
      enterSite("#problem");
    }
  });

  // ---- scrolling: chapter coordinate, active chapter, method flow ----------

  const footerEl = qs(".site-footer");
  const methodInner = qs(".method-inner");
  const flowBar = qs("#flow-bar");
  const flowReadout = qs("#flow-readout");
  const flowDetail = qs("#flow-detail");
  const flowEl = qs("#flow-stages");
  const CHAPTER_ORDER = [1, 2, 3, 4, 5, 6].map((n) => chapterEls[n]);

  let lastC = -1;
  let lastActive = -1;
  let lastScrollY = -1;
  let lastPinState = { idx: -1, flow: -1, focus: -1, text: "" };
  let lastFooter = null;
  let lastHeaderScrolled = null;
  let ticking = false;
  let entered = false;
  let stageTexts = [];
  let lastStageIdx = -1;
  let lastFlow = -1;
  let lastSceneKey = "";

  const smooth01 = (t) => {
    t = clamp(t, 0, 1);
    return t * t * (3 - 2 * t);
  };

  function readStageTexts() {
    stageTexts = stages.map((stage) => {
      const text = qs(".stage-text", stage);
      return text ? text.textContent.trim() : "";
    });
    lastStageIdx = -1;
  }

  function chapterTops() {
    return CHAPTER_ORDER.map((el) => {
      if (!el) return 0;
      const r = el.getBoundingClientRect();
      return r.top + window.pageYOffset;
    });
  }

  function computeChapterCoordinate(scrollY, tops) {
    const vh = window.innerHeight || 1;
    const docH = Math.max(doc.documentElement.scrollHeight || 0, body.scrollHeight || 0);
    if (scrollY <= tops[0]) return 1;
    if (scrollY >= tops[5]) {
      const tail = Math.max(vh * 1.2, docH - vh - tops[5] + vh * 0.8);
      return 6 + clamp((scrollY - tops[5]) / tail, 0, 1) * 0.6;
    }
    for (let i = 0; i < 5; i++) {
      if (scrollY >= tops[i] && scrollY < tops[i + 1]) {
        const span = Math.max(1, tops[i + 1] - tops[i]);
        return i + 1 + (scrollY - tops[i]) / span;
      }
    }
    return 6;
  }

  function activeChapterAt(scrollY) {
    const line = scrollY + (window.innerHeight || 0) * 0.42;
    let active = 1;
    for (let i = 0; i < CHAPTER_ORDER.length; i++) {
      const el = CHAPTER_ORDER[i];
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const top = r.top + scrollY;
      const bottom = r.bottom + scrollY;
      if (line >= top && line < bottom) {
        active = i + 1;
        break;
      }
      if (line >= bottom) active = i + 1;
    }
    return clamp(active, 1, 6);
  }

  function updateChapterUI(active) {
    if (active === lastActive) return;
    lastActive = active;
    if (chapterNow) chapterNow.textContent = "0" + active;
    if (chapterName) chapterName.textContent = CHAPTER_NAMES[active] || "";
    qsa(".rail-item").forEach((item) => {
      const on = Number(item.getAttribute("data-rail")) === active;
      item.classList.toggle("is-active", on);
      if (on) item.setAttribute("aria-current", "true");
      else item.removeAttribute("aria-current");
    });
    qsa(".primary-nav a[data-nav]").forEach((a) => {
      const nav = Number(a.getAttribute("data-nav"));
      // ECOSYSTEM (2) owns the vision chapter; close has no nav entry.
      const on = nav === active;
      a.classList.toggle("is-current", on);
      if (on) a.setAttribute("aria-current", "true");
      else a.removeAttribute("aria-current");
    });
  }

  function updateMethod(scrollY, vh) {
    if (!methodPin || !stages.length) return;
    const pinRect = methodPin.getBoundingClientRect();
    const pinTop = pinRect.top + scrollY;
    const pinH = methodPin.offsetHeight || methodPin.getBoundingClientRect().height || 1;
    const pinScrollable = Math.max(1, pinH - vh);
    const p = clamp((scrollY - pinTop) / pinScrollable, 0, 1);

    // Four stages, each owning a quarter of the pinned scroll.
    const q = p * 4;
    const idx = clamp(Math.floor(q + 0.00001), 0, 3);
    const frac = clamp(q - idx, 0, 1);
    // The travelling tip reaches node i as stage i activates; smooth within a stage.
    const eased = frac * frac * (3 - 2 * frac);
    const flowVisual = clamp((idx + eased) / 3, 0, 1);

    const text = stageTexts[idx] || "";
    if (idx !== lastStageIdx || Math.abs(flowVisual - lastFlow) > 0.0008 || text !== lastPinState.text) {
      lastStageIdx = idx;
      lastFlow = flowVisual;
      stages.forEach((stage, i) => {
        stage.classList.toggle("is-active", i === idx);
        stage.classList.toggle("is-done", i < idx);
        stage.style.setProperty("--fill", i < idx ? "1" : i === idx ? frac.toFixed(4) : "0");
      });
      if (methodInner) methodInner.style.setProperty("--flow", flowVisual.toFixed(4));
      if (flowReadout) flowReadout.textContent = "STAGE 0" + (idx + 1) + " / 04";
      if (flowDetail && text && flowDetail.textContent !== text) {
        flowDetail.textContent = text;
        if (!prefersReduced()) {
          flowDetail.classList.add("is-swapping");
          window.setTimeout(() => flowDetail.classList.remove("is-swapping"), 140);
        }
      }
      lastPinState.text = text;
      lastPinState.idx = idx;
      lastPinState.flow = flowVisual;
    }

    // Overlay presence: fades in as the method approaches, holds through the pin,
    // and fades out while the result categories scroll in.
    const enter = smooth01(clamp((scrollY - (pinTop - vh * 0.72)) / Math.max(1, vh * 0.56), 0, 1));
    const exitStart = pinTop + pinScrollable - vh * 0.04;
    const exit = 1 - smooth01(clamp((scrollY - exitStart) / Math.max(1, vh * 0.3), 0, 1));
    const focus = enter * exit;
    if (Math.abs(focus - lastPinState.focus) > 0.002) lastPinState.focus = focus;
    return { p, focus, flow: flowVisual };
  }

  function refreshScroll(force) {
    const scrollY = window.pageYOffset || doc.documentElement.scrollTop || 0;
    const vh = window.innerHeight || 1;
    const docH = Math.max(doc.documentElement.scrollHeight || 0, body.scrollHeight || 0);

    if (header) {
      const s = scrollY > 24;
      if (s !== lastHeaderScrolled) {
        lastHeaderScrolled = s;
        header.classList.toggle("is-scrolled", s);
      }
    }

    const progress = clamp(scrollY / Math.max(1, docH - vh), 0, 1);
    if (progressBar) progressBar.style.setProperty("--sp", progress.toFixed(4));
    body.style.setProperty("--sp", progress.toFixed(4));

    if (footerEl) {
      const atFooter = footerEl.getBoundingClientRect().top <= vh - 24;
      if (atFooter !== lastFooter) {
        lastFooter = atFooter;
        body.classList.toggle("at-footer", atFooter);
      }
    }

    const tops = chapterTops();
    const c = computeChapterCoordinate(scrollY, tops);
    const active = activeChapterAt(scrollY);
    updateChapterUI(active);
    const pin = updateMethod(scrollY, vh) || { p: 0, focus: 0, flow: 0 };

    lastC = c;
    lastScrollY = scrollY;

    if (sceneAlive && scene && entered) {
      const key = c.toFixed(3) + "|" + pin.focus.toFixed(3) + "|" + pin.flow.toFixed(3) + "|" + (prefersReduced() ? "r" : "m");
      if (force || key !== lastSceneKey) {
        lastSceneKey = key;
        scene.update({
          mode: "scroll",
          c,
          chapter: active,
          flow: pin.flow,
          flowFocus: pin.focus,
          intro: 1,
          reduced: prefersReduced(),
        });
      }
    }
  }

  function scheduleScroll() {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(() => {
      ticking = false;
      refreshScroll(false);
    });
  }

  window.addEventListener("scroll", scheduleScroll, { passive: true });
  window.addEventListener("resize", () => {
    lastHeaderScrolled = null;
    lastFooter = null;
    scheduleScroll();
  }, { passive: true });
  window.addEventListener("load", () => scheduleScroll());

  // Desktop-only pointer nuance: steer light and camera slightly with the cursor.
  if (window.matchMedia) {
    const hoverQuery = window.matchMedia("(hover: hover) and (pointer: fine)");
    window.addEventListener("pointermove", (e) => {
      if (!hoverQuery.matches || prefersReduced() || !sceneAlive || !scene || !entered) return;
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      scene.update({
        pointerX: clamp((e.clientX / w - 0.5) * 2, -1, 1),
        pointerY: clamp((e.clientY / h - 0.5) * 2, -1, 1),
      });
    }, { passive: true });
  }

  if (reducedQuery) {
    const onReducedChange = () => {
      if (sceneAlive && scene) scene.update({ reduced: prefersReduced() });
      document.querySelectorAll(".stage").forEach((stage) => stage.style.removeProperty("--fill"));
      lastStageIdx = -1;
      lastPinState = { idx: -1, flow: -1, focus: -1, text: "" };
      lastSceneKey = "";
      refreshScroll(true);
    };
    if (reducedQuery.addEventListener) reducedQuery.addEventListener("change", onReducedChange);
    else if (reducedQuery.addListener) reducedQuery.addListener(onReducedChange);
  }

  // ---- reveal on scroll -----------------------------------------------------

  function setupReveals() {
    const targets = qsa(".chapter");
    if (!("IntersectionObserver" in window) || prefersReduced()) {
      targets.forEach((el) => el.classList.add("is-visible"));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            io.unobserve(entry.target);
          }
        });
      },
      { rootMargin: "-6% 0px -10% 0px", threshold: 0.06 }
    );
    targets.forEach((el) => io.observe(el));
  }

  // ---- boot -----------------------------------------------------------------

  function boot() {
    // Add the `js` class as early as possible (defer scripts run before DOMContentLoaded
    // and almost always before first paint) so the no-JS styles never flash.
    setupReveals();

    const hash = window.location.hash || "";
    const hashIsChapter = hash.length > 1 && /^#[A-Za-z][A-Za-z0-9_-]*$/.test(hash) && !/^#top$/.test(hash);
    let alreadyEntered = false;
    try {
      alreadyEntered = sessionStorage.getItem("andtrinx.entered") === "1";
    } catch (err) {
      alreadyEntered = false;
    }

    const skipIntro = hashIsChapter || alreadyEntered;
    if (skipIntro) {
      introState.entered = true;
      introState.locked = false;
      entered = true;
      body.classList.remove("intro-locked");
      body.classList.add("site-entered");
      setBehindInert(false);
      if (intro) {
        intro.setAttribute("aria-hidden", "true");
        if ("inert" in intro) intro.inert = true;
      }
      if (introBar) introBar.style.setProperty("--load", "1");
    } else {
      introState.locked = true;
      entered = false;
      body.classList.add("intro-locked");
      setBehindInert(true);
      if (intro) intro.removeAttribute("aria-hidden");
    }

    // Scene must exist before the intro loader starts so progress reflects real readiness.
    sceneStart = window.performance && performance.now ? performance.now() : Date.now();
    setupScene();
    paintIntro(skipIntro ? 1 : 0);

    if (!skipIntro) {
      // rAF starts the loader; on the first tick it reads whether the scene is ready yet.
      window.requestAnimationFrame(introTick);
    }

    loadContent().then((content) => {
      const effective = content || FALLBACK;
      applyContent(effective);
      readStageTexts();
      lastPinState = { idx: -1, flow: -1, focus: -1, text: "" };
      if (flowEl) flowEl.classList.add("is-ready");
      refreshScroll(true);
      if (skipIntro && hashIsChapter) {
        const targetEl = qs(hash);
        if (targetEl) window.setTimeout(() => targetEl.scrollIntoView({ block: "start" }), 0);
      }
    });
  }

  // Public hook for the test harness (and for curious visitors); no secrets live here.
  window.__andtrinxSite = {
    enter: function (selector, options) {
      return enterSite(selector || "#problem", options);
    },
    getState: function () {
      return {
        entered: introState.entered,
        locked: introState.locked,
        load: introState.load,
        sceneAlive: sceneAlive,
        sceneReady: sceneReady,
        fallback: fallbackMode,
        c: lastC,
        active: lastActive,
        flow: lastPinState,
        stageTexts: stageTexts.slice(),
      };
    },
  };

  boot();
})();
