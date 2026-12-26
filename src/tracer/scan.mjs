// Shared ERC-20 Transfer log scanner for Andtrinx Tracers.
//
// Walks the full chain history (latest block back to block 0) in chunks.
// The free public RPC caps eth_getLogs ranges (10M blocks) and results
// (10k logs per query), so dense ranges are split in half recursively and
// hard caps stop the scan instead of guessing from incomplete data.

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
 * Scan ERC-20 Transfer logs emitted by `token` across full history.
 *
 * options.recipient (optional): a single address used as `topics[2]` (the `to`
 * address) for a server-side filter. Pass one address per scan — array
 * OR-filters can trigger much tighter RPC range limits.
 *
 * Returns { ok: true, logs, meta: { logicalChunks, rpcQueries, totalLogs, scannedFromBlock, scannedToBlock } }
 * or { ok: false, reason }.
 */
export async function scanTransferLogs(token, options = {}) {
  const {
    recipient = null,
    chunkBlocks = SCAN_DEFAULTS.chunkBlocks,
    maxChunks = SCAN_DEFAULTS.maxChunks,
    maxLogs = SCAN_DEFAULTS.maxLogs,
    maxQueries = SCAN_DEFAULTS.maxQueries,
    getLogsFn = getLogs,
    getBlockNumberFn = getBlockNumber,
  } = options;

  const latest = await getBlockNumberFn();
  let end = latest;
  let chunks = 0;
  let queries = 0;
  let reachedStart = false;
  let scannedFromBlock = latest;
  const logs = [];
  const topics = recipient ? [TRANSFER_TOPIC, null, padAddress(recipient)] : [TRANSFER_TOPIC];

  const fetchRange = async (from, to) => {
    if (++queries > maxQueries) {
      throw new Error(`log scan needed more than ${maxQueries} eth_getLogs queries; stopping to respect the RPC`);
    }
    try {
      return await getLogsFn({
        fromBlock: toHex(from),
        toBlock: toHex(to),
        address: token,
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
        reason: `more than ${maxLogs} Transfer logs found in the scanned range; refusing to report a result from incomplete logs`,
      };
    }
    // Do not stop at a zero-log chunk: an inactive token can have empty recent
    // ranges and still have transfers (or burns) earlier in its history.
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
