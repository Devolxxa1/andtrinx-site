// Andtrinx Tracer v0.1 — inspect_token.
// Deterministic on-chain diligence for a Robinhood Chain token.
// Every check is recorded as a claim with a status, an answer, evidence and a source.

import {
  KNOWN_ADDRESSES,
  ROBINHOOD_CHAIN,
  SELECTORS,
  balanceOf,
  decodeAbiAddress,
  decodeAbiString,
  decodeAbiUint,
  ethCall,
  fetchDexScreenerPairs,
  fetchGeckoPools,
  fetchGeckoToken,
  formatUnits,
  getBlockNumber,
  getCode,
  getLogs,
  isAddress,
  isRpcFailure,
  sharePct,
  shortAddress,
} from "../chain.mjs";
import { attestTrace } from "./attest.mjs";
import { scanTransferLogs } from "./scan.mjs";
import { addClaim, addLimitation, createTrace, finalizeTrace } from "./trace.mjs";

export const TOP10_THRESHOLD_PCT = 25;
const HOLDER_CHUNK_BLOCKS = 10_000_000; // public RPC limit per eth_getLogs query
const HOLDER_MAX_CHUNKS = 20; // 200M blocks ≈ 264 days at ~0.115s/block; chain is ~145M blocks today
const HOLDER_MAX_LOGS = 30_000;
const HOLDER_MAX_QUERIES = 120; // includes adaptive splits when a range exceeds the RPC's 10k-log limit

const RPC_SOURCE = {
  name: "Robinhood Chain RPC",
  url: ROBINHOOD_CHAIN.rpc,
};

const nowIso = () => new Date().toISOString();
const num = (v) => {
  const n = typeof v === "number" ? v : parseFloat(v);
  return Number.isFinite(n) ? n : null;
};
const usd = (v) => {
  const n = num(v);
  if (n === null) return "n/a";
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
};
const errText = (err) => (err?.message ? String(err.message) : String(err));

async function tryRead(fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
}

async function readTokenMeta(token, ethCallFn = ethCall) {
  const [name, symbol, decimalsRaw, totalSupplyRaw] = await Promise.all([
    tryRead(async () => decodeAbiString(await ethCallFn(token, SELECTORS.name))),
    tryRead(async () => decodeAbiString(await ethCallFn(token, SELECTORS.symbol))),
    tryRead(async () => {
      const d = decodeAbiUint(await ethCallFn(token, SELECTORS.decimals));
      if (d > 36n) throw new Error(`implausible decimals value: ${d.toString()}`);
      return Number(d);
    }),
    tryRead(async () => decodeAbiUint(await ethCallFn(token, SELECTORS.totalSupply))),
  ]);
  return { name, symbol, decimalsRaw, totalSupplyRaw };
}

/**
 * Assess ownership renunciation from an owner() read result.
 * A revert and an RPC/transport failure are both `unverifiable`, but the answer
 * says which happened: an unavailable RPC is not evidence that owner() is missing.
 */
export function assessOwnership(ownerRes) {
  if (ownerRes.ok) {
    const owner = ownerRes.value;
    const renounced = owner === KNOWN_ADDRESSES.ZERO;
    return {
      status: renounced ? "confirmed" : "failed",
      answer: renounced
        ? "Yes — owner() returns the zero address (0x000…0000)."
        : `No — owner() returns ${owner}; an active owner address exists and may control owner-only functions.`,
      evidence: { owner, renounced, method: "owner()" },
    };
  }
  const rpcFailure = isRpcFailure(ownerRes.error);
  return {
    status: "unverifiable",
    answer: rpcFailure
      ? `Could not check — the owner() call failed (${ownerRes.error}). The RPC or transport was unavailable, so ownership status is unknown.`
      : "Could not determine — owner() reverted or is not implemented. The contract may have no owner function, use a different access-control model, or be renounced in another way; Tracer does not guess.",
    evidence: { error: ownerRes.error, rpcFailure },
  };
}

/**
 * Assess whether a live liquidity pool with reported reserves exists, using only
 * pool-data sources (GeckoTerminal pools + DexScreener). A successful token
 * lookup is NOT evidence about liquidity: if both pool-data sources fail the
 * claim is `unverifiable`, never `failed`.
 */
export function assessLiquidityPresence({
  hasLiveLiquidity,
  geckoPoolsOk = false,
  geckoPoolCount = 0,
  geckoReserveSum = 0,
  largestGeckoReserveUsd,
  dexOk = false,
  dexPairCount = 0,
  dexMaxLiquidityUsd = 0,
  marketErrors = {},
}) {
  if (hasLiveLiquidity) {
    const parts = [];
    if (geckoPoolsOk) {
      parts.push(
        `GeckoTerminal lists ${geckoPoolCount} pool(s) with ${usd(geckoReserveSum)} total reported reserve` +
          (largestGeckoReserveUsd !== undefined ? ` (largest ${usd(largestGeckoReserveUsd)})` : "")
      );
    }
    if (dexOk) {
      parts.push(
        `DexScreener lists ${dexPairCount} pair(s)` +
          (dexPairCount > 0 ? ` with ${usd(dexMaxLiquidityUsd)} max reported liquidity` : "")
      );
    }
    return { status: "confirmed", answer: `Yes — ${parts.join("; ")}.` };
  }
  if (geckoPoolsOk || dexOk) {
    return {
      status: "failed",
      answer: "No — no pool with reported reserves was found in the pool-data sources that responded.",
    };
  }
  return {
    status: "unverifiable",
    answer: `Could not check — no pool-data source responded (${Object.entries(marketErrors)
      .map(([k, v]) => `${k}: ${v}`)
      .join("; ")}). Liquidity status is unknown, not absent.`,
  };
}

/**
 * Assess the Pons graduation LP lock. Confirmed only when GeckoTerminal reports
 * completed graduation AND the documented Pons launch locker holds a positive
 * balance. A failed locker balance read is reported as unreadable, never as a
 * zero balance; a failed GeckoTerminal lookup is reported as a lookup failure,
 * never as "not a Pons launch".
 */
export function assessPonsLock({
  geckoTokenOk,
  geckoTokenError = null,
  launchpad,
  lockerBal,
  lockerError = null,
  poolManagerBal,
  poolManagerError = null,
  lockShares,
}) {
  if (launchpad) {
    const completed = launchpad.completed === true;
    const graduationPct = num(launchpad.graduation_percentage);
    if (!completed) {
      return {
        status: "failed",
        answer: `No — GeckoTerminal reports Pons graduation at ${graduationPct ?? 0}% (not completed). Liquidity is not yet in a graduated Pons pool.`,
      };
    }
    if (lockerBal === null) {
      return {
        status: "unverifiable",
        answer: `GeckoTerminal reports completed Pons graduation (${graduationPct ?? 100}%${launchpad.completed_at ? `, completed ${launchpad.completed_at}` : ""}), but the on-chain balance at the Pons launch locker could not be read${lockerError ? ` (${lockerError})` : ""}; Tracer cannot confirm the lock.`,
      };
    }
    if (lockerBal > 0n) {
      return {
        status: "confirmed",
        answer:
          `Yes — GeckoTerminal reports Pons graduation at ${graduationPct ?? 100}%` +
          (launchpad.completed_at ? ` (completed ${launchpad.completed_at})` : "") +
          `, migrated to pool ${launchpad.migrated_destination_pool_address ?? "n/a"}. On-chain balances show the Pons launch locker holds ` +
          `${lockShares.ponsLockerPct ?? "n/a"}% of supply and the Uniswap v4 PoolManager holds ${lockShares.poolManagerPct ?? "n/a"}% ` +
          `(about 4/49 of supply is the documented locker slice).`,
      };
    }
    return {
      status: "unverifiable",
      answer:
        "Graduation is reported by GeckoTerminal, but live balanceOf() at the documented Pons launch locker is 0" +
        (poolManagerBal === null
          ? ` and the Uniswap v4 PoolManager balance could not be read${poolManagerError ? ` (${poolManagerError})` : ""}`
          : "") +
        "; Tracer cannot confirm the lock.",
    };
  }
  if (!geckoTokenOk) {
    return {
      status: "unverifiable",
      answer: `Could not check — GeckoTerminal token lookup failed (${geckoTokenError}); Pons launchpad metadata and LP lock status were not assessed.`,
    };
  }
  return {
    status: "unverifiable",
    answer:
      "Could not determine — GeckoTerminal returned no Pons launchpad metadata for this token. It may not be a Pons launch, or the metadata may be unavailable; LP lock status was not assessed.",
  };
}

/**
 * Reconstruct holder balances from ERC-20 Transfer logs and reconcile them
 * against totalSupply() and live balanceOf() calls.
 *
 * Returns { ok: true, data } or { ok: false, reason }.
 */
export async function computeHolderConcentration(
  token,
  totalSupplyRaw,
  {
    chunkBlocks = HOLDER_CHUNK_BLOCKS,
    maxChunks = HOLDER_MAX_CHUNKS,
    maxLogs = HOLDER_MAX_LOGS,
    maxQueries = HOLDER_MAX_QUERIES,
    getLogsFn = getLogs,
    getBlockNumberFn = getBlockNumber,
    balanceOfFn = balanceOf,
  } = {}
) {
  if (totalSupplyRaw === null || totalSupplyRaw === undefined) {
    return { ok: false, reason: "totalSupply() could not be read, so holder shares cannot be computed" };
  }

  let scan;
  try {
    scan = await scanTransferLogs(token, {
      chunkBlocks,
      maxChunks,
      maxLogs,
      maxQueries,
      getLogsFn,
      getBlockNumberFn,
    });
  } catch (err) {
    return { ok: false, reason: errText(err) };
  }
  if (!scan.ok) {
    return {
      ok: false,
      reason: `${scan.reason}${/scan window/.test(scan.reason) ? ", so holder balances were not reported" : ""}`,
    };
  }
  const { logs, meta } = scan;

  const balances = new Map();
  for (const log of logs) {
    if (log.removed) continue;
    if (!Array.isArray(log.topics) || log.topics.length < 3) {
      return { ok: false, reason: "encountered a Transfer log without from/to topics" };
    }
    const from = "0x" + log.topics[1].slice(26).toLowerCase();
    const to = "0x" + log.topics[2].slice(26).toLowerCase();
    let value;
    try {
      value = BigInt(log.data);
    } catch {
      return { ok: false, reason: "encountered a Transfer log with malformed amount data" };
    }
    balances.set(from, (balances.get(from) ?? 0n) - value);
    balances.set(to, (balances.get(to) ?? 0n) + value);
  }

  const positive = [...balances.entries()].filter(([, bal]) => bal > 0n);
  const positiveSum = positive.reduce((acc, [, bal]) => acc + bal, 0n);
  if (positiveSum !== totalSupplyRaw) {
    return {
      ok: false,
      reason: `log-derived holder balances sum to ${positiveSum.toString()} raw units but totalSupply() is ${totalSupplyRaw.toString()}; token may use non-standard supply mechanics`,
    };
  }

  const excluded = new Set([
    KNOWN_ADDRESSES.ZERO,
    KNOWN_ADDRESSES.DEAD,
    KNOWN_ADDRESSES.UNISWAP_V4_POOL_MANAGER,
    KNOWN_ADDRESSES.PONS_LAUNCH_LOCKER,
  ]);
  const eligible = positive
    .filter(([address]) => !excluded.has(address))
    .sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0));
  const top10 = eligible.slice(0, 10);
  const top10Sum = top10.reduce((acc, [, bal]) => acc + bal, 0n);

  // Spot-check the largest holders plus the excluded pool/locker addresses against live balanceOf().
  const toVerify = [
    ...top10.slice(0, 5).map(([address]) => address),
    KNOWN_ADDRESSES.UNISWAP_V4_POOL_MANAGER,
    KNOWN_ADDRESSES.PONS_LAUNCH_LOCKER,
  ];
  for (const address of toVerify) {
    let live;
    try {
      live = await balanceOfFn(token, address);
    } catch (err) {
      return { ok: false, reason: `balanceOf(${shortAddress(address)}) failed: ${errText(err)}` };
    }
    const derived = balances.get(address) ?? 0n;
    if (live !== derived) {
      return {
        ok: false,
        reason: `balanceOf(${shortAddress(address)}) is ${live.toString()} but log-derived balance is ${derived.toString()}; refusing to report concentration`,
      };
    }
  }

  const share = (raw) => sharePct(raw, totalSupplyRaw);
  return {
    ok: true,
    data: {
      top10Pct: share(top10Sum),
      thresholdPct: TOP10_THRESHOLD_PCT,
      top10: top10.map(([address, bal]) => ({
        address,
        sharePct: share(bal),
        balanceRaw: bal.toString(),
      })),
      holderCount: positive.length,
      eligibleHolderCount: eligible.length,
      excluded: {
        poolManager: {
          address: KNOWN_ADDRESSES.UNISWAP_V4_POOL_MANAGER,
          label: "Uniswap v4 PoolManager (pool liquidity, not a wallet)",
          sharePct: share(balances.get(KNOWN_ADDRESSES.UNISWAP_V4_POOL_MANAGER) ?? 0n),
        },
        ponsLocker: {
          address: KNOWN_ADDRESSES.PONS_LAUNCH_LOCKER,
          label: "Pons launch locker (locked supply)",
          sharePct: share(balances.get(KNOWN_ADDRESSES.PONS_LAUNCH_LOCKER) ?? 0n),
        },
        dead: {
          address: KNOWN_ADDRESSES.DEAD,
          label: "burn address",
          sharePct: share(balances.get(KNOWN_ADDRESSES.DEAD) ?? 0n),
        },
      },
      logs: meta,
      reconciled: {
        supplyMatchesLogs: true,
        spotCheckedBalances: toVerify.length,
      },
    },
  };
}

/**
 * Inspect a Robinhood Chain token and return a Trace.
 * Options: { sign = true, privateKeyPem?, holderScan?: { maxChunks, chunkBlocks, maxLogs, ... },
 *            getCodeFn?, ethCallFn?, getLogsFn?, getBlockNumberFn?, balanceOfFn?,
 *            fetchGeckoTokenFn?, fetchGeckoPoolsFn?, fetchDexScreenerPairsFn? }
 * The *_Fn overrides mirror auditBurns() and exist for offline tests.
 */
export async function inspectToken(address, options = {}) {
  const {
    sign = true,
    privateKeyPem,
    holderScan = {},
    getCodeFn = getCode,
    ethCallFn = ethCall,
    getLogsFn = getLogs,
    getBlockNumberFn = getBlockNumber,
    balanceOfFn = balanceOf,
    fetchGeckoTokenFn = fetchGeckoToken,
    fetchGeckoPoolsFn = fetchGeckoPools,
    fetchDexScreenerPairsFn = fetchDexScreenerPairs,
  } = options;
  if (!isAddress(address)) throw new Error(`invalid token address: ${address}`);
  const token = address.toLowerCase();

  const trace = createTrace({
    task: "inspect_token",
    subject: token,
    subjectType: "token",
  });

  // 1. Contract bytecode ------------------------------------------------------
  const code = await tryRead(() => getCodeFn(token));
  const hasCode = code.ok && typeof code.value === "string" && code.value !== "0x";
  addClaim(trace, {
    id: "contract_exists",
    question: "Does the address contain contract bytecode on Robinhood Chain?",
    status: hasCode ? "confirmed" : code.ok ? "failed" : "unverifiable",
    answer: hasCode
      ? `Yes — contract bytecode is deployed (${(code.value.length - 2) / 2} bytes at latest block).`
      : code.ok
        ? "No — the address has no contract bytecode (it is an EOA or unused address)."
        : `Could not check: eth_getCode failed (${code.error}).`,
    evidence: { address: token, hasCode, codeSizeBytes: hasCode ? (code.value.length - 2) / 2 : 0 },
    source: { ...RPC_SOURCE, method: "eth_getCode" },
    retrievedAt: nowIso(),
  });
  if (!hasCode) {
    // If the RPC failed we cannot say anything else; if it is an EOA, token checks do not apply.
    addLimitation(
      trace,
      code.ok
        ? "No token checks were run because the address has no contract bytecode."
        : "Contract existence could not be checked because the RPC call failed."
    );
    finalizeTrace(trace);
    return sign ? attestTrace(trace, { privateKeyPem }) : trace;
  }

  // 2. ERC-20 metadata --------------------------------------------------------
  const meta = await readTokenMeta(token, ethCallFn);
  const name = meta.name.ok && meta.name.value.trim() ? meta.name.value.trim() : null;
  const symbol = meta.symbol.ok && meta.symbol.value.trim() ? meta.symbol.value.trim() : null;
  const decimals = meta.decimalsRaw.ok ? meta.decimalsRaw.value : null;
  const totalSupply = meta.totalSupplyRaw.ok ? meta.totalSupplyRaw.value : null;
  const metaOk = [name !== null, symbol !== null, decimals !== null, totalSupply !== null].filter(Boolean).length;
  const metaErrors = {};
  for (const [key, res] of Object.entries(meta)) {
    if (!res.ok) metaErrors[key] = res.error;
    else if (res.value === null || res.value === "") metaErrors[key] = "empty result";
  }
  // If every metadata call failed because of an RPC/transport error, the contract
  // was not actually tested — report unverifiable instead of claiming it is not ERC-20.
  const metaRpcFailure = metaOk === 0 && Object.values(meta).some((r) => !r.ok && isRpcFailure(r.error));
  const metaStatus = metaOk === 4 ? "confirmed" : metaOk === 0 ? (metaRpcFailure ? "unverifiable" : "failed") : "unverifiable";
  const supplyText = totalSupply !== null ? `${formatUnits(totalSupply, decimals ?? 18)}${symbol ? " " + symbol : ""}` : "unreadable";
  addClaim(trace, {
    id: "token_metadata",
    question: "Does the contract expose readable ERC-20 metadata (name, symbol, decimals, totalSupply)?",
    status: metaStatus,
    answer:
      metaStatus === "confirmed"
        ? `Yes — ${name} (${symbol}), ${decimals} decimals, total supply ${supplyText}.`
        : metaStatus === "failed"
          ? "No — none of name(), symbol(), decimals() or totalSupply() returned a readable value. The contract does not behave like a standard ERC-20."
          : metaOk === 0
            ? `Could not check — all four metadata calls failed (${Object.entries(metaErrors)
                .map(([k, v]) => `${k}: ${v}`)
                .join("; ")}).`
            : `Only partly — name=${name ?? "unreadable"}, symbol=${symbol ?? "unreadable"}, decimals=${decimals ?? "unreadable"}, totalSupply=${supplyText}.`,
    evidence: {
      name,
      symbol,
      decimals,
      totalSupplyRaw: totalSupply !== null ? totalSupply.toString() : null,
      totalSupplyFormatted: totalSupply !== null ? formatUnits(totalSupply, decimals ?? 18) : null,
      errors: metaErrors,
    },
    source: { ...RPC_SOURCE, method: "eth_call (name, symbol, decimals, totalSupply)" },
    retrievedAt: nowIso(),
  });

  // 3. Ownership --------------------------------------------------------------
  const ownerRes = await tryRead(async () => decodeAbiAddress(await ethCallFn(token, SELECTORS.owner)));
  const ownership = assessOwnership(ownerRes);
  addClaim(trace, {
    id: "ownership_renounced",
    question: "Is contract ownership renounced (owner() returns the zero address)?",
    status: ownership.status,
    answer: ownership.answer,
    evidence: ownership.evidence,
    source: { ...RPC_SOURCE, method: "eth_call (owner)" },
    retrievedAt: nowIso(),
  });

  // 4. Market data / live liquidity ------------------------------------------
  const [geckoTokenRes, geckoPoolsRes, dexRes] = await Promise.all([
    tryRead(() => fetchGeckoTokenFn(token)),
    tryRead(() => fetchGeckoPoolsFn(token)),
    tryRead(() => fetchDexScreenerPairsFn(token)),
  ]);
  const geckoToken = geckoTokenRes.ok ? geckoTokenRes.value : null;
  const geckoPools = geckoPoolsRes.ok ? geckoPoolsRes.value : [];
  const dexPairs = dexRes.ok ? dexRes.value : [];
  const marketErrors = {};
  if (!geckoTokenRes.ok) marketErrors.geckoToken = geckoTokenRes.error;
  if (!geckoPoolsRes.ok) marketErrors.geckoPools = geckoPoolsRes.error;
  if (!dexRes.ok) marketErrors.dexScreener = dexRes.error;

  const sortedGeckoPools = [...geckoPools].sort((a, b) => (num(b.reserve_in_usd) ?? 0) - (num(a.reserve_in_usd) ?? 0));
  const geckoReserveSum = geckoPools.reduce((acc, p) => acc + (num(p.reserve_in_usd) ?? 0), 0);
  const sortedDexPairs = [...dexPairs].sort((a, b) => (num(b.liquidity?.usd) ?? 0) - (num(a.liquidity?.usd) ?? 0));
  const dexMaxLiquidity = sortedDexPairs.length ? num(sortedDexPairs[0].liquidity?.usd) ?? 0 : 0;
  const geckoLive = geckoPools.some((p) => (num(p.reserve_in_usd) ?? 0) > 0);
  const dexLive = dexPairs.some((p) => (num(p.liquidity?.usd) ?? 0) > 0);
  const hasLiveLiquidity = geckoLive || dexLive;

  const liquidity = assessLiquidityPresence({
    hasLiveLiquidity,
    geckoPoolsOk: geckoPoolsRes.ok,
    geckoPoolCount: geckoPools.length,
    geckoReserveSum,
    largestGeckoReserveUsd: sortedGeckoPools[0] ? sortedGeckoPools[0].reserve_in_usd : undefined,
    dexOk: dexRes.ok,
    dexPairCount: dexPairs.length,
    dexMaxLiquidityUsd: dexMaxLiquidity,
    marketErrors,
  });
  addClaim(trace, {
    id: "liquidity_present",
    question: "Is there a live liquidity pool with reported reserves for this token?",
    status: liquidity.status,
    answer: liquidity.answer,
    evidence: {
      geckoTerminal: geckoTokenRes.ok
        ? {
            priceUsd: geckoToken?.price_usd ?? null,
            fdvUsd: geckoToken?.fdv_usd ?? null,
            marketCapUsd: geckoToken?.market_cap_usd ?? null,
            volume24hUsd: geckoToken?.volume_usd?.h24 ?? null,
            totalReserveUsd: geckoToken?.total_reserve_in_usd ?? null,
            launchpad: geckoToken?.launchpad_details ?? null,
            pools: sortedGeckoPools.map((p) => ({
              id: p.id ?? null,
              address: p.address ?? null,
              name: p.name ?? null,
              reserveUsd: p.reserve_in_usd ?? null,
              poolCreatedAt: p.pool_created_at ?? null,
            })),
          }
        : null,
      dexScreener: dexRes.ok
        ? {
            pairs: sortedDexPairs.map((p) => ({
              pairAddress: p.pairAddress ?? null,
              dexId: p.dexId ?? null,
              labels: p.labels ?? [],
              liquidityUsd: p.liquidity?.usd ?? null,
              fdvUsd: p.fdv ?? null,
              volume24hUsd: p.volume?.h24 ?? null,
              priceUsd: p.priceUsd ?? null,
              pairCreatedAt: p.pairCreatedAt ?? null,
            })),
          }
        : null,
      errors: marketErrors,
    },
    source: {
      name: "GeckoTerminal API + DexScreener API",
      url: `https://api.geckoterminal.com/api/v2/networks/${ROBINHOOD_CHAIN.geckoNetwork}/tokens/${token}`,
    },
    retrievedAt: nowIso(),
  });

  // 5. Pons graduation / LP lock ---------------------------------------------
  const [lockerBalRes, poolManagerBalRes] = await Promise.all([
    tryRead(() => balanceOfFn(token, KNOWN_ADDRESSES.PONS_LAUNCH_LOCKER)),
    tryRead(() => balanceOfFn(token, KNOWN_ADDRESSES.UNISWAP_V4_POOL_MANAGER)),
  ]);
  const launchpad = geckoToken?.launchpad_details ?? null;
  const lockerBal = lockerBalRes.ok ? lockerBalRes.value : null;
  const poolManagerBal = poolManagerBalRes.ok ? poolManagerBalRes.value : null;
  const lockShares = {
    ponsLockerPct: lockerBal !== null && totalSupply ? sharePct(lockerBal, totalSupply) : null,
    poolManagerPct: poolManagerBal !== null && totalSupply ? sharePct(poolManagerBal, totalSupply) : null,
  };

  const ponsLock = assessPonsLock({
    geckoTokenOk: geckoTokenRes.ok,
    geckoTokenError: geckoTokenRes.ok ? null : geckoTokenRes.error,
    launchpad,
    lockerBal,
    lockerError: lockerBalRes.ok ? null : lockerBalRes.error,
    poolManagerBal,
    poolManagerError: poolManagerBalRes.ok ? null : poolManagerBalRes.error,
    lockShares,
  });
  addClaim(trace, {
    id: "lp_locked_pons",
    question: "Has the token graduated on Pons and is its liquidity held under the documented Pons graduation lock?",
    status: ponsLock.status,
    answer: ponsLock.answer,
    evidence: {
      launchpad,
      ponsLocker: {
        address: KNOWN_ADDRESSES.PONS_LAUNCH_LOCKER,
        balanceRaw: lockerBal !== null ? lockerBal.toString() : null,
        sharePct: lockShares.ponsLockerPct,
        error: lockerBalRes.ok ? undefined : lockerBalRes.error,
      },
      poolManager: {
        address: KNOWN_ADDRESSES.UNISWAP_V4_POOL_MANAGER,
        balanceRaw: poolManagerBal !== null ? poolManagerBal.toString() : null,
        sharePct: lockShares.poolManagerPct,
        error: poolManagerBalRes.ok ? undefined : poolManagerBalRes.error,
      },
      ...(geckoTokenRes.ok ? {} : { geckoTokenError: geckoTokenRes.error }),
    },
    source: {
      name: "GeckoTerminal launchpad metadata + Robinhood Chain RPC (balanceOf)",
      url: `https://api.geckoterminal.com/api/v2/networks/${ROBINHOOD_CHAIN.geckoNetwork}/tokens/${token}`,
    },
    retrievedAt: nowIso(),
  });
  if (launchpad) {
    addLimitation(
      trace,
      "LP-lock confirmation relies on GeckoTerminal's Pons graduation metadata plus balances at the documented Pons launch locker and Uniswap v4 PoolManager addresses. Tracer did not audit the locker bytecode; lock permanence is per Pons documentation."
    );
  }

  // 6. Holder concentration ---------------------------------------------------
  let holderRes;
  try {
    holderRes = await computeHolderConcentration(token, totalSupply, {
      getLogsFn,
      getBlockNumberFn,
      balanceOfFn,
      ...holderScan,
    });
  } catch (err) {
    holderRes = { ok: false, reason: errText(err) };
  }
  if (holderRes.ok) {
    const h = holderRes.data;
    const under = h.top10Pct < TOP10_THRESHOLD_PCT;
    addClaim(trace, {
      id: "top10_concentration",
      question: `Do the top 10 non-pool, non-locker holders control less than ${TOP10_THRESHOLD_PCT}% of total supply?`,
      status: under ? "confirmed" : "failed",
      answer: under
        ? `Yes — the top 10 eligible holders control ${h.top10Pct}% of supply, below the ${TOP10_THRESHOLD_PCT}% threshold. The Pons launch locker (${h.excluded.ponsLocker.sharePct}%) and Uniswap v4 PoolManager (${h.excluded.poolManager.sharePct}%) are excluded and reported separately.`
        : `No — the top 10 eligible holders control ${h.top10Pct}% of supply, at or above the ${TOP10_THRESHOLD_PCT}% threshold. The Pons launch locker (${h.excluded.ponsLocker.sharePct}%) and Uniswap v4 PoolManager (${h.excluded.poolManager.sharePct}%) are excluded and reported separately.`,
      evidence: h,
      source: { ...RPC_SOURCE, method: "eth_getLogs (Transfer) + eth_call (balanceOf, totalSupply)" },
      retrievedAt: nowIso(),
    });
    addLimitation(
      trace,
      "Holder balances are reconstructed from ERC-20 Transfer logs and reconciled against totalSupply() and live balanceOf() calls for the largest and excluded addresses. Tokens with non-standard supply mechanics are reported as unverifiable. PoolManager and Pons-locker balances are not counted as circulating holders."
    );
  } else {
    addClaim(trace, {
      id: "top10_concentration",
      question: `Do the top 10 non-pool, non-locker holders control less than ${TOP10_THRESHOLD_PCT}% of total supply?`,
      status: "unverifiable",
      answer: `Could not determine — ${holderRes.reason}.`,
      evidence: { reason: holderRes.reason, thresholdPct: TOP10_THRESHOLD_PCT },
      source: { ...RPC_SOURCE, method: "eth_getLogs (Transfer) + eth_call (balanceOf, totalSupply)" },
      retrievedAt: nowIso(),
    });
  }

  // Global limitations --------------------------------------------------------
  addLimitation(
    trace,
    "Tracer v0.1 runs deterministic on-chain and public-API checks only. It is not a security audit and does not assess team intent, roadmap, social claims or off-chain promises."
  );
  addLimitation(trace, "Market figures come from GeckoTerminal and DexScreener and can differ between sources or change block to block.");
  addLimitation(
    trace,
    "Free public data sources were used: the public Robinhood Chain RPC and the keyless GeckoTerminal and DexScreener APIs. Results depend on those services being available and accurate."
  );

  finalizeTrace(trace);
  if (!sign) return trace;

  try {
    return attestTrace(trace, { privateKeyPem });
  } catch (err) {
    addLimitation(trace, `Trace was not cryptographically signed: ${errText(err)}`);
    finalizeTrace(trace);
    return trace;
  }
}
