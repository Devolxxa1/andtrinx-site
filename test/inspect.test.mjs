import test from "node:test";
import assert from "node:assert/strict";
import { KNOWN_ADDRESSES, SELECTORS, TRANSFER_TOPIC, padAddress } from "../src/chain.mjs";
import { computeHolderConcentration, inspectToken } from "../src/tracer/inspect.mjs";

const TOKEN = "0x1111111111111111111111111111111111111111";
const A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const C = "0xcccccccccccccccccccccccccccccccccccccccc";
const D = "0xdddddddddddddddddddddddddddddddddddddddd";
const ZERO = KNOWN_ADDRESSES.ZERO;
const PM = KNOWN_ADDRESSES.UNISWAP_V4_POOL_MANAGER;
const LOCKER = KNOWN_ADDRESSES.PONS_LAUNCH_LOCKER;
const DEAD = KNOWN_ADDRESSES.DEAD;

function transferLog({ block, from, to, value, logIndex = 0, removed = false }) {
  return {
    blockNumber: "0x" + block.toString(16),
    logIndex: "0x" + logIndex.toString(16),
    removed,
    address: TOKEN,
    topics: [TRANSFER_TOPIC, padAddress(from), padAddress(to)],
    data: "0x" + BigInt(value).toString(16).padStart(64, "0"),
  };
}

function makeLogs() {
  return [
    transferLog({ block: 1_000_000, from: ZERO, to: PM, value: 600n }),
    transferLog({ block: 1_000_100, from: ZERO, to: LOCKER, value: 100n }),
    transferLog({ block: 1_000_200, from: ZERO, to: A, value: 150n }),
    transferLog({ block: 1_000_300, from: ZERO, to: B, value: 80n }),
    transferLog({ block: 1_000_400, from: ZERO, to: C, value: 40n }),
    transferLog({ block: 1_000_500, from: ZERO, to: D, value: 30n }),
  ];
}

function fakeChain({ latest = 25_000_000, logs = makeLogs(), balances, maxSpan = null } = {}) {
  const known = new Map();
  for (const [addr, bal] of Object.entries(balances ?? {})) known.set(addr.toLowerCase(), BigInt(bal));
  return {
    getBlockNumberFn: async () => latest,
    getLogsFn: async (filter) => {
      const from = Number(BigInt(filter.fromBlock));
      const to = Number(BigInt(filter.toBlock));
      assert.ok(to - from + 1 <= 10_000_000, `range ${from}-${to} exceeds the public RPC limit`);
      if (maxSpan !== null && to - from + 1 > maxSpan) {
        throw new Error("logs matched by query exceeds limit of 10000");
      }
      return logs.filter((l) => {
        const b = Number(BigInt(l.blockNumber));
        return b >= from && b <= to;
      });
    },
    balanceOfFn: async (_token, address) => {
      if (!known.has(address.toLowerCase())) throw new Error(`unexpected balanceOf(${address})`);
      return known.get(address.toLowerCase());
    },
  };
}

const EXPECTED_BALANCES = {
  [PM]: 600n,
  [LOCKER]: 100n,
  [A]: 150n,
  [B]: 80n,
  [C]: 40n,
  [D]: 30n,
};

test("computeHolderConcentration reconstructs balances, excludes pools/locker/burn, and reports top 10", async () => {
  const chain = fakeChain({ balances: EXPECTED_BALANCES });
  const res = await computeHolderConcentration(TOKEN, 1000n, { chunkBlocks: 10_000_000, maxChunks: 5, ...chain });
  assert.equal(res.ok, true, res.reason);
  const d = res.data;
  assert.equal(d.top10Pct, 30);
  assert.deepEqual(d.top10.map((h) => [h.address, h.sharePct]), [
    [A, 15],
    [B, 8],
    [C, 4],
    [D, 3],
  ]);
  assert.equal(d.excluded.poolManager.sharePct, 60);
  assert.equal(d.excluded.ponsLocker.sharePct, 10);
  assert.equal(d.excluded.dead.sharePct, 0);
  assert.equal(d.holderCount, 6); // PM, locker, A, B, C, D
  assert.equal(d.eligibleHolderCount, 4);
  assert.deepEqual(d.reconciled, { supplyMatchesLogs: true, spotCheckedBalances: 6 });
  assert.equal(d.logs.logicalChunks, 3);
  assert.equal(d.logs.rpcQueries, 3);
  assert.equal(d.logs.totalLogs, 6);
  assert.equal(d.logs.scannedFromBlock, 0);
  assert.equal(d.logs.scannedToBlock, 25_000_000);
});

test("computeHolderConcentration adaptively splits dense ranges instead of failing at the 10k-log limit", async () => {
  const denseLogs = makeLogs().map((l) => ({ ...l, blockNumber: "0x" + (17_000_000).toString(16) }));
  const chain = fakeChain({ logs: denseLogs, balances: EXPECTED_BALANCES, maxSpan: 4_000_000 });
  const res = await computeHolderConcentration(TOKEN, 1000n, { chunkBlocks: 10_000_000, maxChunks: 5, ...chain });
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.data.top10Pct, 30);
  assert.equal(res.data.logs.logicalChunks, 3);
  assert.ok(res.data.logs.rpcQueries > res.data.logs.logicalChunks, "expected adaptive split queries");
  assert.equal(res.data.top10[0].address, A);
});

test("computeHolderConcentration ignores removed logs and ignores zero-value transfers", async () => {
  const logs = [...makeLogs(), transferLog({ block: 2_000_000, from: A, to: B, value: 999n, removed: true })];
  const chain = fakeChain({ logs, balances: EXPECTED_BALANCES });
  const res = await computeHolderConcentration(TOKEN, 1000n, { chunkBlocks: 10_000_000, maxChunks: 5, ...chain });
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.data.top10[0].sharePct, 15);
});

test("computeHolderConcentration refuses to report when log balances do not reconcile with totalSupply", async () => {
  const chain = fakeChain({ balances: EXPECTED_BALANCES });
  const res = await computeHolderConcentration(TOKEN, 999n, { chunkBlocks: 10_000_000, maxChunks: 5, ...chain });
  assert.equal(res.ok, false);
  assert.match(res.reason, /sum to 1000 raw units but totalSupply\(\) is 999/);
});

test("computeHolderConcentration refuses to report when a live balanceOf disagrees with logs", async () => {
  const balances = { ...EXPECTED_BALANCES, [A]: 151n };
  const chain = fakeChain({ balances });
  const res = await computeHolderConcentration(TOKEN, 1000n, { chunkBlocks: 10_000_000, maxChunks: 5, ...chain });
  assert.equal(res.ok, false);
  assert.match(res.reason, /refusing to report concentration/);
});

test("computeHolderConcentration reports unverifiable when full history is outside the scan window", async () => {
  const chain = fakeChain({ latest: 250_000_000, logs: [] });
  const res = await computeHolderConcentration(TOKEN, 1000n, { chunkBlocks: 10_000_000, maxChunks: 2, ...chain });
  assert.equal(res.ok, false);
  assert.match(res.reason, /full history from block 0 was not confirmed/);
});

test("computeHolderConcentration stops when Transfer logs exceed its cap", async () => {
  const chain = fakeChain({ balances: EXPECTED_BALANCES });
  const res = await computeHolderConcentration(TOKEN, 1000n, { chunkBlocks: 10_000_000, maxChunks: 5, maxLogs: 3, ...chain });
  assert.equal(res.ok, false);
  assert.match(res.reason, /more than 3 Transfer logs/);
});

test("computeHolderConcentration reports unverifiable when totalSupply is missing", async () => {
  const res = await computeHolderConcentration(TOKEN, null, {});
  assert.equal(res.ok, false);
  assert.match(res.reason, /totalSupply\(\) could not be read/);
});

// ---------------------------------------------------------------------------
// inspect_token end-to-end (offline, injected chain/market dependencies)
// ---------------------------------------------------------------------------

const TOKEN_NAME = "Memoria";
const TOKEN_SYMBOL = "MEME";
const LAUNCHPAD_OK = Object.freeze({
  completed: true,
  graduation_percentage: 100,
  completed_at: "2026-01-01T00:00:00Z",
  migrated_destination_pool_address: "0x5555555555555555555555555555555555555555",
});

const encodeUint = (n) => "0x" + BigInt(n).toString(16).padStart(64, "0");
const encodeAddress = (addr) => "0x" + addr.toLowerCase().replace(/^0x/, "").padStart(64, "0");
function encodeString(str) {
  const hex = Buffer.from(str, "utf8").toString("hex");
  const padded = hex.padEnd(Math.ceil(hex.length / 64) * 64, "0");
  return "0x" + encodeUint(32).slice(2) + encodeUint(str.length).slice(2) + padded;
}

const claimOf = (trace, id) => trace.claims.find((c) => c.id === id);

/**
 * Build injected dependencies for inspectToken(). Defaults describe a healthy
 * launched token (MEME, 6 decimals, 1000 raw supply) whose owner() reverts and
 * whose top 10 eligible holders control 30% of supply.
 */
function inspectDeps({
  ethCallOverrides = {},
  balances = EXPECTED_BALANCES,
  geckoToken = { price_usd: "0.01", launchpad_details: LAUNCHPAD_OK },
  geckoPools = [
    { id: "pool-1", address: "0x1234", name: "MEME / WETH", reserve_in_usd: "10000", pool_created_at: "2026-01-01T00:00:00Z" },
  ],
  dexPairs = [{ pairAddress: "0x1234", dexId: "uniswap", liquidity: { usd: 9000 } }],
  ...rest
} = {}) {
  const chain = fakeChain({});
  return {
    sign: false,
    holderScan: { chunkBlocks: 10_000_000, maxChunks: 5 },
    getCodeFn: async () => "0x6080604052",
    getLogsFn: chain.getLogsFn,
    getBlockNumberFn: chain.getBlockNumberFn,
    balanceOfFn: async (_token, address) => {
      const key = address.toLowerCase();
      if (!(key in balances)) throw new Error(`unexpected balanceOf(${address})`);
      return balances[key];
    },
    ethCallFn: async (_to, data) => {
      if (data in ethCallOverrides) {
        const outcome = ethCallOverrides[data];
        if (outcome instanceof Error) throw outcome;
        return outcome;
      }
      if (data === SELECTORS.name) return encodeString(TOKEN_NAME);
      if (data === SELECTORS.symbol) return encodeString(TOKEN_SYMBOL);
      if (data === SELECTORS.decimals) return encodeUint(6);
      if (data === SELECTORS.totalSupply) return encodeUint(1000);
      if (data === SELECTORS.owner) throw new Error("execution reverted");
      throw new Error(`unexpected eth_call selector ${data}`);
    },
    fetchGeckoTokenFn: async () => geckoToken,
    fetchGeckoPoolsFn: async () => geckoPools,
    fetchDexScreenerPairsFn: async () => dexPairs,
    ...rest,
  };
}

test("inspectToken builds all six claims end-to-end and reports normal findings", async () => {
  const trace = await inspectToken(TOKEN, inspectDeps());
  assert.equal(trace.status, "completed");
  assert.deepEqual(
    trace.claims.map((c) => c.id),
    ["contract_exists", "token_metadata", "ownership_renounced", "liquidity_present", "lp_locked_pons", "top10_concentration"]
  );
  assert.equal(claimOf(trace, "contract_exists").status, "confirmed");
  assert.equal(claimOf(trace, "token_metadata").status, "confirmed");
  const owner = claimOf(trace, "ownership_renounced");
  assert.equal(owner.status, "unverifiable");
  assert.match(owner.answer, /owner\(\) reverted or is not implemented/);
  assert.equal(owner.evidence.rpcFailure, false);
  assert.equal(claimOf(trace, "liquidity_present").status, "confirmed");
  assert.match(claimOf(trace, "liquidity_present").answer, /GeckoTerminal lists 1 pool\(s\) with \$10,000 total reported reserve \(largest \$10,000\)/);
  const lock = claimOf(trace, "lp_locked_pons");
  assert.equal(lock.status, "confirmed");
  assert.match(lock.answer, /Pons launch locker holds 10% of supply/);
  const top10 = claimOf(trace, "top10_concentration");
  assert.equal(top10.status, "failed");
  assert.equal(top10.evidence.top10Pct, 30);
  assert.deepEqual(trace.summary, { confirmed: 4, failed: 1, unverifiable: 1, pending: 0 });
});

test("inspectToken reports contract_exists unverifiable (not failed) when eth_getCode fails, and runs no other checks", async () => {
  let ethCalls = 0;
  const trace = await inspectToken(
    TOKEN,
    inspectDeps({
      getCodeFn: async () => {
        throw new Error("RPC HTTP 429 for eth_getCode");
      },
      ethCallFn: async () => {
        ethCalls++;
        throw new Error("should not be called");
      },
      fetchGeckoTokenFn: async () => {
        throw new Error("should not be called");
      },
    })
  );
  const c = claimOf(trace, "contract_exists");
  assert.equal(c.status, "unverifiable");
  assert.match(c.answer, /Could not check: eth_getCode failed \(RPC HTTP 429 for eth_getCode\)/);
  assert.equal(trace.claims.length, 1);
  assert.equal(trace.status, "completed");
  assert.match(trace.limitations.join(" "), /RPC call failed/);
  assert.equal(ethCalls, 0);
});

test("inspectToken stops after contract_exists for an address with no bytecode", async () => {
  let ethCalls = 0;
  const trace = await inspectToken(
    TOKEN,
    inspectDeps({
      getCodeFn: async () => "0x",
      ethCallFn: async () => {
        ethCalls++;
        throw new Error("should not be called");
      },
    })
  );
  assert.equal(claimOf(trace, "contract_exists").status, "failed");
  assert.equal(trace.claims.length, 1);
  assert.equal(trace.status, "completed");
  assert.match(trace.limitations.join(" "), /no contract bytecode/);
  assert.equal(ethCalls, 0);
});

test("inspectToken reports ownership unverifiable with an RPC-failure answer when owner() cannot be called", async () => {
  const trace = await inspectToken(
    TOKEN,
    inspectDeps({
      ethCallOverrides: { [SELECTORS.owner]: new Error("RPC HTTP 429 for eth_call") },
      holderScan: { maxChunks: 1 },
    })
  );
  const c = claimOf(trace, "ownership_renounced");
  assert.equal(c.status, "unverifiable");
  assert.match(c.answer, /owner\(\) call failed \(RPC HTTP 429 for eth_call\)/);
  assert.match(c.answer, /RPC or transport was unavailable/);
  assert.doesNotMatch(c.answer, /reverted or is not implemented/);
  assert.equal(c.evidence.rpcFailure, true);
  assert.equal(c.evidence.error, "RPC HTTP 429 for eth_call");
  assert.equal(trace.status, "completed");
});

test("inspectToken confirms ownership renounced when owner() returns the zero address", async () => {
  const trace = await inspectToken(
    TOKEN,
    inspectDeps({
      ethCallOverrides: { [SELECTORS.owner]: encodeAddress(ZERO) },
      holderScan: { maxChunks: 1 },
    })
  );
  const c = claimOf(trace, "ownership_renounced");
  assert.equal(c.status, "confirmed");
  assert.equal(c.evidence.renounced, true);
  assert.equal(c.evidence.owner, ZERO);
});

test("inspectToken reports liquidity unverifiable (not failed) when both pool-data sources fail but the token lookup succeeds", async () => {
  const trace = await inspectToken(
    TOKEN,
    inspectDeps({
      fetchGeckoPoolsFn: async () => {
        throw new Error("HTTP 429 from api.geckoterminal.com");
      },
      fetchDexScreenerPairsFn: async () => {
        throw new Error("HTTP 502 from api.dexscreener.com");
      },
      holderScan: { maxChunks: 1 },
    })
  );
  const c = claimOf(trace, "liquidity_present");
  assert.equal(c.status, "unverifiable");
  assert.match(c.answer, /Could not check — no pool-data source responded/);
  assert.match(c.answer, /geckoPools: HTTP 429 from api\.geckoterminal\.com/);
  assert.match(c.answer, /dexScreener: HTTP 502 from api\.dexscreener\.com/);
  assert.match(c.answer, /Liquidity status is unknown, not absent/);
  assert.doesNotMatch(c.answer, /^No —/);
  assert.equal(c.evidence.errors.geckoPools, "HTTP 429 from api.geckoterminal.com");
  assert.equal(c.evidence.errors.dexScreener, "HTTP 502 from api.dexscreener.com");
  assert.equal(c.evidence.geckoTerminal.launchpad.completed, true);
});

test("inspectToken reports liquidity failed only when a pool-data source responded and showed no live pool", async () => {
  const trace = await inspectToken(
    TOKEN,
    inspectDeps({ geckoPools: [], dexPairs: [], holderScan: { maxChunks: 1 } })
  );
  const c = claimOf(trace, "liquidity_present");
  assert.equal(c.status, "failed");
  assert.match(c.answer, /No — no pool with reported reserves was found in the pool-data sources that responded/);
});

test("inspectToken reports LP lock unverifiable when graduation is reported but the locker balance read fails", async () => {
  const trace = await inspectToken(
    TOKEN,
    inspectDeps({
      holderScan: { maxChunks: 1 },
      balanceOfFn: async (_token, address) => {
        if (address.toLowerCase() === LOCKER) throw new Error("RPC HTTP 429 for eth_call");
        return 100n;
      },
    })
  );
  const c = claimOf(trace, "lp_locked_pons");
  assert.equal(c.status, "unverifiable");
  assert.match(c.answer, /on-chain balance at the Pons launch locker could not be read \(RPC HTTP 429 for eth_call\)/);
  assert.doesNotMatch(c.answer, /no token balance was found|balanceOf\(\) at the documented Pons launch locker is 0/);
  assert.equal(c.evidence.ponsLocker.balanceRaw, null);
  assert.equal(c.evidence.ponsLocker.error, "RPC HTTP 429 for eth_call");
});

test("inspectToken reports LP lock unverifiable when graduation is reported, the locker balance is 0, and PoolManager cannot be read", async () => {
  const trace = await inspectToken(
    TOKEN,
    inspectDeps({
      holderScan: { maxChunks: 1 },
      balanceOfFn: async (_token, address) => {
        const key = address.toLowerCase();
        if (key === LOCKER) return 0n;
        if (key === PM) throw new Error("RPC HTTP 429 for eth_call");
        throw new Error(`unexpected balanceOf(${address})`);
      },
    })
  );
  const c = claimOf(trace, "lp_locked_pons");
  assert.equal(c.status, "unverifiable");
  assert.match(c.answer, /live balanceOf\(\) at the documented Pons launch locker is 0/);
  assert.match(c.answer, /Uniswap v4 PoolManager balance could not be read \(RPC HTTP 429 for eth_call\)/);
  assert.equal(c.evidence.ponsLocker.balanceRaw, "0");
  assert.equal(c.evidence.poolManager.balanceRaw, null);
  assert.equal(c.evidence.poolManager.error, "RPC HTTP 429 for eth_call");
});

test("inspectToken reports LP lock unverifiable with a lookup-failure answer when GeckoTerminal token lookup fails", async () => {
  const trace = await inspectToken(
    TOKEN,
    inspectDeps({
      fetchGeckoTokenFn: async () => {
        throw new Error("HTTP 429 from api.geckoterminal.com");
      },
      holderScan: { maxChunks: 1 },
    })
  );
  const c = claimOf(trace, "lp_locked_pons");
  assert.equal(c.status, "unverifiable");
  assert.match(c.answer, /GeckoTerminal token lookup failed \(HTTP 429 from api\.geckoterminal\.com\)/);
  assert.doesNotMatch(c.answer, /no Pons launchpad metadata/);
  assert.equal(c.evidence.geckoTokenError, "HTTP 429 from api.geckoterminal.com");
  assert.equal(c.evidence.launchpad, null);
});

test("inspectToken reports LP lock failed when Pons graduation is reported as not completed", async () => {
  const trace = await inspectToken(
    TOKEN,
    inspectDeps({
      geckoToken: {
        price_usd: "0.01",
        launchpad_details: { completed: false, graduation_percentage: 42 },
      },
      holderScan: { maxChunks: 1 },
    })
  );
  const c = claimOf(trace, "lp_locked_pons");
  assert.equal(c.status, "failed");
  assert.match(c.answer, /GeckoTerminal reports Pons graduation at 42% \(not completed\)/);
  assert.equal(c.evidence.launchpad.completed, false);
  // Still a launchpad token, so the locker-bytecode limitation is attached.
  assert.match(trace.limitations.join(" "), /did not audit the locker bytecode/);
});

test("inspectToken reports LP lock unverifiable (not failed) when GeckoTerminal has no Pons launchpad metadata", async () => {
  const trace = await inspectToken(
    TOKEN,
    inspectDeps({ geckoToken: null, holderScan: { maxChunks: 1 } })
  );
  const c = claimOf(trace, "lp_locked_pons");
  assert.equal(c.status, "unverifiable");
  assert.match(c.answer, /GeckoTerminal returned no Pons launchpad metadata/);
  assert.equal(c.evidence.launchpad, null);
  assert.equal(c.evidence.geckoTokenError, undefined);
});
