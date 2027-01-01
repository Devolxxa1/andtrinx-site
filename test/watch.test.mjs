// Sentinel watch mode tests — offline, deterministic, no network.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  ALERT_EVENT,
  addWatch,
  alertPayload,
  alertText,
  buildAlert,
  diffTokenTraces,
  diffTraces,
  diffWalletTraces,
  emptyStore,
  fingerprintChanges,
  formatAlerts,
  formatRunReport,
  formatWatchList,
  loadStore,
  removeWatch,
  runWatches,
  saveStore,
  snapshotFromTrace,
  subjectOf,
} from "../src/tracer/watch.mjs";

const TOKEN_TRACE = fileURLToPath(new URL("../traces/sentinel-memoria-token-check.json", import.meta.url));
const WALLET_TRACE = fileURLToPath(new URL("../traces/sentinel-memoria-wallet-approvals.json", import.meta.url));

const loadToken = () => JSON.parse(readFileSync(TOKEN_TRACE, "utf8"));
const loadWallet = () => JSON.parse(readFileSync(WALLET_TRACE, "utf8"));

function patchClaim(trace, id, patch) {
  const claim = trace.claims.find((c) => c.id === id);
  assert.ok(claim, `claim ${id} exists`);
  if (patch.status) claim.status = patch.status;
  if (patch.evidence) claim.evidence = { ...claim.evidence, ...patch.evidence };
  return trace;
}

function mutateToken(fn) {
  const t = loadToken();
  fn(t);
  return t;
}

function mutateWallet(fn) {
  const t = loadWallet();
  fn(t);
  return t;
}

const OWNER_A = "0x1111111111111111111111111111111111111111";
const OWNER_B = "0x2222222222222222222222222222222222222222";
const SPENDER = "0x3333333333333333333333333333333333333333";

// ---------- token diff ----------

test("token diff: identical Trace has no changes; snapshot round-trips", () => {
  const base = loadToken();
  const snap = snapshotFromTrace(base);
  assert.deepEqual(diffTraces(snap, loadToken()), { changes: [], statusChanges: [] });
  assert.deepEqual(diffTokenTraces(snap, loadToken()), []);
});

test("token diff: new mint Transfer from 0x0", () => {
  const prev = loadToken();
  const next = mutateToken((t) =>
    patchClaim(t, "mint_events_observed", {
      evidence: {
        mintCount: 2,
        totalMintedRaw: "2000000000000000000000000000",
        totalMintedFormatted: "2000000000",
        lastMint: { blockNumber: 200000000, txHash: "0xabc", from: "0x0", to: OWNER_A, amountRaw: "1000000000000000000000000000", amountFormatted: "1000000000", symbol: "MEMORIA" },
      },
    })
  );
  const changes = diffTokenTraces(prev, next);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].rule, "new_mint_events");
  assert.deepEqual(changes[0].claimIds, ["mint_events_observed"]);
  assert.match(changes[0].summary, /1 new mint Transfer from 0x0/);
  assert.match(changes[0].summary, /total minted 1000000000 → 2000000000 MEMORIA/);
  assert.equal(changes[0].evidence.newMintCount, 1);
  assert.equal(changes[0].evidence.lastMint.txHash, "0xabc");
});

test("token diff: no mint alert when either scan is incomplete", () => {
  const prev = mutateToken((t) => patchClaim(t, "mint_events_observed", { evidence: { complete: false } }));
  const next = mutateToken((t) => patchClaim(t, "mint_events_observed", { evidence: { mintCount: 5 } }));
  assert.deepEqual(diffTokenTraces(prev, next), []);
});

test("token diff: OwnershipTransferred events and owner() changes", () => {
  const ownerBase = mutateToken((t) =>
    patchClaim(t, "ownership_active", { status: "confirmed", evidence: { owner: OWNER_A, renounced: false, error: null, rpcFailure: false } })
  );
  const ownerMoved = mutateToken((t) => {
    patchClaim(t, "ownership_active", { status: "confirmed", evidence: { owner: OWNER_B, renounced: false, error: null, rpcFailure: false } });
    patchClaim(t, "ownership_transfers", { evidence: { count: 1, complete: true, lastEvent: { blockNumber: 9, txHash: "0xdef", from: OWNER_A, to: OWNER_B } } });
  });
  const changes = diffTokenTraces(ownerBase, ownerMoved);
  const rules = changes.map((c) => c.rule).sort();
  assert.deepEqual(rules, ["owner_changed", "ownership_transferred"]);
  const owner = changes.find((c) => c.rule === "owner_changed");
  assert.equal(owner.evidence.previousOwner, OWNER_A);
  assert.equal(owner.evidence.owner, OWNER_B);
  const moved = changes.find((c) => c.rule === "ownership_transferred");
  assert.equal(moved.evidence.newCount, 1);
  assert.equal(moved.evidence.lastEvent.txHash, "0xdef");

  // Renounced: owner() now returns the zero address.
  const renounced = mutateToken((t) =>
    patchClaim(t, "ownership_active", { status: "failed", evidence: { owner: "0x0000000000000000000000000000000000000000", renounced: true, error: null, rpcFailure: false } })
  );
  const r = diffTokenTraces(ownerBase, renounced).filter((c) => c.rule === "owner_changed");
  assert.equal(r.length, 1);
  assert.match(r[0].summary, /zero address/);
  assert.equal(r[0].evidence.renounced, true);

  // No alert while owner() is unverifiable.
  const reverted = loadToken();
  assert.deepEqual(diffTokenTraces(ownerBase, reverted).filter((c) => c.rule === "owner_changed"), []);
});

test("token diff: Paused and Unpaused events fire separately", () => {
  const prev = loadToken();
  const next = mutateToken((t) =>
    patchClaim(t, "pause_events_observed", {
      status: "confirmed",
      evidence: { pausedCount: 1, unpausedCount: 1, lastPaused: { kind: "Paused", blockNumber: 10, txHash: "0xaa", account: OWNER_A }, lastUnpaused: { kind: "Unpaused", blockNumber: 11, txHash: "0xbb", account: OWNER_A } },
    })
  );
  const changes = diffTokenTraces(prev, next);
  assert.deepEqual(changes.map((c) => c.rule).sort(), ["pause_event", "unpause_event"]);
  assert.match(changes.find((c) => c.rule === "pause_event").summary, /1 new Paused event/);
  assert.match(changes.find((c) => c.rule === "unpause_event").summary, /1 new Unpaused event/);
});

test("token diff: verified source lost / gained, proxy reported", () => {
  const base = loadToken();
  const lost = mutateToken((t) => {
    patchClaim(t, "verified_source_available", { status: "failed", evidence: { available: false, notFound: false, error: null } });
    patchClaim(t, "proxy_contract", { status: "unverifiable", evidence: { available: false, proxyType: null, implementations: [] } });
  });
  const lostChanges = diffTokenTraces(base, lost);
  assert.deepEqual(lostChanges.map((c) => c.rule), ["source_verification_lost"]);

  const unverifiedBaseline = mutateToken((t) => {
    patchClaim(t, "verified_source_available", { status: "failed", evidence: { available: false, notFound: false, error: null } });
    patchClaim(t, "source_mint_function", { status: "unverifiable", evidence: { matchedFunctions: null } });
  });
  const gained = loadToken();
  const gainedChanges = diffTokenTraces(unverifiedBaseline, gained);
  assert.deepEqual(gainedChanges.map((c) => c.rule), ["source_verified"]);
  assert.match(gainedChanges[0].summary, /PonsV2LauncherToken/);

  // Baseline that had verified source but no proxy; Blockscout now reports one.
  const proxied = mutateToken((t) =>
    patchClaim(t, "proxy_contract", { status: "confirmed", evidence: { proxyType: "EIP1967Proxy", implementations: ["0x4444444444444444444444444444444444444444"] } })
  );
  const proxyChanges = diffTokenTraces(base, proxied);
  assert.deepEqual(proxyChanges.map((c) => c.rule), ["proxy_reported"]);
  assert.match(proxyChanges[0].summary, /EIP1967Proxy/);
  assert.deepEqual(proxyChanges[0].evidence.implementations, ["0x4444444444444444444444444444444444444444"]);

  // Unverifiable Blockscout lookup never alerts.
  const down = mutateToken((t) => {
    patchClaim(t, "verified_source_available", { status: "unverifiable", evidence: { available: null, isVerifiedFlag: null, error: "timeout" } });
    patchClaim(t, "proxy_contract", { status: "unverifiable", evidence: { proxyType: null, implementations: [] } });
    patchClaim(t, "source_mint_function", { status: "unverifiable", evidence: { matchedFunctions: null } });
  });
  assert.deepEqual(diffTokenTraces(base, down), []);
});

test("token diff: newly matched verified-source names (mint, restricted, fee)", () => {
  const base = loadToken();
  const next = mutateToken((t) => {
    patchClaim(t, "source_mint_function", { status: "confirmed", evidence: { matchedFunctions: ["mint"] } });
    patchClaim(t, "source_owner_restricted_functions", { status: "confirmed", evidence: { restrictedFunctions: [{ function: "setFee", modifier: "onlyOwner" }] } });
    patchClaim(t, "source_fee_or_tax_logic", { status: "confirmed", evidence: { matchedFunctions: ["setFee"], matchedSourceTerms: ["transferTax"] } });
  });
  const changes = diffTokenTraces(base, next);
  const byRule = Object.fromEntries(changes.map((c) => [c.rule, c]));
  assert.deepEqual(Object.keys(byRule).sort(), ["fee_or_tax_detected", "mint_function_detected", "restricted_functions_detected"]);
  assert.match(byRule.mint_function_detected.summary, /mint/);
  assert.match(byRule.restricted_functions_detected.summary, /setFee \(onlyOwner\)/);
  assert.match(byRule.fee_or_tax_detected.summary, /setFee/);
  assert.match(byRule.fee_or_tax_detected.summary, /source term transferTax/);
  assert.equal(byRule.mint_function_detected.evidence.claimId, "source_mint_function");

  // Confirmed already: another matched name is flagged as new; same names are not repeated.
  const more = mutateToken((t) => patchClaim(t, "source_mint_function", { status: "confirmed", evidence: { matchedFunctions: ["mint", "mintTo"] } }));
  const added = diffTokenTraces(next, more);
  assert.equal(added.length, 1);
  assert.equal(added[0].rule, "mint_function_detected");
  assert.deepEqual(added[0].evidence.added, ["mintTo"]);
  assert.deepEqual(diffTokenTraces(next, mutateToken((t) => patchClaim(t, "source_mint_function", { status: "confirmed", evidence: { matchedFunctions: ["mint"] } }))), []);
});

test("token diff: contract removed, and statusChanges recorded separately", () => {
  const base = loadToken();
  const gone = mutateToken((t) => {
    patchClaim(t, "contract_exists", { status: "failed", evidence: { hasCode: false, codeSizeBytes: 0 } });
    patchClaim(t, "ownership_active", { status: "confirmed", evidence: { owner: OWNER_A, renounced: false, error: null, rpcFailure: false } });
  });
  const diff = diffTraces(base, gone);
  const rules = diff.changes.map((c) => c.rule);
  assert.ok(rules.includes("contract_removed"));
  assert.ok(diff.statusChanges.some((s) => s.id === "ownership_active" && s.from === "unverifiable" && s.to === "confirmed"));
});

// ---------- wallet diff ----------

test("wallet diff: identical Trace has no changes", () => {
  const base = loadWallet();
  assert.deepEqual(diffTraces(snapshotFromTrace(base), loadWallet()), { changes: [], statusChanges: [] });
  assert.deepEqual(diffWalletTraces(base, loadWallet()), []);
});

test("wallet diff: new Approval event, new spender, new unlimited approval", () => {
  const prev = loadWallet();
  const next = mutateWallet((t) => {
    patchClaim(t, "approvals_found", {
      evidence: {
        approvalEvents: 10,
        distinctSpenders: 3,
        mostRecentApproval: { blockNumber: 150, txHash: "0xfeed", spender: SPENDER, valueRaw: "115792089237316195423570985008687907853269984665640564039457584007913129639935", unlimited: true, revoked: false },
      },
    });
    const out = t.claims.find((c) => c.id === "outstanding_approvals");
    out.evidence.pairs.push({
      spender: SPENDER,
      lastApprovalBlock: 150,
      lastApprovalTxHash: "0xfeed",
      lastApprovedRaw: "115792089237316195423570985008687907853269984665640564039457584007913129639935",
      currentAllowanceRaw: "115792089237316195423570985008687907853269984665640564039457584007913129639935",
      currentAllowanceFormatted: "115792089237316195423570985008687907853269984665640564039457.584007913129639935",
      unlimited: true,
      readOk: true,
      error: null,
    });
  });
  const changes = diffWalletTraces(prev, next);
  const byRule = Object.fromEntries(changes.map((c) => [c.rule, c]));
  assert.deepEqual(Object.keys(byRule).sort(), ["new_approval_events", "new_unlimited_approval"]);
  assert.equal(byRule.new_approval_events.evidence.newApprovalEvents, 2);
  assert.match(byRule.new_unlimited_approval.summary, new RegExp(`New unlimited approval to spender ${SPENDER}`));
  assert.equal(byRule.new_unlimited_approval.evidence.spender, SPENDER);
  assert.equal(byRule.new_unlimited_approval.evidence.previousAllowanceRaw, null);
});

test("wallet diff: allowance increased, unlimited granted, ordinary new spender", () => {
  const prev = mutateWallet((t) => {
    const out = t.claims.find((c) => c.id === "outstanding_approvals");
    out.evidence.pairs = [
      { spender: SPENDER, lastApprovalBlock: 1, lastApprovalTxHash: "0x1", currentAllowanceRaw: "100", currentAllowanceFormatted: "1", unlimited: false, readOk: true, error: null },
      { spender: OWNER_A, lastApprovalBlock: 1, lastApprovalTxHash: "0x2", currentAllowanceRaw: "5", currentAllowanceFormatted: "0.5", unlimited: false, readOk: true, error: null },
      { spender: OWNER_B, lastApprovalBlock: 1, lastApprovalTxHash: "0x3", currentAllowanceRaw: "50", currentAllowanceFormatted: "5", unlimited: false, readOk: true, error: null },
    ];
  });
  const next = mutateWallet((t) => {
    const out = t.claims.find((c) => c.id === "outstanding_approvals");
    out.evidence.pairs = [
      { spender: SPENDER, lastApprovalBlock: 2, lastApprovalTxHash: "0x4", currentAllowanceRaw: "250", currentAllowanceFormatted: "2.5", unlimited: false, readOk: true, error: null },
      { spender: OWNER_A, lastApprovalBlock: 3, lastApprovalTxHash: "0x5", currentAllowanceRaw: "115792089237316195423570985008687907853269984665640564039457584007913129639935", currentAllowanceFormatted: "max", unlimited: true, readOk: true, error: null },
      { spender: OWNER_B, lastApprovalBlock: 1, lastApprovalTxHash: "0x3", currentAllowanceRaw: "0", currentAllowanceFormatted: "0", unlimited: false, readOk: true, error: null }, // revoked: not alerted
      { spender: "0x5555555555555555555555555555555555555555", lastApprovalBlock: 4, lastApprovalTxHash: "0x6", currentAllowanceRaw: "7", currentAllowanceFormatted: "0.07", unlimited: false, readOk: true, error: null },
      { spender: "0x6666666666666666666666666666666666666666", lastApprovalBlock: 5, lastApprovalTxHash: "0x7", currentAllowanceRaw: "9", currentAllowanceFormatted: "0.09", unlimited: false, readOk: false, error: "rpc" },
    ];
  });
  const changes = diffWalletTraces(prev, next);
  const byRule = Object.fromEntries(changes.map((c) => [c.rule, c]));
  assert.deepEqual(Object.keys(byRule).sort(), ["allowance_increased", "new_outstanding_approval", "unlimited_approval_granted"]);
  assert.equal(byRule.allowance_increased.evidence.spender, SPENDER);
  assert.equal(byRule.allowance_increased.evidence.previousAllowanceRaw, "100");
  assert.equal(byRule.allowance_increased.evidence.currentAllowanceRaw, "250");
  assert.equal(byRule.unlimited_approval_granted.evidence.spender, OWNER_A);
  assert.equal(byRule.new_outstanding_approval.evidence.spender, "0x5555555555555555555555555555555555555555");
  assert.equal(byRule.new_outstanding_approval.evidence.unlimited, false);
});

test("wallet diff: incomplete scan or failed baseline read stays silent", () => {
  const prev = loadWallet();
  const incomplete = mutateWallet((t) => patchClaim(t, "approval_history_scanned", { evidence: { complete: false } }));
  const next = mutateWallet((t) => {
    patchClaim(t, "approval_history_scanned", { evidence: { complete: false } });
    patchClaim(t, "approvals_found", { evidence: { complete: false, approvalEvents: 99 } });
  });
  assert.deepEqual(diffWalletTraces(incomplete, next), []);
  assert.deepEqual(diffWalletTraces(prev, { ...next, claims: next.claims.map((c) => (c.id === "approval_history_scanned" ? { ...c, evidence: { complete: true } } : c)) }).filter((c) => c.rule === "new_approval_events"), []);

  // Baseline allowance read failed: no increase asserted.
  const unreadablePrev = mutateWallet((t) => {
    const row = t.claims.find((c) => c.id === "outstanding_approvals").evidence.pairs[0];
    row.readOk = false;
    row.currentAllowanceRaw = null;
    row.currentAllowanceFormatted = null;
  });
  const raised = mutateWallet((t) => {
    const row = t.claims.find((c) => c.id === "outstanding_approvals").evidence.pairs[0];
    row.currentAllowanceRaw = "999999999999999999999999999999";
    row.currentAllowanceFormatted = "999999999";
  });
  assert.deepEqual(diffWalletTraces(unreadablePrev, raised), []);
});

// ---------- store ----------

test("store: add / dedupe / remove / save + load round-trip", () => {
  const dir = mkdtempSync(join(tmpdir(), "sentinel-watch-"));
  try {
    const path = join(dir, "watches.json");
    const store = emptyStore();
    const a = addWatch(store, { kind: "token", address: "0xc84b411cae3b86eec20e9699256be7c43b17bd35", label: "MEMORIA" });
    assert.equal(a.created, true);
    assert.match(a.watch.id, /^w_[0-9a-f]{10}$/);
    assert.equal(subjectOf(a.watch), "token 0xc84b411cae3b86eec20e9699256be7c43b17bd35");
    const dup = addWatch(store, { kind: "token", address: "0xC84B411CAE3B86EEC20E9699256BE7C43B17BD35" });
    assert.equal(dup.created, false);
    assert.equal(dup.watch.id, a.watch.id);
    assert.equal(store.watches.length, 1);
    const w = addWatch(store, { kind: "wallet", wallet: "0xfbBb13B8B0c74078a9250fcDE7D2f536434aAC99", token: "0xc84b411cae3b86eec20e9699256be7c43b17bd35", label: "sample wallet" });
    assert.equal(w.created, true);
    assert.equal(w.watch.kind, "wallet");
    assert.equal(subjectOf(w.watch), "wallet 0xfbbb13b8b0c74078a9250fcde7d2f536434aac99 on token 0xc84b411cae3b86eec20e9699256be7c43b17bd35");
    assert.throws(() => addWatch(store, { kind: "token", address: "not-an-address" }), /invalid token address/);
    assert.throws(() => addWatch(store, { kind: "wallet", wallet: "0x", token: "0x" }), /invalid wallet address/);
    assert.throws(() => addWatch(store, { kind: "other" }), /kind/);

    saveStore(path, store);
    const loaded = loadStore(path);
    assert.equal(loaded.watches.length, 2);
    assert.equal(loaded.watches[0].label, "MEMORIA");
    assert.equal(loaded.watches[0].baseline, null);
    assert.match(formatWatchList(loaded), /w_[0-9a-f]{10}.*no baseline yet/s);

    assert.ok(removeWatch(loaded, a.watch.id));
    assert.equal(removeWatch(loaded, "w_missing"), null);
    assert.equal(loaded.watches.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- runs + delivery ----------

const TOKEN_ADDR = "0xc84b411cae3b86eec20e9699256be7c43b17bd35";
const WALLET_ADDR = "0xfbbb13b8b0c74078a9250fcde7d2f536434aac99";

function fakeFetch() {
  const calls = [];
  let mode = "ok";
  const fetchFn = async (url, init) => {
    calls.push({ url, method: init?.method, headers: init?.headers, body: JSON.parse(init?.body ?? "null") });
    if (mode === "fail") return { ok: false, status: 500 };
    if (mode === "throw") throw new Error("network down");
    return { ok: true, status: 204 };
  };
  return { fetchFn, calls, setMode: (m) => (mode = m) };
}

test("runWatches: baseline → no change → change creates one alert → delivery payload", async () => {
  const base = loadToken();
  const minted = mutateToken((t) => patchClaim(t, "mint_events_observed", { evidence: { mintCount: 2, totalMintedRaw: "2000", totalMintedFormatted: "2000" } }));
  const seq = [base, base, minted, minted];
  let i = 0;
  const checkTokenFn = async () => structuredClone(seq[Math.min(i++, seq.length - 1)]);
  const webhook = fakeFetch();

  const store = emptyStore();
  const { watch } = addWatch(store, { kind: "token", address: TOKEN_ADDR, label: "MEMORIA" });

  // First run: baseline only.
  let out = await runWatches(store, { checkTokenFn, webhookUrl: "https://hooks.example/test", fetchFn: webhook.fetchFn, now: () => "2027-01-01T00:00:00.000Z" });
  assert.equal(out.results[0].ok, true);
  assert.equal(out.results[0].firstBaseline, true);
  assert.equal(out.results[0].changes.length, 0);
  assert.equal(out.results[0].alertId, null);
  assert.equal(watch.baseline.traceId, base.traceId);
  assert.equal(watch.lastRunStatus, "ok");
  assert.equal(webhook.calls.length, 0);

  // Second run: same Trace, no alert.
  out = await runWatches(store, { checkTokenFn, webhookUrl: "https://hooks.example/test", fetchFn: webhook.fetchFn, now: () => "2027-01-01T00:05:00.000Z" });
  assert.equal(out.results[0].changes.length, 0);
  assert.equal(watch.alerts.length, 0);

  // Third run: new mint → alert + webhook delivery.
  out = await runWatches(store, { checkTokenFn, webhookUrl: "https://hooks.example/test", fetchFn: webhook.fetchFn, now: () => "2027-01-01T00:10:00.000Z" });
  assert.equal(out.results[0].changes.length, 1);
  assert.equal(out.results[0].changes[0].rule, "new_mint_events");
  assert.ok(out.results[0].alertId);
  assert.equal(watch.alerts.length, 1);
  const alert = watch.alerts[0];
  assert.equal(alert.delivered, true);
  assert.equal(alert.deliveredAt, "2027-01-01T00:10:00.000Z");
  assert.equal(alert.attempts, 1);
  assert.equal(alert.traceId, minted.traceId);
  assert.equal(out.delivery.delivered, 1);
  assert.equal(out.delivery.failed, 0);
  assert.equal(webhook.calls.length, 1);
  const body = webhook.calls[0].body;
  assert.equal(webhook.calls[0].method, "POST");
  assert.equal(body.source, "andtrinx-sentinel-watch");
  assert.equal(body.event, ALERT_EVENT);
  assert.equal(body.alertId, alert.id);
  assert.equal(body.watch.id, watch.id);
  assert.equal(body.watch.label, "MEMORIA");
  assert.equal(body.watch.kind, "token");
  assert.equal(body.changes[0].rule, "new_mint_events");
  assert.equal(body.changes[0].evidence.newMintCount, 1);
  assert.equal(body.content, body.text);
  assert.match(body.text, /Sentinel watch: MEMORIA/);
  assert.match(body.text, /New mint Transfer\(s\) from 0x0/);
  assert.match(body.text, /not an audit or safety verdict/i);
  assert.equal(watch.baseline.claims.find((c) => c.id === "mint_events_observed").evidence.mintCount, 2);

  // Fourth run: same changed Trace → no new alert.
  out = await runWatches(store, { checkTokenFn, webhookUrl: "https://hooks.example/test", fetchFn: webhook.fetchFn, now: () => "2027-01-01T00:15:00.000Z" });
  assert.equal(out.results[0].changes.length, 0);
  assert.equal(watch.alerts.length, 1);
  assert.equal(webhook.calls.length, 1);
});

test("runWatches: delivery failure is stored, retried on the next run and delivered once", async () => {
  const base = loadWallet();
  const changed = mutateWallet((t) => patchClaim(t, "approvals_found", { evidence: { approvalEvents: 9 } }));
  const webhook = fakeFetch();
  webhook.setMode("throw");
  const checkWalletFn = async () => structuredClone(changed);

  const store = emptyStore();
  const { watch } = addWatch(store, { kind: "wallet", wallet: WALLET_ADDR, token: TOKEN_ADDR, label: "wallet" });
  watch.baseline = snapshotFromTrace(base);

  let out = await runWatches(store, { checkWalletFn, webhookUrl: "https://hooks.example/test", fetchFn: webhook.fetchFn, now: () => "2027-01-01T01:00:00.000Z" });
  assert.equal(out.results[0].changes.length, 1);
  assert.equal(watch.alerts.length, 1);
  assert.equal(watch.alerts[0].delivered, false);
  assert.equal(watch.alerts[0].attempts, 1);
  assert.match(watch.alerts[0].lastError, /network down/);
  assert.equal(out.delivery.failed, 1);
  assert.match(formatAlerts(store), /NOT delivered \(network down\)/);

  // Next run: no new change, but the pending alert is retried.
  webhook.setMode("ok");
  out = await runWatches(store, { checkWalletFn, webhookUrl: "https://hooks.example/test", fetchFn: webhook.fetchFn, now: () => "2027-01-01T01:05:00.000Z" });
  assert.equal(out.results[0].changes.length, 0);
  assert.equal(watch.alerts.length, 1);
  assert.equal(watch.alerts[0].delivered, true);
  assert.equal(watch.alerts[0].attempts, 2);
  assert.equal(watch.alerts[0].lastError, null);
  assert.equal(out.delivery.attempted, 1);
  assert.equal(out.delivery.delivered, 1);

  // Third run: nothing pending, no extra POST.
  const callsBefore = webhook.calls.length;
  out = await runWatches(store, { checkWalletFn, webhookUrl: "https://hooks.example/test", fetchFn: webhook.fetchFn });
  assert.equal(webhook.calls.length, callsBefore);
  assert.equal(out.delivery.attempted, 0);
});

test("runWatches: no webhook configured stores alert undelivered; --no-deliver skips delivery", async () => {
  const base = loadToken();
  const changed = mutateToken((t) => patchClaim(t, "ownership_transfers", { evidence: { count: 1, complete: true, lastEvent: { blockNumber: 1, txHash: "0x1", from: OWNER_A, to: OWNER_B } } }));
  const webhook = fakeFetch();
  const store = emptyStore();
  const { watch } = addWatch(store, { kind: "token", address: TOKEN_ADDR });
  watch.baseline = snapshotFromTrace(base);

  let out = await runWatches(store, { checkTokenFn: async () => structuredClone(changed), webhookUrl: "", fetchFn: webhook.fetchFn });
  assert.equal(out.delivery.skipped, true);
  assert.equal(watch.alerts.length, 1);
  assert.equal(watch.alerts[0].delivered, false);
  assert.equal(webhook.calls.length, 0);

  // Now a webhook exists but delivery is turned off for this run.
  out = await runWatches(store, { checkTokenFn: async () => structuredClone(changed), webhookUrl: "https://hooks.example/test", fetchFn: webhook.fetchFn, deliver: false });
  assert.equal(webhook.calls.length, 0);
  assert.equal(watch.alerts[0].delivered, false);
  assert.equal(out.delivery.skipped, true);
});

test("runWatches: duplicate fingerprint is not recorded twice; check error keeps baseline", async () => {
  const base = loadToken();
  const changed = mutateToken((t) => patchClaim(t, "ownership_transfers", { evidence: { count: 1, complete: true, lastEvent: { blockNumber: 1, txHash: "0x1", from: OWNER_A, to: OWNER_B } } }));
  const store = emptyStore();
  const { watch } = addWatch(store, { kind: "token", address: TOKEN_ADDR });
  watch.baseline = snapshotFromTrace(base);

  let out = await runWatches(store, { checkTokenFn: async () => structuredClone(changed), deliver: false });
  assert.equal(watch.alerts.length, 1);
  const firstFingerprint = watch.alerts[0].fingerprint;
  assert.equal(firstFingerprint, fingerprintChanges(watch, out.results[0].changes));

  // Simulate a baseline reverted to the old snapshot: same change → suppressed by fingerprint.
  watch.baseline = snapshotFromTrace(base);
  out = await runWatches(store, { checkTokenFn: async () => structuredClone(changed), deliver: false });
  assert.equal(out.results[0].changes.length, 1);
  assert.equal(out.results[0].alertId, null);
  assert.equal(watch.alerts.length, 1);

  // Different change (extra pause event) → new alert.
  const more = structuredClone(changed);
  patchClaim(more, "pause_events_observed", { status: "confirmed", evidence: { pausedCount: 1, unpausedCount: 0 } });
  watch.baseline = snapshotFromTrace(changed);
  out = await runWatches(store, { checkTokenFn: async () => structuredClone(more), deliver: false });
  assert.equal(watch.alerts.length, 2);
  assert.ok(watch.alerts[1].changes.some((c) => c.rule === "pause_event"));

  // Check throws: baseline and alerts unchanged, status error, run flagged failed.
  const baselineBefore = JSON.stringify(watch.baseline);
  const alertsBefore = watch.alerts.length;
  out = await runWatches(store, { checkTokenFn: async () => { throw new Error("rpc exploded"); }, deliver: false });
  assert.equal(out.results[0].ok, false);
  assert.match(out.results[0].error, /rpc exploded/);
  assert.equal(watch.lastRunStatus, "error");
  assert.equal(watch.lastError, "rpc exploded");
  assert.equal(JSON.stringify(watch.baseline), baselineBefore);
  assert.equal(watch.alerts.length, alertsBefore);
});

test("runWatches: --id selects one watch; unknown id throws; wallet watch passes wallet+token", async () => {
  const base = loadWallet();
  const store = emptyStore();
  const { watch: tokenWatch } = addWatch(store, { kind: "token", address: TOKEN_ADDR });
  const { watch: walletWatch } = addWatch(store, { kind: "wallet", wallet: WALLET_ADDR, token: TOKEN_ADDR });
  let tokenCalls = 0;
  let walletInput = null;
  const out = await runWatches(store, {
    id: walletWatch.id,
    checkTokenFn: async () => {
      tokenCalls++;
      return loadToken();
    },
    checkWalletFn: async (input) => {
      walletInput = input;
      return structuredClone(base);
    },
    deliver: false,
  });
  assert.equal(out.results.length, 1);
  assert.equal(out.results[0].watchId, walletWatch.id);
  assert.equal(tokenCalls, 0);
  assert.deepEqual(walletInput, { wallet: WALLET_ADDR, token: TOKEN_ADDR });
  assert.equal(walletWatch.baseline.traceId, base.traceId);
  assert.equal(tokenWatch.baseline, null);
  await assert.rejects(() => runWatches(store, { id: "w_nope" }), /no watch with id/);
});

test("alert text / payload hold the evidence and the plain not-an-audit line", () => {
  const watch = { id: "w_test", kind: "token", label: "MEMORIA", address: TOKEN_ADDR };
  const trace = loadToken();
  const changes = [{ rule: "new_mint_events", claimIds: ["mint_events_observed"], summary: "1 new mint Transfer from 0x0 observed.", evidence: { newMintCount: 1, lastMint: { txHash: "0xabc" } } }];
  const alert = buildAlert(watch, trace, changes, "2027-01-01T00:00:00.000Z");
  assert.notEqual(alertText(watch, alert), "");
  assert.match(alert.text, /MEMORIA/);
  assert.match(alert.text, /\[New mint Transfer\(s\) from 0x0\] 1 new mint Transfer from 0x0 observed\./);
  assert.match(alert.text, /change receipt, not an audit or safety verdict/);
  const payload = alertPayload(watch, alert);
  assert.equal(payload.content, payload.text);
  assert.equal(payload.changes[0].evidence.lastMint.txHash, "0xabc");
  assert.equal(payload.watch.subject, `token ${TOKEN_ADDR}`);
  // formatRunReport prints changes + delivery state.
  const report = formatRunReport({
    results: [{ watchId: "w_test", kind: "token", label: "MEMORIA", subject: `token ${TOKEN_ADDR}`, ok: true, changes: alert.changes, statusChanges: [], alertId: alert.id, traceId: trace.traceId }],
    delivery: { configured: true, attempted: 1, delivered: 1, failed: 0, skipped: false },
  });
  assert.match(report, /1 change\(s\), alert a_/);
  assert.match(report, /webhook: 1 delivered, 0 failed of 1 attempted/);
});

// ---------- CLI (no network) ----------

test("CLI watch add/list/remove works against a temp store", () => {
  const dir = mkdtempSync(join(tmpdir(), "sentinel-watch-cli-"));
  const store = join(dir, "watches.json");
  const cli = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  try {
    let r = run("watch", "add", "token", TOKEN_ADDR, "--label", "MEMORIA", "--store", store, "--json");
    assert.equal(r.status, 0, r.stderr);
    const added = JSON.parse(r.stdout);
    assert.equal(added.created, true);
    assert.equal(added.watch.label, "MEMORIA");

    r = run("watch", "add", "token", TOKEN_ADDR, "--store", store, "--json");
    assert.equal(JSON.parse(r.stdout).created, false);

    r = run("watch", "add", "wallet", WALLET_ADDR, "--token", TOKEN_ADDR, "--label", "sample", "--store", store, "--json");
    assert.equal(JSON.parse(r.stdout).watch.kind, "wallet");

    r = run("watch", "list", "--store", store, "--json");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).length, 2);

    r = run("watch", "list", "--store", store);
    assert.match(r.stdout, /MEMORIA/);
    assert.match(r.stdout, /sample/);

    const id = added.watch.id;
    r = run("watch", "remove", id, "--store", store);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`Removed watch ${id}`));

    r = run("watch", "remove", id, "--store", store);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /no watch with id/);

    r = run("watch", "alerts", "--store", store);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /no alerts yet/);

    r = run("watch", "add", "wallet", WALLET_ADDR, "--store", store);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /requires --token/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
