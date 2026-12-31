(function () {
  "use strict";

  // ANDTRINX site admin — zero-dependency client for the /api/admin/* API.
  // All editable content is rendered from the server's GET /api/admin/content and saved with PUT.

  var SAVE_HEADER = "andtrinx-site-admin-v1";
  var MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

  var FALLBACK_META = {
    statuses: ["live", "limited", "in-development", "planned"],
    capabilityLabels: { live: "AVAILABLE", limited: "LIMITED SCOPE", "in-development": "IN DEVELOPMENT", planned: "PLANNED" },
    roadmapLabels: { live: "LIVE", limited: "LIMITED SCOPE", "in-development": "IN DEVELOPMENT", planned: "PLANNED" },
    limits: {
      label: 60,
      note: 200,
      url: 300,
      headline: 90,
      support: 280,
      short: 80,
      principle: 160,
      tagline: 60,
      capabilityLabel: 60,
      capabilityNote: 240,
      roadmapName: 60,
      roadmapNote: 240,
      maxCapabilities: 12,
      maxRoadmap: 16,
    },
  };

  var FIELD_NAMES = {
    "countdown.enabled": "Show countdown",
    "countdown.label": "Countdown label",
    "countdown.date": "Reveal date and time",
    "countdown.note": "Countdown note",
    "notice.enabled": "Show notice bar",
    "notice.text": "Notice text",
    "links.tracerDemo": "Tracer link",
    "links.sentinelDemo": "Sentinel link",
    "links.repo": "Repository link",
    "links.docs": "Docs link",
    "chapters.problem.headline": "Problem headline",
    "chapters.problem.support": "Problem support text",
    "chapters.problem.transition": "Problem closing line",
    "chapters.vision.headline": "Vision headline",
    "chapters.vision.support": "Vision support text",
    "chapters.vision.principle": "Vision principle",
    "chapters.tracer.headline": "Tracer headline",
    "chapters.tracer.subheadline": "Tracer subheadline",
    "chapters.tracer.support": "Tracer support text",
    "chapters.flow.headline": "Method headline",
    "chapters.flow.support": "Method support text",
    "chapters.ecosystem.headline": "Ecosystem headline",
    "chapters.ecosystem.support": "Ecosystem support text",
    "chapters.close.tagline": "Closing tagline",
    "flow.stages": "Method stages",
    "flow.outcomes": "Result categories",
    "capabilities": "Tracer capabilities",
    "roadmap": "Ecosystem roadmap",
  };

  var state = {
    view: "loading",
    configured: true,
    authenticated: false,
    user: null,
    storage: null,
    content: null,
    updatedAt: null,
    meta: FALLBACK_META,
    dirty: false,
    saving: false,
    loggingIn: false,
    rendering: false,
  };

  var idSeq = 0;
  function nextId(prefix) {
    idSeq += 1;
    return (prefix || "f") + "-" + idSeq;
  }

  function byId(id) {
    return document.getElementById(id);
  }

  function deepCopy(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function str(value) {
    return typeof value === "string" ? value : "";
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  /** Textareas grow with their content so long notes are never clipped (uses CSSOM, allowed by the CSP). */
  function autoGrow(el) {
    if (!el || el.tagName !== "TEXTAREA") return;
    el.style.height = "auto";
    if (!el.scrollHeight) return; // not laid out yet (hidden view)
    el.style.height = Math.min(el.scrollHeight + 2, 480) + "px";
  }

  function autoGrowAll() {
    var form = byId("editor-form");
    if (form) form.querySelectorAll("textarea.input").forEach(autoGrow);
  }

  /** Tiny DOM builder. Strings become text nodes, so user content is never parsed as HTML. */
  function h(tag, attrs) {
    var node = document.createElement(tag);
    var a = attrs || {};
    Object.keys(a).forEach(function (key) {
      var value = a[key];
      if (value === null || value === undefined || value === false) return;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (value === true) node.setAttribute(key, "");
      else node.setAttribute(key, String(value));
    });
    for (var i = 2; i < arguments.length; i++) {
      appendChildren(node, arguments[i]);
    }
    return node;
  }

  function appendChildren(node, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) {
      child.forEach(function (c) {
        appendChildren(node, c);
      });
      return;
    }
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }

  // ---- API ----

  function api(path, options) {
    var opts = options || {};
    var method = opts.method || "GET";
    var headers = {};
    if (method !== "GET") headers["x-requested-with"] = SAVE_HEADER;
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    return fetch(path, {
      method: method,
      headers: headers,
      credentials: "same-origin",
      cache: "no-store",
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }).then(function (res) {
      return res
        .json()
        .catch(function () {
          return {};
        })
        .then(function (data) {
          return { ok: res.ok, status: res.status, data: data && typeof data === "object" ? data : {} };
        });
    });
  }

  // ---- date helpers (the countdown is edited in Canada Eastern Time, matching the public site) ----

  var SITE_TIME_ZONE = "America/Toronto";
  var SITE_TIME_ZONE_LABEL = "Canada Eastern Time";

  /** Wall-clock parts (year, month, day, hour, minute) of `d` as seen in Canada Eastern Time. */
  function siteZoneParts(d) {
    var raw = {};
    try {
      var parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: SITE_TIME_ZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      }).formatToParts(d);
      parts.forEach(function (p) {
        raw[p.type] = p.value;
      });
    } catch (err) {
      // Older engines without Intl time zones: Canada Eastern Time is UTC-5 in winter.
      var e = new Date(d.getTime() - 5 * 3600000);
      raw = {
        year: String(e.getUTCFullYear()),
        month: pad2(e.getUTCMonth() + 1),
        day: pad2(e.getUTCDate()),
        hour: pad2(e.getUTCHours()),
        minute: pad2(e.getUTCMinutes()),
      };
    }
    return {
      year: Number(raw.year),
      month: Number(raw.month),
      day: Number(raw.day),
      hour: Number(raw.hour) % 24,
      minute: Number(raw.minute),
    };
  }

  /** Splits an ISO timestamp into the Canada Eastern Time date (YYYY-MM-DD) and time (HH:MM) entered in the form. */
  function isoToParts(iso) {
    var d = new Date(String(iso || ""));
    if (!iso || isNaN(d.getTime())) return { date: "", time: "" };
    var p = siteZoneParts(d);
    return {
      date: p.year + "-" + pad2(p.month) + "-" + pad2(p.day),
      time: pad2(p.hour) + ":" + pad2(p.minute),
    };
  }

  /** Joins Canada Eastern Time date + time fields into an ISO timestamp. Incomplete input is passed through so the server reports it. */
  function partsToIso(dateValue, timeValue) {
    var d = String(dateValue || "").trim();
    var t = String(timeValue || "").trim();
    if (!d) return "";
    if (!t) return d;
    var hm = t.slice(0, 5);
    var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
    if (!match || !/^\d{2}:\d{2}$/.test(hm)) return d + "T" + hm + ":00Z";
    var wall = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(hm.slice(0, 2)), Number(hm.slice(3, 5)), 0);
    if (isNaN(wall)) return d + "T" + hm + ":00Z";
    // Offset of the zone at this instant, then one correction so the entered wall time is the one kept.
    var zone = siteZoneParts(new Date(wall));
    var asUtc = Date.UTC(zone.year, zone.month - 1, zone.day, zone.hour, zone.minute, 0);
    var utc = wall - (asUtc - wall);
    return new Date(utc).toISOString();
  }

  function describeParts(dateValue, timeValue) {
    var d = String(dateValue || "").trim();
    var t = String(timeValue || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{2}:\d{2}/.test(t)) {
      return { ok: false, text: "Pick a date and a time (" + SITE_TIME_ZONE_LABEL + ") to see the preview." };
    }
    var parsed = new Date(partsToIso(d, t.slice(0, 5)));
    if (isNaN(parsed.getTime())) return { ok: false, text: "That date and time is not valid. Pick them again." };
    var p = siteZoneParts(parsed);
    return {
      ok: true,
      text: p.day + " " + MONTHS[p.month - 1] + " " + p.year + " \u00b7 " + pad2(p.hour) + ":" + pad2(p.minute) + " ET",
    };
  }

  function formatLocalTime(iso) {
    var d = new Date(iso);
    if (!iso || isNaN(d.getTime())) return "";
    try {
      return d.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
    } catch (err) {
      return d.toISOString();
    }
  }

  // ---- views ----

  function showView(name) {
    state.view = name;
    ["loading", "login", "editor"].forEach(function (v) {
      var el = byId("view-" + v);
      if (el) el.hidden = v !== name;
    });
    var logout = byId("logout-btn");
    if (logout) logout.hidden = name !== "editor";
  }

  function setLoginMessage(message) {
    var msg = byId("login-msg");
    if (!message) {
      msg.hidden = true;
      msg.textContent = "";
      return;
    }
    msg.textContent = message;
    msg.hidden = false;
  }

  function showLogin(options) {
    var opts = options || {};
    var configured = opts.configured !== false;
    state.authenticated = false;
    state.configured = configured;
    state.dirty = false;
    var form = byId("login-form");
    var disabled = byId("login-disabled");
    disabled.hidden = configured;
    form.hidden = !configured;
    byId("login-title").textContent = configured ? "Sign in to edit the site." : "Admin is turned off.";
    byId("login-lead").textContent = configured
      ? "Use the admin username and password set on the server. Only you have these."
      : "The editor stays locked until a password is set on the server.";
    setLoginMessage(opts.message || null);
    var submit = byId("login-submit");
    submit.disabled = false;
    submit.textContent = "SIGN IN";
    showView("login");
    var fx = byId("editor-ok");
    if (fx) fx.hidden = true;
    if (configured) {
      var user = byId("login-user");
      if (!user.value) user.focus();
      else byId("login-pass").focus();
    } else {
      byId("login-title").focus();
    }
  }

  // ---- dock + banners ----

  function updateDock() {
    var dock = byId("save-dock");
    var status = byId("dock-status");
    var save = byId("save-btn");
    var discard = byId("discard-btn");
    if (!dock || !status || !save || !discard) return;
    dock.classList.toggle("is-dirty", state.dirty && !state.saving);
    dock.classList.toggle("is-saving", state.saving);
    save.disabled = !state.dirty || state.saving || !state.authenticated;
    discard.disabled = !state.dirty || state.saving || !state.authenticated;
    save.textContent = state.saving ? "SAVING…" : "SAVE CHANGES";
    if (state.saving) {
      status.textContent = "Saving…";
    } else if (state.dirty) {
      status.textContent = "Unsaved changes — save to publish them.";
    } else if (state.updatedAt) {
      status.textContent = "All changes saved · last save " + formatLocalTime(state.updatedAt);
    } else {
      status.textContent = "Showing shipped defaults · nothing saved from here yet.";
    }
  }

  function setDirty(value) {
    if (state.rendering) return;
    var next = Boolean(value);
    if (next === state.dirty) return;
    state.dirty = next;
    if (next) {
      // A new edit makes an older "saved" message stale; keep validation errors until the next save.
      var ok = byId("editor-ok");
      if (ok) ok.hidden = true;
    }
    updateDock();
  }

  function clearBanners() {
    var err = byId("editor-error");
    var ok = byId("editor-ok");
    err.hidden = true;
    byId("editor-error-list").replaceChildren();
    ok.hidden = true;
    ok.replaceChildren();
  }

  function showEditorError(title, lines) {
    var err = byId("editor-error");
    var list = byId("editor-error-list");
    byId("editor-error-title").textContent = title;
    list.replaceChildren();
    (lines || []).forEach(function (line) {
      list.append(h("li", { text: line }));
    });
    if (lines && lines.length) list.hidden = false;
    else list.hidden = true;
    err.hidden = false;
    errorFocus(err);
  }

  function errorFocus(node) {
    try {
      node.focus({ preventScroll: true });
    } catch (err) {
      /* older browsers */
    }
    if (node.scrollIntoView) node.scrollIntoView({ block: "start" });
  }

  function showEditorOk(title, lines, tone) {
    var box = byId("editor-ok");
    box.className = "admin-banner " + (tone === "warn" ? "admin-banner-warn" : "admin-banner-ok");
    box.replaceChildren();
    box.append(h("p", { class: "banner-title", text: title }));
    (lines || []).forEach(function (line) {
      box.append(h("p", { text: line }));
    });
    box.hidden = false;
    if (tone === "warn" && box.scrollIntoView) box.scrollIntoView({ block: "nearest" });
  }

  function renderStorage() {
    var box = byId("storage-banner");
    var s = state.storage;
    if (!s) {
      box.hidden = true;
      return;
    }
    box.replaceChildren();
    box.hidden = false;
    if (s.mode === "github" || s.durable) {
      box.className = "admin-banner admin-banner-ok";
      box.append(
        h("p", { class: "banner-title", text: "Durable saves are on." }),
        h("p", { text: s.note || "Content is saved on this server and committed to GitHub." })
      );
    } else {
      box.className = "admin-banner admin-banner-warn";
      box.append(
        h("p", { class: "banner-title", text: "Saves are kept on this server's disk only." }),
        h("p", { text: s.note || "A free Render instance resets its disk on restart or redeploy — set SITE_GITHUB_TOKEN for durable saves, and use Export JSON as a backup." })
      );
    }
  }

  // ---- form field builders ----

  function textControl(opts) {
    var multiline = Boolean(opts.multiline);
    var attrs = { class: "input", id: opts.id };
    if (!multiline) attrs.type = opts.type || "text";
    if (multiline) attrs.rows = String(opts.rows || 2);
    if (opts.attr) {
      Object.keys(opts.attr).forEach(function (k) {
        attrs[k] = opts.attr[k];
      });
    }
    if (opts.max) attrs.maxlength = String(opts.max);
    if (opts.placeholder) attrs.placeholder = opts.placeholder;
    if (opts.spellcheck === false) attrs.spellcheck = "false";
    if (opts.autocomplete) attrs.autocomplete = opts.autocomplete;
    if (opts.inputmode) attrs.inputmode = opts.inputmode;
    var control = h(multiline ? "textarea" : "input", attrs);
    control.value = str(opts.value);
    if (typeof opts.onInput === "function") control.addEventListener("input", opts.onInput);
    return control;
  }

  function textField(opts) {
    var id = opts.id || nextId("f");
    var control = textControl(Object.assign({ id: id }, opts));
    var wrap = h("div", { class: "field" }, h("label", { class: "field-label", for: id, text: opts.label }), control);
    if (opts.help) wrap.append(h("p", { class: "field-help", text: opts.help }));
    return { wrap: wrap, control: control };
  }

  function checkField(opts) {
    var attrs = { class: "check-box", type: "checkbox" };
    Object.keys(opts.attr || {}).forEach(function (k) {
      attrs[k] = opts.attr[k];
    });
    var input = h("input", attrs);
    input.checked = Boolean(opts.checked);
    var wrap = h(
      "label",
      { class: "check" },
      input,
      h("span", { class: "check-text" }, h("span", { text: opts.label }), opts.note ? h("small", { text: opts.note }) : null)
    );
    return { wrap: wrap, control: input };
  }

  function selectField(opts) {
    var id = opts.id || nextId("f");
    var attrs = { class: "input", id: id };
    Object.keys(opts.attr || {}).forEach(function (k) {
      attrs[k] = opts.attr[k];
    });
    var select = h("select", attrs);
    var labels = opts.options || {};
    var keys = Object.keys(labels);
    var current = str(opts.value);
    keys.forEach(function (value) {
      var opt = h("option", { value: value, text: labels[value] });
      if (value === current) opt.selected = true;
      select.append(opt);
    });
    if (current && keys.indexOf(current) === -1) {
      var unknown = h("option", { value: current, text: current + " (unknown status — choose one)" });
      unknown.selected = true;
      select.append(unknown);
    }
    if (!current) select.value = keys[0] || "";
    var wrap = h("div", { class: "field" }, h("label", { class: "field-label", for: id, text: opts.label }), select);
    if (opts.help) wrap.append(h("p", { class: "field-help", text: opts.help }));
    return { wrap: wrap, control: select };
  }

  function subgroup(title, children) {
    return h("div", { class: "subgroup" }, h("h3", { class: "subgroup-title", text: title }), children);
  }

  // ---- editor rendering ----

  function renderEditor(content) {
    var form = byId("editor-form");
    var root = byId("sections-root");
    var nav = byId("editor-nav");
    var c = content;
    var L = state.meta.limits;
    var capLabels = state.meta.capabilityLabels;
    var roadLabels = state.meta.roadmapLabels;
    var navItems = [];

    state.rendering = true;
    try {
      root.replaceChildren();

      function card(opts) {
        var titleId = "sec-" + opts.id + "-title";
        navItems.push({ id: "sec-" + opts.id, label: opts.nav || opts.title });
        var section = h(
          "section",
          { class: "card", id: "sec-" + opts.id, "aria-labelledby": titleId },
          h(
            "div",
            { class: "card-head" },
            opts.eyebrow ? h("p", { class: "card-eyebrow", text: opts.eyebrow }) : null,
            h("h2", { class: "card-title", id: titleId, text: opts.title }),
            opts.help ? h("p", { class: "card-help", text: opts.help }) : null
          ),
          opts.children
        );
        if (opts.callout) {
          section.append(
            h(
              "div",
              { class: "callout" },
              h("span", { class: "callout-title", text: opts.callout.title }),
              opts.callout.text
            )
          );
        }
        root.append(section);
        return section;
      }

      // ---- 1. countdown ----
      var cdEnabled = checkField({
        label: "Show the countdown on the site",
        note: "Turn this off to hide the countdown on the intro and closing screens.",
        attr: { "data-field": "countdown.enabled" },
        checked: c.countdown.enabled,
      });
      var cdLabel = textField({
        label: "Countdown label",
        value: c.countdown.label,
        attr: { "data-field": "countdown.label" },
        max: L.label,
        placeholder: "PUBLIC REVEAL TARGET",
        help: "Small heading above the numbers.",
      });
      var dateParts = isoToParts(c.countdown.date);
      var dateInput = h("input", {
        class: "input",
        id: nextId("f"),
        type: "date",
        "data-field": "countdown.dateDate",
        "aria-label": "Reveal date in Canada Eastern Time",
      });
      dateInput.value = dateParts.date;
      var timeInput = h("input", {
        class: "input",
        id: nextId("f"),
        type: "time",
        step: "60",
        "data-field": "countdown.time",
        "aria-label": "Reveal time in Canada Eastern Time (24-hour)",
      });
      timeInput.value = dateParts.time;
      var datePreview = h("p", { class: "field-preview", "aria-live": "polite" });
      function refreshDatePreview() {
        var info = describeParts(dateInput.value, timeInput.value);
        datePreview.textContent = "Shows on the site as: " + info.text;
        datePreview.classList.toggle("is-invalid", !info.ok);
      }
      dateInput.addEventListener("input", refreshDatePreview);
      timeInput.addEventListener("input", refreshDatePreview);
      refreshDatePreview();
      var dateWrap = h(
        "div",
        { class: "field" },
        h(
          "div",
          { class: "field-grid" },
          h("div", { class: "field" }, h("label", { class: "field-label", for: dateInput.id, text: "Reveal date (Canada Eastern Time)" }), dateInput),
          h(
            "div",
            { class: "field" },
            h("label", { class: "field-label", for: timeInput.id, text: "Time (Canada Eastern Time, 24-hour)" }),
            timeInput
          )
        ),
        h(
          "p",
          { class: "field-help", text: "Enter the date and time in Canada Eastern Time (Toronto / Ottawa). Visitors everywhere see the same countdown to that exact moment. Example: 2 January 2027 at 00:00 Eastern Time is date 2027-01-02 and time 00:00." }
        ),
        datePreview
      );
      var cdNote = textField({
        label: "Countdown note",
        value: c.countdown.note,
        attr: { "data-field": "countdown.note" },
        max: L.note,
        multiline: true,
        rows: 2,
        placeholder: "A product reveal — not a token launch.",
        help: "Shown under the countdown numbers. Always make clear this is a product reveal, not a token launch.",
      });
      card({
        id: "countdown",
        eyebrow: "01 · HOMEPAGE",
        title: "Countdown",
        nav: "Countdown",
        help: "The countdown appears on the intro screen and the closing screen. Enable it, set the date and choose the wording.",
        children: [cdEnabled.wrap, cdLabel.wrap, dateWrap, cdNote.wrap],
        callout: {
          title: "HONEST COUNTDOWN",
          text:
            "Use this only for the public product reveal target (the site and first product). Never use it to announce a token date — there is no token date, ticker or contract.",
        },
      });

      // ---- 2. notice bar ----
      var noticeEnabled = checkField({
        label: "Show the notice bar at the top of the site",
        note: "A slim bar under the header, with a dismiss button for visitors.",
        attr: { "data-field": "notice.enabled" },
        checked: c.notice.enabled,
      });
      var noticeText = textField({
        label: "Notice text",
        value: c.notice.text,
        attr: { "data-field": "notice.text" },
        max: L.note,
        multiline: true,
        rows: 2,
        placeholder: "Short, factual message",
        help: "Keep it short and true — for example an update about Tracer. Leave it off if there is nothing to say.",
      });
      card({
        id: "notice",
        eyebrow: "01 · HOMEPAGE",
        title: "Notice bar",
        nav: "Notice bar",
        help: "An optional one-line message shown to every visitor at the top of the site.",
        children: [noticeEnabled.wrap, noticeText.wrap],
      });

      // ---- 3. links ----
      var links = c.links;
      function linkField(label, key, help, placeholder) {
        return textField({
          label: label,
          value: links[key],
          attr: { "data-field": "links." + key },
          max: L.url,
          placeholder: placeholder || "https://…",
          spellcheck: false,
          inputmode: "url",
          autocomplete: "off",
          help: help,
        }).wrap;
      }
      card({
        id: "links",
        eyebrow: "01 · HOMEPAGE",
        title: "Links & buttons",
        nav: "Links",
        help: "Leave a field empty to hide every button that uses it. Links must start with https:// (http://localhost is allowed for local testing), or be an anchor like #tracer.",
        children: [
          h(
            "div",
            { class: "field-grid" },
            linkField("Tracer URL", "tracerDemo", "Used by every Run Tracer button (header, menu, Tracer chapter, close screen, footer). It is empty now, so every Run Tracer link is hidden. Paste the live URL when Tracer is ready and the buttons come back."),
            linkField("Sentinel URL", "sentinelDemo", "Leave empty until Sentinel is deployed and live. Its buttons stay hidden while this is empty.")
          ),
          h(
            "div",
            { class: "field-grid" },
            linkField("GitHub repository URL", "repo", "Used by the GitHub links in the menu, the closing screen and the footer."),
            linkField("Documentation URL", "docs", "Used by the “Read the docs” buttons.")
          ),
        ],
      });

      // ---- 4. chapter copy ----
      function chapterField(group, key, label, value, max, opts) {
        var o = opts || {};
        return textField({
          label: label,
          value: value,
          attr: { "data-field": "chapters." + group + "." + key },
          max: max,
          multiline: Boolean(o.multiline),
          rows: o.rows || 2,
          help: o.help,
        }).wrap;
      }
      var ch = c.chapters;
      card({
        id: "chapters",
        eyebrow: "02 · STORY",
        title: "Chapter text",
        nav: "Chapter text",
        help: "The main words on each scroll chapter. Keep headlines short and all caps where the design expects it. The ANDTRINX name is spelled with the extra N everywhere in the text.",
        children: [
          subgroup("01 · The Problem", [
            chapterField("problem", "headline", "Headline", ch.problem.headline, L.headline),
            chapterField("problem", "support", "Support text", ch.problem.support, L.support, { multiline: true, rows: 3 }),
            chapterField("problem", "transition", "Closing line", ch.problem.transition, L.short, { help: "The bold line at the bottom of the chapter. Example: LESS GUESSING. MORE EVIDENCE." }),
          ]),
          subgroup("02 · The Vision", [
            chapterField("vision", "headline", "Headline", ch.vision.headline, L.headline),
            chapterField("vision", "support", "Support text", ch.vision.support, L.support, { multiline: true, rows: 3 }),
            chapterField("vision", "principle", "Principle", ch.vision.principle, L.principle, { multiline: true, rows: 2, help: "Shown in the highlighted box. It should state the evidence rule every agent must follow." }),
          ]),
          subgroup("03 · Tracer", [
            chapterField("tracer", "headline", "Headline", ch.tracer.headline, L.headline),
            chapterField("tracer", "subheadline", "Subheadline", ch.tracer.subheadline, L.short),
            chapterField("tracer", "support", "Support text", ch.tracer.support, L.support, { multiline: true, rows: 3 }),
          ]),
          subgroup("04 · The Method", [
            chapterField("flow", "headline", "Headline", ch.flow.headline, L.headline),
            chapterField("flow", "support", "Support text", ch.flow.support, L.support, { multiline: true, rows: 3 }),
          ]),
          subgroup("05 · The Ecosystem", [
            chapterField("ecosystem", "headline", "Headline", ch.ecosystem.headline, L.headline),
            chapterField("ecosystem", "support", "Support text", ch.ecosystem.support, L.support, { multiline: true, rows: 3 }),
          ]),
          subgroup("06 · Close", [
            chapterField("close", "tagline", "Tagline", ch.close.tagline, L.tagline, { help: "Shown under the ANDTRINX wordmark on the intro and closing screens." }),
          ]),
        ],
      });

      // ---- 5. method stages + result categories ----
      function fixedRows(kind, items, keys, options) {
        var list = h("div", { class: "item-list", "data-list": kind });
        (items || []).forEach(function (item, index) {
          var row = h("div", { class: "item-row", "data-row": kind });
          var headKids = [h("span", { class: "item-num mono", "aria-hidden": "true", text: pad2(index + 1) })];
          var body = h("div", { class: "item-body item-body--single" });
          keys.forEach(function (key, ki) {
            var def = options[key];
            var built = textField({
              label: def.label,
              value: item ? item[key] : "",
              attr: { "data-k": key },
              max: def.max,
              multiline: Boolean(def.multiline),
              rows: def.rows || 2,
            });
            if (ki === 0) headKids.push(built.wrap);
            else body.append(built.wrap);
          });
          row.append(h("div", { class: "item-head" }, headKids), body);
          list.append(row);
        });
        return list;
      }
      card({
        id: "method",
        eyebrow: "02 · STORY",
        title: "How a Trace is built",
        nav: "Method & results",
        help: "The four stages of the method animation and the three result categories that can come out of it. Exactly four stages and three categories are shown on the site.",
        children: [
          subgroup(
            "Four stages (in scroll order)",
            fixedRows(
              "stages",
              c.flow.stages,
              ["title", "text"],
              {
                title: { label: "Stage title", max: 40 },
                text: { label: "Stage text", max: 220, multiline: true, rows: 2 },
              }
            )
          ),
          subgroup(
            "Three result categories",
            fixedRows(
              "outcomes",
              c.flow.outcomes,
              ["title", "text"],
              {
                title: { label: "Category title", max: 40 },
                text: { label: "Category text", max: 240, multiline: true, rows: 2 },
              }
            )
          ),
        ],
        callout: {
          title: "HONEST RESULTS",
          text: "CONFIRMED means evidence supports the claim. FAILED means the claim was checked and evidence contradicts it. UNVERIFIABLE covers missing information or infrastructure problems — a technical failure must never be reported as a failed claim.",
        },
      });

      // ---- 6 + 7. list editors ----
      function makeItemRow(kind, item) {
        var isCap = kind === "capabilities";
        var nameKey = isCap ? "label" : "name";
        var labels = isCap ? capLabels : roadLabels;
        var data = item && typeof item === "object" ? item : {};
        var row = h("div", { class: "item-row", "data-row": kind });
        var name = textField({
          label: "Name",
          value: data[nameKey],
          attr: { "data-k": nameKey },
          max: isCap ? L.capabilityLabel : L.roadmapName,
          placeholder: isCap ? "e.g. Token inspection" : "e.g. Tracer v0.1",
        });
        var remove = h("button", {
          type: "button",
          class: "icon-btn",
          "data-act": "remove",
          "aria-label": "Remove item",
          text: "REMOVE",
        });
        var status = selectField({
          label: "Status",
          value: data.status,
          options: labels,
          attr: { "data-k": "status" },
        });
        var note = textField({
          label: "Note",
          value: data.note,
          attr: { "data-k": "note" },
          max: isCap ? L.capabilityNote : L.roadmapNote,
          multiline: true,
          rows: 3,
          placeholder: isCap ? "What works — and what does not." : "Short, factual description.",
        });
        row.append(
          h("div", { class: "item-head" }, h("span", { class: "item-num mono", "aria-hidden": "true", text: "00" }), name.wrap, remove),
          h("div", { class: "item-body" }, status.wrap, note.wrap)
        );
        return row;
      }

      function listEditor(opts) {
        var kind = opts.kind;
        var isCap = kind === "capabilities";
        var labels = isCap ? capLabels : roadLabels;
        var limit = isCap ? L.maxCapabilities : L.maxRoadmap;
        var items = Array.isArray(opts.items) ? opts.items : [];
        var list = h("div", { class: "item-list", "data-list": kind });
        items.forEach(function (item) {
          list.append(makeItemRow(kind, item));
        });
        var empty = h("p", {
          class: "item-empty",
          "data-empty": kind,
          hidden: items.length > 0,
          text: isCap ? "No capabilities listed yet. Use the button below to add one." : "No roadmap items listed yet. Use the button below to add one.",
        });
        var add = h("button", {
          type: "button",
          class: "admin-btn admin-btn-quiet mono",
          "data-act": "add",
          "data-list": kind,
          text: isCap ? "+ ADD CAPABILITY" : "+ ADD ROADMAP ITEM",
        });
        var count = h("span", { class: "list-count", id: "count-" + kind });
        return [list, empty, h("div", { class: "list-foot" }, add, count)];
      }

      var built = listEditor({ kind: "capabilities", items: c.capabilities });
      card({
        id: "capabilities",
        eyebrow: "03 · TRACER",
        title: "Tracer capabilities",
        nav: "Tracer statuses",
        help: "These become the feature tags in the Tracer chapter and the status legend. Mark something AVAILABLE only when it is implemented, tested and approved. Use LIMITED SCOPE when only part of it works, and say exactly what is covered — and what is not — in the note.",
        children: built,
        callout: {
          title: "STATUS RULES",
          text: "AVAILABLE = built, tested and approved. LIMITED SCOPE = only the stated part works. IN DEVELOPMENT = being built and tested. PLANNED = a direction, not available yet. Never describe planned or partial work as live, and never add a token price, ticker, contract address or promised date.",
        },
      });

      var builtRoad = listEditor({ kind: "roadmap", items: c.roadmap });
      card({
        id: "roadmap",
        eyebrow: "04 · ECOSYSTEM",
        title: "Ecosystem roadmap",
        nav: "Roadmap",
        help: "The list of agents and projects in the Ecosystem chapter. Use only real names and honest statuses — no invented agents, no token utility, no dates that are not confirmed.",
        children: builtRoad,
        callout: {
          title: "STATUS MEANINGS",
          text: "LIVE = implemented, tested and approved. LIMITED SCOPE = only the stated scope works. IN DEVELOPMENT = being built and tested. PLANNED = a direction — not available yet.",
        },
      });

      // ---- 8. backup ----
      var exportBtn = h("button", { type: "button", class: "admin-btn admin-btn-quiet mono", id: "export-btn", text: "EXPORT JSON" });
      var importTrigger = h("button", { type: "button", class: "admin-btn admin-btn-quiet mono", id: "import-trigger", text: "IMPORT JSON…" });
      var importFile = h("input", { type: "file", id: "import-file", class: "sr-only", accept: ".json,application/json", tabindex: "-1" });
      exportBtn.addEventListener("click", exportJson);
      importTrigger.addEventListener("click", function () {
        importFile.click();
      });
      importFile.addEventListener("change", onImportFile);
      card({
        id: "backup",
        eyebrow: "05 · SAFETY",
        title: "Backup & restore",
        nav: "Backup",
        help: "Export downloads a JSON file of the values currently in this form, including unsaved edits — keep it as a backup. Import loads a backup file into the form so you can review it first; nothing is published until you press Save changes.",
        children: [
          h("div", { class: "backup-actions" }, exportBtn, importTrigger, importFile),
          h("p", { class: "import-status", id: "import-status", role: "status", "aria-live": "polite", hidden: true }),
        ],
      });

      // section navigation
      nav.replaceChildren();
      nav.append(h("p", { class: "editor-nav-title", text: "Sections" }));
      navItems.forEach(function (item) {
        nav.append(h("a", { href: "#" + item.id, text: item.label }));
      });

      // list numbering, counts, add-button limits
      updateList("capabilities");
      updateList("roadmap");
      form.querySelectorAll("textarea.input").forEach(autoGrow);
    } finally {
      state.rendering = false;
    }
  }

  // ---- list editing ----

  function listElements(kind) {
    var form = byId("editor-form");
    return {
      form: form,
      list: form.querySelector('[data-list="' + kind + '"]'),
      rows: Array.prototype.slice.call(form.querySelectorAll('[data-row="' + kind + '"]')),
      empty: form.querySelector('[data-empty="' + kind + '"]'),
    };
  }

  function updateList(kind) {
    var els = listElements(kind);
    var L = state.meta.limits;
    var max = kind === "capabilities" ? L.maxCapabilities : L.maxRoadmap;
    els.rows.forEach(function (row, index) {
      var num = row.querySelector(".item-num");
      if (num) num.textContent = pad2(index + 1);
      var remove = row.querySelector('[data-act="remove"]');
      if (remove) remove.setAttribute("aria-label", "Remove item " + (index + 1));
    });
    if (els.empty) els.empty.hidden = els.rows.length > 0;
    var count = byId("count-" + kind);
    if (count) count.textContent = els.rows.length + " / " + max;
    var add = els.form.querySelector('[data-act="add"][data-list="' + kind + '"]');
    if (add) add.disabled = els.rows.length >= max;
  }

  function addListItem(kind) {
    var els = listElements(kind);
    if (!els.list) return;
    var L = state.meta.limits;
    var max = kind === "capabilities" ? L.maxCapabilities : L.maxRoadmap;
    if (els.rows.length >= max) return;
    var row = makeNewItemRow(kind);
    els.list.append(row);
    row.querySelectorAll("textarea.input").forEach(autoGrow);
    updateList(kind);
    setDirty(true);
    var nameInput = row.querySelector('[data-k="label"], [data-k="name"]');
    if (nameInput) nameInput.focus();
  }

  function makeNewItemRow(kind) {
    // Reuse the same structure the renderer built for existing rows.
    var isCap = kind === "capabilities";
    var nameKey = isCap ? "label" : "name";
    var labels = isCap ? state.meta.capabilityLabels : state.meta.roadmapLabels;
    var L = state.meta.limits;
    var row = h("div", { class: "item-row", "data-row": kind });
    var name = textField({
      label: "Name",
      value: "",
      attr: { "data-k": nameKey },
      max: isCap ? L.capabilityLabel : L.roadmapName,
      placeholder: isCap ? "e.g. Token inspection" : "e.g. Tracer v0.1",
    });
    var remove = h("button", {
      type: "button",
      class: "icon-btn",
      "data-act": "remove",
      "aria-label": "Remove item",
      text: "REMOVE",
    });
    var status = selectField({ label: "Status", value: "planned", options: labels, attr: { "data-k": "status" } });
    var note = textField({
      label: "Note",
      value: "",
      attr: { "data-k": "note" },
      max: isCap ? L.capabilityNote : L.roadmapNote,
      multiline: true,
      rows: 3,
      placeholder: isCap ? "What works — and what does not." : "Short, factual description.",
    });
    row.append(
      h("div", { class: "item-head" }, h("span", { class: "item-num mono", "aria-hidden": "true", text: "00" }), name.wrap, remove),
      h("div", { class: "item-body" }, status.wrap, note.wrap)
    );
    return row;
  }

  // ---- reading + writing the form ----

  function fieldEl(name) {
    return byId("editor-form").querySelector('[data-field="' + name + '"]');
  }

  function fieldValue(name) {
    var el = fieldEl(name);
    return el ? el.value.trim() : "";
  }

  function fieldChecked(name) {
    var el = fieldEl(name);
    return el ? Boolean(el.checked) : false;
  }

  function readRows(kind, keys) {
    var rows = byId("editor-form").querySelectorAll('[data-row="' + kind + '"]');
    return Array.prototype.map.call(rows, function (row) {
      var out = {};
      keys.forEach(function (key) {
        var ctl = row.querySelector('[data-k="' + key + '"]');
        out[key] = ctl ? String(ctl.value).trim() : "";
      });
      return out;
    });
  }

  function collectContent() {
    return {
      countdown: {
        enabled: fieldChecked("countdown.enabled"),
        label: fieldValue("countdown.label"),
        date: partsToIso(fieldValue("countdown.dateDate"), fieldValue("countdown.time")),
        note: fieldValue("countdown.note"),
      },
      notice: { enabled: fieldChecked("notice.enabled"), text: fieldValue("notice.text") },
      links: {
        tracerDemo: fieldValue("links.tracerDemo"),
        sentinelDemo: fieldValue("links.sentinelDemo"),
        repo: fieldValue("links.repo"),
        docs: fieldValue("links.docs"),
      },
      chapters: {
        problem: {
          headline: fieldValue("chapters.problem.headline"),
          support: fieldValue("chapters.problem.support"),
          transition: fieldValue("chapters.problem.transition"),
        },
        vision: {
          headline: fieldValue("chapters.vision.headline"),
          support: fieldValue("chapters.vision.support"),
          principle: fieldValue("chapters.vision.principle"),
        },
        tracer: {
          headline: fieldValue("chapters.tracer.headline"),
          subheadline: fieldValue("chapters.tracer.subheadline"),
          support: fieldValue("chapters.tracer.support"),
        },
        flow: { headline: fieldValue("chapters.flow.headline"), support: fieldValue("chapters.flow.support") },
        ecosystem: { headline: fieldValue("chapters.ecosystem.headline"), support: fieldValue("chapters.ecosystem.support") },
        close: { tagline: fieldValue("chapters.close.tagline") },
      },
      flow: {
        stages: readRows("stages", ["title", "text"]),
        outcomes: readRows("outcomes", ["title", "text"]),
      },
      capabilities: readRows("capabilities", ["label", "status", "note"]),
      roadmap: readRows("roadmap", ["name", "status", "note"]),
    };
  }

  // ---- friendly validation messages ----

  function friendlyPath(path) {
    if (FIELD_NAMES[path]) return FIELD_NAMES[path];
    var m = /^capabilities\[(\d+)\]\.(\w+)$/.exec(path);
    if (m) return "Capability " + (Number(m[1]) + 1) + " (" + ({ label: "name", status: "status", note: "note" }[m[2]] || m[2]) + ")";
    m = /^roadmap\[(\d+)\]\.(\w+)$/.exec(path);
    if (m) return "Roadmap item " + (Number(m[1]) + 1) + " (" + ({ name: "name", status: "status", note: "note" }[m[2]] || m[2]) + ")";
    m = /^flow\.stages\[(\d+)\]\.(\w+)$/.exec(path);
    if (m) return "Stage " + (Number(m[1]) + 1) + " (" + (m[2] === "title" ? "title" : "text") + ")";
    m = /^flow\.outcomes\[(\d+)\]\.(\w+)$/.exec(path);
    if (m) return "Result category " + (Number(m[1]) + 1) + " (" + (m[2] === "title" ? "title" : "text") + ")";
    return null;
  }

  function friendlyError(message) {
    var text = String(message || "");
    var m = /^([A-Za-z0-9_.]+(?:\[\d+\])?)\s+([\s\S]+)$/.exec(text);
    if (!m) return text;
    var name = friendlyPath(m[1]);
    return name ? name + " " + m[2] : text;
  }

  // ---- import / export ----

  function setImportStatus(message) {
    var el = byId("import-status");
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    el.textContent = message;
    el.hidden = false;
  }

  function exportJson() {
    var content = collectContent();
    var doc = Object.assign({ schema: 1, exportedAt: new Date().toISOString(), updatedAt: state.updatedAt || null }, content);
    var blob = new Blob([JSON.stringify(doc, null, 2) + "\n"], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var link = h("a", { href: url, download: "andtrinx-site-content-" + new Date().toISOString().slice(0, 10) + ".json" });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 4000);
    setImportStatus("Exported the values currently in this form (including any unsaved edits).");
  }

  function mergeImported(base, incoming) {
    var out = deepCopy(base);
    if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) return out;
    ["countdown", "notice", "links"].forEach(function (key) {
      if (incoming[key] && typeof incoming[key] === "object" && !Array.isArray(incoming[key])) {
        out[key] = Object.assign({}, out[key], incoming[key]);
      }
    });
    if (incoming.chapters && typeof incoming.chapters === "object" && !Array.isArray(incoming.chapters)) {
      Object.keys(out.chapters).forEach(function (group) {
        var g = incoming.chapters[group];
        if (g && typeof g === "object" && !Array.isArray(g)) out.chapters[group] = Object.assign({}, out.chapters[group], g);
      });
    }
    if (incoming.flow && typeof incoming.flow === "object" && !Array.isArray(incoming.flow)) {
      if (Array.isArray(incoming.flow.stages) && incoming.flow.stages.length === 4) {
        out.flow.stages = out.flow.stages.map(function (stage, i) {
          var inc = incoming.flow.stages[i];
          return Object.assign({}, stage, inc && typeof inc === "object" ? inc : {});
        });
      }
      if (Array.isArray(incoming.flow.outcomes) && incoming.flow.outcomes.length === 3) {
        out.flow.outcomes = out.flow.outcomes.map(function (outcome, i) {
          var inc = incoming.flow.outcomes[i];
          return Object.assign({}, outcome, inc && typeof inc === "object" ? inc : {});
        });
      }
    }
    var L = state.meta.limits;
    if (Array.isArray(incoming.capabilities)) {
      out.capabilities = incoming.capabilities.slice(0, L.maxCapabilities).map(function (item) {
        return Object.assign({ label: "", status: "planned", note: "" }, item && typeof item === "object" && !Array.isArray(item) ? item : {});
      });
    }
    if (Array.isArray(incoming.roadmap)) {
      out.roadmap = incoming.roadmap.slice(0, L.maxRoadmap).map(function (item) {
        return Object.assign({ name: "", status: "planned", note: "" }, item && typeof item === "object" && !Array.isArray(item) ? item : {});
      });
    }
    return out;
  }

  function onImportFile(event) {
    var input = event.target;
    var file = input.files && input.files[0];
    input.value = "";
    if (!file) return;
    if (file.size > 200000) {
      setImportStatus("That file is too large to be a site content backup (limit 200 KB). Nothing was changed.");
      return;
    }
    file
      .text()
      .then(function (text) {
        var parsed;
        try {
          parsed = JSON.parse(text);
        } catch (err) {
          setImportStatus("That file is not valid JSON. Nothing was changed.");
          return;
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          setImportStatus("That file does not look like a site content backup. Nothing was changed.");
          return;
        }
        var incoming = parsed.content && typeof parsed.content === "object" && !Array.isArray(parsed.content) ? parsed.content : parsed;
        var known = ["countdown", "notice", "links", "chapters", "flow", "capabilities", "roadmap"];
        var hasAny = known.some(function (key) {
          return Object.prototype.hasOwnProperty.call(incoming, key);
        });
        if (!hasAny) {
          setImportStatus("That file does not look like a site content backup. Nothing was changed.");
          return;
        }
        var base = collectContent();
        var merged = mergeImported(base, incoming);
        renderEditor(merged);
        setDirty(true);
        setImportStatus("Loaded “" + file.name + "” into the form. Review it, then press Save changes to publish.");
        var trigger = byId("import-trigger");
        if (trigger) trigger.focus();
      })
      .catch(function () {
        setImportStatus("Could not read that file. Nothing was changed.");
      });
  }

  // ---- editor lifecycle ----

  function applyEditor(data) {
    state.content = deepCopy(data.content);
    state.updatedAt = data.updatedAt || null;
    state.storage = data.storage || state.storage || null;
    var meta = data.meta && typeof data.meta === "object" ? data.meta : {};
    state.meta = {
      statuses: Array.isArray(meta.statuses) && meta.statuses.length ? meta.statuses : FALLBACK_META.statuses,
      capabilityLabels: Object.assign({}, FALLBACK_META.capabilityLabels, meta.capabilityLabels || {}),
      roadmapLabels: Object.assign({}, FALLBACK_META.roadmapLabels, meta.roadmapLabels || {}),
      limits: Object.assign({}, FALLBACK_META.limits, meta.limits || {}),
      saveHeader: typeof meta.saveHeader === "string" ? meta.saveHeader : SAVE_HEADER,
    };
    state.authenticated = true;
    state.dirty = false;
    state.saving = false;
    renderStorage();
    clearBanners();
    renderEditor(state.content);
    updateDock();
    showView("editor");
    autoGrowAll();
    var title = byId("editor-title");
    if (title) title.focus({ preventScroll: true });
  }

  function loadEditor() {
    showView("loading");
    return api("/api/admin/content")
      .then(function (res) {
        if (res.status === 401) {
          showLogin({ message: "Your session has ended. Sign in again." });
          return;
        }
        if (!res.ok) {
          showLogin({ message: res.data.error || "Could not load the site content. Reload to try again." });
          return;
        }
        applyEditor(res.data);
      })
      .catch(function () {
        showLogin({ message: "Could not reach the server. Check your connection and reload the page." });
      });
  }

  function applySaved(data) {
    state.content = deepCopy(data.content);
    state.updatedAt = data.updatedAt || new Date().toISOString();
    if (data.storage) state.storage = data.storage;
    state.dirty = false;
    state.saving = false;
    renderStorage();
    clearBanners();
    renderEditor(state.content);
    updateDock();
    autoGrowAll();

    var saved = data.saved && typeof data.saved === "object" ? data.saved : {};
    var gh = saved.github && typeof saved.github === "object" ? saved.github : {};
    var local = saved.local && typeof saved.local === "object" ? saved.local : {};
    var lines = [];
    var tone = "ok";
    var title = "Saved. The public site now shows these changes.";
    if (gh.configured && gh.ok) {
      lines.push("Durable GitHub copy updated" + (gh.commit ? " (commit " + gh.commit + ")." : "."));
    }
    if (gh.configured && !gh.ok) {
      tone = "warn";
      title = "Saved on this server — but the GitHub copy failed.";
      lines.push(gh.error || "The GitHub save failed.");
      lines.push("If this server restarts before the GitHub copy succeeds, these edits may be lost. Try saving again, or use Export JSON to keep a backup.");
    }
    if (local.ok === false && gh.ok === true) {
      tone = "warn";
      title = "Saved to GitHub — but this server could not write its local copy.";
      lines.push(local.error || "The server disk write failed.");
    }
    showEditorOk(title, lines, tone);
  }

  function onSubmit(event) {
    event.preventDefault();
    if (state.saving || !state.authenticated) return;
    if (!state.dirty) return;
    clearBanners();
    var content = collectContent();
    state.saving = true;
    updateDock();
    api("/api/admin/content", { method: "PUT", body: content })
      .then(function (res) {
        if (res.ok) {
          applySaved(res.data);
          return;
        }
        state.saving = false;
        if (res.status === 401) {
          state.dirty = false;
          showLogin({ message: "Your session expired. Sign in again. The edits in this tab were not saved." });
          return;
        }
        updateDock();
        if (res.status === 400) {
          var list = Array.isArray(res.data.errors) ? res.data.errors.map(friendlyError) : [];
          if (!list.length) list = [res.data.error || "Some fields need fixing."];
          showEditorError("Some fields need fixing. Nothing was saved.", list);
        } else if (res.status === 409) {
          showEditorError("A save is already in progress.", [res.data.error || "Wait a moment and press Save changes again."]);
        } else if (res.status === 413) {
          showEditorError("The content is too large to save.", [res.data.error || "Shorten some of the text and try again."]);
        } else {
          showEditorError("Could not save. Nothing was published.", [res.data.error || "The server returned HTTP " + res.status + ". Try again in a moment."]);
        }
      })
      .catch(function () {
        state.saving = false;
        updateDock();
        showEditorError("Could not reach the server. Nothing was saved.", [
          "Check your connection and press Save changes again. Your edits are still in this tab.",
        ]);
      });
  }

  function onFormChanged(event) {
    if (event && event.target && event.target.tagName === "TEXTAREA") autoGrow(event.target);
    setDirty(true);
  }

  function onFormClick(event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var btn = target.closest("[data-act]");
    if (!btn) return;
    var act = btn.getAttribute("data-act");
    if (act === "add") {
      var kind = btn.getAttribute("data-list");
      if (kind === "capabilities" || kind === "roadmap") addListItem(kind);
      return;
    }
    if (act === "remove") {
      var row = btn.closest(".item-row");
      if (!row) return;
      var rowKind = row.getAttribute("data-row");
      if (rowKind !== "capabilities" && rowKind !== "roadmap") return;
      row.remove();
      updateList(rowKind);
      setDirty(true);
      var add = byId("editor-form").querySelector('[data-act="add"][data-list="' + rowKind + '"]');
      if (add && !add.disabled) add.focus();
    }
  }

  function onLoginSubmit(event) {
    event.preventDefault();
    if (state.loggingIn) return;
    var username = byId("login-user").value.trim();
    var password = byId("login-pass").value;
    setLoginMessage(null);
    if (!username || !password) {
      setLoginMessage("Enter your username and password.");
      (username ? byId("login-pass") : byId("login-user")).focus();
      return;
    }
    state.loggingIn = true;
    var submit = byId("login-submit");
    submit.disabled = true;
    submit.textContent = "SIGNING IN…";
    api("/api/admin/login", { method: "POST", body: { username: username, password: password } })
      .then(function (res) {
        state.loggingIn = false;
        submit.disabled = false;
        submit.textContent = "SIGN IN";
        if (res.ok) {
          byId("login-pass").value = "";
          state.user = res.data.user || username;
          state.storage = res.data.storage || null;
          state.authenticated = true;
          loadEditor();
          return;
        }
        if (res.status === 503) {
          showLogin({ message: res.data.error || "Admin is disabled on this server.", configured: false });
        } else if (res.status === 401) {
          setLoginMessage("Wrong username or password.");
          byId("login-pass").focus();
          byId("login-pass").select();
        } else if (res.status === 429) {
          var secs = Number(res.data.retryAfterSeconds) || 60;
          setLoginMessage("Too many sign-in attempts. Try again in " + (secs >= 90 ? Math.ceil(secs / 60) + " minutes" : secs + " seconds") + ".");
        } else {
          setLoginMessage(res.data.error || "Could not sign in. Try again.");
        }
      })
      .catch(function () {
        state.loggingIn = false;
        submit.disabled = false;
        submit.textContent = "SIGN IN";
        setLoginMessage("Could not reach the server. Check your connection and try again.");
      });
  }

  function onLogout() {
    if (state.saving) return;
    if (state.dirty && !window.confirm("You have unsaved changes. Sign out anyway?")) return;
    var btn = byId("logout-btn");
    btn.disabled = true;
    api("/api/admin/logout", { method: "POST", body: {} })
      .catch(function () {
        return null;
      })
      .then(function () {
        btn.disabled = false;
        state.user = null;
        state.dirty = false;
        state.content = null;
        byId("sections-root").replaceChildren();
        byId("editor-nav").replaceChildren();
        showLogin({ message: "You have been signed out." });
      });
  }

  function onDiscard() {
    if (!state.dirty || state.saving) return;
    if (!window.confirm("Discard all unsaved edits and reload the saved content?")) return;
    loadEditor();
  }

  function wireStaticEvents() {
    byId("login-form").addEventListener("submit", onLoginSubmit);
    byId("logout-btn").addEventListener("click", onLogout);
    var form = byId("editor-form");
    form.addEventListener("submit", onSubmit);
    form.addEventListener("input", onFormChanged);
    form.addEventListener("change", onFormChanged);
    form.addEventListener("click", onFormClick);
    byId("discard-btn").addEventListener("click", onDiscard);
    var resizeTimer = 0;
    window.addEventListener("resize", function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(autoGrowAll, 120);
    });
    window.addEventListener("beforeunload", function (event) {
      if (state.dirty && state.authenticated) {
        event.preventDefault();
        event.returnValue = "";
      }
    });
  }

  function init() {
    wireStaticEvents();
    api("/api/admin/session")
      .then(function (res) {
        if (!res.ok) {
          showLogin({ message: res.data.error || "Could not check your session. Reload the page to try again." });
          return;
        }
        var s = res.data;
        if (!s.configured) {
          showLogin({ configured: false });
          return;
        }
        if (s.authenticated) {
          state.user = s.user || null;
          state.storage = s.storage || null;
          state.authenticated = true;
          loadEditor();
          return;
        }
        showLogin({});
      })
      .catch(function () {
        showLogin({ message: "Could not reach the server. Check your connection and reload the page." });
      });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
