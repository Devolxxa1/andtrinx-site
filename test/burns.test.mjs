import test from "node:test";
import assert from "node:assert/strict";
import { KNOWN_ADDRESSES, SELECTORS, TRANSFER_TOPIC, padAddress } from "../src/chain.mjs";
import { verifyAttestation } from "../src/tracer/attest.mjs";
import { auditBurns } from "../src/tracer/burns.mjs";

const TOKEN = "0x1111111111111111111111111111111111111111";
const A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const ZERO = KNOWN_ADDRESSES.ZERO;
const DEAD = KNOWN_ADDRESSES.DEAD;

const hexWord = (v) => BigInt(v).toString(16).padStart(64, "0");

function encodeAbiString(s) {
  const bytes = Buffer.from(s, "utf8");
  const body = bytes.toString("hex").padEnd(Math.ceil(bytes.length / 32) * 64, "0");
  return "0x" + hexWord(32) + hexWord(bytes.length) + body;
}

function transferLog({ block, from, to, value, txHash = "0x" + "ab".repeat(32), logIndex = "0x0", removed = false }) {
  return {
    blockNumber: "0x" + block.toString(16),
    logIndex,
    transactionHash: txHash,
    removed,
    address: TOKEN,
    topics: [TRANSFER_TOPIC, padAddress(from), padAddress(to)],
    data: "0x" + BigInt(value).toString(16).padStart(64, "0"),
  };
}

// Mint 430 to A and 570 to B, then A burns 30 to 0x0 and B burns 120 to 0xdead.
// Live balances: A=400, B=450, 0x0=30, 0xdead=120 (sum = 1000 = totalSupply).
function makeLogs() {
  return [
    transferLog({ block: 1_000_000, from: ZERO, to: A, value: 430n, txHash: "0x" + "01".repeat(32), logIndex: "0x0" }),
    transferLog({ block: 1_000_100, from: ZERO, to: B, value: 570n, txHash: "0x" + "02".repeat(32), logIndex: "0x0" }),
    transferLog({ block: 1_000_200, from: A, to: ZERO, value: 30n, txHash: "0x" + "03".repeat(32), logIndex: "0x0" }),
    transferLog({ block: 1_000_300, from: B, to: DEAD, value: 120n, txHash: "0x" + "04".repeat(32), logIndex: "0x0" }),
  ];
}

function fakeChain({
  latest = 25_000_000,
  logs = makeLogs(),
  liveBalances = { [ZERO]: 30n, [DEAD]: 120n },
  unreadableBalances = [],
  totalSupply = 1000n,
  decimals = 0,
  symbol = "BURN",
  name = "Burn Token",
  failSelectors = {},
} = {}) {
  const balances = new Map(Object.entries(liveBalances).map(([k, v]) => [k.toLowerCase(), BigInt(v)]));
  const unreadable = new Set(unreadableBalances.map((a) => a.toLowerCase()));
  const stats = { getLogsCalls: 0 };
  return {
    stats,
    getCodeFn: async () => "0x6000",
    getBlockNumberFn: async () => latest,
    getLogsFn: async (filter) => {
      stats.getLogsCalls++;
      const from = Number(BigInt(filter.fromBlock));
      const to = Number(BigInt(filter.toBlock));
      assert.ok(to - from + 1 <= 10_000_000, `range ${from}-${to} exceeds the public RPC limit`);
      const wantTopic2 = Array.isArray(filter.topics) && filter.topics[2] ? filter.topics[2].toLowerCase() : null;
      return logs.filter((l) => {
        const b = Number(BigInt(l.blockNumber));
        if (b < from || b > to) return false;
        if (wantTopic2 && String(l.topics[2]).toLowerCase() !== wantTopic2) return false;
        return true;
      });
    },
    ethCallFn: async (_to, data) => {
      const selector = data.slice(0, 10);
      if (failSelectors[selector]) throw new Error(failSelectors[selector]);
      if (selector === SELECTORS.name) return encodeAbiString(name);
      if (selector === SELECTORS.symbol) return encodeAbiString(symbol);
      if (selector === SELECTORS.decimals) return "0x" + hexWord(decimals);
      if (selector === SELECTORS.totalSupply) return "0x" + hexWord(totalSupply);
      throw new Error(`unexpected eth_call ${selector}`);
    },
    balanceOfFn: async (_token, address) => {
      const a = address.toLowerCase();
      if (unreadable.has(a)) throw new Error("execution reverted");
      if (!balances.has(a)) throw new Error(`unexpected balanceOf(${address})`);
      return balances.get(a);
    },
  };
}

const baseOptions = (chain, extra = {}) => ({
  scan: { chunkBlocks: 10_000_000, maxChunks: 5 },
  getCodeFn: chain.getCodeFn,
  getBlockNumberFn: chain.getBlockNumberFn,
  getLogsFn: chain.getLogsFn,
  ethCallFn: chain.ethCallFn,
  balanceOfFn: chain.balanceOfFn,
  ...extra,
});

const claimById = (trace) => Object.fromEntries(trace.claims.map((c) => [c.id, c]));

test("auditBurns confirms burned supply, reconstructs totals, reconciles live balances and signs the Trace", async () => {
  const chain = fakeChain();
  const before = Date.now();
  const trace = await auditBurns(TOKEN, baseOptions(chain));
  assert.equal(trace.task, "audit_burns");
  assert.equal(trace.subject, TOKEN);
  assert.equal(trace.subjectType, "token");
  assert.equal(trace.agent.name, "Andtrinx Burn Tracer");
  assert.equal(trace.status, "completed");
  assert.deepEqual(trace.summary, { confirmed: 6, failed: 0, unverifiable: 0, pending: 0 });
  assert.deepEqual(trace.claims.map((c) => c.id), [
    "contract_exists",
    "token_metadata",
    "burn_history_scanned",
    "burn_transfers_observed",
    "burn_balances_reconciled",
    "burned_supply",
  ]);
  assert.ok(trace.createdAt >= new Date(before).toISOString());

  const c = claimById(trace);
  assert.equal(c.burn_history_scanned.status, "confirmed");
  assert.equal(c.burn_history_scanned.evidence.complete, true);
  assert.equal(c.burn_history_scanned.evidence.mode, "all_transfers");
  assert.match(c.burn_history_scanned.answer, /full Transfer history was scanned from block 0 to block 25000000 \(3 eth_getLogs queries, 4 transfers inspected; 2 burn transfer\(s\) found\)/);
  assert.equal(c.burn_history_scanned.evidence.addresses.length, 2);
  assert.equal(c.burn_history_scanned.evidence.addresses[0].address, ZERO);
  assert.equal(c.burn_history_scanned.evidence.addresses[1].address, DEAD);

  const obs = c.burn_transfers_observed;
  assert.equal(obs.status, "confirmed");
  assert.match(obs.answer, /2 Transfer\(s\) totaling 150 BURN \(15% of total supply\)/);
  assert.equal(obs.evidence.totalBurnedRaw, "150");
  assert.equal(obs.evidence.totalBurnTransfers, 2);
  const [zeroTotals, deadTotals] = obs.evidence.addresses;
  assert.equal(zeroTotals.transferCount, 1);
  assert.equal(zeroTotals.totalRaw, "30");
  assert.equal(zeroTotals.firstBurn.txHash, "0x" + "03".repeat(32));
  assert.equal(zeroTotals.firstBurn.from, A);
  assert.equal(deadTotals.transferCount, 1);
  assert.equal(deadTotals.totalRaw, "120");
  assert.equal(deadTotals.largestBurn.amountRaw, "120");
  assert.equal(deadTotals.largestBurn.txHash, "0x" + "04".repeat(32));

  const rec = c.burn_balances_reconciled;
  assert.equal(rec.status, "confirmed");
  assert.equal(rec.evidence.reconciled, true);
  assert.deepEqual(
    rec.evidence.addresses.map((r) => [r.address, r.logDerivedRaw, r.liveBalanceRaw, r.matches]),
    [
      [ZERO, "30", "30", true],
      [DEAD, "120", "120", true],
    ]
  );

  const burned = c.burned_supply;
  assert.equal(burned.status, "confirmed");
  assert.match(burned.answer, /Yes — 150 BURN \(15% of total supply\) sits at recognized burn addresses/);
  assert.equal(burned.evidence.burnedRaw, "150");
  assert.equal(burned.evidence.burnedPct, 15);
  assert.equal(burned.evidence.burnedBps, "150000");
  assert.equal(burned.evidence.thresholdPct, null);
  assert.deepEqual(burned.evidence.byAddress.map((x) => [x.key, x.amountRaw, x.sharePct]), [
    ["zero", "30", 3],
    ["dead", "120", 12],
  ]);

  assert.ok(trace.attestation, "trace should be signed by default");
  assert.deepEqual(verifyAttestation(trace), { valid: true });
});

test("auditBurns tests a claimed minimum burned share and marks a claim below the threshold as failed", async () => {
  const chain = fakeChain();
  const met = await auditBurns(TOKEN, baseOptions(chain, { sign: false, minBurnedPct: "15" }));
  const metClaim = claimById(met).burned_supply;
  assert.equal(metClaim.status, "confirmed");
  assert.match(metClaim.question, /at least 15% of total supply/);
  assert.match(metClaim.answer, /meeting the 15% threshold/);
  assert.equal(metClaim.evidence.thresholdPct, "15");

  const missed = await auditBurns(TOKEN, baseOptions(chain, { sign: false, minBurnedPct: "15.0001" }));
  const missedClaim = claimById(missed).burned_supply;
  assert.equal(missedClaim.status, "failed");
  assert.match(missedClaim.answer, /No — 150 BURN \(15% of total supply\) sits at recognized burn addresses, below the 15\.0001% threshold/);
  assert.equal(missed.evidence, undefined);
  assert.equal(missedClaim.evidence.thresholdBps, "150001");
  assert.deepEqual(missed.summary, { confirmed: 5, failed: 1, unverifiable: 0, pending: 0 });

  const easy = await auditBurns(TOKEN, baseOptions(chain, { sign: false, minBurnedPct: "0.5" }));
  assert.equal(claimById(easy).burned_supply.status, "confirmed");

  const zeroThreshold = await auditBurns(TOKEN, baseOptions(chain, { sign: false, minBurnedPct: "0" }));
  assert.equal(claimById(zeroThreshold).burned_supply.status, "confirmed");
});

test("auditBurns reports no burns as failed burn claims while reconciliation still confirms zero balances", async () => {
  const chain = fakeChain({
    logs: [
      transferLog({ block: 1_000_000, from: ZERO, to: A, value: 430n }),
      transferLog({ block: 1_000_100, from: ZERO, to: B, value: 570n }),
    ],
    liveBalances: { [ZERO]: 0n, [DEAD]: 0n },
  });
  const trace = await auditBurns(TOKEN, baseOptions(chain, { sign: false }));
  const c = claimById(trace);
  assert.equal(c.burn_history_scanned.status, "confirmed");
  assert.equal(c.burn_transfers_observed.status, "failed");
  assert.match(c.burn_transfers_observed.answer, /No — the full Transfer history contains no Transfer events/);
  assert.equal(c.burn_balances_reconciled.status, "confirmed");
  assert.equal(c.burned_supply.status, "failed");
  assert.match(c.burned_supply.answer, /No — no BURN has been sent to 0x0 or 0xdead/);
  assert.equal(c.burned_supply.evidence.burnedRaw, "0");
  assert.equal(c.burned_supply.evidence.burnedPct, 0);

  const withThreshold = await auditBurns(TOKEN, baseOptions(chain, { sign: false, minBurnedPct: "1" }));
  const claim = claimById(withThreshold).burned_supply;
  assert.equal(claim.status, "failed");
  assert.match(claim.answer, /No — 0 BURN \(0% of total supply\) sits at recognized burn addresses, below the 1% threshold/);
});

test("auditBurns refuses to report burn totals when live balanceOf disagrees with Transfer logs", async () => {
  const chain = fakeChain({ liveBalances: { [ZERO]: 30n, [DEAD]: 121n } });
  const trace = await auditBurns(TOKEN, baseOptions(chain, { sign: false }));
  const c = claimById(trace);
  assert.equal(c.burn_transfers_observed.status, "confirmed");
  assert.equal(c.burn_balances_reconciled.status, "unverifiable");
  assert.match(c.burn_balances_reconciled.answer, /live balanceOf\(0x0000…dead\) is 121 but Transfer logs imply 120/);
  assert.equal(c.burned_supply.status, "unverifiable");
  assert.match(c.burned_supply.answer, /Burn totals are not reported unless the burn-address balances reconcile/);
  assert.equal(c.burned_supply.evidence.reason.includes("121"), true);
  assert.equal(c.burn_balances_reconciled.evidence.addresses[1].matches, false);
});

test("auditBurns keeps the burned total trustworthy when an unreadable zero-address balance has no incoming burns", async () => {
  const chain = fakeChain({
    logs: [
      transferLog({ block: 1_000_000, from: ZERO, to: A, value: 880n }),
      transferLog({ block: 1_000_100, from: ZERO, to: B, value: 120n }),
      transferLog({ block: 1_000_200, from: B, to: DEAD, value: 120n }),
    ],
    liveBalances: { [DEAD]: 120n },
    unreadableBalances: [ZERO],
  });
  const trace = await auditBurns(TOKEN, baseOptions(chain, { sign: false }));
  const c = claimById(trace);
  assert.equal(c.burn_transfers_observed.status, "confirmed");
  assert.equal(c.burn_balances_reconciled.status, "unverifiable");
  assert.match(c.burn_balances_reconciled.answer, /balanceOf\(0x0000…0000\) failed: execution reverted/);
  assert.equal(c.burned_supply.status, "confirmed");
  assert.equal(c.burned_supply.evidence.burnedRaw, "120");
  assert.equal(c.burned_supply.evidence.byAddress[0].amountRaw, "0");
  assert.ok(trace.limitations.some((l) => /Live balanceOf\(\) could not be read at 0x0000…0000/.test(l)));
});

test("auditBurns falls back to per-burn-address scans when the plain scan exceeds the log cap", async () => {
  const chain = fakeChain();
  const trace = await auditBurns(TOKEN, {
    ...baseOptions(chain, { sign: false }),
    scan: { chunkBlocks: 10_000_000, maxChunks: 5, maxLogs: 3 },
  });
  const c = claimById(trace);
  assert.equal(c.burn_history_scanned.status, "confirmed");
  assert.equal(c.burn_history_scanned.evidence.mode, "recipient_filtered");
  assert.match(c.burn_history_scanned.answer, /scanned from block 0 to block 25000000 for both burn addresses/);
  assert.equal(c.burned_supply.status, "confirmed");
  assert.equal(c.burned_supply.evidence.burnedRaw, "150");
  // 3 queries for the plain scan (it hits the cap on the last chunk) + 3 per filtered burn-address scan
  assert.equal(chain.stats.getLogsCalls, 9);
});

test("auditBurns ignores removed logs", async () => {
  const logs = [
    ...makeLogs(),
    transferLog({ block: 2_000_000, from: A, to: DEAD, value: 999n, removed: true }),
  ];
  const chain = fakeChain({ logs });
  const trace = await auditBurns(TOKEN, baseOptions(chain, { sign: false }));
  const burned = claimById(trace).burned_supply;
  assert.equal(burned.status, "confirmed");
  assert.equal(burned.evidence.burnedRaw, "150");
});

test("auditBurns reports unverifiable when full history cannot be scanned and never guesses totals", async () => {
  const chain = fakeChain({ latest: 250_000_000 });
  const trace = await auditBurns(TOKEN, { ...baseOptions(chain), scan: { chunkBlocks: 10_000_000, maxChunks: 2 } });
  const c = claimById(trace);
  assert.equal(c.burn_history_scanned.status, "unverifiable");
  assert.match(c.burn_history_scanned.answer, /full history from block 0 was not confirmed/);
  assert.equal(c.burn_transfers_observed.status, "unverifiable");
  assert.equal(c.burn_transfers_observed.evidence.totalBurnedRaw, null);
  assert.equal(c.burn_balances_reconciled.status, "unverifiable");
  assert.equal(c.burned_supply.status, "unverifiable");
  assert.equal(c.burned_supply.evidence.burnedRaw, null);
  assert.equal(c.contract_exists.status, "confirmed");
  assert.equal(c.token_metadata.status, "confirmed");
});

test("auditBurns reports unverifiable burn claims when decimals() or totalSupply() cannot be read", async () => {
  const chain = fakeChain({ failSelectors: { [SELECTORS.decimals]: "execution reverted" } });
  const trace = await auditBurns(TOKEN, baseOptions(chain, { sign: false }));
  const c = claimById(trace);
  assert.equal(c.token_metadata.status, "unverifiable");
  assert.match(c.token_metadata.answer, /Only partly — .*decimals=unreadable/);
  for (const id of ["burn_history_scanned", "burn_transfers_observed", "burn_balances_reconciled", "burned_supply"]) {
    assert.equal(c[id].status, "unverifiable", `${id} should be unverifiable`);
    assert.match(c[id].answer, /decimals\(\) and totalSupply\(\) must be readable/);
  }
  assert.equal(chain.stats.getLogsCalls, 0, "no history scan should run without supply metadata");
});

test("auditBurns reports unverifiable (not failed) token_metadata when every metadata call fails because of RPC errors", async () => {
  const rpcDown = {
    [SELECTORS.name]: "RPC HTTP 429 for eth_call",
    [SELECTORS.symbol]: "RPC HTTP 429 for eth_call",
    [SELECTORS.decimals]: "RPC request failed for eth_call after 5 attempts: RPC HTTP 429 for eth_call",
    [SELECTORS.totalSupply]: "RPC HTTP 429 for eth_call",
  };
  const chain = fakeChain({ failSelectors: rpcDown });
  const trace = await auditBurns(TOKEN, baseOptions(chain, { sign: false }));
  const c = claimById(trace);
  assert.equal(c.token_metadata.status, "unverifiable");
  assert.match(c.token_metadata.answer, /Could not check — all four metadata calls failed/);
  assert.match(c.token_metadata.answer, /name: RPC HTTP 429 for eth_call/);
  assert.equal(c.burned_supply.status, "unverifiable");
  assert.equal(chain.stats.getLogsCalls, 0);
});

test("auditBurns reports failed token_metadata when all four calls revert (not an RPC failure)", async () => {
  const reverts = {
    [SELECTORS.name]: "execution reverted",
    [SELECTORS.symbol]: "execution reverted",
    [SELECTORS.decimals]: "execution reverted",
    [SELECTORS.totalSupply]: "execution reverted",
  };
  const chain = fakeChain({ failSelectors: reverts });
  const trace = await auditBurns(TOKEN, baseOptions(chain, { sign: false }));
  const c = claimById(trace);
  assert.equal(c.token_metadata.status, "failed");
  assert.match(c.token_metadata.answer, /does not behave like a standard ERC-20/);
  assert.equal(c.burned_supply.status, "unverifiable");
});

test("auditBurns stops after contract_exists for an address with no bytecode", async () => {
  const chain = fakeChain();
  const trace = await auditBurns(TOKEN, baseOptions(chain, { sign: false, getCodeFn: async () => "0x" }));
  assert.equal(trace.claims.length, 1);
  assert.equal(trace.claims[0].id, "contract_exists");
  assert.equal(trace.claims[0].status, "failed");
  assert.equal(trace.status, "completed");
  assert.equal(chain.stats.getLogsCalls, 0);
});

test("auditBurns rejects invalid inputs before making any call", async () => {
  const chain = fakeChain();
  await assert.rejects(() => auditBurns("0x1234", baseOptions(chain)), /invalid token address/);
  for (const bad of ["abc", "-1", "100.0001", "1.23456", "101", "NaN"]) {
    await assert.rejects(() => auditBurns(TOKEN, baseOptions(chain, { minBurnedPct: bad })), /invalid minBurnedPct|at most 4 decimal places/, `minBurnedPct=${bad}`);
  }
  assert.equal(chain.stats.getLogsCalls, 0);
});

test("formatting uses token decimals for burned amounts and shares", async () => {
  const D = 10n ** 18n;
  const logs = [
    transferLog({ block: 1_000_000, from: ZERO, to: A, value: 1_000_000n * D }),
    transferLog({ block: 1_000_100, from: A, to: DEAD, value: 123_456n * D }),
  ];
  const chain = fakeChain({
    logs,
    decimals: 18,
    totalSupply: 1_000_000n * D,
    liveBalances: { [ZERO]: 0n, [DEAD]: 123_456n * D },
  });
  const trace = await auditBurns(TOKEN, baseOptions(chain, { sign: false }));
  const c = claimById(trace);
  assert.equal(c.burned_supply.status, "confirmed");
  assert.equal(c.burned_supply.evidence.burnedFormatted, "123456");
  assert.equal(c.burned_supply.evidence.burnedPct, 12.3456);
  assert.equal(c.burn_transfers_observed.evidence.totalBurnedFormatted, "123456");
  assert.match(c.burned_supply.answer, /123456 BURN \(12\.3456% of total supply\)/);
});
