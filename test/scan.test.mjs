import test from "node:test";
import assert from "node:assert/strict";
import { APPROVAL_TOPIC, TRANSFER_TOPIC, padAddress } from "../src/chain.mjs";
import { SCAN_DEFAULTS, scanLogs, scanTransferLogs } from "../src/tracer/scan.mjs";

const TOKEN = "0x1111111111111111111111111111111111111111";
const DEAD = "0x000000000000000000000000000000000000dead";

const logAt = (block, extra = {}) => ({
  blockNumber: "0x" + block.toString(16),
  logIndex: "0x0",
  transactionHash: "0x" + "ab".repeat(32),
  address: TOKEN,
  topics: [TRANSFER_TOPIC, padAddress(TOKEN), padAddress(DEAD)],
  data: "0x" + "1".padStart(64, "0"),
  ...extra,
});

test("scanTransferLogs walks full history back to block 0 in 10M-block chunks with a single-recipient filter", async () => {
  const calls = [];
  const res = await scanTransferLogs(TOKEN, {
    recipient: DEAD,
    getBlockNumberFn: async () => 25_000_000,
    getLogsFn: async (filter) => {
      calls.push(filter);
      const from = Number(BigInt(filter.fromBlock));
      const to = Number(BigInt(filter.toBlock));
      assert.ok(to - from + 1 <= 10_000_000, `range ${from}-${to} exceeds the public RPC limit`);
      return from <= 1_000_000 && to >= 1_000_000 ? [logAt(1_000_000)] : [];
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.logs.length, 1);
  assert.equal(res.meta.logicalChunks, 3);
  assert.equal(res.meta.rpcQueries, 3);
  assert.equal(res.meta.totalLogs, 1);
  assert.equal(res.meta.scannedFromBlock, 0);
  assert.equal(res.meta.scannedToBlock, 25_000_000);
  assert.deepEqual(
    calls.map((c) => [Number(BigInt(c.fromBlock)), Number(BigInt(c.toBlock))]),
    [
      [15_000_001, 25_000_000],
      [5_000_001, 15_000_000],
      [0, 5_000_000],
    ]
  );
  for (const c of calls) {
    assert.equal(c.address, TOKEN);
    assert.deepEqual(c.topics, [TRANSFER_TOPIC, null, padAddress(DEAD)]);
  }
});

test("scanTransferLogs without a recipient uses the plain Transfer topic filter", async () => {
  const calls = [];
  const res = await scanTransferLogs(TOKEN, {
    getBlockNumberFn: async () => 5,
    getLogsFn: async (filter) => {
      calls.push(filter);
      return [];
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.meta.logicalChunks, 1);
  assert.deepEqual(calls[0].topics, [TRANSFER_TOPIC]);
  assert.deepEqual([calls[0].fromBlock, calls[0].toBlock], ["0x0", "0x5"]);
});

test("scanLogs generalises to any single-value topic filter (Approval by owner, mints from 0x0)", async () => {
  const OWNER = "0x2222222222222222222222222222222222222222";
  const calls = [];
  const approvals = await scanLogs(TOKEN, {
    topics: [APPROVAL_TOPIC, padAddress(OWNER)],
    label: "Approval",
    getBlockNumberFn: async () => 15_000_000,
    getLogsFn: async (filter) => {
      calls.push(filter);
      return [];
    },
  });
  assert.equal(approvals.ok, true);
  assert.equal(approvals.meta.logicalChunks, 2);
  assert.deepEqual(
    calls.map((c) => [Number(BigInt(c.fromBlock)), Number(BigInt(c.toBlock))]),
    [
      [5_000_001, 15_000_000],
      [0, 5_000_000],
    ]
  );
  for (const c of calls) {
    assert.equal(c.address, TOKEN);
    assert.deepEqual(c.topics, [APPROVAL_TOPIC, padAddress(OWNER)]);
  }

  const mints = await scanLogs(TOKEN, {
    topics: [TRANSFER_TOPIC, padAddress(DEAD)],
    label: "mint Transfer",
    getBlockNumberFn: async () => 0,
    getLogsFn: async () => [logAt(0), logAt(0), logAt(0)],
    maxLogs: 2,
  });
  assert.equal(mints.ok, false);
  assert.match(mints.reason, /more than 2 mint Transfer logs found/);

  await assert.rejects(
    () => scanLogs(TOKEN, { topics: [], getBlockNumberFn: async () => 0, getLogsFn: async () => [] }),
    /requires a non-empty topics array/
  );
});

test("scanTransferLogs does not split a range when the RPC is rate-limiting", async () => {
  let queries = 0;
  await assert.rejects(
    () =>
      scanTransferLogs(TOKEN, {
        recipient: DEAD,
        getBlockNumberFn: async () => 25_000_000,
        getLogsFn: async () => {
          queries++;
          throw new Error("eth_getLogs failed after 7 attempts: Too Many Requests");
        },
      }),
    /Too Many Requests/
  );
  assert.equal(queries, 1, "a rate-limit error must fail fast, not multiply requests by splitting");
});

test("scanTransferLogs does not split on backend-endpoint errors either", async () => {
  let queries = 0;
  await assert.rejects(
    () =>
      scanTransferLogs(TOKEN, {
        getBlockNumberFn: async () => 25_000_000,
        getLogsFn: async () => {
          queries++;
          throw new Error("eth_getLogs failed after 7 attempts: failed to call backend endpoint");
        },
      }),
    /backend endpoint/
  );
  assert.equal(queries, 1);
});

test("scanTransferLogs adaptively splits ranges that exceed the log limit", async () => {
  const calls = [];
  const res = await scanTransferLogs(TOKEN, {
    getBlockNumberFn: async () => 100,
    getLogsFn: async (filter) => {
      const from = Number(BigInt(filter.fromBlock));
      const to = Number(BigInt(filter.toBlock));
      calls.push([from, to]);
      if (to - from + 1 > 50) throw new Error("logs matched by query exceeds limit of 10000");
      return [logAt(from)];
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.meta.logicalChunks, 1);
  assert.equal(res.meta.rpcQueries, 5, "two failed wide queries + three accepted ranges");
  assert.deepEqual(calls, [
    [0, 100],
    [0, 50],
    [0, 25],
    [26, 50],
    [51, 100],
  ]);
  assert.deepEqual(
    res.logs.map((l) => Number(BigInt(l.blockNumber))),
    [0, 26, 51]
  );
});

test("scanTransferLogs fails instead of guessing when block 0 is not reached within maxChunks", async () => {
  const res = await scanTransferLogs(TOKEN, {
    chunkBlocks: 10_000_000,
    maxChunks: 2,
    getBlockNumberFn: async () => 250_000_000,
    getLogsFn: async () => [],
  });
  assert.equal(res.ok, false);
  assert.match(res.reason, /full history from block 0 was not confirmed within 2 chunks/);
});

test("scanTransferLogs fails when the log cap is exceeded", async () => {
  const res = await scanTransferLogs(TOKEN, {
    maxLogs: 2,
    getBlockNumberFn: async () => 5,
    getLogsFn: async () => [logAt(1), logAt(2), logAt(3)],
  });
  assert.equal(res.ok, false);
  assert.match(res.reason, /more than 2 Transfer logs/);
});

test("scanTransferLogs stops when the query cap is exceeded", async () => {
  let queries = 0;
  await assert.rejects(
    () =>
      scanTransferLogs(TOKEN, {
        maxQueries: 2,
        getBlockNumberFn: async () => 100,
        getLogsFn: async (filter) => {
          queries++;
          const from = Number(BigInt(filter.fromBlock));
          const to = Number(BigInt(filter.toBlock));
          if (to - from + 1 > 10) throw new Error("query exceeds max range");
          return [];
        },
      }),
    /more than 2 eth_getLogs queries/
  );
  assert.equal(queries, 2);
});

test("SCAN_DEFAULTS match the documented public-RPC limits", () => {
  assert.equal(SCAN_DEFAULTS.chunkBlocks, 10_000_000);
  assert.equal(SCAN_DEFAULTS.maxChunks, 20);
  assert.equal(SCAN_DEFAULTS.maxLogs, 30_000);
  assert.equal(SCAN_DEFAULTS.maxQueries, 120);
});
