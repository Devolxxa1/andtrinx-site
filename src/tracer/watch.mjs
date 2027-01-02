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

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isAddress, shortAddress } from "../chain.mjs";
import { checkTokenSecurity, checkWalletApprovals } from "./sentinel.mjs";
import {
  ALERT_EVENT,
  alertPayload,
  alertText,
  buildAlert,
  CHANGE_RULE_PUBLIC,
  deliverAlert,
  deliverPendingAlerts,
  diffTokenTraces,
  diffTraces,
  diffWalletTraces,
  fingerprintChanges,
  snapshotFromTrace,
  subjectOf,
  watchTitle,
} from "./watch-rules.mjs";

export const WATCH_STORE_VERSION = 1;
export const DEFAULT_STORE_PATH = "sentinel-watches.json";
export const ALERT_HISTORY_LIMIT = 50;

const nowIso = () => new Date().toISOString();
const errText = (err) => (err?.message ? String(err.message) : String(err));

// Pure rules live in watch-rules.mjs (shared with the Worker monitor); re-exported here so
// existing imports from watch.mjs keep working.
export {
  ALERT_EVENT,
  alertPayload,
  alertText,
  buildAlert,
  CHANGE_RULE_PUBLIC,
  deliverAlert,
  deliverPendingAlerts,
  diffTokenTraces,
  diffTraces,
  diffWalletTraces,
  fingerprintChanges,
  snapshotFromTrace,
  subjectOf,
  watchTitle,
};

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
