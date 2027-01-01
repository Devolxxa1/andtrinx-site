import test from "node:test";
import assert from "node:assert/strict";
import {
  APPROVAL_TOPIC,
  KNOWN_ADDRESSES,
  OWNERSHIP_TRANSFERRED_TOPIC,
  PAUSED_TOPIC,
  SELECTORS,
  TRANSFER_TOPIC,
  UNPAUSED_TOPIC,
  padAddress,
} from "../src/chain.mjs";
import { verifyAttestation } from "../src/tracer/attest.mjs";
import { UNLIMITED_THRESHOLD, checkTokenSecurity, checkWalletApprovals } from "../src/tracer/sentinel.mjs";

const TOKEN = "0x1111111111111111111111111111111111111111";
const A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const S1 = "0x1111111111111111111111111111111111111112";
const S2 = "0x2222222222222222222222222222222222222223";
const S3 = "0x3333333333333333333333333333333333333334";
const S4 = "0x4444444444444444444444444444444444444445";
const ZERO = KNOWN_ADDRESSES.ZERO;
const MAX_UINT = (1n << 256n) - 1n;

const hexWord = (v) => BigInt(v).toString(16).padStart(64, "0");
const tx = (n) => "0x" + n.toString(16).padStart(64, "0");

function encodeAbiString(s) {
  const bytes = Buffer.from(s, "utf8");
  const body = bytes.toString("hex").padEnd(Math.ceil(bytes.length / 32) * 64, "0");
  return "0x" + hexWord(32) + hexWord(bytes.length) + body;
}

const baseLog = (block, logIndex = "0x0", txHash = "0x" + "ab".repeat(32), removed = false) => ({
  blockNumber: "0x" + block.toString(16),
  logIndex,
  transactionHash: txHash,
  removed,
  address: TOKEN,
});

function transferLog({ block, from, to, value, txHash, logIndex = "0x0", removed = false }) {
  return {
    ...baseLog(block, logIndex, txHash, removed),
    topics: [TRANSFER_TOPIC, padAddress(from), padAddress(to)],
    data: "0x" + BigInt(value).toString(16).padStart(64, "0"),
  };
}

function approvalLog({ block, owner, spender, value, txHash, logIndex = "0x0", removed = false }) {
  return {
    ...baseLog(block, logIndex, txHash, removed),
    topics: [APPROVAL_TOPIC, padAddress(owner), padAddress(spender)],
    data: "0x" + BigInt(value).toString(16).padStart(64, "0"),
  };
}

function ownershipLog({ block, from, to, txHash, logIndex = "0x0", removed = false }) {
  return {
    ...baseLog(block, logIndex, txHash, removed),
    topics: [OWNERSHIP_TRANSFERRED_TOPIC, padAddress(from), padAddress(to)],
    data: "0x",
  };
}

function pauseLog({ block, topic = PAUSED_TOPIC, account = A, txHash, logIndex = "0x0", removed = false }) {
  return {
    ...baseLog(block, logIndex, txHash, removed),
    topics: [topic, padAddress(account)],
    data: "0x",
  };
}

/**
 * Offline fake for Sentinel dependency injection.
 * `logs` are all logs emitted by TOKEN; getLogsFn filters by block range and topics.
 */
function fakeChain({
  latest = 25_000_000,
  logs = [],
  code = "0x6000",
  codeError = null,
  owner = B,
  ownerError = null,
  symbol = "SEC",
  name = "Security Token",
  decimals = 18,
  failSelectors = {},
  allowances = {},
  unreadableAllowances = [],
  logsError = null,
  maxRange = 10_000_000,
} = {}) {
  const stats = { getLogsCalls: 0, filters: [], allowanceCalls: [] };
  const allowanceMap = new Map(
    Object.entries(allowances).map(([k, v]) => [k.toLowerCase(), BigInt(v)])
  );
  const unreadable = new Set(unreadableAllowances.map((s) => s.toLowerCase()));
  return {
    stats,
    getBlockNumberFn: async () => latest,
    getCodeFn: async () => {
      if (codeError) throw new Error(codeError);
      return code;
    },
    getLogsFn: async (filter) => {
      stats.getLogsCalls++;
      stats.filters.push(filter);
      const from = Number(BigInt(filter.fromBlock));
      const to = Number(BigInt(filter.toBlock));
      assert.ok(to - from + 1 <= maxRange, `range ${from}-${to} exceeds the fake RPC limit`);
      if (logsError) {
        const topics = filter.topics ?? [];
        if (logsError.topic0 === undefined || String(topics[0]).toLowerCase() === logsError.topic0) {
          throw new Error(logsError.message);
        }
      }
      return logs.filter((l) => {
        const b = Number(BigInt(l.blockNumber));
        if (b < from || b > to) return false;
        for (let i = 0; i < filter.topics.length; i++) {
          const want = filter.topics[i];
          if (want === null || want === undefined) continue;
          if (String(l.topics[i] ?? "").toLowerCase() !== String(want).toLowerCase()) return false;
        }
        return true;
      });
    },
    ethCallFn: async (_to, data) => {
      const selector = data.slice(0, 10);
      if (failSelectors[selector]) throw new Error(failSelectors[selector]);
      if (selector === SELECTORS.name) return encodeAbiString(name);
      if (selector === SELECTORS.symbol) return encodeAbiString(symbol);
      if (selector === SELECTORS.decimals) return "0x" + hexWord(decimals);
      if (selector === SELECTORS.owner) {
        if (ownerError) throw new Error(ownerError);
        return "0x" + hexWord(owner);
      }
      if (selector === SELECTORS.allowance) {
        assert.equal(data.length, 10 + 64 + 64, "allowance call must carry owner and spender words");
        const o = ("0x" + data.slice(34, 74)).toLowerCase();
        const sp = ("0x" + data.slice(98, 138)).toLowerCase();
        stats.allowanceCalls.push({ owner: o, spender: sp });
        if (unreadable.has(sp)) throw new Error("execution reverted");
        const key = `${o}|${sp}`;
        if (!allowanceMap.has(key)) throw new Error(`unexpected allowance(${o}, ${sp})`);
        return "0x" + hexWord(allowanceMap.get(key));
      }
      throw new Error(`unexpected eth_call ${selector}`);
    },
  };
}

const SOURCE_TOKEN_CLAIMS = [
  "verified_source_available",
  "proxy_contract",
  "source_owner_restricted_functions",
  "source_mint_function",
  "source_blacklist_function",
  "source_pause_function",
  "source_fee_or_tax_logic",
];

// Default offline Blockscout lookup: no verified source for the token.
const NO_SOURCE = Object.freeze({
  ok: true,
  url: `https://robinhoodchain.blockscout.com/api/v2/smart-contracts/${TOKEN}`,
  verified: false,
  notFound: false,
  isVerifiedFlag: false,
  name: null,
  abi: [],
  functions: [],
  source: "",
  proxyType: null,
  implementations: [],
  verifiedAt: null,
});

const tokenOptions = (chain, extra = {}) => ({
  scan: { chunkBlocks: 10_000_000, maxChunks: 5 },
  getCodeFn: chain.getCodeFn,
  getBlockNumberFn: chain.getBlockNumberFn,
  getLogsFn: chain.getLogsFn,
  ethCallFn: chain.ethCallFn,
  getVerifiedSourceFn: async () => ({ ...NO_SOURCE }),
  ...extra,
});

const walletOptions = (chain, extra = {}) => ({
  scan: { chunkBlocks: 10_000_000, maxChunks: 5 },
  getBlockNumberFn: chain.getBlockNumberFn,
  getLogsFn: chain.getLogsFn,
  ethCallFn: chain.ethCallFn,
  ...extra,
});

const claimById = (trace) => Object.fromEntries(trace.claims.map((c) => [c.id, c]));

// ---------- token_security_check ----------

test("checkTokenSecurity confirms mints, owner, ownership transfers and pause events, and signs the Trace", async () => {
  const chain = fakeChain({
    decimals: 0,
    logs: [
      // Initial supply mint + later mint, an ownership transfer, a pause and an unpause, plus a removed log.
      transferLog({ block: 1_000_000, from: ZERO, to: A, value: 1_000_000n, txHash: tx(1) }),
      transferLog({ block: 2_000_000, from: ZERO, to: B, value: 500_000n, txHash: tx(2) }),
      transferLog({ block: 2_000_100, from: A, to: B, value: 10n, txHash: tx(3) }),
      ownershipLog({ block: 1_000_000, from: ZERO, to: A, txHash: tx(4) }),
      ownershipLog({ block: 3_000_000, from: A, to: B, txHash: tx(5) }),
      pauseLog({ block: 4_000_000, topic: PAUSED_TOPIC, account: B, txHash: tx(6) }),
      pauseLog({ block: 5_000_000, topic: UNPAUSED_TOPIC, account: B, txHash: tx(7) }),
      // Removed events must be ignored (reorged out).
      transferLog({ block: 2_500_000, from: ZERO, to: A, value: 999n, txHash: tx(8), removed: true }),
      ownershipLog({ block: 2_600_000, from: B, to: A, txHash: tx(9), removed: true }),
      pauseLog({ block: 2_700_000, topic: PAUSED_TOPIC, account: B, txHash: tx(10), removed: true }),
    ],
  });
  const before = Date.now();
  const trace = await checkTokenSecurity(TOKEN, tokenOptions(chain));

  assert.equal(trace.task, "token_security_check");
  assert.equal(trace.subject, TOKEN);
  assert.equal(trace.subjectType, "token");
  assert.equal(trace.agent.name, "Andtrinx Sentinel");
  assert.equal(trace.agent.version, "0.1.0");
  assert.equal(trace.status, "completed");
  assert.deepEqual(trace.claims.map((c) => c.id), [
    "contract_exists",
    "event_history_scanned",
    "mint_events_observed",
    "ownership_active",
    "ownership_transfers",
    "pause_events_observed",
    ...SOURCE_TOKEN_CLAIMS,
  ]);
  assert.deepEqual(trace.summary, { confirmed: 6, failed: 1, unverifiable: 6, pending: 0 });
  assert.ok(trace.createdAt >= new Date(before).toISOString());

  assert.equal(claimById(trace).verified_source_available.status, "failed");
  assert.match(claimById(trace).verified_source_available.answer, /No — Blockscout has no verified source and ABI/);
  assert.equal(claimById(trace).proxy_contract.status, "unverifiable");

  const c = claimById(trace);
  assert.equal(c.contract_exists.status, "confirmed");
  assert.equal(c.contract_exists.evidence.hasCode, true);
  assert.equal(c.contract_exists.evidence.codeSizeBytes, 2);

  assert.equal(c.event_history_scanned.status, "confirmed");
  // 4 scans × 3 chunks over 25,000,000 blocks at 10M blocks per chunk.
  assert.match(c.event_history_scanned.answer, /full history from block 0 to block 25000000 was scanned/);
  assert.match(c.event_history_scanned.answer, /12 eth_getLogs queries/);
  assert.equal(c.event_history_scanned.evidence.complete, true);

  const mints = c.mint_events_observed;
  assert.equal(mints.status, "confirmed");
  assert.match(mints.answer, /Yes — 2 mint Transfer\(s\) from 0x0 totaling 1500000 SEC; largest 1000000 SEC at block 1000000; first at block 1000000, last at block 2000000/);
  assert.equal(mints.evidence.mintCount, 2);
  assert.equal(mints.evidence.totalMintedRaw, "1500000");
  assert.equal(mints.evidence.totalMintedFormatted, "1500000");
  assert.equal(mints.evidence.largestMint.blockNumber, 1_000_000);
  assert.equal(mints.evidence.largestMint.txHash, tx(1));
  assert.equal(mints.evidence.firstMint.to, A);
  assert.equal(mints.evidence.lastMint.to, B);
  assert.equal(mints.evidence.scan.complete, true);

  const owner = c.ownership_active;
  assert.equal(owner.status, "confirmed");
  assert.match(owner.answer, /Yes — owner\(\) returns 0xbbbb/);
  assert.equal(owner.evidence.owner, B);
  assert.equal(owner.evidence.renounced, false);

  const own = c.ownership_transfers;
  assert.equal(own.status, "confirmed");
  assert.match(own.answer, /Yes — 2 standard OwnershipTransferred event\(s\) between block 0 and block 25000000; most recent: 0xaaaa…aaaa → 0xbbbb…bbbb at block 3000000/);
  assert.equal(own.evidence.count, 2);
  assert.equal(own.evidence.firstEvent.blockNumber, 1_000_000);
  assert.equal(own.evidence.lastEvent.blockNumber, 3_000_000);
  assert.equal(own.evidence.recentEvents.length, 2);

  const pause = c.pause_events_observed;
  assert.equal(pause.status, "confirmed");
  assert.match(pause.answer, /Yes — 1 standard Paused and 1 Unpaused event\(s\) between block 0 and block 25000000; most recent: Unpaused at block 5000000/);
  assert.equal(pause.evidence.pausedCount, 1);
  assert.equal(pause.evidence.unpausedCount, 1);
  assert.equal(pause.evidence.latestEvent.kind, "Unpaused");
  assert.equal(pause.evidence.lastPaused.blockNumber, 4_000_000);

  // Every log query is scoped to the token contract, chunked and uses one topic0 per scan.
  assert.equal(chain.stats.getLogsCalls, 12);
  for (const f of chain.stats.filters) {
    assert.equal(f.address, TOKEN);
    assert.ok(Array.isArray(f.topics?.[0]) === false, "topic0 must be a single value");
    if (f.topics[0] === TRANSFER_TOPIC) assert.equal(f.topics[1], padAddress(ZERO));
  }
  const topic0s = new Set(chain.stats.filters.map((f) => f.topics[0]));
  assert.deepEqual([...topic0s].sort(), [PAUSED_TOPIC, TRANSFER_TOPIC, OWNERSHIP_TRANSFERRED_TOPIC, UNPAUSED_TOPIC].sort());

  assert.ok(trace.limitations.some((l) => /not an audit and gives no safety verdict/.test(l)));
  assert.ok(trace.limitations.some((l) => /Mint detection counts only ERC-20 Transfer events from the zero address/.test(l)));
  assert.ok(trace.limitations.some((l) => /Pause detection counts only the standard Paused/.test(l)));
  assert.ok(trace.attestation, "trace should be signed by default");
  assert.deepEqual(verifyAttestation(trace), { valid: true });
});

test("checkTokenSecurity reads verified source and ABI from Blockscout and reports source claims with evidence", async () => {
  const chain = fakeChain({ logs: [] });
  const verified = {
    ok: true,
    url: `https://robinhoodchain.blockscout.com/api/v2/smart-contracts/${TOKEN}`,
    verified: true,
    notFound: false,
    isVerifiedFlag: true,
    name: "DemoToken",
    abi: [{ type: "function", name: "mintTo" }, { type: "function", name: "blacklist" }, { type: "function", name: "pause" }, { type: "function", name: "setFee" }, { type: "function", name: "transfer" }],
    functions: ["mintTo", "blacklist", "pause", "setFee", "transfer"],
    source: "contract DemoToken { function mintTo(address a, uint256 v) external onlyOwner { _mint(a, v); } function setFee(uint256 feeBps) external onlyOwner {} }",
    proxyType: "eip1967",
    implementations: ["0x9999999999999999999999999999999999999999"],
    compilerVersion: "0.8.30",
    verifiedAt: "2026-12-01T00:00:00.000000Z",
  };
  const trace = await checkTokenSecurity(TOKEN, tokenOptions(chain, { sign: false, getVerifiedSourceFn: async () => verified }));
  const c = claimById(trace);

  assert.equal(c.verified_source_available.status, "confirmed");
  assert.match(c.verified_source_available.answer, /contract DemoToken, 5 ABI function\(s\)/);
  assert.equal(c.verified_source_available.evidence.contractName, "DemoToken");
  assert.equal(c.verified_source_available.evidence.compilerVersion, "0.8.30");

  assert.equal(c.proxy_contract.status, "confirmed");
  assert.equal(c.proxy_contract.evidence.proxyType, "eip1967");
  assert.deepEqual(c.proxy_contract.evidence.implementations, ["0x9999999999999999999999999999999999999999"]);

  assert.equal(c.source_owner_restricted_functions.status, "confirmed");
  assert.deepEqual(c.source_owner_restricted_functions.evidence.restrictedFunctions, [
    { function: "mintTo", modifier: "onlyOwner" },
    { function: "setFee", modifier: "onlyOwner" },
  ]);

  assert.equal(c.source_mint_function.status, "confirmed");
  assert.deepEqual(c.source_mint_function.evidence.matchedFunctions, ["mintTo"]);
  assert.equal(c.source_blacklist_function.status, "confirmed");
  assert.deepEqual(c.source_blacklist_function.evidence.matchedFunctions, ["blacklist"]);
  assert.equal(c.source_pause_function.status, "confirmed");
  assert.deepEqual(c.source_pause_function.evidence.matchedFunctions, ["pause"]);
  assert.equal(c.source_fee_or_tax_logic.status, "confirmed");
  assert.deepEqual(c.source_fee_or_tax_logic.evidence.matchedFunctions, ["setFee"]);
  assert.ok(c.source_fee_or_tax_logic.evidence.matchedSourceTerms.includes("feeBps"));

  // Text heuristics never claim more than they matched.
  assert.match(c.source_owner_restricted_functions.answer, /Renamed or custom access checks would not be matched/);
  assert.match(c.source_fee_or_tax_logic.answer, /does not say how much is charged/);
  assert.deepEqual(trace.summary, { confirmed: 10, failed: 3, unverifiable: 0, pending: 0 });
});

test("checkTokenSecurity reports every source claim unverifiable when Blockscout fails, never failed or confirmed", async () => {
  const chain = fakeChain({ logs: [] });
  const trace = await checkTokenSecurity(TOKEN, tokenOptions(chain, {
    sign: false,
    getVerifiedSourceFn: async () => ({ ok: false, url: `https://robinhoodchain.blockscout.com/api/v2/smart-contracts/${TOKEN}`, error: "Blockscout answered HTTP 503" }),
  }));
  const c = claimById(trace);
  for (const id of SOURCE_TOKEN_CLAIMS) {
    assert.equal(c[id].status, "unverifiable", `${id} must be unverifiable when Blockscout fails`);
  }
  assert.match(c.verified_source_available.answer, /Blockscout lookup failed \(Blockscout answered HTTP 503\)/);
  assert.equal(c.source_mint_function.evidence.matchedFunctions, null);
  assert.ok(trace.limitations.some((l) => /an unavailable Blockscout makes the source claims unverifiable, never failed/.test(l)));
});

test("checkTokenSecurity marks no-mint, renounced-owner, no-ownership-event and no-pause claims as failed when full history settles them", async () => {
  const chain = fakeChain({ owner: ZERO, logs: [] });
  const trace = await checkTokenSecurity(TOKEN, tokenOptions(chain, { sign: false }));
  assert.equal(trace.attestation, undefined);
  const c = claimById(trace);
  assert.equal(c.contract_exists.status, "confirmed");
  assert.equal(c.event_history_scanned.status, "confirmed");

  assert.equal(c.mint_events_observed.status, "failed");
  assert.match(c.mint_events_observed.answer, /No — the full Transfer history from block 0 to block 25000000 contains no Transfer events from the zero address/);
  assert.equal(c.mint_events_observed.evidence.mintCount, 0);
  assert.equal(c.mint_events_observed.evidence.totalMintedRaw, "0");
  assert.equal(c.mint_events_observed.evidence.largestMint, null);

  assert.equal(c.ownership_active.status, "failed");
  assert.match(c.ownership_active.answer, /owner\(\) returns the zero address/);
  assert.equal(c.ownership_active.evidence.renounced, true);

  assert.equal(c.ownership_transfers.status, "failed");
  assert.match(c.ownership_transfers.answer, /No — the full history from block 0 to block 25000000 contains no standard OwnershipTransferred events/);
  assert.equal(c.ownership_transfers.evidence.count, 0);

  assert.equal(c.pause_events_observed.status, "failed");
  assert.match(c.pause_events_observed.answer, /No — the full history from block 0 to block 25000000 contains no standard Paused or Unpaused events/);
  assert.equal(c.pause_events_observed.evidence.pausedCount, 0);
  assert.equal(c.pause_events_observed.evidence.unpausedCount, 0);

  assert.deepEqual(trace.summary, { confirmed: 2, failed: 5, unverifiable: 6, pending: 0 });
});

test("checkTokenSecurity reports owner() reverts as unverifiable (not failed, not safe) and keeps other claims", async () => {
  const chain = fakeChain({
    ownerError: "execution reverted",
    logs: [transferLog({ block: 10, from: ZERO, to: A, value: 100n, txHash: tx(1) })],
  });
  const trace = await checkTokenSecurity(TOKEN, tokenOptions(chain, { sign: false }));
  const c = claimById(trace);
  assert.equal(c.ownership_active.status, "unverifiable");
  assert.match(c.ownership_active.answer, /owner\(\) reverted or is not implemented \(execution reverted\)/);
  assert.equal(c.ownership_active.evidence.owner, null);
  assert.equal(c.ownership_active.evidence.renounced, null);
  assert.equal(c.ownership_active.evidence.rpcFailure, false);
  assert.equal(c.mint_events_observed.status, "confirmed");
  assert.equal(c.event_history_scanned.status, "confirmed");
  // No ownership or pause logs exist in this fixture, so those two log claims are settled as failed.
  assert.equal(c.ownership_transfers.status, "failed");
  assert.equal(c.pause_events_observed.status, "failed");
  assert.deepEqual(trace.summary, { confirmed: 3, failed: 3, unverifiable: 7, pending: 0 });
});

test("checkTokenSecurity reports an owner() RPC failure as unverifiable with rpcFailure true", async () => {
  const chain = fakeChain({ ownerError: "RPC HTTP 429 for eth_call" });
  const trace = await checkTokenSecurity(TOKEN, tokenOptions(chain, { sign: false }));
  const owner = claimById(trace).ownership_active;
  assert.equal(owner.status, "unverifiable");
  assert.match(owner.answer, /owner\(\) call failed \(RPC HTTP 429 for eth_call\)/);
  assert.equal(owner.evidence.rpcFailure, true);
});

test("checkTokenSecurity reports an address without bytecode (EOA) as failed contract_exists and runs no scans", async () => {
  const chain = fakeChain({ code: "0x" });
  const trace = await checkTokenSecurity(TOKEN, tokenOptions(chain, { sign: false }));
  assert.deepEqual(trace.claims.map((c) => c.id), ["contract_exists"]);
  assert.equal(trace.claims[0].status, "failed");
  assert.match(trace.claims[0].answer, /no contract bytecode \(it is an EOA or unused address\)/);
  assert.equal(trace.claims[0].evidence.hasCode, false);
  assert.equal(chain.stats.getLogsCalls, 0);
  assert.deepEqual(trace.summary, { confirmed: 0, failed: 1, unverifiable: 0, pending: 0 });
  assert.ok(trace.limitations.some((l) => /No security checks were run because the address has no contract bytecode/.test(l)));
  assert.equal(trace.status, "completed");
});

test("checkTokenSecurity reports eth_getCode RPC failure as unverifiable and runs no scans", async () => {
  const chain = fakeChain({ codeError: "RPC request failed for eth_getCode after 5 attempts: fetch failed" });
  const trace = await checkTokenSecurity(TOKEN, tokenOptions(chain, { sign: false }));
  assert.deepEqual(trace.claims.map((c) => c.id), ["contract_exists"]);
  assert.equal(trace.claims[0].status, "unverifiable");
  assert.match(trace.claims[0].answer, /eth_getCode failed/);
  assert.equal(chain.stats.getLogsCalls, 0);
  assert.ok(trace.limitations.some((l) => /Security checks could not run because contract existence could not be checked/.test(l)));
});

test("checkTokenSecurity marks only the affected claims unverifiable when one event scan fails or hits caps", async () => {
  // 1. Rate-limited scan for one topic: mint claim unverifiable, other scans still report.
  const logs = [
    transferLog({ block: 10, from: ZERO, to: A, value: 100n, txHash: tx(1) }),
    ownershipLog({ block: 20, from: A, to: B, txHash: tx(2) }),
  ];
  const limited = fakeChain({
    logs,
    logsError: { topic0: OWNERSHIP_TRANSFERRED_TOPIC, message: "eth_getLogs failed after 7 attempts: Too Many Requests" },
  });
  const t1 = await checkTokenSecurity(TOKEN, tokenOptions(limited, { sign: false }));
  const c1 = claimById(t1);
  assert.equal(c1.event_history_scanned.status, "unverifiable");
  assert.match(c1.event_history_scanned.answer, /OwnershipTransferred: eth_getLogs failed after 7 attempts: Too Many Requests/);
  assert.equal(c1.event_history_scanned.evidence.complete, false);
  assert.equal(c1.event_history_scanned.evidence.scans.mintTransfers.complete, true);
  assert.equal(c1.event_history_scanned.evidence.scans.ownershipTransfers.complete, false);
  assert.equal(c1.mint_events_observed.status, "confirmed");
  assert.equal(c1.ownership_transfers.status, "unverifiable");
  assert.match(c1.ownership_transfers.answer, /Could not determine — OwnershipTransferred scan failed/);
  assert.equal(c1.pause_events_observed.status, "failed");
  assert.equal(c1.ownership_active.status, "confirmed");
  assert.deepEqual(t1.summary, { confirmed: 3, failed: 2, unverifiable: 8, pending: 0 });

  // 2. Log cap exceeded: scan refuses to report from incomplete logs.
  const cappedLogs = fakeChain({
    logs: [
      transferLog({ block: 10, from: ZERO, to: A, value: 100n, txHash: tx(1) }),
      transferLog({ block: 11, from: ZERO, to: B, value: 200n, txHash: tx(2) }),
    ],
  });
  const t2 = await checkTokenSecurity(TOKEN, tokenOptions(cappedLogs, { sign: false, scan: { chunkBlocks: 10_000_000, maxLogs: 1 } }));
  const c2 = claimById(t2);
  assert.equal(c2.mint_events_observed.status, "unverifiable");
  assert.match(c2.mint_events_observed.answer, /more than 1 mint Transfer logs found/);
  assert.equal(c2.mint_events_observed.evidence.mintCount, null);

  // 3. History window cap: full history from block 0 not confirmed within maxChunks.
  const shortWindow = fakeChain({ logs });
  const t3 = await checkTokenSecurity(TOKEN, tokenOptions(shortWindow, { sign: false, scan: { chunkBlocks: 10_000_000, maxChunks: 1 } }));
  const c3 = claimById(t3);
  assert.equal(c3.event_history_scanned.status, "unverifiable");
  assert.match(c3.event_history_scanned.answer, /full history from block 0 was not confirmed within 1 chunks/);
  assert.equal(c3.mint_events_observed.status, "unverifiable");
  assert.equal(c3.ownership_transfers.status, "unverifiable");
  assert.equal(c3.pause_events_observed.status, "unverifiable");
  assert.equal(shortWindow.stats.getLogsCalls, 4, "one chunk per scan before stopping");
});

test("checkTokenSecurity reports malformed logs as unverifiable instead of guessing", async () => {
  const chain = fakeChain({ logs: [] });
  const perTopic = {
    // Mint log with non-hex amount data.
    [TRANSFER_TOPIC]: [{ ...baseLog(10, "0x0", tx(1)), topics: [TRANSFER_TOPIC, padAddress(ZERO), padAddress(A)], data: "0xnot-a-number" }],
    // Ownership result containing a non-OwnershipTransferred log (parser strictness).
    [OWNERSHIP_TRANSFERRED_TOPIC]: [{ ...baseLog(20, "0x0", tx(2)), topics: [PAUSED_TOPIC, padAddress(A)], data: "0x" }],
    // Paused log missing its topic list.
    [PAUSED_TOPIC]: [{ ...baseLog(30, "0x0", tx(3)), topics: [], data: "0x" }],
    [UNPAUSED_TOPIC]: [],
  };
  chain.getLogsFn = async (filter) => perTopic[String(filter.topics[0])] ?? [];
  const trace = await checkTokenSecurity(TOKEN, tokenOptions(chain, { sign: false }));
  const c = claimById(trace);
  assert.equal(c.event_history_scanned.status, "unverifiable", "a scan with unparseable logs is not reported as complete");
  assert.equal(c.event_history_scanned.evidence.complete, false);
  assert.equal(c.mint_events_observed.status, "unverifiable");
  assert.match(c.mint_events_observed.answer, /malformed amount data/);
  assert.equal(c.ownership_transfers.status, "unverifiable");
  assert.match(c.ownership_transfers.answer, /not an OwnershipTransferred event/);
  assert.equal(c.pause_events_observed.status, "unverifiable");
  assert.match(c.pause_events_observed.answer, /log without topics/);
  assert.equal(c.ownership_active.status, "confirmed");
});

test("checkTokenSecurity falls back to raw units when decimals() is unreadable", async () => {
  const chain = fakeChain({
    logs: [transferLog({ block: 10, from: ZERO, to: A, value: 123456789n, txHash: tx(1) })],
    failSelectors: { [SELECTORS.decimals]: "execution reverted", [SELECTORS.symbol]: "execution reverted" },
  });
  const trace = await checkTokenSecurity(TOKEN, tokenOptions(chain, { sign: false }));
  const mints = claimById(trace).mint_events_observed;
  assert.equal(mints.status, "confirmed");
  assert.match(mints.answer, /123456789 raw units \(decimals unreadable\)/);
  assert.equal(mints.evidence.totalMintedRaw, "123456789");
  assert.equal(mints.evidence.totalMintedFormatted, null);
  assert.equal(mints.evidence.largestMint.amountFormatted, null);
  assert.ok(trace.limitations.some((l) => /Token decimals\(\) could not be read/.test(l)));
});

// ---------- wallet_approvals ----------

function walletLogs() {
  return [
    approvalLog({ block: 100, owner: A, spender: S1, value: MAX_UINT, txHash: tx(1) }),
    approvalLog({ block: 200, owner: A, spender: S2, value: 500_000_000_000_000_000_000n, txHash: tx(2) }),
    approvalLog({ block: 300, owner: A, spender: S3, value: MAX_UINT, txHash: tx(3) }),
    approvalLog({ block: 400, owner: A, spender: S3, value: 0n, txHash: tx(4) }),
    // Another owner's approvals must never be attributed to wallet A.
    approvalLog({ block: 150, owner: B, spender: S4, value: MAX_UINT, txHash: tx(5) }),
    // Removed (reorged) approval must be ignored.
    approvalLog({ block: 350, owner: A, spender: S4, value: MAX_UINT, txHash: tx(6), removed: true }),
  ];
}

const E18 = 10n ** 18n;
const walletAllowances = () => ({
  [`${A}|${S1}`]: MAX_UINT,
  [`${A}|${S2}`]: 250n * E18,
  [`${A}|${S3}`]: 0n,
  [`${A}|${S4}`]: MAX_UINT,
});

test("checkWalletApprovals reports outstanding and unlimited approvals for one wallet on one token, and signs the Trace", async () => {
  const chain = fakeChain({ logs: walletLogs(), allowances: walletAllowances() });
  const trace = await checkWalletApprovals({ wallet: A, token: TOKEN }, walletOptions(chain));

  assert.equal(trace.task, "wallet_approvals");
  assert.equal(trace.subject, A);
  assert.equal(trace.subjectType, "wallet");
  assert.equal(trace.agent.name, "Andtrinx Sentinel");
  assert.equal(trace.status, "completed");
  assert.deepEqual(trace.claims.map((c) => c.id), [
    "approval_history_scanned",
    "approvals_found",
    "outstanding_approvals",
    "unlimited_approvals",
  ]);
  assert.deepEqual(trace.summary, { confirmed: 4, failed: 0, unverifiable: 0, pending: 0 });

  const c = claimById(trace);
  assert.equal(c.approval_history_scanned.status, "confirmed");
  // 5 raw Approval logs were returned for this owner (4 active + 1 removed); the removed one is ignored.
  assert.match(c.approval_history_scanned.answer, /full Approval history for this wallet on token 0x1111…1111 was scanned from block 0 to block 25000000 \(3 eth_getLogs queries, 5 Approval event\(s\) inspected, 3 distinct spender\(s\)\)/);

  const found = c.approvals_found;
  assert.equal(found.status, "confirmed");
  assert.match(found.answer, /Yes — 4 Approval event\(s\) emitted by token 0x1111…1111 for this wallet between block 0 and block 25000000, covering 3 spender\(s\)\. Most recent: block 400, spender 0x3333…3334, revoked \(0\)\./);
  assert.equal(found.evidence.approvalEvents, 4);
  assert.equal(found.evidence.distinctSpenders, 3);
  assert.equal(found.evidence.firstApproval.spender, S1);
  assert.equal(found.evidence.firstApproval.unlimited, true);
  assert.equal(found.evidence.mostRecentApproval.blockNumber, 400);
  assert.equal(found.evidence.mostRecentApproval.revoked, true);
  assert.equal(found.evidence.recentApprovals[0].txHash, tx(4));

  const out = c.outstanding_approvals;
  assert.equal(out.status, "confirmed");
  assert.match(out.answer, /Yes — 2 of 3 spender\(s\) can still move this wallet's SEC: 0x2222…2223 \(250 SEC\); 0x1111…1112 \(unlimited, ≥ 2\^255\)\./);
  assert.equal(out.evidence.spendersChecked, 3);
  assert.equal(out.evidence.outstandingCount, 2);
  assert.equal(out.evidence.unreadableCount, 0);
  assert.equal(out.evidence.unlimitedCount, 1);
  assert.deepEqual(
    out.evidence.pairs.map((p) => [p.spender, p.lastApprovalBlock, p.currentAllowanceRaw, p.unlimited]),
    [
      [S3, 400, "0", false],
      [S2, 200, (250n * E18).toString(), false],
      [S1, 100, MAX_UINT.toString(), true],
    ]
  );

  const unl = c.unlimited_approvals;
  assert.equal(unl.status, "confirmed");
  assert.match(unl.answer, /Yes — 1 spender\(s\) have an unlimited allowance \(≥ 2\^255\) from this wallet: 0x1111…1112\./);
  assert.equal(unl.evidence.threshold, "2^255");
  assert.equal(unl.evidence.thresholdRaw, (1n << 255n).toString());
  assert.equal(unl.evidence.unlimitedCount, 1);
  assert.equal(unl.evidence.unlimited[0].spender, S1);
  assert.equal(unl.evidence.unlimited[0].lastApprovedRaw, MAX_UINT.toString());

  // Only spenders that appear in A's history are checked; removed/other-owner spenders are never read.
  assert.deepEqual(
    chain.stats.allowanceCalls.map((x) => x.spender).sort(),
    [S1, S2, S3].sort()
  );
  assert.ok(chain.stats.allowanceCalls.every((x) => x.owner === A));
  for (const f of chain.stats.filters) {
    assert.equal(f.address, TOKEN);
    assert.equal(f.topics[0], APPROVAL_TOPIC);
    assert.equal(f.topics[1], padAddress(A));
    assert.equal(f.topics[2], undefined, "no OR-filter on the spender position");
  }

  assert.ok(trace.limitations.some((l) => /covers ERC-20 Approval events emitted by the specified token contract only/.test(l)));
  assert.ok(trace.limitations.some((l) => /risk signal, not proof of loss or malicious intent/.test(l)));
  assert.ok(trace.attestation, "trace should be signed by default");
  assert.deepEqual(verifyAttestation(trace), { valid: true });
});

test("checkWalletApprovals distinguishes the unlimited threshold boundary (2^255 - 1 is finite, 2^255 is unlimited)", async () => {
  const atLimit = (1n << 255n) - 1n;
  const chain = fakeChain({
    logs: [
      approvalLog({ block: 10, owner: A, spender: S1, value: atLimit, txHash: tx(1) }),
      approvalLog({ block: 20, owner: A, spender: S2, value: UNLIMITED_THRESHOLD, txHash: tx(2) }),
    ],
    allowances: { [`${A}|${S1}`]: atLimit, [`${A}|${S2}`]: UNLIMITED_THRESHOLD },
  });
  const trace = await checkWalletApprovals({ wallet: A, token: TOKEN }, walletOptions(chain, { sign: false }));
  const c = claimById(trace);
  assert.equal(c.outstanding_approvals.status, "confirmed");
  assert.equal(c.outstanding_approvals.evidence.outstandingCount, 2);
  assert.equal(c.outstanding_approvals.evidence.unlimitedCount, 1);
  assert.equal(c.unlimited_approvals.status, "confirmed");
  assert.deepEqual(c.unlimited_approvals.evidence.unlimited.map((u) => u.spender), [S2]);
  assert.equal(c.unlimited_approvals.evidence.unlimitedCount, 1);
  assert.equal(c.outstanding_approvals.evidence.pairs.find((p) => p.spender === S1).unlimited, false);
  assert.equal(c.outstanding_approvals.evidence.pairs.find((p) => p.spender === S2).unlimited, true);

  // With only a finite (2^255 - 1) allowance, unlimited_approvals is failed (settled by evidence).
  const finiteOnly = fakeChain({
    logs: [approvalLog({ block: 10, owner: A, spender: S1, value: atLimit, txHash: tx(1) })],
    allowances: { [`${A}|${S1}`]: atLimit },
  });
  const t2 = await checkWalletApprovals({ wallet: A, token: TOKEN }, walletOptions(finiteOnly, { sign: false }));
  assert.equal(claimById(t2).unlimited_approvals.status, "failed");
  assert.match(claimById(t2).unlimited_approvals.answer, /No — none of the 1 current allowance\(s\) .* is at or above 2\^255/);
  assert.equal(claimById(t2).outstanding_approvals.status, "confirmed");
});

test("checkWalletApprovals reports fully revoked approvals as failed outstanding/unlimited while history stays confirmed", async () => {
  const chain = fakeChain({
    logs: [
      approvalLog({ block: 100, owner: A, spender: S1, value: MAX_UINT, txHash: tx(1) }),
      approvalLog({ block: 200, owner: A, spender: S1, value: 0n, txHash: tx(2) }),
    ],
    allowances: { [`${A}|${S1}`]: 0n },
  });
  const trace = await checkWalletApprovals({ wallet: A, token: TOKEN }, walletOptions(chain, { sign: false }));
  const c = claimById(trace);
  assert.equal(c.approval_history_scanned.status, "confirmed");
  assert.equal(c.approvals_found.status, "confirmed");
  assert.equal(c.outstanding_approvals.status, "failed");
  assert.match(c.outstanding_approvals.answer, /No — all 1 spender\(s\) from this wallet's Approval history currently have a zero allowance/);
  assert.equal(c.outstanding_approvals.evidence.outstandingCount, 0);
  assert.equal(c.outstanding_approvals.evidence.pairs[0].lastApprovedRaw, "0");
  assert.equal(c.outstanding_approvals.evidence.pairs[0].currentAllowanceRaw, "0");
  assert.equal(c.unlimited_approvals.status, "failed");
  assert.match(c.unlimited_approvals.answer, /No — none of the 1 current allowance\(s\)/);
  assert.deepEqual(trace.summary, { confirmed: 2, failed: 2, unverifiable: 0, pending: 0 });
});

test("checkWalletApprovals reports a wallet with no Approval events as settled failed claims and reads no allowances", async () => {
  const chain = fakeChain({ logs: [] });
  const trace = await checkWalletApprovals({ wallet: A, token: TOKEN }, walletOptions(chain, { sign: false }));
  const c = claimById(trace);
  assert.equal(c.approval_history_scanned.status, "confirmed");
  assert.equal(c.approvals_found.status, "failed");
  assert.match(c.approvals_found.answer, /No — the full Approval history from block 0 to block 25000000 contains no Approval events/);
  assert.equal(c.approvals_found.evidence.approvalEvents, 0);
  assert.equal(c.approvals_found.evidence.distinctSpenders, 0);
  assert.equal(c.outstanding_approvals.status, "failed");
  assert.match(c.outstanding_approvals.answer, /No — no Approval events exist for this wallet on token 0x1111…1111/);
  assert.equal(c.unlimited_approvals.status, "failed");
  assert.match(c.unlimited_approvals.answer, /no unlimited allowance is recorded/);
  assert.equal(chain.stats.allowanceCalls.length, 0);
  assert.deepEqual(trace.summary, { confirmed: 1, failed: 3, unverifiable: 0, pending: 0 });
});

test("checkWalletApprovals marks a failed allowance() read as unverifiable for the affected claims and never counts it as zero", async () => {
  // S1 readable finite, S2 read reverts → outstanding confirmed (S1), unlimited unverifiable.
  const partialLogs = [
    approvalLog({ block: 100, owner: A, spender: S1, value: 300n * E18, txHash: tx(1) }),
    approvalLog({ block: 200, owner: A, spender: S2, value: MAX_UINT, txHash: tx(2) }),
  ];
  const partial = fakeChain({
    logs: partialLogs,
    allowances: { [`${A}|${S1}`]: 250n * E18, [`${A}|${S2}`]: MAX_UINT },
    unreadableAllowances: [S2],
  });
  const t1 = await checkWalletApprovals({ wallet: A, token: TOKEN }, walletOptions(partial, { sign: false }));
  const c1 = claimById(t1);
  assert.equal(c1.outstanding_approvals.status, "confirmed");
  assert.match(c1.outstanding_approvals.answer, /1 of 2 spender\(s\) can still move this wallet's SEC: 0x1111…1112 \(250 SEC\)\. 1 allowance read\(s\) failed and could add more\./);
  assert.equal(c1.outstanding_approvals.evidence.unreadableCount, 1);
  assert.equal(c1.outstanding_approvals.evidence.pairs.find((p) => p.spender === S2).currentAllowanceRaw, null);
  assert.equal(c1.outstanding_approvals.evidence.pairs.find((p) => p.spender === S2).error, "execution reverted");
  assert.equal(c1.unlimited_approvals.status, "unverifiable");
  assert.match(c1.unlimited_approvals.answer, /no readable allowance is unlimited, but 1 allowance call\(s\) failed \(0x2222…2223: execution reverted\)/);
  assert.ok(t1.limitations.some((l) => /allowance\(\) could not be read for 1 spender\(s\) .*0x2222…2223: execution reverted/.test(l)));
  assert.deepEqual(t1.summary, { confirmed: 3, failed: 0, unverifiable: 1, pending: 0 });

  // S1 revoked (0), S2 read reverts → no readable outstanding, one unknown → both unverifiable.
  const revokedPlusUnknown = fakeChain({
    logs: [
      approvalLog({ block: 100, owner: A, spender: S1, value: 5n, txHash: tx(1) }),
      approvalLog({ block: 200, owner: A, spender: S2, value: MAX_UINT, txHash: tx(2) }),
    ],
    allowances: { [`${A}|${S1}`]: 0n, [`${A}|${S2}`]: MAX_UINT },
    unreadableAllowances: [S2],
  });
  const t2 = await checkWalletApprovals({ wallet: A, token: TOKEN }, walletOptions(revokedPlusUnknown, { sign: false }));
  const c2 = claimById(t2);
  assert.equal(c2.outstanding_approvals.status, "unverifiable");
  assert.match(c2.outstanding_approvals.answer, /Could not fully determine — no readable allowance is above zero, but 1 allowance call\(s\) failed/);
  assert.equal(c2.unlimited_approvals.status, "unverifiable");
  assert.deepEqual(t2.summary, { confirmed: 2, failed: 0, unverifiable: 2, pending: 0 });

  // An unreadable spender never becomes "outstanding" or "unlimited".
  assert.equal(t1.claims.find((x) => x.id === "outstanding_approvals").evidence.pairs.filter((p) => p.unlimited === true).length, 0);
});

test("checkWalletApprovals reports scan failure, log cap and short history window as unverifiable with no allowance reads", async () => {
  const logs = [
    approvalLog({ block: 100, owner: A, spender: S1, value: MAX_UINT, txHash: tx(1) }),
    approvalLog({ block: 200, owner: A, spender: S2, value: 1n, txHash: tx(2) }),
  ];

  // 1. Rate-limited / RPC failure.
  const failing = fakeChain({
    logs,
    allowances: walletAllowances(),
    logsError: { message: "eth_getLogs failed after 7 attempts: Too Many Requests" },
  });
  const t1 = await checkWalletApprovals({ wallet: A, token: TOKEN }, walletOptions(failing, { sign: false }));
  assert.deepEqual(t1.summary, { confirmed: 0, failed: 0, unverifiable: 4, pending: 0 });
  const c1 = claimById(t1);
  for (const id of ["approval_history_scanned", "approvals_found", "outstanding_approvals", "unlimited_approvals"]) {
    assert.equal(c1[id].status, "unverifiable", id);
    assert.match(c1[id].answer, /Could not (confirm|determine|fully determine) — eth_getLogs failed after 7 attempts: Too Many Requests/);
  }
  assert.equal(c1.approvals_found.evidence.approvalEvents, null);
  assert.equal(c1.outstanding_approvals.evidence.complete, false);
  assert.equal(failing.stats.allowanceCalls.length, 0, "no allowance calls after an incomplete scan");

  // 2. Log cap exceeded.
  const capped = fakeChain({ logs, allowances: walletAllowances() });
  const t2 = await checkWalletApprovals({ wallet: A, token: TOKEN }, walletOptions(capped, { sign: false, scan: { chunkBlocks: 10_000_000, maxLogs: 1 } }));
  assert.deepEqual(t2.summary, { confirmed: 0, failed: 0, unverifiable: 4, pending: 0 });
  assert.match(claimById(t2).approvals_found.answer, /more than 1 Approval logs found/);
  assert.equal(capped.stats.allowanceCalls.length, 0);

  // 3. Full history from block 0 not confirmed within maxChunks.
  const shortWindow = fakeChain({ logs, allowances: walletAllowances() });
  const t3 = await checkWalletApprovals({ wallet: A, token: TOKEN }, walletOptions(shortWindow, { sign: false, scan: { chunkBlocks: 10_000_000, maxChunks: 1 } }));
  assert.equal(claimById(t3).approval_history_scanned.status, "unverifiable");
  assert.match(claimById(t3).approval_history_scanned.answer, /full history from block 0 was not confirmed within 1 chunks/);
  assert.equal(claimById(t3).outstanding_approvals.status, "unverifiable");
  assert.equal(shortWindow.stats.getLogsCalls, 1);
  assert.equal(shortWindow.stats.allowanceCalls.length, 0);
});

test("checkWalletApprovals reports malformed or wrong-owner Approval logs as unverifiable and reads no allowances", async () => {
  const badData = fakeChain({
    logs: [
      { ...baseLog(100, "0x0", tx(1)), topics: [APPROVAL_TOPIC, padAddress(A), padAddress(S1)], data: "0xnot-hex" },
    ],
    allowances: walletAllowances(),
  });
  const t1 = await checkWalletApprovals({ wallet: A, token: TOKEN }, walletOptions(badData, { sign: false }));
  assert.deepEqual(t1.summary, { confirmed: 0, failed: 0, unverifiable: 4, pending: 0 });
  assert.match(claimById(t1).approvals_found.answer, /Approval log with malformed amount data/);
  assert.equal(badData.stats.allowanceCalls.length, 0);

  // Simulate an RPC/node returning a log for a different owner than the filter asked for.
  const wrongOwner = fakeChain({ logs: [], allowances: walletAllowances() });
  wrongOwner.getLogsFn = async () => [
    approvalLog({ block: 100, owner: B, spender: S1, value: MAX_UINT, txHash: tx(1) }),
  ];
  const t2 = await checkWalletApprovals({ wallet: A, token: TOKEN }, walletOptions(wrongOwner, { sign: false }));
  assert.deepEqual(t2.summary, { confirmed: 0, failed: 0, unverifiable: 4, pending: 0 });
  assert.match(claimById(t2).approvals_found.answer, /Approval log for a different owner/);
  assert.equal(wrongOwner.stats.allowanceCalls.length, 0);
});

test("checkWalletApprovals reports a log without topics as unverifiable, not a crash", async () => {
  const chain = fakeChain({ logs: [] });
  chain.getLogsFn = async () => [{ ...baseLog(100, "0x0", tx(1)), topics: [], data: "0x" }];
  const trace = await checkWalletApprovals({ wallet: A, token: TOKEN }, walletOptions(chain, { sign: false }));
  assert.deepEqual(trace.summary, { confirmed: 0, failed: 0, unverifiable: 4, pending: 0 });
  assert.match(claimById(trace).approval_history_scanned.answer, /log without topics/);
});

test("invalid Sentinel inputs are rejected before any RPC call", async () => {
  const chain = fakeChain();
  let called = 0;
  const counting = {
    ...tokenOptions(chain),
    getCodeFn: async () => {
      called++;
      return "0x6000";
    },
    getLogsFn: async () => {
      called++;
      return [];
    },
    ethCallFn: async () => {
      called++;
      return "0x";
    },
    getBlockNumberFn: async () => {
      called++;
      return 1;
    },
  };
  await assert.rejects(() => checkTokenSecurity("0x1234", counting), /invalid token address/);
  await assert.rejects(() => checkTokenSecurity(undefined, counting), /invalid token address/);
  await assert.rejects(() => checkWalletApprovals({ wallet: "0x1234", token: TOKEN }, counting), /invalid wallet address/);
  await assert.rejects(() => checkWalletApprovals({ wallet: A, token: "nope" }, counting), /invalid token address/);
  await assert.rejects(() => checkWalletApprovals({}, counting), /invalid wallet address/);
  assert.equal(called, 0);
});
