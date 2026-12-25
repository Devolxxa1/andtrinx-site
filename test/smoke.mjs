// Live smoke test — hits the real Robinhood Chain RPC and keyless market APIs.
// Run with: npm run smoke
// This is intentionally NOT part of `npm test` (which is fully offline).

import assert from "node:assert/strict";
import { verifyAttestation } from "../src/tracer/attest.mjs";
import { auditBurns } from "../src/tracer/burns.mjs";
import { inspectToken } from "../src/tracer/inspect.mjs";
import { verifyTransfer } from "../src/tracer/verify.mjs";

const MEMORIA = "0xc84b411cae3b86eec20e9699256be7c43b17bd35";
const DEMO_ERC20_TX = "0xe3043dcb549ccc8dd070a6187344ba7f569ebe4374fa1275b4efadc408572051";
const DEMO_NATIVE_TX = "0xecaf9ed25764b84e123383458f738cb844d768b821d19c7b4ed090ece4ea4096";
const POOL_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
const NATIVE_RECIPIENT = "0x1cbaf24d53fe930fce8eff149fa797d2611da149";

const claim = (trace, id) => trace.claims.find((c) => c.id === id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const t0 = Date.now();

// The free public RPC rate-limits aggressively (HTTP 429 / "failed to call backend
// endpoint"). Two full-history scans back-to-back can exhaust the window, so the
// burn audit is retried after a pause when the scan itself was rate-limited.
async function auditBurnsWithRetry(token, attempts = 3) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const trace = await auditBurns(token);
    const scan = claim(trace, "burn_history_scanned");
    if (scan.status === "confirmed") return trace;
    const rateLimited = /429|too many requests|backend endpoint|rate.?limit/i.test(scan.answer);
    if (!rateLimited || attempt === attempts) return trace;
    console.log(`   burn scan was rate-limited by the public RPC (attempt ${attempt}/${attempts}); waiting 60s before retrying ...`);
    await sleep(60_000);
  }
}

console.log("1/4 inspect_token(MEMORIA) — live holder scan can take 15–40s ...");
const trace = await inspectToken(MEMORIA);
assert.equal(trace.status, "completed");
assert.ok(trace.claims.length >= 6);
assert.equal(claim(trace, "contract_exists").status, "confirmed");
assert.equal(claim(trace, "token_metadata").status, "confirmed");
assert.equal(claim(trace, "liquidity_present").status, "confirmed");
assert.equal(claim(trace, "lp_locked_pons").status, "confirmed");
assert.ok(["confirmed", "failed", "unverifiable"].includes(claim(trace, "ownership_renounced").status));
assert.ok(["confirmed", "failed", "unverifiable"].includes(claim(trace, "top10_concentration").status));
assert.ok(trace.attestation, "trace should be signed");
assert.deepEqual(verifyAttestation(trace), { valid: true });
const holders = claim(trace, "top10_concentration");
console.log(`   ${trace.summary.confirmed} confirmed, ${trace.summary.failed} failed, ${trace.summary.unverifiable} unverifiable | top10: ${holders.evidence.top10Pct ?? holders.status}%`);
console.log(`   attestation: valid (${trace.attestation.signer.keySource} key)`);

console.log("2/4 audit_burns(MEMORIA) — live burn scan can take 20–60s (longer under rate limiting) ...");
await sleep(15_000); // let the public RPC rate-limit window recover after the holder scan
const burns = await auditBurnsWithRetry(MEMORIA);
assert.equal(burns.status, "completed");
assert.equal(burns.task, "audit_burns");
assert.equal(burns.agent.name, "Andtrinx Burn Tracer");
assert.equal(claim(burns, "contract_exists").status, "confirmed");
assert.equal(claim(burns, "token_metadata").status, "confirmed");
assert.equal(claim(burns, "burn_history_scanned").status, "confirmed");
assert.equal(claim(burns, "burn_transfers_observed").status, "confirmed");
assert.equal(claim(burns, "burn_balances_reconciled").status, "confirmed");
const burned = claim(burns, "burned_supply");
assert.equal(burned.status, "confirmed");
assert.ok(BigInt(burned.evidence.burnedRaw) > 0n, "MEMORIA should have a positive burned balance at 0xdead");
assert.ok(burned.evidence.burnedPct > 0 && burned.evidence.burnedPct < 100);
assert.deepEqual(verifyAttestation(burns), { valid: true });
console.log(`   ${burns.summary.confirmed}/6 claims confirmed | burned: ${burned.evidence.burnedFormatted} ${burned.evidence.symbol} (${burned.evidence.burnedPct}% of supply) | attestation valid`);

console.log("3/4 verify_transfer(ERC-20 MEMORIA) ...");
const erc20 = await verifyTransfer({
  txHash: DEMO_ERC20_TX,
  token: MEMORIA,
  recipient: POOL_MANAGER,
  minAmount: "100000",
});
assert.equal(erc20.status, "completed");
assert.equal(claim(erc20, "tx_confirmed").status, "confirmed");
assert.equal(claim(erc20, "transfer_observed").status, "confirmed");
assert.equal(claim(erc20, "recipient_received").status, "confirmed");
assert.equal(claim(erc20, "min_amount_received").status, "confirmed");
assert.deepEqual(verifyAttestation(erc20), { valid: true });
console.log(`   ${erc20.summary.confirmed}/4 claims confirmed | attestation valid`);

console.log("4/4 verify_transfer(native ETH) ...");
const native = await verifyTransfer({
  txHash: DEMO_NATIVE_TX,
  recipient: NATIVE_RECIPIENT,
  minAmount: "0.05",
});
assert.equal(native.status, "completed");
assert.equal(claim(native, "tx_confirmed").status, "confirmed");
assert.equal(claim(native, "transfer_observed").status, "confirmed");
assert.equal(claim(native, "recipient_received").status, "confirmed");
assert.equal(claim(native, "min_amount_received").status, "confirmed");
assert.deepEqual(verifyAttestation(native), { valid: true });
console.log(`   ${native.summary.confirmed}/4 claims confirmed | attestation valid`);

console.log(`\nSMOKE OK in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
