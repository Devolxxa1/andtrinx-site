// Andtrinx Burn Tracer — audit_burns (a Tracer function, not a separate agent).
//
// Deterministically reconstructs how much of a Robinhood Chain token's supply
// sits at recognized burn addresses (the zero address and the dead address)
// from the token's full Transfer history, reconciles those balances against
// live balanceOf() calls, and returns a Trace where every claim has a status,
// evidence and a source.

import {
  KNOWN_ADDRESSES,
  ROBINHOOD_CHAIN,
  SELECTORS,
  TRANSFER_TOPIC,
  balanceOf,
  decodeAbiString,
  decodeAbiUint,
  ethCall,
  formatUnits,
  getBlockNumber,
  getCode,
  getLogs,
  isAddress,
  isRpcFailure,
  parseUnits,
  sharePct,
  shortAddress,
} from "../chain.mjs";
import { attestTrace } from "./attest.mjs";
import { scanTransferLogs } from "./scan.mjs";
import { addClaim, addLimitation, createTrace, finalizeTrace } from "./trace.mjs";

export const BURN_TRACER = Object.freeze({ name: "Andtrinx Burn Tracer", version: "0.1.0" });

// Order is used consistently in answers and evidence.
export const BURN_ADDRESSES = Object.freeze([
  { key: "zero", address: KNOWN_ADDRESSES.ZERO, label: "zero address" },
  { key: "dead", address: KNOWN_ADDRESSES.DEAD, label: "dead address" },
]);

const RPC_SOURCE = { name: "Robinhood Chain RPC", url: ROBINHOOD_CHAIN.rpc };
const nowIso = () => new Date().toISOString();
const errText = (err) => (err?.message ? String(err.message) : String(err));

async function tryRead(fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
}

async function readTokenMeta(token, ethCallFn) {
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

/** Parse and validate an optional minimum burned-share threshold (percent, up to 4 decimals). */
function parseMinBurnedPct(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (s === "") return null;
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`invalid minBurnedPct: ${value}`);
  let bps;
  try {
    bps = parseUnits(s, 4);
  } catch {
    throw new Error(`invalid minBurnedPct: ${value} (at most 4 decimal places)`);
  }
  if (bps > 1_000_000n) throw new Error(`invalid minBurnedPct: ${value} (must be between 0 and 100)`);
  return { input: s, bps };
}

function parseBurnTransfers(logs) {
  const transfers = [];
  for (const log of logs) {
    if (log.removed) continue;
    if (!Array.isArray(log.topics) || log.topics.length < 3) {
      return { ok: false, error: "encountered a Transfer log without from/to topics" };
    }
    if (String(log.topics[0]).toLowerCase() !== TRANSFER_TOPIC) {
      return { ok: false, error: "encountered a log that is not an ERC-20 Transfer event" };
    }
    let valueRaw;
    try {
      valueRaw = BigInt(log.data);
    } catch {
      return { ok: false, error: "encountered a Transfer log with malformed amount data" };
    }
    let blockNumber;
    try {
      blockNumber = Number(BigInt(log.blockNumber));
    } catch {
      return { ok: false, error: "encountered a Transfer log without a valid block number" };
    }
    transfers.push({
      blockNumber,
      logIndex: log.logIndex ?? null,
      txHash: log.transactionHash ? String(log.transactionHash).toLowerCase() : null,
      from: "0x" + log.topics[1].slice(26).toLowerCase(),
      to: "0x" + log.topics[2].slice(26).toLowerCase(),
      valueRaw,
    });
  }
  return { ok: true, transfers };
}

async function scanBurnAddress(token, burn, scanOptions) {
  try {
    const res = await scanTransferLogs(token, { ...scanOptions, recipient: burn.address });
    if (!res.ok) return { ok: false, burn, error: res.reason };
    const parsed = parseBurnTransfers(res.logs);
    if (!parsed.ok) return { ok: false, burn, error: parsed.error };
    const totalRaw = parsed.transfers.reduce((acc, t) => acc + t.valueRaw, 0n);
    return { ok: true, burn, meta: res.meta, transfers: parsed.transfers, totalRaw };
  } catch (err) {
    return { ok: false, burn, error: errText(err) };
  }
}

// One plain Transfer scan for the whole token (cheapest: ~15 queries). Returns
// fallback: true when the token is too dense for the log cap or emits malformed
// Transfer logs, in which case the caller falls back to per-burn-address scans.
async function scanAllTransfers(token, scanOptions) {
  try {
    const res = await scanTransferLogs(token, scanOptions);
    if (!res.ok) {
      return { ok: false, reason: res.reason, fallback: /more than \d+ Transfer logs/.test(res.reason) };
    }
    const parsed = parseBurnTransfers(res.logs);
    if (!parsed.ok) return { ok: false, reason: parsed.error, fallback: true };
    return { ok: true, meta: res.meta, transfers: parsed.transfers };
  } catch (err) {
    return { ok: false, reason: errText(err), fallback: false };
  }
}

function burnTransferView(t, decimals, symbol) {
  return {
    blockNumber: t.blockNumber,
    txHash: t.txHash,
    from: t.from,
    to: t.to,
    amountRaw: t.valueRaw.toString(),
    amountFormatted: formatUnits(t.valueRaw, decimals),
    symbol,
  };
}

function burnTotals(scans, decimals, symbol) {
  return scans.map((s) => {
    if (!s.ok) {
      return {
        key: s.burn.key,
        address: s.burn.address,
        label: s.burn.label,
        transferCount: null,
        totalRaw: null,
        totalFormatted: null,
        error: s.error,
      };
    }
    const sorted = [...s.transfers].sort(
      (a, b) => a.blockNumber - b.blockNumber || (a.txHash ?? "").localeCompare(b.txHash ?? "")
    );
    const largest = s.transfers.reduce((best, t) => (best === null || t.valueRaw > best.valueRaw ? t : best), null);
    return {
      key: s.burn.key,
      address: s.burn.address,
      label: s.burn.label,
      transferCount: s.transfers.length,
      totalRaw: s.totalRaw.toString(),
      totalFormatted: formatUnits(s.totalRaw, decimals),
      firstBurn: sorted.length ? burnTransferView(sorted[0], decimals, symbol) : null,
      lastBurn: sorted.length ? burnTransferView(sorted[sorted.length - 1], decimals, symbol) : null,
      largestBurn: largest ? burnTransferView(largest, decimals, symbol) : null,
    };
  });
}

function scanView(scans) {
  return scans.map((s) =>
    s.ok
      ? {
          key: s.burn.key,
          address: s.burn.address,
          label: s.burn.label,
          complete: true,
          transferCount: s.transfers.length,
          ...s.meta,
        }
      : {
          key: s.burn.key,
          address: s.burn.address,
          label: s.burn.label,
          complete: false,
          error: s.error,
        }
  );
}

/**
 * Audit a Robinhood Chain token's burns and return a Trace.
 *
 * @param {string} address Token contract address.
 * @param {object} [options]
 * @param {boolean} [options.sign=true]
 * @param {string} [options.privateKeyPem]
 * @param {string|number|null} [options.minBurnedPct] Optional threshold: claim that at least this % of supply was burned.
 * @param {object} [options.scan] Scan overrides ({ chunkBlocks, maxChunks, maxLogs, maxQueries }).
 */
export async function auditBurns(address, options = {}) {
  const {
    sign = true,
    privateKeyPem,
    minBurnedPct = null,
    scan = {},
    getLogsFn = getLogs,
    getBlockNumberFn = getBlockNumber,
    balanceOfFn = balanceOf,
    ethCallFn = ethCall,
    getCodeFn = getCode,
  } = options;

  if (!isAddress(address)) throw new Error(`invalid token address: ${address}`);
  const threshold = parseMinBurnedPct(minBurnedPct);
  const token = address.toLowerCase();

  const trace = createTrace({
    task: "audit_burns",
    subject: token,
    subjectType: "token",
    agent: BURN_TRACER,
  });

  const finish = () => {
    finalizeTrace(trace);
    if (!sign) return trace;
    try {
      return attestTrace(trace, { privateKeyPem });
    } catch (err) {
      addLimitation(trace, `Trace was not cryptographically signed: ${errText(err)}`);
      finalizeTrace(trace);
      return trace;
    }
  };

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
    addLimitation(
      trace,
      code.ok
        ? "No burn checks were run because the address has no contract bytecode."
        : "Burn checks could not run because contract existence could not be checked (RPC failure)."
    );
    return finish();
  }

  // 2. ERC-20 metadata --------------------------------------------------------
  const meta = await readTokenMeta(token, ethCallFn);
  const name = meta.name.ok && meta.name.value.trim() ? meta.name.value.trim() : null;
  const symbolRaw = meta.symbol.ok && meta.symbol.value.trim() ? meta.symbol.value.trim() : null;
  const symbol = symbolRaw ?? "TOKEN";
  const decimals = meta.decimalsRaw.ok ? meta.decimalsRaw.value : null;
  const totalSupply = meta.totalSupplyRaw.ok ? meta.totalSupplyRaw.value : null;
  const metaOk = [name !== null, symbolRaw !== null, decimals !== null, totalSupply !== null].filter(Boolean).length;
  const metaErrors = {};
  for (const [key, res] of Object.entries(meta)) {
    if (!res.ok) metaErrors[key] = res.error;
    else if (res.value === null || res.value === "") metaErrors[key] = "empty result";
  }
  // If every metadata call failed because of an RPC/transport error, the contract
  // was not actually tested — report unverifiable instead of claiming it is not ERC-20.
  const metaRpcFailure = metaOk === 0 && Object.values(meta).some((r) => !r.ok && isRpcFailure(r.error));
  const metaStatus = metaOk === 4 ? "confirmed" : metaOk === 0 ? (metaRpcFailure ? "unverifiable" : "failed") : "unverifiable";
  const supplyText = totalSupply !== null ? `${formatUnits(totalSupply, decimals ?? 18)}${symbolRaw ? " " + symbolRaw : ""}` : "unreadable";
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
            : `Only partly — name=${name ?? "unreadable"}, symbol=${symbolRaw ?? "unreadable"}, decimals=${decimals ?? "unreadable"}, totalSupply=${supplyText}.`,
    evidence: {
      name,
      symbol: symbolRaw,
      decimals,
      totalSupplyRaw: totalSupply !== null ? totalSupply.toString() : null,
      totalSupplyFormatted: totalSupply !== null ? formatUnits(totalSupply, decimals ?? 18) : null,
      errors: metaErrors,
    },
    source: { ...RPC_SOURCE, method: "eth_call (name, symbol, decimals, totalSupply)" },
    retrievedAt: nowIso(),
  });

  const supplyReadable = decimals !== null && totalSupply !== null;
  const scanMethod = "eth_getLogs (Transfer to burn addresses) + eth_call (balanceOf, totalSupply, decimals)";

  if (!supplyReadable) {
    const reason = `ERC-20 decimals() and totalSupply() must be readable for a burn audit (decimals=${decimals ?? "unreadable"}, totalSupply=${totalSupply !== null ? "readable" : "unreadable"})`;
    const unverifiable = (id, question, extra = {}) =>
      addClaim(trace, {
        id,
        question,
        status: "unverifiable",
        answer: `Could not determine — ${reason}.`,
        evidence: { reason, ...extra },
        source: { ...RPC_SOURCE, method: scanMethod },
        retrievedAt: nowIso(),
      });
    unverifiable("burn_history_scanned", "Was the full Transfer history from block 0 to the latest block scanned for transfers to 0x0 and 0xdead?");
    unverifiable("burn_transfers_observed", "Do Transfer logs show any tokens sent to recognized burn addresses (0x0 or 0xdead)?");
    unverifiable("burn_balances_reconciled", "Do burn-address balances rebuilt from Transfer logs match live balanceOf() at 0x0 and 0xdead?");
    unverifiable("burned_supply", "Has any supply been sent to recognized burn addresses (0x0 or 0xdead)?", {
      thresholdPct: threshold ? threshold.input : null,
    });
    addLimitation(trace, "No burn history was scanned because the token's decimals() or totalSupply() could not be read.");
    return finish();
  }

  // 3. Full Transfer history -----------------------------------------------------
  // One plain Transfer scan is the cheapest way to see every transfer (~15 queries
  // for the whole token). If the token is too dense for the log cap, or emits
  // non-standard Transfer logs, fall back to one filtered scan per burn address
  // (topics[2] = burn address), run sequentially: the public RPC applies much
  // tighter range limits to OR-filtered topic arrays and 429s on concurrent scans.
  const plain = await scanAllTransfers(token, { ...scan, getLogsFn, getBlockNumberFn });
  let scans;
  let scanMode;
  if (plain.ok) {
    scanMode = "all_transfers";
    scans = BURN_ADDRESSES.map((burn) => {
      const transfers = plain.transfers.filter((t) => t.to === burn.address);
      return {
        ok: true,
        burn,
        meta: plain.meta,
        transfers,
        totalRaw: transfers.reduce((acc, t) => acc + t.valueRaw, 0n),
      };
    });
  } else if (plain.fallback) {
    scanMode = "recipient_filtered";
    scans = [];
    for (const burn of BURN_ADDRESSES) {
      if (scans.some((s) => !s.ok)) {
        // No point spending more RPC budget on a second full-history scan once the
        // audit is already incomplete; the address is reported as not scanned.
        scans.push({ ok: false, burn, error: "not scanned because the previous burn-address scan failed" });
        continue;
      }
      scans.push(await scanBurnAddress(token, burn, { ...scan, getLogsFn, getBlockNumberFn }));
    }
  } else {
    scanMode = "all_transfers";
    scans = BURN_ADDRESSES.map((burn) => ({ ok: false, burn, error: plain.reason }));
  }
  const scansOk = scans.every((s) => s.ok);
  const scanFailures = scans.filter((s) => !s.ok);

  // 3a. Scan completeness ------------------------------------------------------
  const maxBlock = scansOk ? Math.max(...scans.map((s) => s.meta.scannedToBlock)) : null;
  const totalQueries = scansOk
    ? scanMode === "all_transfers"
      ? scans[0].meta.rpcQueries
      : scans.reduce((acc, s) => acc + s.meta.rpcQueries, 0)
    : null;
  const totalBurnTransfers = scansOk ? scans.reduce((acc, s) => acc + s.transfers.length, 0) : null;
  const totalInspected = scansOk && scanMode === "all_transfers" ? scans[0].meta.totalLogs : null;
  addClaim(trace, {
    id: "burn_history_scanned",
    question: "Was the full Transfer history from block 0 to the latest block scanned for transfers to 0x0 and 0xdead?",
    status: scansOk ? "confirmed" : "unverifiable",
    answer: scansOk
      ? scanMode === "all_transfers"
        ? `Yes — full Transfer history was scanned from block 0 to block ${maxBlock} (${totalQueries} eth_getLogs queries, ${totalInspected} transfers inspected; ${totalBurnTransfers} burn transfer(s) found).`
        : `Yes — Transfer history was scanned from block 0 to block ${maxBlock} for both burn addresses (${totalQueries} eth_getLogs queries; ${totalBurnTransfers} burn transfer(s) found).`
      : `Could not confirm — ${scanFailures.map((s) => `${s.burn.label}: ${s.error}`).join("; ")}. Burn totals are not reported from incomplete history.`,
    evidence: { complete: scansOk, mode: scanMode, addresses: scanView(scans) },
    source: {
      ...RPC_SOURCE,
      method:
        scanMode === "all_transfers"
          ? "eth_getLogs (Transfer, chunks back to block 0) filtered to 0x0 and 0xdead"
          : "eth_getLogs (Transfer, topics[2] = burn address, chunks back to block 0)",
    },
    retrievedAt: nowIso(),
  });

  // 3b. Observed burn transfers ------------------------------------------------
  const totals = burnTotals(scans, decimals, symbol);
  const totalBurnedRaw = scansOk ? scans.reduce((acc, s) => acc + s.totalRaw, 0n) : null;
  const burnedPct = scansOk ? sharePct(totalBurnedRaw, totalSupply) : null;
  const burnedFormatted = scansOk ? formatUnits(totalBurnedRaw, decimals) : null;
  const perBurner = totals
    .map((t) => `${t.label}: ${t.transferCount ?? "n/a"} transfer(s), ${t.totalFormatted ?? "n/a"} ${symbol}`)
    .join("; ");

  addClaim(trace, {
    id: "burn_transfers_observed",
    question: "Do Transfer logs show any tokens sent to recognized burn addresses (0x0 or 0xdead)?",
    status: !scansOk ? "unverifiable" : totalBurnedRaw > 0n ? "confirmed" : "failed",
    answer: !scansOk
      ? `Could not determine — ${scanFailures.map((s) => `${s.burn.label}: ${s.error}`).join("; ")}.`
      : totalBurnedRaw > 0n
        ? `Yes — ${totalBurnTransfers} Transfer(s) totaling ${burnedFormatted} ${symbol} (${burnedPct}% of total supply) were sent to recognized burn addresses. ${perBurner}.`
        : "No — the full Transfer history contains no Transfer events to the zero address (0x0) or the dead address (0xdead).",
    evidence: { symbol, totalBurnTransfers, totalBurnedRaw: totalBurnedRaw !== null ? totalBurnedRaw.toString() : null, totalBurnedFormatted: burnedFormatted, burnedPct, addresses: totals },
    source: {
      ...RPC_SOURCE,
      method:
        scanMode === "all_transfers"
          ? "eth_getLogs (Transfer) filtered to 0x0 and 0xdead"
          : "eth_getLogs (Transfer to 0x0 and 0xdead)",
    },
    retrievedAt: nowIso(),
  });

  // 3c. Reconcile with live balanceOf() ----------------------------------------
  const reconciliation = [];
  if (scansOk) {
    for (const s of scans) {
      const live = await tryRead(() => balanceOfFn(token, s.burn.address));
      reconciliation.push({
        key: s.burn.key,
        address: s.burn.address,
        label: s.burn.label,
        transferCount: s.transfers.length,
        logDerivedRaw: s.totalRaw,
        liveReadable: live.ok,
        liveRaw: live.ok ? live.value : null,
        matches: live.ok ? live.value === s.totalRaw : null,
        error: live.ok ? null : live.error,
      });
    }
  }
  const recView = reconciliation.map((r) => ({
    key: r.key,
    address: r.address,
    label: r.label,
    transferCount: r.transferCount,
    logDerivedRaw: r.logDerivedRaw.toString(),
    logDerivedFormatted: formatUnits(r.logDerivedRaw, decimals),
    liveReadable: r.liveReadable,
    liveBalanceRaw: r.liveRaw !== null ? r.liveRaw.toString() : null,
    liveBalanceFormatted: r.liveRaw !== null ? formatUnits(r.liveRaw, decimals) : null,
    matches: r.matches,
    error: r.error,
  }));
  const mismatchReasons = reconciliation
    .filter((r) => r.liveReadable && !r.matches)
    .map(
      (r) =>
        `live balanceOf(${shortAddress(r.address)}) is ${formatUnits(r.liveRaw, decimals)} but Transfer logs imply ${formatUnits(r.logDerivedRaw, decimals)}`
    );
  const unreadableReasons = reconciliation
    .filter((r) => !r.liveReadable)
    .map((r) => `balanceOf(${shortAddress(r.address)}) failed: ${r.error}`);
  const allReconciled = scansOk && reconciliation.every((r) => r.liveReadable && r.matches);
  const recProblems = [
    ...scanFailures.map((s) => `${s.burn.label} scan failed: ${s.error}`),
    ...mismatchReasons,
    ...unreadableReasons,
  ];
  const burnFiguresTrusted =
    scansOk &&
    reconciliation.every((r) => (r.liveReadable ? r.matches : r.logDerivedRaw === 0n));

  addClaim(trace, {
    id: "burn_balances_reconciled",
    question: "Do burn-address balances rebuilt from Transfer logs match live balanceOf() at 0x0 and 0xdead?",
    status: allReconciled ? "confirmed" : "unverifiable",
    answer: allReconciled
      ? `Yes — live balanceOf() matches the log-derived balances: ${reconciliation
          .map((r) => `${shortAddress(r.address)} (${r.label}) holds ${formatUnits(r.logDerivedRaw, decimals)} ${symbol}`)
          .join("; ")}. Total at burn addresses: ${burnedFormatted} ${symbol} (${burnedPct}% of total supply).`
      : `Could not fully confirm — ${recProblems.join("; ")}.`,
    evidence: { reconciled: allReconciled, addresses: recView },
    source: { ...RPC_SOURCE, method: "eth_getLogs (Transfer) + eth_call (balanceOf, totalSupply)" },
    retrievedAt: nowIso(),
  });

  // 3d. Burned supply (the headline claim) --------------------------------------
  const burnedBps = scansOk ? (totalBurnedRaw * 1_000_000n) / totalSupply : null;
  const byAddress = reconciliation.map((r) => ({
    key: r.key,
    address: r.address,
    label: r.label,
    amountRaw: r.logDerivedRaw.toString(),
    amountFormatted: formatUnits(r.logDerivedRaw, decimals),
    sharePct: sharePct(r.logDerivedRaw, totalSupply),
  }));
  const baseBurnEvidence = {
    symbol,
    decimals,
    totalSupplyRaw: totalSupply.toString(),
    totalSupplyFormatted: formatUnits(totalSupply, decimals),
    burnedRaw: totalBurnedRaw !== null ? totalBurnedRaw.toString() : null,
    burnedFormatted,
    burnedPct,
    burnedBps: burnedBps !== null ? burnedBps.toString() : null,
    thresholdPct: threshold ? threshold.input : null,
    thresholdBps: threshold ? threshold.bps.toString() : null,
    byAddress,
  };
  const burnQuestion = threshold
    ? `Has at least ${threshold.input}% of total supply been sent to recognized burn addresses (0x0 or 0xdead)?`
    : "Has any supply been sent to recognized burn addresses (0x0 or 0xdead)?";

  if (!burnFiguresTrusted) {
    addClaim(trace, {
      id: "burned_supply",
      question: burnQuestion,
      status: "unverifiable",
      answer: `Could not determine — ${recProblems.join("; ")}. Burn totals are not reported unless the burn-address balances reconcile.`,
      evidence: { ...baseBurnEvidence, reason: recProblems.join("; ") },
      source: { ...RPC_SOURCE, method: scanMethod },
      retrievedAt: nowIso(),
    });
  } else {
    const thresholdMet = threshold ? burnedBps >= threshold.bps : totalBurnedRaw > 0n;
    const answer =
      totalBurnedRaw === 0n && !threshold
        ? `No — no ${symbol} has been sent to 0x0 or 0xdead in the token's full Transfer history.`
        : threshold
          ? `${thresholdMet ? "Yes" : "No"} — ${burnedFormatted} ${symbol} (${burnedPct}% of total supply) sits at recognized burn addresses, ${thresholdMet ? "meeting" : "below"} the ${threshold.input}% threshold (${perBurner}).`
          : `Yes — ${burnedFormatted} ${symbol} (${burnedPct}% of total supply) sits at recognized burn addresses (${perBurner}).`;
    addClaim(trace, {
      id: "burned_supply",
      question: burnQuestion,
      status: thresholdMet ? "confirmed" : "failed",
      answer,
      evidence: baseBurnEvidence,
      source: { ...RPC_SOURCE, method: scanMethod },
      retrievedAt: nowIso(),
    });
  }

  // Global limitations -----------------------------------------------------------
  addLimitation(
    trace,
    "Burn audit counts only ERC-20 Transfer events emitted by the token contract that credit the zero address (0x0) or the dead address (0xdead). Burns implemented through custom events, direct supply reduction without a Transfer to these addresses, or sends to any other address are not counted."
  );
  addLimitation(
    trace,
    "Tracer treats tokens held at 0x0 and 0xdead as burned because no known private key controls those addresses. It does not audit token bytecode for custom logic that could move tokens out of them, and a confirmed burn does not prove that supply cannot be re-minted by an owner or privileged role."
  );
  addLimitation(
    trace,
    "Burned balances are rebuilt from full Transfer history and reconciled against live balanceOf() calls. Tokens with non-standard mechanics (rebasing, reflections, fee-on-transfer accounting or custom mint/burn logic) may not reconcile and are reported as unverifiable instead of guessed."
  );
  addLimitation(trace, "A burn is supply removal, not a demand mechanism. This Trace makes no statement about price, liquidity, holders or team intent.");
  addLimitation(
    trace,
    "Free public data sources were used: the public Robinhood Chain RPC. Results depend on that service being available and accurate."
  );
  for (const r of reconciliation) {
    if (!r.liveReadable && r.logDerivedRaw === 0n) {
      addLimitation(
        trace,
        `Live balanceOf() could not be read at ${shortAddress(r.address)} (${r.error}); the Transfer history shows no incoming burn transfers to that address, so it contributes 0 to the burned total.`
      );
    }
  }

  return finish();
}
