import test from "node:test";
import assert from "node:assert/strict";
import { KNOWN_ADDRESSES, TRANSFER_TOPIC, padAddress } from "../src/chain.mjs";
import { computeHolderConcentration } from "../src/tracer/inspect.mjs";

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
