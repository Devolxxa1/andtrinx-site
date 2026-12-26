// Andtrinx — low-level Robinhood Chain + free public data helpers.
// No API keys, no paid services. Node >= 20 (global fetch, BigInt).
//
// Env overrides (all optional):
//   ANDRINX_RPC_URL  - use a different Robinhood Chain RPC (e.g. your own Alchemy/QuickNode URL)

export const ROBINHOOD_CHAIN = {
  name: "Robinhood Chain",
  chainId: 4663,
  testnetChainId: 46630,
  rpc: process.env.ANDRINX_RPC_URL || "https://rpc.mainnet.chain.robinhood.com",
  explorer: "https://robinhoodchain.blockscout.com",
  geckoNetwork: "robinhood",
};

// Labels from Uniswap + Pons documentation (see README "Sources").
export const KNOWN_ADDRESSES = Object.freeze({
  UNISWAP_V4_POOL_MANAGER: "0x8366a39cc670b4001a1121b8f6a443a643e40951",
  PONS_LAUNCH_LOCKER: "0x267444d099b10fb5ed7c3cc7b7c767adca574952",
  PONS_V2_FACTORY: "0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e",
  ZERO: "0x0000000000000000000000000000000000000000",
  DEAD: "0x000000000000000000000000000000000000dead",
});

const RPC_TIMEOUT_MS = 20_000;
const LOGS_TIMEOUT_MS = 60_000;
const HTTP_TIMEOUT_MS = 20_000;
const CACHE_TTL_MS = 60_000;

let rpcId = 0;
const httpCache = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Backoff for rate limits / transient RPC failures; honours Retry-After when present. */
function retryDelayMs(res, attempt, baseMs = 600) {
  const retryAfter = res?.headers?.get?.("retry-after");
  if (retryAfter && /^\d+$/.test(retryAfter.trim())) {
    return Math.min(Number(retryAfter.trim()) * 1000, 10_000);
  }
  return Math.min(baseMs * 2 ** (attempt - 1), 10_000);
}

function isTransientStatus(status) {
  return status === 429 || status >= 500;
}

// The public Robinhood Chain RPC sometimes reports throttling/backend hiccups
// as JSON-RPC errors inside an HTTP 200 response, so those must be retried too.
const TRANSIENT_RPC_MESSAGE =
  /too many requests|rate.?limit|failed to call backend endpoint|temporarily unavailable|try again|timed? ?out/i;

/**
 * True when an error message describes an RPC/transport failure (throttling,
 * timeouts, backend errors) rather than a contract revert or an empty result.
 * Used to report `unverifiable` instead of claiming a contract misbehaves.
 */
export function isRpcFailure(message) {
  return /RPC HTTP \d+|RPC request failed|fetch failed|aborted|timed? ?out|ECONN|ENOTFOUND|EAI_AGAIN|socket|network|too many requests|rate.?limit|failed to call backend endpoint|temporarily unavailable/i.test(
    String(message ?? "")
  );
}

function rpcError(jsonError, fallback) {
  const err = new Error(jsonError.message || fallback);
  err.rpcCode = jsonError.code;
  err.transientRpc =
    jsonError.code === 429 ||
    jsonError.code === -32005 ||
    TRANSIENT_RPC_MESSAGE.test(String(jsonError.message ?? ""));
  return err;
}

/** Raw JSON-RPC call. Retries transient HTTP/network/JSON-RPC failures; throws on other JSON-RPC errors. */
export async function rpc(method, params = [], { timeoutMs = RPC_TIMEOUT_MS, maxAttempts = 5 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let res;
    try {
      res = await fetch(ROBINHOOD_CHAIN.rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await sleep(retryDelayMs(null, attempt));
        continue;
      }
      break;
    }
    if (isTransientStatus(res.status)) {
      lastError = new Error(`RPC HTTP ${res.status} for ${method}`);
      if (attempt < maxAttempts) {
        await sleep(retryDelayMs(res, attempt));
        continue;
      }
      throw lastError;
    }
    if (!res.ok) throw new Error(`RPC HTTP ${res.status} for ${method}`);
    const json = await res.json();
    if (json.error) {
      const err = rpcError(json.error, `${method} RPC error`);
      if (err.transientRpc) {
        lastError = err;
        if (attempt < maxAttempts) {
          await sleep(retryDelayMs(res, attempt));
          continue;
        }
        break;
      }
      throw err;
    }
    return json.result;
  }
  throw new Error(`RPC request failed for ${method} after ${maxAttempts} attempts: ${lastError?.message ?? lastError}`);
}

/** eth_call helper. Returns hex result or throws with rpcCode when reverted. */
export async function ethCall(to, data) {
  return rpc("eth_call", [{ to, data }, "latest"]);
}

export async function getCode(address) {
  return rpc("eth_getCode", [address, "latest"]);
}

export async function getBalanceWei(address) {
  return BigInt(await rpc("eth_getBalance", [address, "latest"]));
}

export async function getBlockNumber() {
  return Number(BigInt(await rpc("eth_blockNumber", [])));
}

export async function getBlockTimestamp(blockNumber) {
  const block = await rpc("eth_getBlockByNumber", ["0x" + blockNumber.toString(16), false]);
  return block ? Number(BigInt(block.timestamp)) : null;
}

export async function getTransaction(txHash) {
  return rpc("eth_getTransactionByHash", [txHash]);
}

export async function getTransactionReceipt(txHash) {
  return rpc("eth_getTransactionReceipt", [txHash]);
}

/**
 * eth_getLogs with a longer timeout. The public Robinhood Chain RPC allows
 * at most 10,000,000 blocks per query, so callers must chunk ranges.
 */
export async function getLogs(filter, { timeoutMs = LOGS_TIMEOUT_MS, maxAttempts = 7 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let res;
    try {
      res = await fetch(ROBINHOOD_CHAIN.rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "eth_getLogs", params: [filter] }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await sleep(retryDelayMs(null, attempt));
        continue;
      }
      break;
    }
    if (isTransientStatus(res.status)) {
      lastError = new Error(`RPC HTTP ${res.status} for eth_getLogs`);
      if (attempt < maxAttempts) {
        await sleep(retryDelayMs(res, attempt));
        continue;
      }
      throw lastError;
    }
    if (!res.ok) throw new Error(`RPC HTTP ${res.status} for eth_getLogs`);
    const json = await res.json();
    if (json.error) {
      const err = rpcError(json.error, "eth_getLogs error");
      if (err.transientRpc) {
        lastError = err;
        if (attempt < maxAttempts) {
          await sleep(retryDelayMs(res, attempt));
          continue;
        }
        break;
      }
      throw err;
    }
    return json.result;
  }
  throw new Error(`eth_getLogs failed after ${maxAttempts} attempts: ${lastError?.message ?? lastError}`);
}

// ---------- ABI helpers (minimal, no dependency) ----------

export const SELECTORS = {
  name: "0x06fdde03",
  symbol: "0x95d89b41",
  decimals: "0x313ce567",
  totalSupply: "0x18160ddd",
  owner: "0x8da5cb5b",
  balanceOf: "0x70a08231",
  allowance: "0xdd62ed3e",
};

// keccak256 event signatures for standard events Sentinel reads (no ABI needed).
export const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const APPROVAL_TOPIC =
  "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
export const OWNERSHIP_TRANSFERRED_TOPIC =
  "0x8be0079c531659141344cd1fd0a4f28419497f9722a3daafe3b4186f6b6457e0";
export const PAUSED_TOPIC =
  "0x62e78cea01bee320cd4e420270b5ea74000d11b0c9f74754ebdbfc544b05a258";
export const UNPAUSED_TOPIC =
  "0x5db9ee0a495bf2e6ff9c91a7834c1ba4fdd244a5e8aa4e537bd38aeae4b073aa";

function strip0x(hex) {
  return hex.startsWith("0x") ? hex.slice(2) : hex;
}

/** Decode an ABI-encoded string (dynamic `string`, or a bytes32 fallback). */
export function decodeAbiString(hex) {
  if (typeof hex !== "string") return "";
  const h = strip0x(hex);
  if (h.length === 64) {
    // bytes32-encoded name/symbol (older tokens)
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) bytes[i] = parseInt(h.substr(i * 2, 2), 16);
    return new TextDecoder().decode(bytes).replace(/\0+$/, "");
  }
  if (h.length < 128) return "";
  const offset = Number(BigInt("0x" + h.slice(0, 64))) * 2;
  if (offset + 64 > h.length) return "";
  const length = Number(BigInt("0x" + h.slice(offset, offset + 64))) * 2;
  const dataHex = h.slice(offset + 64, offset + 64 + length);
  const bytes = new Uint8Array(Math.floor(dataHex.length / 2));
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(dataHex.substr(i * 2, 2), 16);
  return new TextDecoder().decode(bytes);
}

/** Decode an ABI-encoded uint256. */
export function decodeAbiUint(hex) {
  const h = strip0x(hex);
  if (h.length < 64) throw new Error("short uint result");
  return BigInt("0x" + h.slice(0, 64));
}

/** Decode an ABI-encoded address (last 20 bytes of first word). */
export function decodeAbiAddress(hex) {
  const h = strip0x(hex);
  if (h.length < 64) throw new Error("short address result");
  return "0x" + h.slice(24, 64).toLowerCase();
}

/** Format a raw integer amount with `decimals` into a plain decimal string. */
export function formatUnits(raw, decimals) {
  const value = typeof raw === "bigint" ? raw : BigInt(raw);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return (negative ? "-" : "") + whole.toString() + (frac ? "." + frac : "");
}

/** Parse a human decimal string into raw integer units. Rejects excess precision. */
export function parseUnits(value, decimals) {
  const s = String(value).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`invalid decimal amount: ${value}`);
  const [whole, frac = ""] = s.split(".");
  if (frac.length > decimals) {
    throw new Error(`amount ${value} has more than ${decimals} decimal places`);
  }
  return BigInt(whole + frac.padEnd(decimals, "0"));
}

export function padAddress(address) {
  return "0x" + address.toLowerCase().replace(/^0x/, "").padStart(64, "0");
}

export function isAddress(value) {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value);
}

export function isTxHash(value) {
  return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);
}

export function shortAddress(address) {
  return address.slice(0, 6) + "…" + address.slice(-4);
}

/** Balance share as a Number with 4 decimal places, computed with BigInt. */
export function sharePct(amount, total) {
  if (total === 0n) return 0;
  return Number((amount * 1_000_000n) / total) / 10_000;
}

export async function balanceOf(token, holder) {
  const raw = await ethCall(token, SELECTORS.balanceOf + padAddress(holder).slice(2));
  return decodeAbiUint(raw);
}

/** ERC-20 allowance(owner, spender) raw units. */
export async function allowance(token, owner, spender) {
  const raw = await ethCall(
    token,
    SELECTORS.allowance + padAddress(owner).slice(2) + padAddress(spender).slice(2)
  );
  return decodeAbiUint(raw);
}

// ---------- Free market data APIs (no key, 60s in-memory cache) ----------

async function fetchJsonCached(url, { notFoundIsNull = false } = {}) {
  const cached = httpCache.get(url);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;
  const res = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "andtrinx-tracer/0.1" },
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (notFoundIsNull && res.status === 404) {
    httpCache.set(url, { at: Date.now(), value: null });
    return null;
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  const value = await res.json();
  httpCache.set(url, { at: Date.now(), value });
  return value;
}

export async function fetchGeckoToken(address) {
  const url = `https://api.geckoterminal.com/api/v2/networks/${ROBINHOOD_CHAIN.geckoNetwork}/tokens/${address}`;
  const json = await fetchJsonCached(url, { notFoundIsNull: true });
  return json?.data?.attributes ?? null;
}

export async function fetchGeckoPools(address) {
  const url = `https://api.geckoterminal.com/api/v2/networks/${ROBINHOOD_CHAIN.geckoNetwork}/tokens/${address}/pools`;
  const json = await fetchJsonCached(url);
  const rows = Array.isArray(json?.data) ? json.data : [];
  return rows.map((row) => ({ id: row.id, ...row.attributes }));
}

export async function fetchDexScreenerPairs(address) {
  const url = `https://api.dexscreener.com/latest/dex/tokens/${address}`;
  const json = await fetchJsonCached(url);
  const pairs = Array.isArray(json?.pairs) ? json.pairs : [];
  return pairs.filter((p) => p.chainId === "robinhood");
}
