// Shared full-history event log scanner for Andtrinx Tracers.
//
// Walks the full chain history (latest block back to block 0) in chunks.
// The free public RPC caps eth_getLogs ranges (10M blocks with a contract
// address filter and a single value per topic position) and results (10k logs
// per query), so dense ranges are split in half recursively and hard caps stop
// the scan instead of guessing from incomplete data.

import { TRANSFER_TOPIC, getBlockNumber, getLogs, padAddress } from "../chain.mjs";

export const SCAN_DEFAULTS = Object.freeze({
  chunkBlocks: 10_000_000, // public RPC limit per eth_getLogs query
  maxChunks: 20, // 200M blocks ≈ 264 days at ~0.115s/block
  maxLogs: 30_000,
  maxQueries: 120, // includes adaptive splits when a range hits the log limit
});

const errText = (err) => (err?.message ? String(err.message) : String(err));
const toHex = (n) => "0x" + n.toString(16);

// RPCs word the "range too wide" / "too many logs" errors differently.
const SPLITTABLE = /exceed|limit|too many|more than|spans|allowed|narrow/i;
// Rate-limit / transient failures are not a signal that the range is too wide:
// splitting would only multiply the requests. `getLogs` already retried them.
const NOT_SPLITTABLE = /too many requests|rate.?limit|failed to call backend endpoint|temporarily unavailable|timed? ?out|after \d+ attempts/i;

/**
 * Scan event logs emitted by `address` across full history (latest back to block 0).
 *
 * options.topics: eth_getLogs topics array, for example [TRANSFER_TOPIC],
 *   [TRANSFER_TOPIC, padAddress(ZERO)] (mints) or
 *   [APPROVAL_TOPIC, padAddress(owner)] (one wallet's approvals).
 *   Pass one value per position: the public RPC tightens the allowed block range
 *   for OR-filtered topic arrays (100k blocks) and applies a much tighter range
 *   when no contract address filter is supplied (30k blocks). A plain
 *   [topic0] scan of one contract gets the full 10M-block range.
 * options.label: event name used in the log-cap message (e.g. "Transfer").
 *
 * Returns { ok: true, logs, meta: { logicalChunks, rpcQueries, totalLogs, scannedFromBlock, scannedToBlock } }
 * or { ok: false, reason }.
 */
export async function scanLogs(address, options = {}) {
  const {
    topics,
    label = "event",
    chunkBlocks = SCAN_DEFAULTS.chunkBlocks,
    maxChunks = SCAN_DEFAULTS.maxChunks,
    maxLogs = SCAN_DEFAULTS.maxLogs,
    maxQueries = SCAN_DEFAULTS.maxQueries,
    getLogsFn = getLogs,
    getBlockNumberFn = getBlockNumber,
  } = options;
  if (!Array.isArray(topics) || topics.length === 0) {
    throw new Error("scanLogs requires a non-empty topics array");
  }

  const latest = await getBlockNumberFn();
  let end = latest;
  let chunks = 0;
  let queries = 0;
  let reachedStart = false;
  let scannedFromBlock = latest;
  const logs = [];

  const fetchRange = async (from, to) => {
    if (++queries > maxQueries) {
      throw new Error(`log scan needed more than ${maxQueries} eth_getLogs queries; stopping to respect the RPC`);
    }
    try {
      return await getLogsFn({
        fromBlock: toHex(from),
        toBlock: toHex(to),
        address,
        topics,
      });
    } catch (err) {
      const message = errText(err);
      const splittable = !NOT_SPLITTABLE.test(message) && SPLITTABLE.test(message);
      if (!splittable || to <= from) throw err;
      const mid = Math.floor((from + to) / 2);
      const left = await fetchRange(from, mid);
      const right = await fetchRange(mid + 1, to);
      return [...left, ...right];
    }
  };

  while (chunks < maxChunks) {
    const start = Math.max(0, end - (chunkBlocks - 1));
    const batch = await fetchRange(start, end);
    chunks++;
    scannedFromBlock = start;
    logs.push(...batch);
    if (logs.length > maxLogs) {
      return {
        ok: false,
        reason: `more than ${maxLogs} ${label} logs found in the scanned range; refusing to report a result from incomplete logs`,
      };
    }
    // Do not stop at a zero-log chunk: an inactive contract can have empty recent
    // ranges and still have events (or mints) earlier in its history.
    if (start === 0) {
      reachedStart = true;
      break;
    }
    end = start - 1;
  }

  if (!reachedStart) {
    return {
      ok: false,
      reason: `full history from block 0 was not confirmed within ${maxChunks} chunks of ${chunkBlocks.toLocaleString("en-US")} blocks; the token may be older than the scan window`,
    };
  }

  return {
    ok: true,
    logs,
    meta: {
      logicalChunks: chunks,
      rpcQueries: queries,
      totalLogs: logs.length,
      scannedFromBlock,
      scannedToBlock: latest,
    },
  };
}

/**
 * Scan ERC-20 Transfer logs emitted by `token` across full history.
 *
 * options.recipient (optional): a single address used as `topics[2]` (the `to`
 * address) for a server-side filter. Pass one address per scan — array
 * OR-filters can trigger much tighter RPC range limits.
 *
 * Returns { ok: true, logs, meta } or { ok: false, reason }.
 */
export async function scanTransferLogs(token, options = {}) {
  const { recipient = null, ...rest } = options;
  const topics = recipient ? [TRANSFER_TOPIC, null, padAddress(recipient)] : [TRANSFER_TOPIC];
  return scanLogs(token, { ...rest, topics, label: "Transfer" });
}
