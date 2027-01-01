// Andtrinx Sentinel watch mode — persistent watch list, re-runs, deterministic change
// detection and webhook alerts.
//
// What this is: you register a token (token_security_check) or a wallet+token pair
// (wallet_approvals). Each run takes a fresh signed Trace, compares it with the stored
// baseline from the previous run, and records a change receipt for every deterministic
// rule that fired. A change receipt carries the evidence it was derived from. Webhook
// delivery is optional and retried until it succeeds.
//
// What this is NOT: an audit, a safety verdict, a threat score, or a claim that a change
// is dangerous. Every change is an observable state change in the Trace evidence (a new
// mint Transfer from 0x0, an owner address change, a new unlimited approval, a newly
// matched ABI function name, ...). A rule that cannot be evaluated because the scan or
// the Blockscout lookup was incomplete stays silent — missing data is never treated as
// "no change" and never guessed.
//
// Store: one JSON file (default `sentinel-watches.json`, override with --store or
// SENTINEL_WATCH_STORE). Each watch keeps its baseline snapshot and its alert history
// (newest last, capped at 50 per watch). Delivery state is stored per alert, so a
// failed webhook is retried on the next run.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isAddress, shortAddress } from "../chain.mjs";
import { checkTokenSecurity, checkWalletApprovals } from "./sentinel.mjs";

export const WATCH_STORE_VERSION = 1;
export const DEFAULT_STORE_PATH = "sentinel-watches.json";
export const ALERT_HISTORY_LIMIT = 50;
export const ALERT_EVENT = "sentinel.watch.alert";

const nowIso = () => new Date().toISOString();
const errText = (err) => (err?.message ? String(err.message) : String(err));
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

// ---------- store ----------

export function emptyStore() {
  return { version: WATCH_STORE_VERSION, updatedAt: null, watches: [] };
}

export function loadStore(path = DEFAULT_STORE_PATH) {
  if (!existsSync(path)) return emptyStore();
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.watches)) {
    throw new Error(`not a Sentinel watch store: ${path}`);
  }
  if (parsed.version !== WATCH_STORE_VERSION) {
    throw new Error(`unsupported Sentinel watch store version: ${parsed.version} (expected ${WATCH_STORE_VERSION})`);
  }
  return parsed;
}

export function saveStore(path, store) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n", "utf8");
  renameSync(tmp, path);
  return path;
}

export function subjectOf(watch) {
  return watch.kind === "wallet" ? `wallet ${watch.wallet} on token ${watch.token}` : `token ${watch.address}`;
}

export function watchTitle(watch) {
  return watch.label ? `${watch.label} (${subjectOf(watch)})` : subjectOf(watch);
}

/** Register a watch. Same kind + same addresses returns the existing watch (no duplicate). */
export function addWatch(store, input) {
  const kind = input.kind === "wallet" ? "wallet" : input.kind === "token" ? "token" : null;
  if (!kind) throw new Error("watch kind must be token or wallet");
  const label = typeof input.label === "string" ? input.label.trim() : "";
  const token = input.address ?? input.token;
  const entry = { kind, label };
  if (kind === "token") {
    if (!isAddress(token)) throw new Error(`invalid token address: ${token}`);
    entry.address = token.toLowerCase();
  } else {
    if (!isAddress(input.wallet)) throw new Error(`invalid wallet address: ${input.wallet}`);
    if (!isAddress(input.token)) throw new Error(`invalid token address: ${input.token}`);
    entry.wallet = input.wallet.toLowerCase();
    entry.token = input.token.toLowerCase();
  }
  const existing = store.watches.find(
    (w) =>
      w.kind === kind &&
      (kind === "token" ? w.address === entry.address : w.wallet === entry.wallet && w.token === entry.token)
  );
  if (existing) return { watch: existing, created: false };
  const watch = {
    id: `w_${randomBytes(5).toString("hex")}`,
    ...entry,
    createdAt: nowIso(),
    lastRunAt: null,
    lastRunStatus: null,
    lastError: null,
    baseline: null,
    lastAlertFingerprint: null,
    alerts: [],
  };
  store.watches.push(watch);
  store.updatedAt = nowIso();
  return { watch, created: true };
}

export function removeWatch(store, id) {
  const index = store.watches.findIndex((w) => w.id === id);
  if (index < 0) return null;
  const [removed] = store.watches.splice(index, 1);
  store.updatedAt = nowIso();
  return removed;
}

export function findWatch(store, id) {
  return store.watches.find((w) => w.id === id) ?? null;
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

export function fingerprintChanges(watch, changes) {
  return sha256(JSON.stringify({ watch: watch.id, changes: changes.map((c) => ({ rule: c.rule, evidence: c.evidence })) }));
}

const CHANGE_RULE_PUBLIC = {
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

export function buildAlert(watch, trace, changes, at = nowIso()) {
  const alert = {
    id: `a_${randomBytes(5).toString("hex")}`,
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

// ---------- runs ----------

/**
 * Re-run selected watches, diff against the stored baseline, record alerts (deduped by
 * fingerprint) and optionally deliver pending alerts to a webhook.
 *
 * @param {object} store watch store (mutated in place)
 * @param {object} [options]
 * @param {string} [options.id] only run this watch id
 * @param {Function} [options.checkTokenFn] injectable (tests)
 * @param {Function} [options.checkWalletFn] injectable (tests)
 * @param {object} [options.checkOptions] options passed through to the check functions
 * @param {string} [options.webhookUrl]
 * @param {Function} [options.fetchFn]
 * @param {boolean} [options.deliver=true]
 * @param {() => string} [options.now]
 */
export async function runWatches(store, options = {}) {
  const {
    id = null,
    checkTokenFn = (address, opts) => checkTokenSecurity(address, opts),
    checkWalletFn = (input, opts) => checkWalletApprovals(input, opts),
    checkOptions = {},
    webhookUrl = process.env.SENTINEL_ALERT_WEBHOOK || "",
    fetchFn = globalThis.fetch,
    deliver = true,
    now = nowIso,
  } = options;

  const targets = id ? store.watches.filter((w) => w.id === id) : store.watches;
  if (id && targets.length === 0) throw new Error(`no watch with id: ${id}`);

  const results = [];
  for (const watch of targets) {
    const at = now();
    let trace;
    try {
      trace =
        watch.kind === "wallet"
          ? await checkWalletFn({ wallet: watch.wallet, token: watch.token }, checkOptions)
          : await checkTokenFn(watch.address, checkOptions);
      if (!trace || !Array.isArray(trace.claims)) throw new Error("check returned no Trace");
    } catch (err) {
      watch.lastRunAt = at;
      watch.lastRunStatus = "error";
      watch.lastError = errText(err);
      results.push({ watchId: watch.id, kind: watch.kind, label: watch.label || null, ok: false, error: watch.lastError, changes: [], statusChanges: [], alertId: null });
      continue;
    }

    const isFirst = !watch.baseline;
    const diff = isFirst ? { changes: [], statusChanges: [] } : diffTraces(watch.baseline, trace);
    const changes = diff.changes;
    let alert = null;
    if (changes.length > 0) {
      const fingerprint = fingerprintChanges(watch, changes);
      if (fingerprint !== watch.lastAlertFingerprint) {
        alert = buildAlert(watch, trace, changes, at);
        watch.lastAlertFingerprint = fingerprint;
        watch.alerts = [...(watch.alerts ?? []), alert].slice(-ALERT_HISTORY_LIMIT);
      }
    }
    watch.baseline = snapshotFromTrace(trace);
    watch.lastRunAt = at;
    watch.lastRunStatus = "ok";
    watch.lastError = null;
    results.push({
      watchId: watch.id,
      kind: watch.kind,
      label: watch.label || null,
      subject: subjectOf(watch),
      ok: true,
      firstBaseline: isFirst,
      traceId: trace.traceId ?? null,
      traceSummary: trace.summary ?? null,
      changes,
      statusChanges: diff.statusChanges,
      alertId: alert?.id ?? null,
      alert: alert ?? null,
      trace,
    });
  }

  let delivery = { configured: false, attempted: 0, delivered: 0, failed: 0, skipped: true };
  if (deliver) delivery = await deliverPendingAlerts(store, { webhookUrl, fetchFn, now, watchId: id });
  store.updatedAt = now();
  return { results, delivery };
}

// ---------- human-readable output ----------

export function formatWatchList(store) {
  if (!store.watches.length) return "No watches. Add one with: node src/cli.mjs watch add token <address> [--label name]";
  return store.watches
    .map((w) => {
      const baseline = w.baseline ? `baseline ${w.baseline.finalizedAt ?? w.baseline.createdAt ?? "captured"}` : "no baseline yet";
      const pending = (w.alerts ?? []).filter((a) => !a.delivered).length;
      return `${w.id}  ${subjectOf(w)}${w.label ? `  "${w.label}"` : ""}\n    ${baseline} · last run: ${w.lastRunStatus ?? "never"}${w.lastRunAt ? ` (${w.lastRunAt})` : ""}${w.lastError ? ` · error: ${w.lastError}` : ""}${pending ? ` · ${pending} undelivered alert(s)` : ""}`;
    })
    .join("\n");
}

export function formatRunReport(out) {
  const lines = [];
  for (const r of out.results) {
    const name = `${r.watchId}${r.label ? ` "${r.label}"` : ""} (${r.subject ?? r.kind})`;
    if (!r.ok) {
      lines.push(`✗ ${name} — check failed: ${r.error}`);
      continue;
    }
    if (r.firstBaseline) {
      lines.push(`✓ ${name} — baseline recorded (${r.traceId ?? "no trace id"}), no alert on the first run`);
    } else if (!r.changes.length) {
      lines.push(`✓ ${name} — no changes since the previous check (trace ${r.traceId ?? "n/a"})`);
    } else {
      lines.push(`! ${name} — ${r.changes.length} change(s), alert ${r.alertId ?? "(duplicate of the previous alert, not repeated)"}`);
      for (const c of r.changes) lines.push(`    - [${CHANGE_RULE_PUBLIC[c.rule] ?? c.rule}] ${c.summary}`);
    }
    for (const s of r.statusChanges ?? []) lines.push(`    status: ${s.id} ${s.from} → ${s.to}`);
  }
  const d = out.delivery;
  if (d?.configured) lines.push(`webhook: ${d.delivered} delivered, ${d.failed} failed of ${d.attempted} attempted`);
  else lines.push("webhook: not configured (alerts are stored in the watch file; set SENTINEL_ALERT_WEBHOOK or pass --webhook)");
  return lines.join("\n");
}

export function formatAlerts(store, watchId = null) {
  const watches = watchId ? store.watches.filter((w) => w.id === watchId) : store.watches;
  const lines = [];
  for (const watch of watches) {
    const alerts = watch.alerts ?? [];
    if (!alerts.length) {
      lines.push(`${watch.id} ${watchTitle(watch)} — no alerts yet`);
      continue;
    }
    lines.push(`${watch.id} ${watchTitle(watch)} — ${alerts.length} alert(s)`);
    for (const a of alerts) {
      lines.push(`  ${a.id}  ${a.at}  ${a.delivered ? `delivered ${a.deliveredAt}` : `NOT delivered${a.lastError ? ` (${a.lastError})` : ""}`}  trace ${a.traceId}`);
      for (const c of a.changes) lines.push(`      - [${CHANGE_RULE_PUBLIC[c.rule] ?? c.rule}] ${c.summary}`);
    }
  }
  return lines.length ? lines.join("\n") : "No watches.";
}

/** Short address helper for alert summaries (kept exported for callers/tests). */
export { shortAddress };
