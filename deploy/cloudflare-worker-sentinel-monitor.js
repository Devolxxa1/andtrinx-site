// Andtrinx Sentinel - hosted watch monitor Worker (Cloudflare Workers, free plan OK).
//
// GENERATED FILE - do not edit by hand. Source:
//   src/tracer/watch-rules.mjs + src/tracer/sentinel-worker.template.js
// Rebuild: npm run build:sentinel-worker
//
// What it does (two jobs in one Worker, own name: sentinel-monitor):
//   1. Cron Trigger -> runs every watch in SENTINEL_WATCHES through the Sentinel API, compares the
//      fresh signed Trace with the baseline stored in KV, records a change receipt when a rule
//      fires, and POSTs it to SENTINEL_ALERT_WEBHOOK (failed deliveries retry on the next tick).
//   2. GET /api/watch -> the watch list with last run, baseline time and alert history.
//      Every other request is forwarded to the Sentinel Vercel origin (front door).
//
// Deploy (dashboard only, no CLI/npm):
//   dash.cloudflare.com -> Workers & Pages -> Create -> Worker -> name it `sentinel-monitor`
//   -> Deploy -> Edit code -> paste this whole file -> Deploy.
//   -> Storage & Databases -> KV -> create namespace `sentinel-watch`
//   -> Worker -> Settings -> Bindings -> KV namespace: variable name SENTINEL_KV -> `sentinel-watch`
//   -> Settings -> Variables and Secrets (plain text):
//        SENTINEL_WATCHES       [{"kind":"token","address":"0x...","label":"MEMORIA"}]
//                               or [{"kind":"wallet","wallet":"0x...","token":"0x...","label":"my wallet"}]
//        SENTINEL_ALERT_WEBHOOK https://discord.com/api/webhooks/...   (or any URL accepting JSON POST)
//        SENTINEL_ORIGIN        (optional) defaults to https://and-sentinel-site.vercel.app
//   -> Settings -> Triggers -> Cron Triggers -> Add: e.g. `*/15 * * * *` (every 15 minutes)
//   First tick stores the baseline (no alert); later ticks alert only on changes.
//
// Not an audit, not a safety verdict: every alert is a change receipt with evidence.

// Andtrinx Sentinel watch rules — pure, dependency-free (no Node built-ins, no imports).
// Shared by src/tracer/watch.mjs (CLI, Node) and the Cloudflare Worker monitor (built into a
// single self-contained file by scripts/build-sentinel-worker.mjs). Keep this file free of
// Node-only APIs: crypto.randomUUID() is used for alert ids.
//
// Deterministic change detection only: a rule fires only when the baseline and the new Trace
// both have the data it needs; incomplete scans / unavailable sources stay silent. Every change
// is an observation (what changed, with evidence), never a threat/safety verdict.

const nowIso = () => new Date().toISOString();
const errText = (err) => (err?.message ? String(err.message) : String(err));

export function subjectOf(watch) {
  return watch.kind === "wallet" ? `wallet ${watch.wallet} on token ${watch.token}` : `token ${watch.address}`;
}

export function watchTitle(watch) {
  return watch.label ? `${watch.label} (${subjectOf(watch)})` : subjectOf(watch);
}


// ---------- baseline snapshots ----------

/** Compact snapshot of a Trace: claim status + evidence only (what the diff rules read). */
export function snapshotFromTrace(trace) {
  if (!trace || !Array.isArray(trace.claims)) throw new Error("snapshotFromTrace needs a Trace with claims");
  return {
    traceId: trace.traceId,
    task: trace.task,
    subject: trace.subject,
    createdAt: trace.createdAt,
    finalizedAt: trace.finalizedAt ?? null,
    summary: trace.summary ?? null,
    claims: trace.claims.map((c) => ({ id: c.id, status: c.status, evidence: c.evidence ?? null })),
  };
}

// ---------- diff helpers ----------

function claimOf(trace, id) {
  if (!trace || !Array.isArray(trace.claims)) return null;
  return trace.claims.find((c) => c.id === id) ?? null;
}

function statusOf(trace, id) {
  return claimOf(trace, id)?.status ?? null;
}

function evidenceOf(trace, id) {
  return claimOf(trace, id)?.evidence ?? null;
}

function toBig(value) {
  if (typeof value === "bigint") return value;
  if (typeof value === "string" && /^\d+$/.test(value)) {
    try {
      return BigInt(value);
    } catch {
      return null;
    }
  }
  return null;
}

const addrEq = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();

// Verified-source claims that match names. Each maps to a rule + how to read matched names.
const SOURCE_MATCH_RULES = Object.freeze([
  {
    claimId: "source_owner_restricted_functions",
    rule: "restricted_functions_detected",
    label: "Functions with a common access-control modifier",
    names: (ev) =>
      Array.isArray(ev?.restrictedFunctions)
        ? ev.restrictedFunctions.map((f) => `${f.function} (${f.modifier})`)
        : [],
  },
  {
    claimId: "source_mint_function",
    rule: "mint_function_detected",
    label: "Mint-style ABI function(s)",
    names: (ev) => (Array.isArray(ev?.matchedFunctions) ? ev.matchedFunctions : []),
  },
  {
    claimId: "source_blacklist_function",
    rule: "blacklist_function_detected",
    label: "Blacklist-style ABI function(s)",
    names: (ev) => (Array.isArray(ev?.matchedFunctions) ? ev.matchedFunctions : []),
  },
  {
    claimId: "source_pause_function",
    rule: "pause_function_detected",
    label: "Pause-style ABI function(s)",
    names: (ev) => (Array.isArray(ev?.matchedFunctions) ? ev.matchedFunctions : []),
  },
  {
    claimId: "source_fee_or_tax_logic",
    rule: "fee_or_tax_detected",
    label: "Fee/tax identifiers",
    names: (ev) => [
      ...(Array.isArray(ev?.matchedFunctions) ? ev.matchedFunctions : []),
      ...(Array.isArray(ev?.matchedSourceTerms) ? ev.matchedSourceTerms.map((t) => `source term ${t}`) : []),
    ],
  },
]);

// ---------- token diff ----------

/**
 * Deterministic change rules for token_security_check. Returns
 * `[{ rule, claimIds, summary, evidence }]`. Never fires on an incomplete scan or an
 * unavailable Blockscout lookup, and never asserts intent — only observed changes.
 */
export function diffTokenTraces(prev, next) {
  const changes = [];
  const add = (rule, claimIds, summary, evidence) => changes.push({ rule, claimIds, summary, evidence });

  // 1. Contract bytecode disappeared ------------------------------------------------
  if (statusOf(prev, "contract_exists") === "confirmed" && statusOf(next, "contract_exists") === "failed") {
    add("contract_removed", ["contract_exists"], "Contract bytecode is no longer present at this address.", {
      previousCodeSizeBytes: evidenceOf(prev, "contract_exists")?.codeSizeBytes ?? null,
      codeSizeBytes: 0,
    });
  }

  // 2. New mint Transfer events from 0x0 ---------------------------------------------
  const pMint = evidenceOf(prev, "mint_events_observed");
  const nMint = evidenceOf(next, "mint_events_observed");
  if (pMint?.complete === true && nMint?.complete === true && Number.isInteger(pMint.mintCount) && nMint.mintCount > pMint.mintCount) {
    const delta = nMint.mintCount - pMint.mintCount;
    const symbol = nMint.lastMint?.symbol ?? "";
    add(
      "new_mint_events",
      ["mint_events_observed"],
      `${delta} new mint Transfer${delta === 1 ? "" : "s"} from 0x0 observed (mint events ${pMint.mintCount} → ${nMint.mintCount}; total minted ${pMint.totalMintedFormatted ?? "?"} → ${nMint.totalMintedFormatted ?? "?"}${symbol ? ` ${symbol}` : ""}).`,
      {
        previousMintCount: pMint.mintCount,
        mintCount: nMint.mintCount,
        newMintCount: delta,
        previousTotalMintedFormatted: pMint.totalMintedFormatted ?? null,
        totalMintedFormatted: nMint.totalMintedFormatted ?? null,
        largestMint: nMint.largestMint ?? null,
        lastMint: nMint.lastMint ?? null,
      }
    );
  }

  // 3. New OwnershipTransferred events -------------------------------------------------
  const pOwn = evidenceOf(prev, "ownership_transfers");
  const nOwn = evidenceOf(next, "ownership_transfers");
  if (pOwn?.complete === true && nOwn?.complete === true && Number.isInteger(pOwn.count) && nOwn.count > pOwn.count) {
    const delta = nOwn.count - pOwn.count;
    add(
      "ownership_transferred",
      ["ownership_transfers"],
      `${delta} new OwnershipTransferred event${delta === 1 ? "" : "s"} observed (total ${pOwn.count} → ${nOwn.count}).`,
      { previousCount: pOwn.count, count: nOwn.count, newCount: delta, lastEvent: nOwn.lastEvent ?? null, recentEvents: nOwn.recentEvents ?? null }
    );
  }

  // 4. owner() address changed / renounced --------------------------------------------
  const pOwner = evidenceOf(prev, "ownership_active");
  const nOwner = evidenceOf(next, "ownership_active");
  if (pOwner && nOwner && !pOwner.error && !nOwner.error) {
    // A zero-address owner() result means renounced / no active owner, not an address change.
    const before = pOwner.owner && pOwner.renounced !== true ? String(pOwner.owner).toLowerCase() : null;
    const after = nOwner.owner && nOwner.renounced !== true ? String(nOwner.owner).toLowerCase() : null;
    if (before && after && before !== after) {
      add("owner_changed", ["ownership_active"], `owner() address changed from ${before} to ${after}.`, {
        previousOwner: before,
        owner: after,
        renounced: nOwner.renounced === true,
      });
    } else if (before && nOwner.renounced === true) {
      add("owner_changed", ["ownership_active"], `owner() now returns the zero address (was ${before}); ownership appears renounced.`, {
        previousOwner: before,
        owner: null,
        renounced: true,
      });
    } else if (pOwner.renounced === true && after) {
      add("owner_changed", ["ownership_active"], `owner() returned the zero address before; it now returns ${after}.`, {
        previousOwner: null,
        owner: after,
        renounced: false,
      });
    }
  }

  // 5. New Paused / Unpaused events -----------------------------------------------------
  const pPause = evidenceOf(prev, "pause_events_observed");
  const nPause = evidenceOf(next, "pause_events_observed");
  if (pPause?.complete === true && nPause?.complete === true) {
    if (Number.isInteger(pPause.pausedCount) && Number.isInteger(nPause.pausedCount) && nPause.pausedCount > pPause.pausedCount) {
      const delta = nPause.pausedCount - pPause.pausedCount;
      add("pause_event", ["pause_events_observed"], `${delta} new Paused event${delta === 1 ? "" : "s"} observed (Paused count ${pPause.pausedCount} → ${nPause.pausedCount}).`, {
        previousPausedCount: pPause.pausedCount,
        pausedCount: nPause.pausedCount,
        newPausedCount: delta,
        lastPaused: nPause.lastPaused ?? null,
        latestEvent: nPause.latestEvent ?? null,
      });
    }
    if (Number.isInteger(pPause.unpausedCount) && Number.isInteger(nPause.unpausedCount) && nPause.unpausedCount > pPause.unpausedCount) {
      const delta = nPause.unpausedCount - pPause.unpausedCount;
      add("unpause_event", ["pause_events_observed"], `${delta} new Unpaused event${delta === 1 ? "" : "s"} observed (Unpaused count ${pPause.unpausedCount} → ${nPause.unpausedCount}).`, {
        previousUnpausedCount: pPause.unpausedCount,
        unpausedCount: nPause.unpausedCount,
        newUnpausedCount: delta,
        lastUnpaused: nPause.lastUnpaused ?? null,
        latestEvent: nPause.latestEvent ?? null,
      });
    }
  }

  // 6. Verified source / ABI on Blockscout ----------------------------------------------
  const pSrcStatus = statusOf(prev, "verified_source_available");
  const nSrcStatus = statusOf(next, "verified_source_available");
  if (nSrcStatus === "confirmed" && pSrcStatus !== "confirmed") {
    const ev = evidenceOf(next, "verified_source_available") ?? {};
    add(
      "source_verified",
      ["verified_source_available"],
      `Verified source and ABI are now available on Blockscout (contract ${ev.contractName || "unnamed"}, ${ev.abiFunctionCount ?? "?"} ABI function(s)).`,
      {
        previousStatus: pSrcStatus,
        contractName: ev.contractName ?? null,
        abiFunctionCount: ev.abiFunctionCount ?? null,
        sourceChars: ev.sourceChars ?? null,
        compilerVersion: ev.compilerVersion ?? null,
        verifiedAt: ev.verifiedAt ?? null,
      }
    );
  } else if (pSrcStatus === "confirmed" && nSrcStatus === "failed") {
    const ev = evidenceOf(next, "verified_source_available") ?? {};
    add("source_verification_lost", ["verified_source_available"], "Blockscout no longer reports verified source and ABI for this address.", {
      notFound: ev.notFound ?? null,
      error: ev.error ?? null,
    });
  }

  // 7. Proxy now reported -----------------------------------------------------------------
  if (statusOf(next, "proxy_contract") === "confirmed" && statusOf(prev, "proxy_contract") !== "confirmed") {
    const ev = evidenceOf(next, "proxy_contract") ?? {};
    add(
      "proxy_reported",
      ["proxy_contract"],
      `Blockscout now reports this contract as a proxy${ev.proxyType ? ` (${ev.proxyType})` : ""}${Array.isArray(ev.implementations) && ev.implementations.length ? ` with implementation ${ev.implementations.join(", ")}` : ""}.`,
      { previousStatus: statusOf(prev, "proxy_contract"), proxyType: ev.proxyType ?? null, implementations: ev.implementations ?? [], contractName: ev.contractName ?? null }
    );
  }

  // 8. New names matched in verified source / ABI -------------------------------------------
  for (const rule of SOURCE_MATCH_RULES) {
    const nClaim = claimOf(next, rule.claimId);
    if (!nClaim || nClaim.status !== "confirmed") continue;
    const nNames = rule.names(nClaim.evidence);
    const pClaim = claimOf(prev, rule.claimId);
    const pNames = pClaim?.status === "confirmed" ? rule.names(pClaim.evidence) : [];
    const added = nNames.filter((n) => !pNames.includes(n));
    if (!added.length) continue;
    const fresh = pClaim?.status !== "confirmed";
    add(
      rule.rule,
      [rule.claimId],
      fresh
        ? `${rule.label} matched in verified source/ABI: ${added.join(", ")}.`
        : `New ${rule.label.toLowerCase()} matched in verified source/ABI: ${added.join(", ")}.`,
      {
        claimId: rule.claimId,
        previousStatus: pClaim?.status ?? null,
        status: "confirmed",
        matched: nNames,
        added,
        source: "Blockscout verified source/ABI (name match only)",
      }
    );
  }

  return changes;
}

// ---------- wallet diff ----------

/**
 * Deterministic change rules for wallet_approvals. Only fires when both the baseline and
 * the new scan completed; an incomplete scan is never treated as "no change".
 */
export function diffWalletTraces(prev, next) {
  const changes = [];
  const add = (rule, claimIds, summary, evidence) => changes.push({ rule, claimIds, summary, evidence });

  const pScan = evidenceOf(prev, "approval_history_scanned");
  const nScan = evidenceOf(next, "approval_history_scanned");
  if (pScan?.complete !== true || nScan?.complete !== true) return changes;

  // 1. New Approval events emitted by the token for this wallet -------------------------
  const pFound = evidenceOf(prev, "approvals_found");
  const nFound = evidenceOf(next, "approvals_found");
  if (pFound?.complete === true && nFound?.complete === true && Number.isInteger(pFound.approvalEvents) && nFound.approvalEvents > pFound.approvalEvents) {
    const delta = nFound.approvalEvents - pFound.approvalEvents;
    add(
      "new_approval_events",
      ["approvals_found"],
      `${delta} new Approval event${delta === 1 ? "" : "s"} emitted by the token for this wallet (approval events ${pFound.approvalEvents} → ${nFound.approvalEvents}; distinct spenders ${pFound.distinctSpenders} → ${nFound.distinctSpenders}).`,
      {
        previousApprovalEvents: pFound.approvalEvents,
        approvalEvents: nFound.approvalEvents,
        newApprovalEvents: delta,
        distinctSpenders: nFound.distinctSpenders ?? null,
        mostRecentApproval: nFound.mostRecentApproval ?? null,
        recentApprovals: nFound.recentApprovals ?? null,
      }
    );
  }

  // 2. Per-spender current allowance changes ---------------------------------------------
  const pairsOf = (trace) => {
    const ev = evidenceOf(trace, "outstanding_approvals");
    const map = new Map();
    if (Array.isArray(ev?.pairs)) {
      for (const row of ev.pairs) map.set(String(row.spender).toLowerCase(), row);
    }
    return map;
  };
  const prevPairs = pairsOf(prev);
  const nextPairs = pairsOf(next);
  const allowanceView = (row) => ({
    spender: String(row.spender).toLowerCase(),
    lastApprovalBlock: row.lastApprovalBlock ?? null,
    lastApprovalTxHash: row.lastApprovalTxHash ?? null,
    previousAllowanceRaw: row.previousAllowanceRaw ?? null,
    currentAllowanceRaw: row.currentAllowanceRaw ?? null,
    previousAllowanceFormatted: row.previousAllowanceFormatted ?? null,
    currentAllowanceFormatted: row.currentAllowanceFormatted ?? null,
    unlimited: row.unlimited === true,
  });

  for (const [spender, nRow] of nextPairs) {
    if (nRow.readOk !== true) continue;
    const nRaw = toBig(nRow.currentAllowanceRaw) ?? 0n;
    const pRow = prevPairs.get(spender);
    if (!pRow) {
      // Spender did not appear in the baseline history at all.
      if (nRaw > 0n) {
        const unlimited = nRow.unlimited === true;
        add(
          unlimited ? "new_unlimited_approval" : "new_outstanding_approval",
          ["outstanding_approvals", "unlimited_approvals"],
          unlimited
            ? `New unlimited approval to spender ${spender} (allowance ≥ 2^255).`
            : `New outstanding approval to spender ${spender}: ${nRow.currentAllowanceFormatted ?? "?"} (raw ${nRow.currentAllowanceRaw}).`,
          allowanceView({ ...nRow, previousAllowanceRaw: null, previousAllowanceFormatted: null })
        );
      }
      continue;
    }
    if (pRow.readOk !== true) {
      // Previous allowance read failed: cannot tell whether this is new. Still flag a
      // current unlimited allowance that was not confirmed unlimited before? No — without
      // a baseline number a change cannot be asserted. It stays silent.
      continue;
    }
    const pRaw = toBig(pRow.currentAllowanceRaw) ?? 0n;
    if (nRaw <= pRaw) continue;
    const pUnlimited = pRow.unlimited === true;
    const nUnlimited = nRow.unlimited === true;
    if (nUnlimited && !pUnlimited) {
      add(
        "unlimited_approval_granted",
        ["unlimited_approvals"],
        `Approval to spender ${spender} is now unlimited (was ${pRow.currentAllowanceFormatted ?? "raw " + pRow.currentAllowanceRaw}).`,
        allowanceView({ ...nRow, previousAllowanceRaw: pRow.currentAllowanceRaw, previousAllowanceFormatted: pRow.currentAllowanceFormatted ?? null })
      );
    } else if (!nUnlimited) {
      add(
        "allowance_increased",
        ["outstanding_approvals"],
        `Allowance to spender ${spender} increased from ${pRow.currentAllowanceFormatted ?? "raw " + pRow.currentAllowanceRaw} to ${nRow.currentAllowanceFormatted ?? "raw " + nRow.currentAllowanceRaw}.`,
        allowanceView({ ...nRow, previousAllowanceRaw: pRow.currentAllowanceRaw, previousAllowanceFormatted: pRow.currentAllowanceFormatted ?? null })
      );
    }
  }

  return changes;
}

/** Diff a previous baseline (Trace or snapshot) against a new Trace. */
export function diffTraces(prev, next) {
  if (!prev || !next) return { changes: [], statusChanges: [] };
  const statusChanges = [];
  for (const nc of next.claims ?? []) {
    const pc = claimOf(prev, nc.id);
    if (pc && pc.status !== nc.status) statusChanges.push({ id: nc.id, from: pc.status, to: nc.status });
  }
  let changes = [];
  if (next.task === "token_security_check") changes = diffTokenTraces(prev, next);
  else if (next.task === "wallet_approvals") changes = diffWalletTraces(prev, next);
  return { changes, statusChanges };
}

// ---------- alerts ----------

export const ALERT_EVENT = "sentinel.watch.alert";

function hash32(text, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** Stable dedupe key for a change set (non-cryptographic; pure JS so Workers and Node agree). */
export function fingerprintChanges(watch, changes) {
  const text = JSON.stringify({ watch: watch.id, changes: changes.map((c) => ({ rule: c.rule, evidence: c.evidence })) });
  return `${hash32(text, 0x811c9dc5)}${hash32(text, 0x9e3779b9)}${text.length.toString(16)}`;
}

export const CHANGE_RULE_PUBLIC = {
  contract_removed: "Contract bytecode no longer present",
  new_mint_events: "New mint Transfer(s) from 0x0",
  ownership_transferred: "New OwnershipTransferred event(s)",
  owner_changed: "owner() changed",
  pause_event: "New Paused event(s)",
  unpause_event: "New Unpaused event(s)",
  source_verified: "Verified source/ABI now available",
  source_verification_lost: "Verified source/ABI no longer reported",
  proxy_reported: "Proxy now reported by Blockscout",
  restricted_functions_detected: "Access-restricted function names matched",
  mint_function_detected: "Mint-style function name(s) matched",
  blacklist_function_detected: "Blacklist-style function name(s) matched",
  pause_function_detected: "Pause-style function name(s) matched",
  fee_or_tax_detected: "Fee/tax identifiers matched",
  new_approval_events: "New Approval event(s)",
  new_outstanding_approval: "New outstanding approval",
  new_unlimited_approval: "New unlimited approval",
  unlimited_approval_granted: "Approval is now unlimited",
  allowance_increased: "Allowance increased",
};

/** Plain-English text for one alert (also sent as the webhook `text` / `content`). */
export function alertText(watch, alert) {
  const lines = [];
  lines.push(`Sentinel watch: ${watchTitle(watch)}`);
  lines.push(`${alert.changes.length} change${alert.changes.length === 1 ? "" : "s"} since the previous check (${alert.at}):`);
  for (const c of alert.changes) {
    lines.push(`- [${CHANGE_RULE_PUBLIC[c.rule] ?? c.rule}] ${c.summary}`);
  }
  lines.push(`trace: ${alert.traceId} · alert: ${alert.id}`);
  lines.push("This is a change receipt, not an audit or safety verdict. Each line is an observation from the named source; check the evidence before acting.");
  return lines.join("\n");
}

export function newAlertId() {
  const uuid = globalThis.crypto && typeof globalThis.crypto.randomUUID === "function" ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  return `a_${String(uuid).replace(/-/g, "").slice(0, 10)}`;
}

export function buildAlert(watch, trace, changes, at = new Date().toISOString()) {
  const alert = {
    id: newAlertId(),
    at,
    traceId: trace.traceId ?? null,
    traceSummary: trace.summary ?? null,
    fingerprint: fingerprintChanges(watch, changes),
    changes,
    text: "",
    delivered: false,
    deliveredAt: null,
    attempts: 0,
    lastError: null,
  };
  alert.text = alertText(watch, alert);
  return alert;
}

/** Webhook payload for one alert (also used by deliverAlert). */
export function alertPayload(watch, alert) {
  return {
    source: "andtrinx-sentinel-watch",
    event: ALERT_EVENT,
    alertId: alert.id,
    at: alert.at,
    watch: { id: watch.id, kind: watch.kind, label: watch.label || null, subject: subjectOf(watch) },
    traceId: alert.traceId,
    traceSummary: alert.traceSummary ?? null,
    text: alert.text,
    content: alert.text,
    changes: alert.changes,
  };
}

/**
 * POST one alert to a webhook URL. Never throws. 2xx counts as delivered.
 * Generic JSON webhook; `content` is included so a Discord webhook URL works as-is.
 */
export async function deliverAlert(watch, alert, { webhookUrl, fetchFn = globalThis.fetch } = {}) {
  if (!webhookUrl) return { ok: false, skipped: true, error: "no webhook URL configured" };
  if (typeof fetchFn !== "function") return { ok: false, error: "fetch is not available in this Node runtime" };
  try {
    const res = await fetchFn(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(alertPayload(watch, alert)),
    });
    if (res && res.ok) return { ok: true, status: res.status };
    return { ok: false, status: res?.status ?? null, error: `webhook returned HTTP ${res?.status ?? "error"}` };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
}

/** Try to deliver every undelivered alert (optionally for one watch only). */
export async function deliverPendingAlerts(store, { webhookUrl, fetchFn, now = nowIso, watchId = null } = {}) {
  const summary = { configured: !!webhookUrl, attempted: 0, delivered: 0, failed: 0, skipped: !webhookUrl };
  if (!webhookUrl) return summary;
  for (const watch of store.watches) {
    if (watchId && watch.id !== watchId) continue;
    for (const alert of watch.alerts ?? []) {
      if (alert.delivered) continue;
      summary.attempted++;
      const result = await deliverAlert(watch, alert, { webhookUrl, fetchFn });
      alert.attempts = (alert.attempts ?? 0) + 1;
      if (result.ok) {
        alert.delivered = true;
        alert.deliveredAt = now();
        alert.lastError = null;
        summary.delivered++;
      } else {
        alert.lastError = result.error ?? "delivery failed";
        summary.failed++;
      }
    }
  }
  return summary;
}

// =====================================================================================
// Worker glue (src/tracer/sentinel-worker.template.js)
// =====================================================================================

// =====================================================================================
// Worker glue — sentinel front door + hosted watch monitor (cron).
// This file is inlined after src/tracer/watch-rules.mjs by scripts/build-sentinel-worker.mjs.
// =====================================================================================

const DEFAULT_ORIGIN = "https://and-sentinel-site.vercel.app";
const STATE_KEY = "sentinel:watch-state";
const STATE_VERSION = 1;
const VISITOR_HEADER = "X-Andtrinx-Visitor-IP";
const WORKER_ALERT_LIMIT = 50;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function parseWatches(env) {
  let list;
  try {
    list = JSON.parse(env.SENTINEL_WATCHES);
  } catch {
    throw new Error("SENTINEL_WATCHES is not valid JSON");
  }
  if (!Array.isArray(list)) throw new Error("SENTINEL_WATCHES must be a JSON array");
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const kind = item && item.kind === "wallet" ? "wallet" : item && item.kind === "token" ? "token" : null;
    if (!kind) continue;
    let watch;
    if (kind === "token") {
      if (typeof item.address !== "string" || !ADDRESS_RE.test(item.address)) continue;
      const address = item.address.toLowerCase();
      watch = { id: `token_${address}`, kind: "token", label: typeof item.label === "string" ? item.label : "", address };
    } else {
      if (typeof item.wallet !== "string" || !ADDRESS_RE.test(item.wallet)) continue;
      if (typeof item.token !== "string" || !ADDRESS_RE.test(item.token)) continue;
      const wallet = item.wallet.toLowerCase();
      const token = item.token.toLowerCase();
      watch = { id: `wallet_${wallet}_${token}`, kind: "wallet", label: typeof item.label === "string" ? item.label : "", wallet, token };
    }
    if (seen.has(watch.id)) continue;
    seen.add(watch.id);
    out.push(watch);
  }
  return out;
}

function freshWatch(w) {
  return { ...w, baseline: null, lastRunAt: null, lastRunStatus: null, lastError: null, lastAlertFingerprint: null, alerts: [] };
}

// Sync the configured watch list (env) with stored state: existing watches keep their
// baseline, alert history and delivery state; new ones start empty; removed ones are dropped.
// An empty/absent SENTINEL_WATCHES keeps whatever is stored (so a typo cannot wipe baselines).
function syncWatches(env, state) {
  const raw = env && env.SENTINEL_WATCHES;
  if (raw === undefined || raw === null || String(raw).trim() === "") return state.watches ?? [];
  const stored = new Map((state.watches ?? []).map((w) => [w.id, w]));
  return parseWatches(env).map((def) => {
    const old = stored.get(def.id);
    if (!old) return freshWatch(def);
    return {
      ...old,
      kind: def.kind,
      label: def.label,
      address: def.address,
      wallet: def.wallet,
      token: def.token,
      alerts: Array.isArray(old.alerts) ? old.alerts : [],
    };
  });
}

async function loadState(env) {
  const kv = env && env.SENTINEL_KV;
  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") {
    throw new Error("SENTINEL_KV binding is missing (create a KV namespace and bind it as SENTINEL_KV)");
  }
  const raw = await kv.get(STATE_KEY);
  let state = null;
  if (raw) {
    try {
      state = JSON.parse(raw);
    } catch {
      state = null;
    }
  }
  if (!state || typeof state !== "object" || !Array.isArray(state.watches)) {
    state = { version: STATE_VERSION, updatedAt: null, watches: [] };
  }
  return state;
}

async function saveState(env, state) {
  await env.SENTINEL_KV.put(STATE_KEY, JSON.stringify(state));
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(fetchFn, url, init) {
  const res = await fetchFn(url, init);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, ok: !!res.ok, json };
}

/**
 * Run one Sentinel check through the Vercel origin's public job API and return its Trace.
 * POST /api/sentinel/token|wallet -> job (202, or 200 when a finished cached job exists);
 * GET /api/sentinel/jobs/:id -> poll until done|error.
 */
export async function runCheck(origin, watch, { fetchFn = globalThis.fetch, sleep = sleepMs, pollMs = 5000, maxPollMs = 240000 } = {}) {
  const base = String(origin || DEFAULT_ORIGIN).replace(/\/+$/, "");
  const path = watch.kind === "wallet" ? "/api/sentinel/wallet" : "/api/sentinel/token";
  const body = watch.kind === "wallet" ? { wallet: watch.wallet, token: watch.token } : { address: watch.address };
  const first = await fetchJson(fetchFn, base + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (!first.ok && first.status !== 202) throw new Error(`Sentinel API ${path} returned HTTP ${first.status}`);
  let job = first.json;
  if (!job || typeof job !== "object") throw new Error("Sentinel API returned no job");
  if (job.status === "done" && job.trace) return job.trace;
  if (!job.id) throw new Error("Sentinel API returned a job without an id");
  const started = Date.now();
  while (Date.now() - started <= maxPollMs) {
    await sleep(pollMs);
    const poll = await fetchJson(fetchFn, `${base}/api/sentinel/jobs/${encodeURIComponent(job.id)}`, {
      headers: { accept: "application/json" },
    });
    if (!poll.ok) throw new Error(`Sentinel job poll returned HTTP ${poll.status}`);
    job = poll.json;
    if (job && job.status === "done" && job.trace) return job.trace;
    if (job && job.status === "error") throw new Error(job.error || "Sentinel job failed");
  }
  throw new Error(`Sentinel job did not finish within ${Math.round(maxPollMs / 1000)} s`);
}

/** Compare a fresh Trace with the watch's baseline, record an alert if a rule fired and the change is new. */
export function applyTraceToWatch(watch, trace, at = new Date().toISOString()) {
  watch.alerts = Array.isArray(watch.alerts) ? watch.alerts : [];
  // A baseline only diffs against a Trace of the same task; anything else is a fresh baseline.
  const isFirst = !watch.baseline || watch.baseline.task !== trace.task;
  const diff = isFirst ? { changes: [], statusChanges: [] } : diffTraces(watch.baseline, trace);
  let alert = null;
  if (diff.changes.length > 0) {
    const fingerprint = fingerprintChanges(watch, diff.changes);
    if (fingerprint !== watch.lastAlertFingerprint) {
      alert = buildAlert(watch, trace, diff.changes, at);
      watch.lastAlertFingerprint = fingerprint;
      watch.alerts = [...watch.alerts, alert].slice(-WORKER_ALERT_LIMIT);
    }
  }
  watch.baseline = snapshotFromTrace(trace);
  watch.lastRunAt = at;
  watch.lastRunStatus = "ok";
  watch.lastError = null;
  return { isFirst, changes: diff.changes, statusChanges: diff.statusChanges, alert };
}

/**
 * One cron tick: re-run every watch, diff against the stored baseline, save state, deliver
 * pending alerts to SENTINEL_ALERT_WEBHOOK (retried next tick on failure).
 */
export async function runTick(env, { fetchFn = globalThis.fetch, now = () => new Date().toISOString(), sleep = sleepMs, pollMs = 5000, maxPollMs = 240000 } = {}) {
  const origin = (env && env.SENTINEL_ORIGIN) || DEFAULT_ORIGIN;
  const webhookUrl = (env && env.SENTINEL_ALERT_WEBHOOK) || "";
  const state = await loadState(env);
  const watches = syncWatches(env, state);
  const results = [];
  for (const watch of watches) {
    const at = now();
    try {
      const trace = await runCheck(origin, watch, { fetchFn, sleep, pollMs, maxPollMs });
      const applied = applyTraceToWatch(watch, trace, at);
      results.push({
        id: watch.id,
        ok: true,
        first: applied.isFirst,
        changes: applied.changes,
        statusChanges: applied.statusChanges,
        alertId: applied.alert ? applied.alert.id : null,
        traceId: trace.traceId ?? null,
      });
    } catch (err) {
      watch.lastRunAt = at;
      watch.lastRunStatus = "error";
      watch.lastError = err && err.message ? String(err.message) : String(err);
      results.push({ id: watch.id, ok: false, error: watch.lastError, changes: [], alertId: null });
    }
  }
  const delivery = await deliverPendingAlerts({ watches }, { webhookUrl, fetchFn, now });
  const next = { version: STATE_VERSION, updatedAt: now(), watches };
  await saveState(env, next);
  return { ok: true, at: next.updatedAt, results, delivery };
}

async function watchStatusResponse(env) {
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
  try {
    const state = await loadState(env);
    const watches = (state.watches ?? []).map((w) => ({
      id: w.id,
      kind: w.kind,
      label: w.label || null,
      subject: subjectOf(w),
      baselineAt: (w.baseline && (w.baseline.finalizedAt || w.baseline.createdAt)) || null,
      lastRunAt: w.lastRunAt ?? null,
      lastRunStatus: w.lastRunStatus ?? null,
      lastError: w.lastError ?? null,
      alerts: (w.alerts ?? []).map((a) => ({
        id: a.id,
        at: a.at,
        traceId: a.traceId ?? null,
        changes: a.changes,
        text: a.text,
        delivered: a.delivered === true,
        deliveredAt: a.deliveredAt ?? null,
        attempts: a.attempts ?? 0,
      })),
    }));
    return new Response(JSON.stringify({ ok: true, updatedAt: state.updatedAt ?? null, watches }), { status: 200, headers });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: err && err.message ? String(err.message) : String(err) }), { status: 503, headers });
  }
}

async function proxyToOrigin(request, env) {
  const origin = (env && env.SENTINEL_ORIGIN) || DEFAULT_ORIGIN;
  const incoming = new URL(request.url);
  const target = new URL(incoming.pathname + incoming.search, origin);
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete(VISITOR_HEADER);
  const visitor = request.headers.get("CF-Connecting-IP");
  if (visitor) {
    headers.set(VISITOR_HEADER, visitor);
    headers.set("X-Forwarded-For", visitor);
  }
  const init = { method: request.method, headers, redirect: "manual" };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = await request.arrayBuffer();
  let upstream;
  try {
    upstream = await fetch(target.toString(), init);
  } catch (err) {
    const message = err && err.message ? err.message : "unknown error";
    return new Response(`Andtrinx Sentinel front door could not reach the Vercel origin: ${message}\n`, {
      status: 502,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  const outHeaders = new Headers(upstream.headers);
  outHeaders.set("cache-control", "no-store");
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: outHeaders });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/api/watch") return watchStatusResponse(env);
    return proxyToOrigin(request, env);
  },

  async scheduled(event, env, ctx) {
    try {
      const out = await runTick(env);
      console.log(
        "sentinel-watch tick",
        JSON.stringify({ at: out.at, results: out.results, delivery: out.delivery })
      );
    } catch (err) {
      // Missing KV binding or bad SENTINEL_WATCHES: log and let the next tick try again.
      console.error("sentinel-watch tick failed:", err && err.message ? String(err.message) : String(err));
    }
  },
};
