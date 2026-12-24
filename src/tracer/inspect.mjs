// Andtrinx Tracer v0.1 — inspect_token.
// Deterministic on-chain diligence for a Robinhood Chain token.
// Every check is recorded as a claim with a status, an answer, evidence and a source.

import {
  KNOWN_ADDRESSES,
  ROBINHOOD_CHAIN,
  SELECTORS,
  TRANSFER_TOPIC,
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
  sharePct,
  shortAddress,
} from "../chain.mjs";
import { attestTrace } from "./attest.mjs";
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
const toHex = (n) => "0x" + n.toString(16);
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

async function readTokenMeta(token) {
  const [name, symbol, decimalsRaw, totalSupplyRaw] = await Promise.all([
    tryRead(async () => decodeAbiString(await ethCall(token, SELECTORS.name))),
    tryRead(async () => decodeAbiString(await ethCall(token, SELECTORS.symbol))),
    tryRead(async () => {
      const d = decodeAbiUint(await ethCall(token, SELECTORS.decimals));
      if (d > 36n) throw new Error(`implausible decimals value: ${d.toString()}`);
      return Number(d);
    }),
    tryRead(async () => decodeAbiUint(await ethCall(token, SELECTORS.totalSupply))),
  ]);
  return { name, symbol, decimalsRaw, totalSupplyRaw };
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
  const latest = await getBlockNumberFn();
  let end = latest;
  let chunks = 0;
  let queries = 0;
  let reachedStart = false;
  let scannedFromBlock = latest;
  const logs = [];

  // The public RPC caps eth_getLogs at 10,000 logs per query. When a range is
  // too dense, split it in half recursively instead of giving up.
  const fetchRange = async (from, to) => {
    if (++queries > maxQueries) {
      throw new Error(`holder scan needed more than ${maxQueries} eth_getLogs queries; stopping to respect the public RPC`);
    }
    try {
      return await getLogsFn({
        fromBlock: toHex(from),
        toBlock: toHex(to),
        address: token,
        topics: [TRANSFER_TOPIC],
      });
    } catch (err) {
      const splittable = /exceed|limit|too many|more than/i.test(errText(err));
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
        reason: `more than ${maxLogs} Transfer logs found in the scanned range; refusing to guess holder balances`,
      };
    }
    // Do not stop at a zero-log chunk: an inactive token can have empty recent
    // ranges and still hold balances from earlier transfers. Scan to block 0.
    if (start === 0) {
      reachedStart = true;
      break;
    }
    end = start - 1;
  }

  if (!reachedStart) {
    return {
      ok: false,
      reason: `full history from block 0 was not confirmed within ${maxChunks} chunks of ${chunkBlocks.toLocaleString("en-US")} blocks; the token may be older than the scan window, so holder balances were not reported`,
    };
  }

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
      logs: {
        logicalChunks: chunks,
        rpcQueries: queries,
        totalLogs: logs.length,
        scannedFromBlock,
        scannedToBlock: latest,
      },
      reconciled: {
        supplyMatchesLogs: true,
        spotCheckedBalances: toVerify.length,
      },
    },
  };
}

/**
 * Inspect a Robinhood Chain token and return a Trace.
 * Options: { sign = true, privateKeyPem?, holderScan?: { maxChunks, chunkBlocks, maxLogs } }
 */
export async function inspectToken(address, options = {}) {
  const { sign = true, privateKeyPem, holderScan = {} } = options;
  if (!isAddress(address)) throw new Error(`invalid token address: ${address}`);
  const token = address.toLowerCase();

  const trace = createTrace({
    task: "inspect_token",
    subject: token,
    subjectType: "token",
  });

  // 1. Contract bytecode ------------------------------------------------------
  const code = await tryRead(() => getCode(token));
  const hasCode = code.ok && typeof code.value === "string" && code.value !== "0x";
  addClaim(trace, {
    id: "contract_exists",
    question: "Does the address contain contract bytecode on Robinhood Chain?",
    status: hasCode ? "confirmed" : "failed",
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
    if (!code.ok) {
      trace.claims[0].status = "unverifiable";
      addLimitation(trace, "Contract existence could not be checked because the RPC call failed.");
    } else {
      addLimitation(trace, "No token checks were run because the address has no contract bytecode.");
    }
    finalizeTrace(trace);
    return sign ? attestTrace(trace, { privateKeyPem }) : trace;
  }

  // 2. ERC-20 metadata --------------------------------------------------------
  const meta = await readTokenMeta(token);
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
  const metaStatus = metaOk === 4 ? "confirmed" : metaOk === 0 ? "failed" : "unverifiable";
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
  const ownerRes = await tryRead(async () => decodeAbiAddress(await ethCall(token, SELECTORS.owner)));
  if (ownerRes.ok) {
    const owner = ownerRes.value;
    const renounced = owner === KNOWN_ADDRESSES.ZERO;
    addClaim(trace, {
      id: "ownership_renounced",
      question: "Is contract ownership renounced (owner() returns the zero address)?",
      status: renounced ? "confirmed" : "failed",
      answer: renounced
        ? "Yes — owner() returns the zero address (0x000…0000)."
        : `No — owner() returns ${owner}; an active owner address exists and may control owner-only functions.`,
      evidence: { owner, renounced, method: "owner()" },
      source: { ...RPC_SOURCE, method: "eth_call (owner)" },
      retrievedAt: nowIso(),
    });
  } else {
    addClaim(trace, {
      id: "ownership_renounced",
      question: "Is contract ownership renounced (owner() returns the zero address)?",
      status: "unverifiable",
      answer:
        "Could not determine — owner() reverted or is not implemented. The contract may have no owner function, use a different access-control model, or be renounced in another way; Tracer does not guess.",
      evidence: { error: ownerRes.error },
      source: { ...RPC_SOURCE, method: "eth_call (owner)" },
      retrievedAt: nowIso(),
    });
  }

  // 4. Market data / live liquidity ------------------------------------------
  const [geckoTokenRes, geckoPoolsRes, dexRes] = await Promise.all([
    tryRead(() => fetchGeckoToken(token)),
    tryRead(() => fetchGeckoPools(token)),
    tryRead(() => fetchDexScreenerPairs(token)),
  ]);
  const geckoToken = geckoTokenRes.ok ? geckoTokenRes.value : null;
  const geckoPools = geckoPoolsRes.ok ? geckoPoolsRes.value : [];
  const dexPairs = dexRes.ok ? dexRes.value : [];
  const marketErrors = {};
  if (!geckoTokenRes.ok) marketErrors.geckoToken = geckoTokenRes.error;
  if (!geckoPoolsRes.ok) marketErrors.geckoPools = geckoPoolsRes.error;
  if (!dexRes.ok) marketErrors.dexScreener = dexRes.error;
  const anyMarketSource = geckoTokenRes.ok || geckoPoolsRes.ok || dexRes.ok;

  const sortedGeckoPools = [...geckoPools].sort((a, b) => (num(b.reserve_in_usd) ?? 0) - (num(a.reserve_in_usd) ?? 0));
  const geckoReserveSum = geckoPools.reduce((acc, p) => acc + (num(p.reserve_in_usd) ?? 0), 0);
  const sortedDexPairs = [...dexPairs].sort((a, b) => (num(b.liquidity?.usd) ?? 0) - (num(a.liquidity?.usd) ?? 0));
  const dexMaxLiquidity = sortedDexPairs.length ? num(sortedDexPairs[0].liquidity?.usd) ?? 0 : 0;
  const geckoLive = geckoPools.some((p) => (num(p.reserve_in_usd) ?? 0) > 0);
  const dexLive = dexPairs.some((p) => (num(p.liquidity?.usd) ?? 0) > 0);
  const hasLiveLiquidity = geckoLive || dexLive;

  let liquidityAnswer;
  if (hasLiveLiquidity) {
    const parts = [];
    if (geckoPoolsRes.ok) {
      parts.push(
        `GeckoTerminal lists ${geckoPools.length} pool(s) with ${usd(geckoReserveSum)} total reported reserve` +
          (sortedGeckoPools[0] ? ` (largest ${usd(sortedGeckoPools[0].reserve_in_usd)})` : "")
      );
    }
    if (dexRes.ok) {
      parts.push(
        `DexScreener lists ${dexPairs.length} pair(s)` +
          (sortedDexPairs.length ? ` with ${usd(dexMaxLiquidity)} max reported liquidity` : "")
      );
    }
    liquidityAnswer = `Yes — ${parts.join("; ")}.`;
  } else if (anyMarketSource) {
    liquidityAnswer = "No — no pool with reported reserves was found in the market-data sources that responded.";
  } else {
    liquidityAnswer = `Could not check — every market-data source failed (${Object.entries(marketErrors)
      .map(([k, v]) => `${k}: ${v}`)
      .join("; ")}).`;
  }
  addClaim(trace, {
    id: "liquidity_present",
    question: "Is there a live liquidity pool with reported reserves for this token?",
    status: hasLiveLiquidity ? "confirmed" : anyMarketSource ? "failed" : "unverifiable",
    answer: liquidityAnswer,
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
    tryRead(() => balanceOf(token, KNOWN_ADDRESSES.PONS_LAUNCH_LOCKER)),
    tryRead(() => balanceOf(token, KNOWN_ADDRESSES.UNISWAP_V4_POOL_MANAGER)),
  ]);
  const launchpad = geckoToken?.launchpad_details ?? null;
  const lockerBal = lockerBalRes.ok ? lockerBalRes.value : null;
  const poolManagerBal = poolManagerBalRes.ok ? poolManagerBalRes.value : null;
  const lockShares = {
    ponsLockerPct: lockerBal !== null && totalSupply ? sharePct(lockerBal, totalSupply) : null,
    poolManagerPct: poolManagerBal !== null && totalSupply ? sharePct(poolManagerBal, totalSupply) : null,
  };

  if (launchpad) {
    const completed = launchpad.completed === true;
    const graduationPct = num(launchpad.graduation_percentage);
    const balancesKnown = lockerBal !== null || poolManagerBal !== null;
    const lockerNonZero = (lockerBal ?? 0n) > 0n;
    let status;
    let answer;
    if (completed && lockerNonZero) {
      status = "confirmed";
      answer =
        `Yes — GeckoTerminal reports Pons graduation at ${graduationPct ?? 100}%` +
        (launchpad.completed_at ? ` (completed ${launchpad.completed_at})` : "") +
        `, migrated to pool ${launchpad.migrated_destination_pool_address ?? "n/a"}. On-chain balances show the Pons launch locker holds ` +
        `${lockShares.ponsLockerPct ?? "n/a"}% of supply and the Uniswap v4 PoolManager holds ${lockShares.poolManagerPct ?? "n/a"}% ` +
        `(about 4/49 of supply is the documented locker slice).`;
    } else if (completed && balancesKnown) {
      status = "unverifiable";
      answer =
        "Graduation is reported by GeckoTerminal, but no token balance was found at the documented Pons launch locker address; Tracer cannot confirm the lock.";
    } else if (completed) {
      status = "unverifiable";
      answer = `GeckoTerminal reports completed Pons graduation (${graduationPct ?? 100}%), but on-chain locker/PoolManager balances could not be read.`;
    } else {
      status = "failed";
      answer = `No — GeckoTerminal reports Pons graduation at ${graduationPct ?? 0}% (not completed). Liquidity is not yet in a graduated Pons pool.`;
    }
    addClaim(trace, {
      id: "lp_locked_pons",
      question: "Has the token graduated on Pons and is its liquidity held under the documented Pons graduation lock?",
      status,
      answer,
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
      },
      source: {
        name: "GeckoTerminal launchpad metadata + Robinhood Chain RPC (balanceOf)",
        url: `https://api.geckoterminal.com/api/v2/networks/${ROBINHOOD_CHAIN.geckoNetwork}/tokens/${token}`,
      },
      retrievedAt: nowIso(),
    });
    addLimitation(
      trace,
      "LP-lock confirmation relies on GeckoTerminal's Pons graduation metadata plus balances at the documented Pons launch locker and Uniswap v4 PoolManager addresses. Tracer did not audit the locker bytecode; lock permanence is per Pons documentation."
    );
  } else {
    addClaim(trace, {
      id: "lp_locked_pons",
      question: "Has the token graduated on Pons and is its liquidity held under the documented Pons graduation lock?",
      status: "unverifiable",
      answer:
        "Could not determine — GeckoTerminal returned no Pons launchpad metadata for this token. It may not be a Pons launch, or the metadata may be unavailable; LP lock status was not assessed.",
      evidence: { launchpad: null, ponsLockerPct: lockShares.ponsLockerPct, poolManagerPct: lockShares.poolManagerPct },
      source: {
        name: "GeckoTerminal launchpad metadata + Robinhood Chain RPC (balanceOf)",
        url: `https://api.geckoterminal.com/api/v2/networks/${ROBINHOOD_CHAIN.geckoNetwork}/tokens/${token}`,
      },
      retrievedAt: nowIso(),
    });
  }

  // 6. Holder concentration ---------------------------------------------------
  let holderRes;
  try {
    holderRes = await computeHolderConcentration(token, totalSupply, holderScan);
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
