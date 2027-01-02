// Andtrinx main site — editable content model, defaults and validation (zero dependencies).
//
// Everything the owner can change from /admin lives here: the countdown, notice bar, external
// links, chapter copy, Tracer capability statuses and the ecosystem roadmap. The defaults are
// what the site ships with; `site/content.json` (written by the admin) overrides them.
//
// Truth rules baked into the defaults (docs/03-roadmap.md, docs/05-sentinel.md):
//  - The countdown is for the public reveal target (2 Jan 2027, 00:00 Canada Eastern Time), clearly "not a token launch".
//  - No agent link is shown by default. Tracer stays unlinked until the owner pastes its URL in /admin.
//  - Tracer capabilities are only marked `live` when implemented and tested; partial scopes are
//    `limited` with the scope stated; planned things are `planned`.
//  - No token ticker, contract address, price, user counts or launch date is present.

export const SITE_VERSION = "0.1.0";
export const CONTENT_SCHEMA = 1;

/** Allowed status values, in display order. */
export const SITE_STATUSES = Object.freeze(["live", "limited", "in-development", "planned"]);

/** Legend labels for the ecosystem roadmap. */
export const SITE_STATUS_LABELS = Object.freeze({
  live: "LIVE",
  limited: "LIMITED SCOPE",
  "in-development": "IN DEVELOPMENT",
  planned: "PLANNED",
});

/** Labels used on Tracer capability tags (the brief calls working ones "Available"). */
export const CAPABILITY_STATUS_LABELS = Object.freeze({
  live: "AVAILABLE",
  limited: "LIMITED SCOPE",
  "in-development": "IN DEVELOPMENT",
  planned: "PLANNED",
});

const LIMITS = Object.freeze({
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
});

// https, http on localhost/loopback (local testing), a #anchor or a single-slash /path. Protocol-relative
// URLs (//host) and every other scheme are rejected.
const URL_PATTERN = /^(?:https:\/\/[^\s"'<>]+|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?(?:\/[^\s"'<>]*)?|#[A-Za-z0-9_-]+|\/(?!\/)[A-Za-z0-9_\-./#?=&%]*)$/;

const DEFAULT_CONTENT = Object.freeze({
  countdown: Object.freeze({
    enabled: true,
    label: "PUBLIC REVEAL TARGET",
    date: "2027-01-02T00:00:00-05:00",
    note: "A product reveal — not a token launch.",
  }),
  notice: Object.freeze({ enabled: false, text: "" }),
  links: Object.freeze({
    tracerDemo: "",
    sentinelDemo: "",
    repo: "https://github.com/Devolxxa1/andtrinx-site",
    docs: "https://github.com/Devolxxa1/andtrinx-site/tree/main/docs",
  }),
  chapters: Object.freeze({
    problem: Object.freeze({
      headline: "CRYPTO IS FULL OF CLAIMS.",
      support:
        "Trust should not depend on a convincing explanation. Important claims need evidence that can be examined.",
      transition: "LESS GUESSING. MORE EVIDENCE.",
    }),
    vision: Object.freeze({
      headline: "A VERIFICATION-FIRST CRYPTO AI AGENT ECOSYSTEM.",
      support:
        "Specialised agents designed to inspect crypto activity, examine claims and present evidence.",
      principle: "IF AN AGENT MAKES A CLAIM, IT MUST BE ABLE TO SHOW EVIDENCE.",
    }),
    tracer: Object.freeze({
      headline: "MEET TRACER.",
      subheadline: "THE FIRST ANDTRINX AGENT.",
      support:
        "Tracer inspects tokens and crypto-project claims, then organises the available on-chain evidence into a structured result.",
    }),
    flow: Object.freeze({
      headline: "HOW A TRACE IS BUILT.",
      support: "Four measured stages. Every result carries its evidence, its source and a status.",
    }),
    ecosystem: Object.freeze({
      headline: "ONE EVIDENCE STANDARD. A GROWING ECOSYSTEM.",
      support:
        "Tracer is the first step. ANDTRINX is building toward a broader ecosystem of specialised verification agents.",
    }),
    close: Object.freeze({ tagline: "SEE THE EVIDENCE." }),
  }),
  flow: Object.freeze({
    stages: Object.freeze([
      Object.freeze({ title: "INPUT", text: "Start with a token, contract or claim." }),
      Object.freeze({ title: "INSPECT", text: "Examine relevant on-chain information." }),
      Object.freeze({ title: "VERIFY", text: "Check available evidence and reconcile the findings." }),
      Object.freeze({ title: "TRACE", text: "Present a structured result with supporting evidence." }),
    ]),
    outcomes: Object.freeze([
      Object.freeze({ title: "CONFIRMED", text: "Evidence supports the checked claim." }),
      Object.freeze({ title: "FAILED", text: "The claim was checked and evidence contradicts it." }),
      Object.freeze({
        title: "UNVERIFIABLE",
        text: "Available information or infrastructure did not allow a reliable conclusion.",
      }),
    ]),
  }),
  capabilities: Object.freeze([
    Object.freeze({
      label: "Token inspection",
      status: "live",
      note: "Contract, metadata, ownership, liquidity, LP-lock and top-10 holder checks — each with a status and evidence.",
    }),
    Object.freeze({
      label: "Burn audit",
      status: "live",
      note: "Burned supply reconstructed from full Transfer history and reconciled against live balanceOf().",
    }),
    Object.freeze({
      label: "Holder distribution",
      status: "live",
      note: "Top-10 concentration rebuilt from full Transfer history and reconciled.",
    }),
    Object.freeze({
      label: "Payment verification",
      status: "live",
      note: "Native ETH and ERC-20 payments or burns checked against the claimed transaction.",
    }),
    Object.freeze({
      label: "LP-lock checks",
      status: "limited",
      note: "Pons graduation only.",
    }),
    Object.freeze({
      label: "Ownership check",
      status: "limited",
      note: "owner() only — no roles, proxies or multisig.",
    }),
    Object.freeze({
      label: "Liquidity checks",
      status: "limited",
      note: "Market-data-reported pools — not an on-chain reserve verification.",
    }),
  ]),
  roadmap: Object.freeze([
    Object.freeze({
      name: "Tracer v0.1",
      status: "live",
      note: "Token diligence (inspect_token), burn audit (audit_burns — the Burn Tracer function) and payment verification (verify_transfer).",
    }),
    Object.freeze({
      name: "Sentinel v0.1",
      status: "in-development",
      note: "One-shot token security-surface and wallet approval checks, plus watch mode (saved watches, change receipts and per-device alerts). CLI + MCP and the standalone app are built and tested; hosted scheduling and device alerts are still being finished.",
    }),
    Object.freeze({
      name: "Liquidity Guard",
      status: "planned",
      note: "Sentinel watch rule — monitor a token's liquidity pools and changes over time. Tracer shows the current pools as a snapshot.",
    }),
    Object.freeze({
      name: "Holder Delta",
      status: "planned",
      note: "How token ownership changes over time. On hold — likely a before/after option inside Tracer rather than a separate agent.",
    }),
    Object.freeze({
      name: "Deployer & Funding Trace",
      status: "planned",
      note: "New separate agent — deployers and wallet funding relationships, shown only as observed transactions.",
    }),
    Object.freeze({
      name: "Claim Checker",
      status: "planned",
      note: "Check claims made by crypto projects against evidence.",
    }),
    Object.freeze({
      name: "Pulse",
      status: "planned",
      note: "Sentinel wallet-watch rule (was Watchtower) — monitor selected wallets and important activity.",
    }),
    Object.freeze({
      name: "ANDTRINX token",
      status: "planned",
      note: "Planned after Tracer, gated. No contract, no ticker, no date promised.",
    }),
  ]),
});

/** Fresh deep copy of the shipped default content. */
export function defaultContent() {
  return JSON.parse(JSON.stringify(DEFAULT_CONTENT));
}

export function contentLimits() {
  return { ...LIMITS };
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Validate + normalise a full content document (as sent by the admin form or read from disk).
 * Returns `{ ok, content, errors }`; on any error `content` is null. Unknown keys are ignored and
 * every output string is trimmed, so the result is always safe to serialise.
 */
export function validateContent(input) {
  const errors = [];
  if (!isPlainObject(input)) return { ok: false, content: null, errors: ["Content must be a JSON object."] };

  const takeStr = (raw, path, { min = 1, max }) => {
    if (typeof raw !== "string") {
      errors.push(`${path} must be text.`);
      return "";
    }
    const value = raw.trim();
    if (value.length < min) errors.push(`${path} is required.`);
    if (typeof max === "number" && value.length > max) {
      errors.push(`${path} must be at most ${max} characters (got ${value.length}).`);
    }
    return value;
  };
  const takeBool = (raw, path) => {
    if (typeof raw !== "boolean") {
      errors.push(`${path} must be true or false.`);
      return false;
    }
    return raw;
  };
  const takeGroup = (raw, path) => {
    if (!isPlainObject(raw)) {
      errors.push(`${path} must be an object.`);
      return null;
    }
    return raw;
  };
  const takeUrl = (raw, path, { required = false } = {}) => {
    if (typeof raw !== "string") {
      errors.push(`${path} must be text.`);
      return "";
    }
    const value = raw.trim();
    if (!value) {
      if (required) errors.push(`${path} is required.`);
      return "";
    }
    if (value.length > LIMITS.url) errors.push(`${path} must be at most ${LIMITS.url} characters.`);
    if (!URL_PATTERN.test(value)) {
      errors.push(`${path} must be an https:// address (http://localhost is allowed for local testing), a #anchor or a /path.`);
    }
    return value;
  };

  // ---- countdown ----
  const countdownIn = takeGroup(input.countdown, "countdown");
  let countdown = { enabled: true, label: "", date: "", note: "" };
  if (countdownIn) {
    const label = takeStr(countdownIn.label, "countdown.label", { max: LIMITS.label });
    const note = takeStr(countdownIn.note, "countdown.note", { min: 0, max: LIMITS.note });
    const dateRaw = takeStr(countdownIn.date, "countdown.date", { max: 40 });
    const parsed = Date.parse(dateRaw);
    const year = Number.isNaN(parsed) ? NaN : new Date(parsed).getUTCFullYear();
    if (Number.isNaN(parsed) || year < 2020 || year > 2100) {
      errors.push("countdown.date must be an ISO date such as 2027-01-02T00:00:00-05:00.");
    }
    countdown = {
      enabled: takeBool(countdownIn.enabled, "countdown.enabled"),
      label,
      date: Number.isNaN(parsed) ? dateRaw : new Date(parsed).toISOString(),
      note,
    };
  }

  // ---- notice ----
  const noticeIn = takeGroup(input.notice, "notice");
  let notice = { enabled: false, text: "" };
  if (noticeIn) {
    notice = {
      enabled: takeBool(noticeIn.enabled, "notice.enabled"),
      text: takeStr(noticeIn.text, "notice.text", { min: 0, max: LIMITS.note }),
    };
  }

  // ---- links ----
  const linksIn = takeGroup(input.links, "links");
  let links = { tracerDemo: "", sentinelDemo: "", repo: "", docs: "" };
  if (linksIn) {
    links = {
      tracerDemo: takeUrl(linksIn.tracerDemo, "links.tracerDemo"),
      sentinelDemo: takeUrl(linksIn.sentinelDemo, "links.sentinelDemo"),
      repo: takeUrl(linksIn.repo, "links.repo"),
      docs: takeUrl(linksIn.docs, "links.docs"),
    };
  }

  // ---- chapters ----
  const chaptersIn = takeGroup(input.chapters, "chapters");
  let chapters = {
    problem: { headline: "", support: "", transition: "" },
    vision: { headline: "", support: "", principle: "" },
    tracer: { headline: "", subheadline: "", support: "" },
    flow: { headline: "", support: "" },
    ecosystem: { headline: "", support: "" },
    close: { tagline: "" },
  };
  if (chaptersIn) {
    const ch = (name) => takeGroup(chaptersIn[name], `chapters.${name}`) || {};
    const problem = ch("problem");
    const vision = ch("vision");
    const tracer = ch("tracer");
    const flow = ch("flow");
    const ecosystem = ch("ecosystem");
    const close = ch("close");
    chapters = {
      problem: {
        headline: takeStr(problem.headline, "chapters.problem.headline", { max: LIMITS.headline }),
        support: takeStr(problem.support, "chapters.problem.support", { max: LIMITS.support }),
        transition: takeStr(problem.transition, "chapters.problem.transition", { min: 0, max: LIMITS.short }),
      },
      vision: {
        headline: takeStr(vision.headline, "chapters.vision.headline", { max: LIMITS.headline }),
        support: takeStr(vision.support, "chapters.vision.support", { max: LIMITS.support }),
        principle: takeStr(vision.principle, "chapters.vision.principle", { min: 0, max: LIMITS.principle }),
      },
      tracer: {
        headline: takeStr(tracer.headline, "chapters.tracer.headline", { max: LIMITS.headline }),
        subheadline: takeStr(tracer.subheadline, "chapters.tracer.subheadline", { min: 0, max: LIMITS.short }),
        support: takeStr(tracer.support, "chapters.tracer.support", { max: LIMITS.support }),
      },
      flow: {
        headline: takeStr(flow.headline, "chapters.flow.headline", { max: LIMITS.headline }),
        support: takeStr(flow.support, "chapters.flow.support", { max: LIMITS.support }),
      },
      ecosystem: {
        headline: takeStr(ecosystem.headline, "chapters.ecosystem.headline", { max: LIMITS.headline }),
        support: takeStr(ecosystem.support, "chapters.ecosystem.support", { max: LIMITS.support }),
      },
      close: {
        tagline: takeStr(close.tagline, "chapters.close.tagline", { max: LIMITS.tagline }),
      },
    };
  }

  // ---- flow stages + outcomes ----
  const flowIn = takeGroup(input.flow, "flow");
  let flow = { stages: [], outcomes: [] };
  if (flowIn) {
    if (!Array.isArray(flowIn.stages) || flowIn.stages.length !== 4) {
      errors.push("flow.stages must contain exactly 4 stages.");
    } else {
      flow.stages = flowIn.stages.map((stage, i) => {
        const s = takeGroup(stage, `flow.stages[${i}]`) || {};
        return {
          title: takeStr(s.title, `flow.stages[${i}].title`, { max: 40 }),
          text: takeStr(s.text, `flow.stages[${i}].text`, { max: 220 }),
        };
      });
    }
    if (!Array.isArray(flowIn.outcomes) || flowIn.outcomes.length !== 3) {
      errors.push("flow.outcomes must contain exactly 3 result categories.");
    } else {
      flow.outcomes = flowIn.outcomes.map((outcome, i) => {
        const o = takeGroup(outcome, `flow.outcomes[${i}]`) || {};
        return {
          title: takeStr(o.title, `flow.outcomes[${i}].title`, { max: 40 }),
          text: takeStr(o.text, `flow.outcomes[${i}].text`, { max: 240 }),
        };
      });
    }
  }

  // ---- capabilities ----
  let capabilities = [];
  if (!Array.isArray(input.capabilities)) {
    errors.push("capabilities must be an array.");
  } else if (input.capabilities.length > LIMITS.maxCapabilities) {
    errors.push(`capabilities may list at most ${LIMITS.maxCapabilities} items.`);
  } else {
    capabilities = input.capabilities.map((item, i) => {
      const c = takeGroup(item, `capabilities[${i}]`) || {};
      const status = typeof c.status === "string" ? c.status : "";
      if (!SITE_STATUSES.includes(status)) {
        errors.push(`capabilities[${i}].status must be one of: ${SITE_STATUSES.join(", ")}.`);
      }
      return {
        label: takeStr(c.label, `capabilities[${i}].label`, { max: LIMITS.capabilityLabel }),
        status: SITE_STATUSES.includes(status) ? status : "planned",
        note: takeStr(c.note, `capabilities[${i}].note`, { min: 0, max: LIMITS.capabilityNote }),
      };
    });
  }

  // ---- roadmap ----
  let roadmap = [];
  if (!Array.isArray(input.roadmap)) {
    errors.push("roadmap must be an array.");
  } else if (input.roadmap.length > LIMITS.maxRoadmap) {
    errors.push(`roadmap may list at most ${LIMITS.maxRoadmap} items.`);
  } else {
    roadmap = input.roadmap.map((item, i) => {
      const r = takeGroup(item, `roadmap[${i}]`) || {};
      const status = typeof r.status === "string" ? r.status : "";
      if (!SITE_STATUSES.includes(status)) {
        errors.push(`roadmap[${i}].status must be one of: ${SITE_STATUSES.join(", ")}.`);
      }
      return {
        name: takeStr(r.name, `roadmap[${i}].name`, { max: LIMITS.roadmapName }),
        status: SITE_STATUSES.includes(status) ? status : "planned",
        note: takeStr(r.note, `roadmap[${i}].note`, { min: 0, max: LIMITS.roadmapNote }),
      };
    });
  }

  if (errors.length) return { ok: false, content: null, errors };
  return {
    ok: true,
    content: { countdown, notice, links, chapters, flow, capabilities, roadmap },
    errors: [],
  };
}

/**
 * Merge a stored content file (possibly partial or older) with the defaults, validating every
 * field. Invalid fields fall back to the default so a hand-edited file cannot break the site.
 * Returns `{ content, errors }`.
 */
export function loadContentLenient(raw) {
  const defaults = defaultContent();
  if (!isPlainObject(raw)) return { content: defaults, errors: ["Content file is not an object; using defaults."] };
  const merged = {
    countdown: isPlainObject(raw.countdown) ? { ...defaults.countdown, ...raw.countdown } : defaults.countdown,
    notice: isPlainObject(raw.notice) ? { ...defaults.notice, ...raw.notice } : defaults.notice,
    links: isPlainObject(raw.links) ? { ...defaults.links, ...raw.links } : defaults.links,
    chapters: isPlainObject(raw.chapters)
      ? Object.fromEntries(
          Object.entries(defaults.chapters).map(([group, values]) => [
            group,
            isPlainObject(raw.chapters[group]) ? { ...values, ...raw.chapters[group] } : values,
          ]),
        )
      : defaults.chapters,
    flow: isPlainObject(raw.flow)
      ? {
          stages: Array.isArray(raw.flow.stages) ? raw.flow.stages : defaults.flow.stages,
          outcomes: Array.isArray(raw.flow.outcomes) ? raw.flow.outcomes : defaults.flow.outcomes,
        }
      : defaults.flow,
    capabilities: Array.isArray(raw.capabilities) ? raw.capabilities : defaults.capabilities,
    roadmap: Array.isArray(raw.roadmap) ? raw.roadmap : defaults.roadmap,
  };
  const result = validateContent(merged);
  if (result.ok) return { content: result.content, errors: [] };
  return { content: defaults, errors: result.errors };
}

/**
 * Merge a partial patch into an existing content document, apply it, validate the result and
 * return `{ ok, content, errors }`. Used by the admin API so older clients can send only what changed.
 */
export function patchContent(current, patch) {
  if (!isPlainObject(patch)) return { ok: false, content: null, errors: ["Patch must be a JSON object."] };
  const base = JSON.parse(JSON.stringify(current));
  const merged = { ...base };
  for (const key of ["countdown", "notice", "links", "chapters", "flow", "capabilities", "roadmap"]) {
    if (patch[key] === undefined) continue;
    if (key === "chapters" && isPlainObject(patch.chapters)) {
      merged.chapters = { ...base.chapters };
      for (const [group, values] of Object.entries(patch.chapters)) {
        if (isPlainObject(values) && isPlainObject(base.chapters[group])) {
          merged.chapters[group] = { ...base.chapters[group], ...values };
        } else {
          merged.chapters[group] = values;
        }
      }
    } else if (["countdown", "notice", "links", "flow"].includes(key) && isPlainObject(patch[key])) {
      // Object groups accept partial patches (e.g. only `{ countdown: { enabled: false } }`).
      merged[key] = { ...base[key], ...patch[key] };
    } else {
      merged[key] = patch[key];
    }
  }
  return validateContent(merged);
}
