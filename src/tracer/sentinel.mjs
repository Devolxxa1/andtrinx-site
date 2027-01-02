// Andtrinx Sentinel — v0.1 one-shot security checks (agent #2, planned name adopted 26 Dec 2026).
//
// Two read-only tasks, each returning a signed Trace:
//   token_security_check  — contract existence, mints from 0x0, owner() status, standard
//                           OwnershipTransferred and Paused/Unpaused events (RPC only).
//   wallet_approvals      — one wallet's ERC-20 Approval history on one token, current
//                           allowances read with allowance(), unlimited approvals (>= 2^255).
//
// Sentinel is NOT an audit and gives no safe/unsafe verdict. Every claim states what the
// listed RPC calls and standard event logs show; missing or blocked data is `unverifiable`,
// never `failed`, and a `failed` claim means the recorded observation contradicts it.

import {
  APPROVAL_TOPIC,
  KNOWN_ADDRESSES,
  OWNERSHIP_TRANSFERRED_TOPIC,
  PAUSED_TOPIC,
  ROBINHOOD_CHAIN,
  SELECTORS,
  TRANSFER_TOPIC,
  UNPAUSED_TOPIC,
  decodeAbiAddress,
  decodeAbiString,
  decodeAbiUint,
  ethCall,
  formatUnits,
  getBlockNumber,
  getCode,
  getLogs,
  isAddress,
  isRpcFailure,
  padAddress,
  shortAddress,
} from "../chain.mjs";
import { attestTrace } from "./attest.mjs";
import { fetchVerifiedSource, VERIFIED_SOURCE_SOURCE } from "./explorer.mjs";
import { scanLogs } from "./scan.mjs";
import { addClaim, addLimitation, createTrace, finalizeTrace } from "./trace.mjs";

export const SENTINEL = Object.freeze({ name: "Andtrinx Sentinel", version: "0.1.0" });

// ERC-20 allowances at or above 2^255 are treated as "unlimited" (the common
// approve(spender, type(uint256).max) pattern and near-max variants).
export const UNLIMITED_THRESHOLD = 1n << 255n;

const RPC_SOURCE = { name: "Robinhood Chain RPC", url: ROBINHOOD_CHAIN.rpc };
const ZERO = KNOWN_ADDRESSES.ZERO;
const nowIso = () => new Date().toISOString();
const errText = (err) => (err?.message ? String(err.message) : String(err));

async function tryRead(fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
}

const topicAddress = (topic) => "0x" + String(topic).slice(26).toLowerCase();
const shortTx = (txHash) => (txHash ? `${txHash.slice(0, 10)}…` : "n/a");

function parseLogBasics(log) {
  if (log.removed) return { ok: false, removed: true };
  if (!Array.isArray(log.topics) || log.topics.length === 0) {
    return { ok: false, error: "encountered a log without topics" };
  }
  let blockNumber;
  try {
    blockNumber = Number(BigInt(log.blockNumber));
  } catch {
    return { ok: false, error: "encountered a log without a valid block number" };
  }
  let logIndexNum = 0;
  try {
    logIndexNum = log.logIndex !== undefined && log.logIndex !== null ? Number(BigInt(log.logIndex)) : 0;
  } catch {
    logIndexNum = 0;
  }
  return {
    ok: true,
    topic0: String(log.topics[0]).toLowerCase(),
    blockNumber,
    logIndex: log.logIndex ?? null,
    logIndexNum,
    txHash: log.transactionHash ? String(log.transactionHash).toLowerCase() : null,
  };
}

async function runScan(token, topics, label, scanOptions) {
  try {
    const res = await scanLogs(token, { ...scanOptions, topics, label });
    if (!res.ok) return { ok: false, error: res.reason };
    return { ok: true, logs: res.logs, meta: res.meta };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
}

function scanView(scan) {
  return scan.ok
    ? { complete: true, ...scan.meta }
    : { complete: false, error: scan.error };
}

// ---------- log parsers (strict: malformed logs make the scan unverifiable, never guessed) ----------

function parseMintTransfers(logs) {
  const mints = [];
  for (const log of logs) {
    const base = parseLogBasics(log);
    if (base.removed) continue;
    if (!base.ok) return base;
    if (base.topic0 !== TRANSFER_TOPIC) {
      return { ok: false, error: "encountered a log that is not an ERC-20 Transfer event" };
    }
    if (!Array.isArray(log.topics) || log.topics.length < 3) {
      return { ok: false, error: "encountered a Transfer log without from/to topics" };
    }
    if (topicAddress(log.topics[1]) !== ZERO) {
      return { ok: false, error: "encountered a Transfer log whose sender is not the zero address" };
    }
    let valueRaw;
    try {
      valueRaw = BigInt(log.data);
    } catch {
      return { ok: false, error: "encountered a mint Transfer log with malformed amount data" };
    }
    mints.push({
      blockNumber: base.blockNumber,
      logIndex: base.logIndex,
      logIndexNum: base.logIndexNum,
      txHash: base.txHash,
      from: ZERO,
      to: topicAddress(log.topics[2]),
      valueRaw,
    });
  }
  mints.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndexNum - b.logIndexNum);
  return { ok: true, mints };
}

function parseOwnershipLogs(logs) {
  const events = [];
  for (const log of logs) {
    const base = parseLogBasics(log);
    if (base.removed) continue;
    if (!base.ok) return base;
    if (base.topic0 !== OWNERSHIP_TRANSFERRED_TOPIC) {
      return { ok: false, error: "encountered a log that is not an OwnershipTransferred event" };
    }
    if (!Array.isArray(log.topics) || log.topics.length < 3) {
      return { ok: false, error: "encountered an OwnershipTransferred log without from/to topics" };
    }
    events.push({
      blockNumber: base.blockNumber,
      logIndex: base.logIndex,
      logIndexNum: base.logIndexNum,
      txHash: base.txHash,
      from: topicAddress(log.topics[1]),
      to: topicAddress(log.topics[2]),
    });
  }
  events.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndexNum - b.logIndexNum);
  return { ok: true, events };
}

function parsePauseLogs(logs, expectedTopic, kind) {
  const events = [];
  for (const log of logs) {
    const base = parseLogBasics(log);
    if (base.removed) continue;
    if (!base.ok) return base;
    if (base.topic0 !== expectedTopic) {
      return { ok: false, error: `encountered a log that is not a ${kind} event` };
    }
    events.push({
      kind,
      blockNumber: base.blockNumber,
      logIndex: base.logIndex,
      logIndexNum: base.logIndexNum,
      txHash: base.txHash,
      account: log.topics && log.topics.length > 1 ? topicAddress(log.topics[1]) : null,
    });
  }
  events.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndexNum - b.logIndexNum);
  return { ok: true, events };
}

function parseApprovalLogs(logs, owner) {
  const events = [];
  for (const log of logs) {
    const base = parseLogBasics(log);
    if (base.removed) continue;
    if (!base.ok) return base;
    if (base.topic0 !== APPROVAL_TOPIC) {
      return { ok: false, error: "encountered a log that is not an ERC-20 Approval event" };
    }
    if (!Array.isArray(log.topics) || log.topics.length < 3) {
      return { ok: false, error: "encountered an Approval log without owner/spender topics" };
    }
    if (topicAddress(log.topics[1]) !== owner) {
      return { ok: false, error: "encountered an Approval log for a different owner" };
    }
    let valueRaw;
    try {
      valueRaw = BigInt(log.data);
    } catch {
      return { ok: false, error: "encountered an Approval log with malformed amount data" };
    }
    events.push({
      blockNumber: base.blockNumber,
      logIndex: base.logIndex,
      logIndexNum: base.logIndexNum,
      txHash: base.txHash,
      owner,
      spender: topicAddress(log.topics[2]),
      valueRaw,
    });
  }
  events.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndexNum - b.logIndexNum);
  return { ok: true, events };
}

// ---------- shared metadata (best effort: only used to format amounts) ----------

async function readFormatMeta(token, ethCallFn) {
  const [name, symbol, decimalsRaw] = await Promise.all([
    tryRead(async () => decodeAbiString(await ethCallFn(token, SELECTORS.name))),
    tryRead(async () => decodeAbiString(await ethCallFn(token, SELECTORS.symbol))),
    tryRead(async () => {
      const d = decodeAbiUint(await ethCallFn(token, SELECTORS.decimals));
      if (d > 36n) throw new Error(`implausible decimals value: ${d.toString()}`);
      return Number(d);
    }),
  ]);
  return {
    name: name.ok && name.value.trim() ? name.value.trim() : null,
    symbol: symbol.ok && symbol.value.trim() ? symbol.value.trim() : null,
    decimals: decimalsRaw.ok ? decimalsRaw.value : null,
  };
}

// ---------- verified-source rules (deterministic name / text heuristics) ----------
// These rules are deliberately simple and listed in the Trace limitations. They match what
// Blockscout lists: callable ABI function names, and common access-control modifier names
// written in the verified source. Renamed or obfuscated logic is not matched.
export const SOURCE_RULES = Object.freeze({
  mintFunction: { pattern: /^(mint|mintTo|mintBatch|issue|issueTo)$/i, label: "mint, mintTo, mintBatch, issue, issueTo" },
  blacklistFunction: { pattern: /(blacklist|blocklist|denylist)/i, label: "any function name containing blacklist, blocklist or denylist" },
  pauseFunction: { pattern: /^(pause|unpause)$/i, label: "pause, unpause" },
  feeFunction: { pattern: /(fee|tax)/i, label: "any function name containing fee or tax" },
  accessModifiers: /\b(onlyOwner|onlyAdmin|onlyRole\s*\(|onlyMinter|onlyManager|onlyOperator|onlyController)\b/,
  accessModifierLabel: "onlyOwner, onlyAdmin, onlyRole(...), onlyMinter, onlyManager, onlyOperator, onlyController",
  feeTerms: Object.freeze([
    "transferTax", "sellFee", "buyFee", "_taxFee", "taxFee", "feeBps", "setFees", "setFee",
    "maxTxAmount", "_maxTxAmount", "maxWalletAmount", "_maxWalletAmount", "feeReceiver", "marketingFee", "liquidityFee",
  ]),
});

/** Functions whose header (between the parameter list and the body) uses a common access-control modifier. */
export function accessRestrictedFunctions(source) {
  const found = [];
  const seen = new Set();
  const re = /\bfunction\s+([A-Za-z_]\w*)\s*\([^)]*\)([^{;]{0,600})\{/g;
  let m;
  while ((m = re.exec(String(source || "")))) {
    const mod = SOURCE_RULES.accessModifiers.exec(m[2] || "");
    if (!mod) continue;
    const modifier = mod[1].replace(/\s*\($/, "").trim();
    const key = `${m[1]}|${modifier}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ function: m[1], modifier });
  }
  return found;
}

const uniqueStrings = (list) => [...new Set(list)];

// ---------- token_security_check ----------

/**
 * Run Sentinel's read-only security-surface checks on a Robinhood Chain token.
 * RPC checks: bytecode, ERC-20 metadata, mints (Transfer from 0x0), owner(),
 * OwnershipTransferred and Paused/Unpaused event logs.
 * Verified-source checks (Blockscout): verified source/ABI available, proxy,
 * owner-restricted functions, mint / blacklist / pause functions, fee-or-tax identifiers.
 *
 * @param {string} address Token contract address.
 * @param {object} [options]
 * @param {boolean} [options.sign=true]
 * @param {string} [options.privateKeyPem]
 * @param {object} [options.scan] Scan overrides ({ chunkBlocks, maxChunks, maxLogs, maxQueries }).
 * @param {Function} [options.getVerifiedSourceFn] Injectable Blockscout lookup (tests).
 */
export async function checkTokenSecurity(address, options = {}) {
  const {
    sign = true,
    privateKeyPem,
    scan = {},
    getLogsFn = getLogs,
    getBlockNumberFn = getBlockNumber,
    ethCallFn = ethCall,
    getCodeFn = getCode,
    getVerifiedSourceFn = (addr) => fetchVerifiedSource(addr),
  } = options;

  if (!isAddress(address)) throw new Error(`invalid token address: ${address}`);
  const token = address.toLowerCase();

  const trace = createTrace({
    task: "token_security_check",
    subject: token,
    subjectType: "token",
    agent: SENTINEL,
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
        ? "No security checks were run because the address has no contract bytecode."
        : "Security checks could not run because contract existence could not be checked (RPC failure)."
    );
    return finish();
  }

  // 2. Metadata (formatting only) + owner() -------------------------------------
  const meta = await readFormatMeta(token, ethCallFn);
  const symbol = meta.symbol ?? "TOKEN";
  const fmt = (raw) =>
    meta.decimals !== null ? `${formatUnits(raw, meta.decimals)} ${symbol}` : `${raw.toString()} raw units (decimals unreadable)`;

  const ownerRead = await tryRead(async () => decodeAbiAddress(await ethCallFn(token, SELECTORS.owner)));

  // 3. Full-history scans (sequential: the public RPC dislikes concurrent scans) --
  const scanOptions = { ...scan, getLogsFn, getBlockNumberFn };
  const mintRaw = await runScan(token, [TRANSFER_TOPIC, padAddress(ZERO)], "mint Transfer", scanOptions);
  const ownershipRaw = await runScan(token, [OWNERSHIP_TRANSFERRED_TOPIC], "OwnershipTransferred", scanOptions);
  const pausedRaw = await runScan(token, [PAUSED_TOPIC], "Paused", scanOptions);
  const unpausedRaw = await runScan(token, [UNPAUSED_TOPIC], "Unpaused", scanOptions);

  const toScan = (raw, parser) => {
    if (!raw.ok) return { ok: false, error: raw.error };
    const parsed = parser(raw.logs);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    return { ok: true, ...parsed, meta: raw.meta };
  };
  const mintScan = toScan(mintRaw, parseMintTransfers);
  const ownScan = toScan(ownershipRaw, parseOwnershipLogs);
  const pausedScan = toScan(pausedRaw, (logs) => parsePauseLogs(logs, PAUSED_TOPIC, "Paused"));
  const unpausedScan = toScan(unpausedRaw, (logs) => parsePauseLogs(logs, UNPAUSED_TOPIC, "Unpaused"));

  const scans = [
    { key: "mintTransfers", label: "mint (Transfer from 0x0)", scan: mintScan },
    { key: "ownershipTransfers", label: "OwnershipTransferred", scan: ownScan },
    { key: "pausedEvents", label: "Paused", scan: pausedScan },
    { key: "unpausedEvents", label: "Unpaused", scan: unpausedScan },
  ];
  const failures = scans.filter((s) => !s.scan.ok).map((s) => `${s.label}: ${s.scan.error}`);
  const allScanned = failures.length === 0;
  const totalQueries = scans.reduce((acc, s) => acc + (s.scan.ok ? s.scan.meta.rpcQueries : 0), 0);
  const totalInspected = scans.reduce((acc, s) => acc + (s.scan.ok ? s.scan.meta.totalLogs : 0), 0);
  const scannedTo = allScanned ? Math.max(...scans.map((s) => s.scan.meta.scannedToBlock)) : null;

  // 3a. Scan completeness ---------------------------------------------------------
  addClaim(trace, {
    id: "event_history_scanned",
    question: "Was full event history from block 0 to the latest block scanned for mints, ownership changes and pause events?",
    status: allScanned ? "confirmed" : "unverifiable",
    answer: allScanned
      ? `Yes — full history from block 0 to block ${scannedTo} was scanned for mints, ownership changes and pause events (${totalQueries} eth_getLogs queries, ${totalInspected} event(s) inspected).`
      : `Could not confirm — ${failures.join("; ")}. Scans that did finish are still reported; missing history is never guessed.`,
    evidence: {
      complete: allScanned,
      scans: Object.fromEntries(scans.map((s) => [s.key, { label: s.label, ...scanView(s.scan) }])),
    },
    source: {
      ...RPC_SOURCE,
      method: "eth_getLogs (Transfer from 0x0; OwnershipTransferred; Paused; Unpaused — one topic each, chunks back to block 0)",
    },
    retrievedAt: nowIso(),
  });

  // 3b. Mints from the zero address ----------------------------------------------
  const mints = mintScan.ok ? mintScan.mints : null;
  const totalMintedRaw = mints ? mints.reduce((acc, m) => acc + m.valueRaw, 0n) : null;
  const largestMint = mints && mints.length ? mints.reduce((best, m) => (m.valueRaw > best.valueRaw ? m : best), mints[0]) : null;
  const mintEventView = (m) =>
    m
      ? {
          blockNumber: m.blockNumber,
          txHash: m.txHash,
          from: m.from,
          to: m.to,
          amountRaw: m.valueRaw.toString(),
          amountFormatted: meta.decimals !== null ? formatUnits(m.valueRaw, meta.decimals) : null,
          symbol: meta.symbol,
        }
      : null;
  addClaim(trace, {
    id: "mint_events_observed",
    question: "Do Transfer logs show any tokens minted from the zero address (0x0)?",
    status: !mintScan.ok ? "unverifiable" : mints.length > 0 ? "confirmed" : "failed",
    answer: !mintScan.ok
      ? `Could not determine — ${mintScan.error}.`
      : mints.length > 0
        ? `Yes — ${mints.length} mint Transfer(s) from 0x0 totaling ${fmt(totalMintedRaw)}; largest ${fmt(largestMint.valueRaw)} at block ${largestMint.blockNumber}; first at block ${mints[0].blockNumber}, last at block ${mints[mints.length - 1].blockNumber}. Mint events include the initial supply mint.`
        : `No — the full Transfer history from block 0 to block ${mintScan.meta.scannedToBlock} contains no Transfer events from the zero address (0x0).`,
    evidence: {
      complete: mintScan.ok,
      mintCount: mints ? mints.length : null,
      totalMintedRaw: totalMintedRaw !== null ? totalMintedRaw.toString() : null,
      totalMintedFormatted: totalMintedRaw !== null && meta.decimals !== null ? formatUnits(totalMintedRaw, meta.decimals) : null,
      largestMint: mintEventView(largestMint),
      firstMint: mintEventView(mints && mints.length ? mints[0] : null),
      lastMint: mintEventView(mints && mints.length ? mints[mints.length - 1] : null),
      scan: scanView(mintScan),
    },
    source: { ...RPC_SOURCE, method: "eth_getLogs (Transfer, topics[1] = 0x0, chunks back to block 0)" },
    retrievedAt: nowIso(),
  });

  // 3c. owner() status -------------------------------------------------------------
  const owner = ownerRead.ok ? ownerRead.value : null;
  const ownerIsZero = owner !== null && owner === ZERO;
  const ownerRpcFailure = !ownerRead.ok && isRpcFailure(ownerRead.error);
  addClaim(trace, {
    id: "ownership_active",
    question: "Does the contract have an active owner address returned by owner()?",
    status: ownerRead.ok ? (ownerIsZero ? "failed" : "confirmed") : "unverifiable",
    answer: ownerRead.ok
      ? ownerIsZero
        ? "No — owner() returns the zero address, so no active owner address is set (renounced or never set). This covers only owner(); other privileged roles may still exist."
        : `Yes — owner() returns ${owner}. That address has whatever privileges the contract's owner role grants; Sentinel does not evaluate who controls it.`
      : ownerRpcFailure
        ? `Could not check — owner() call failed (${ownerRead.error}).`
        : `Could not determine — owner() reverted or is not implemented (${ownerRead.error}). The contract may have no owner function or use a different access-control model (roles, multisig, proxy admin).`,
    evidence: {
      owner,
      renounced: ownerRead.ok ? ownerIsZero : null,
      error: ownerRead.ok ? null : ownerRead.error,
      rpcFailure: ownerRpcFailure,
    },
    source: { ...RPC_SOURCE, method: "eth_call (owner())" },
    retrievedAt: nowIso(),
  });

  // 3d. OwnershipTransferred events -------------------------------------------------
  const ownEvents = ownScan.ok ? ownScan.events : null;
  const ownView = (e) => (e ? { blockNumber: e.blockNumber, txHash: e.txHash, from: e.from, to: e.to } : null);
  addClaim(trace, {
    id: "ownership_transfers",
    question: "Do logs show any OwnershipTransferred events (ownership moved since deployment)?",
    status: !ownScan.ok ? "unverifiable" : ownEvents.length > 0 ? "confirmed" : "failed",
    answer: !ownScan.ok
      ? `Could not determine — OwnershipTransferred scan failed: ${ownScan.error}.`
      : ownEvents.length > 0
        ? `Yes — ${ownEvents.length} standard OwnershipTransferred event(s) between block 0 and block ${ownScan.meta.scannedToBlock}; most recent: ${shortAddress(ownEvents[ownEvents.length - 1].from)} → ${shortAddress(ownEvents[ownEvents.length - 1].to)} at block ${ownEvents[ownEvents.length - 1].blockNumber} (tx ${shortTx(ownEvents[ownEvents.length - 1].txHash)}).`
        : `No — the full history from block 0 to block ${ownScan.meta.scannedToBlock} contains no standard OwnershipTransferred events. Contracts with custom ownership events would not appear here.`,
    evidence: {
      complete: ownScan.ok,
      count: ownEvents ? ownEvents.length : null,
      firstEvent: ownView(ownEvents && ownEvents.length ? ownEvents[0] : null),
      lastEvent: ownView(ownEvents && ownEvents.length ? ownEvents[ownEvents.length - 1] : null),
      recentEvents: ownEvents ? ownEvents.slice(-10).reverse().map(ownView) : null,
      scan: scanView(ownScan),
    },
    source: { ...RPC_SOURCE, method: "eth_getLogs (OwnershipTransferred, chunks back to block 0)" },
    retrievedAt: nowIso(),
  });

  // 3e. Paused / Unpaused events ------------------------------------------------------
  const pauseOk = pausedScan.ok && unpausedScan.ok;
  const pauseEvents = pauseOk ? [...pausedScan.events, ...unpausedScan.events].sort((a, b) => a.blockNumber - b.blockNumber || a.logIndexNum - b.logIndexNum) : null;
  const pauseView = (e) => (e ? { kind: e.kind, blockNumber: e.blockNumber, txHash: e.txHash, account: e.account } : null);
  const pauseFailures = [!pausedScan.ok ? `Paused: ${pausedScan.error}` : null, !unpausedScan.ok ? `Unpaused: ${unpausedScan.error}` : null].filter(Boolean);
  addClaim(trace, {
    id: "pause_events_observed",
    question: "Have standard Paused or Unpaused events been emitted by the contract?",
    status: !pauseOk ? "unverifiable" : pauseEvents.length > 0 ? "confirmed" : "failed",
    answer: !pauseOk
      ? `Could not determine — ${pauseFailures.join("; ")}.`
      : pauseEvents.length > 0
        ? `Yes — ${pausedScan.events.length} standard Paused and ${unpausedScan.events.length} Unpaused event(s) between block 0 and block ${Math.max(pausedScan.meta.scannedToBlock, unpausedScan.meta.scannedToBlock)}; most recent: ${pauseEvents[pauseEvents.length - 1].kind} at block ${pauseEvents[pauseEvents.length - 1].blockNumber} (tx ${shortTx(pauseEvents[pauseEvents.length - 1].txHash)}).`
        : `No — the full history from block 0 to block ${Math.max(pausedScan.meta.scannedToBlock, unpausedScan.meta.scannedToBlock)} contains no standard Paused or Unpaused events. A pause or blacklist mechanism could still exist without these standard events.`,
    evidence: {
      complete: pauseOk,
      pausedCount: pausedScan.ok ? pausedScan.events.length : null,
      unpausedCount: unpausedScan.ok ? unpausedScan.events.length : null,
      latestEvent: pauseView(pauseEvents && pauseEvents.length ? pauseEvents[pauseEvents.length - 1] : null),
      lastPaused: pauseView(pausedScan.ok && pausedScan.events.length ? pausedScan.events[pausedScan.events.length - 1] : null),
      lastUnpaused: pauseView(unpausedScan.ok && unpausedScan.events.length ? unpausedScan.events[unpausedScan.events.length - 1] : null),
      scans: { paused: scanView(pausedScan), unpaused: scanView(unpausedScan) },
    },
    source: { ...RPC_SOURCE, method: "eth_getLogs (Paused and Unpaused, one topic each, chunks back to block 0)" },
    retrievedAt: nowIso(),
  });

  // 3f. Verified source / ABI (Blockscout) -----------------------------------------------
  // One lookup feeds seven source claims. Any lookup failure is `unverifiable`, never a guess.
  const sourceLookup = await tryRead(() => getVerifiedSourceFn(token));
  const src = sourceLookup.ok && sourceLookup.value ? sourceLookup.value : { ok: false, error: sourceLookup.ok ? "empty lookup result" : sourceLookup.error };
  const srcOk = src.ok === true;
  const srcVerified = srcOk && src.verified === true;
  const srcUrl = src.url || VERIFIED_SOURCE_SOURCE.url;
  const srcSource = {
    ...VERIFIED_SOURCE_SOURCE,
    url: srcUrl,
    method: "Blockscout v2 API: /api/v2/smart-contracts/<address> (verified source + ABI)",
  };
  const srcBase = {
    available: srcVerified,
    contractName: srcOk ? src.name ?? null : null,
    blockscoutUrl: srcOk ? srcUrl : null,
    verifiedAt: srcOk ? src.verifiedAt ?? null : null,
  };
  const srcUnavailable = !srcOk
    ? `Could not check — Blockscout lookup failed (${src.error || "unknown error"}).`
    : !srcVerified
      ? "Could not check — Blockscout has no verified source and ABI for this contract."
      : null;
  const srcFailWhy = !srcOk
    ? `Blockscout lookup failed (${src.error || "unknown error"})`
    : "Blockscout has no verified source and ABI for this contract";
  const abiFns = srcOk && Array.isArray(src.functions) ? src.functions : [];
  const srcText = srcOk && typeof src.source === "string" ? src.source : "";

  addClaim(trace, {
    id: "verified_source_available",
    question: "Are verified contract source code and ABI available on Blockscout for this address?",
    status: !srcOk ? "unverifiable" : srcVerified ? "confirmed" : "failed",
    answer: !srcOk
      ? srcUnavailable
      : srcVerified
        ? `Yes — verified source and ABI are available on Blockscout (contract ${src.name || "unnamed"}, ${abiFns.length} ABI function(s), ${src.source.length} characters of source).`
        : `No — ${srcFailWhy}${src.notFound ? " (no contract record)" : ""}. The source-level checks below could not run.`,
    evidence: {
      ...srcBase,
      notFound: srcOk ? src.notFound === true : null,
      isVerifiedFlag: srcOk ? src.isVerifiedFlag === true : null,
      abiFunctionCount: srcOk ? abiFns.length : null,
      sourceChars: srcOk ? srcText.length : null,
      compilerVersion: srcOk ? src.compilerVersion ?? null : null,
      error: srcOk ? null : src.error || "unknown error",
    },
    source: srcSource,
    retrievedAt: nowIso(),
  });

  // 3g. Proxy contract ---------------------------------------------------------------------
  const proxyType = srcVerified ? src.proxyType || null : null;
  const proxyImpls = srcVerified && Array.isArray(src.implementations) ? src.implementations : [];
  const isProxy = !!(proxyType || proxyImpls.length > 0);
  addClaim(trace, {
    id: "proxy_contract",
    question: "Does Blockscout report this contract as a proxy with a separate implementation?",
    status: !srcVerified ? "unverifiable" : isProxy ? "confirmed" : "failed",
    answer: !srcVerified
      ? srcUnavailable || `Could not check — ${srcFailWhy}.`
      : isProxy
        ? `Yes — Blockscout reports this as a ${proxyType || "proxy"} contract${proxyImpls.length ? ` with implementation ${proxyImpls.join(", ")}` : ""}. Logic may live at the implementation address, which is not checked here.`
        : "No — Blockscout reports no proxy type and no implementation contract for this address. Non-standard proxy patterns that Blockscout does not detect would not appear here.",
    evidence: { ...srcBase, proxyType, implementations: proxyImpls },
    source: srcSource,
    retrievedAt: nowIso(),
  });

  // 3h. Owner-restricted functions in verified source --------------------------------------
  const restricted = srcVerified ? accessRestrictedFunctions(srcText) : null;
  addClaim(trace, {
    id: "source_owner_restricted_functions",
    question: `Do functions in the verified source use a common access-control modifier (${SOURCE_RULES.accessModifierLabel})?`,
    status: !srcVerified ? "unverifiable" : restricted.length > 0 ? "confirmed" : "failed",
    answer: !srcVerified
      ? srcUnavailable
      : restricted.length > 0
        ? `Yes — ${restricted.length} function(s) in the verified source carry a common access-control modifier: ${restricted.slice(0, 12).map((f) => `${f.function} (${f.modifier})`).join(", ")}${restricted.length > 12 ? `, +${restricted.length - 12} more` : ""}. Whoever holds those roles can call them. Sentinel does not read who holds them or what each function does beyond its code. Renamed or custom access checks would not be matched.`
        : `No — no function in the verified source uses a common access-control modifier (${SOURCE_RULES.accessModifierLabel}). Renamed or custom access checks would not be matched, so this is not proof that none exist.`,
    evidence: {
      ...srcBase,
      rule: "function header between the parameter list and the body contains one of the listed modifier names",
      modifiersSearched: SOURCE_RULES.accessModifierLabel,
      restrictedCount: restricted ? restricted.length : null,
      restrictedFunctions: restricted,
    },
    source: { ...srcSource, method: "Blockscout verified source text: access-control modifier match" },
    retrievedAt: nowIso(),
  });

  // 3i. Mint-style callable function in verified ABI ----------------------------------------
  const mintFns = srcVerified ? uniqueStrings(abiFns.filter((n) => SOURCE_RULES.mintFunction.pattern.test(n))) : null;
  addClaim(trace, {
    id: "source_mint_function",
    question: `Does the verified ABI list a callable mint-style function (${SOURCE_RULES.mintFunction.label})?`,
    status: !srcVerified ? "unverifiable" : mintFns.length > 0 ? "confirmed" : "failed",
    answer: !srcVerified
      ? srcUnavailable
      : mintFns.length > 0
        ? `Yes — the verified ABI lists callable function(s): ${mintFns.join(", ")}. Whether they are access-restricted is shown in the owner-restricted functions claim; whether they can actually create supply depends on the code.`
        : "No — no callable mint-style function (mint, mintTo, mintBatch, issue, issueTo) appears in the verified ABI. A mint under another name, or in an unverified implementation, would not appear here.",
    evidence: { ...srcBase, rule: SOURCE_RULES.mintFunction.label, matchedFunctions: mintFns, abiFunctions: srcVerified ? abiFns : null },
    source: srcSource,
    retrievedAt: nowIso(),
  });

  // 3j. Blacklist-style function in verified ABI ---------------------------------------------
  const blacklistFns = srcVerified ? uniqueStrings(abiFns.filter((n) => SOURCE_RULES.blacklistFunction.pattern.test(n))) : null;
  addClaim(trace, {
    id: "source_blacklist_function",
    question: "Does the verified ABI list a callable blacklist / blocklist / denylist function?",
    status: !srcVerified ? "unverifiable" : blacklistFns.length > 0 ? "confirmed" : "failed",
    answer: !srcVerified
      ? srcUnavailable
      : blacklistFns.length > 0
        ? `Yes — the verified ABI lists callable function(s): ${blacklistFns.join(", ")}. They match by name; what they restrict is defined by the contract code.`
        : "No — no callable function whose name contains blacklist, blocklist or denylist appears in the verified ABI. A restriction under another name would not be matched.",
    evidence: { ...srcBase, rule: SOURCE_RULES.blacklistFunction.label, matchedFunctions: blacklistFns, abiFunctions: srcVerified ? abiFns : null },
    source: srcSource,
    retrievedAt: nowIso(),
  });

  // 3k. Pause function in verified ABI -------------------------------------------------------
  const pauseFns = srcVerified ? uniqueStrings(abiFns.filter((n) => SOURCE_RULES.pauseFunction.pattern.test(n))) : null;
  addClaim(trace, {
    id: "source_pause_function",
    question: "Does the verified ABI list a callable pause / unpause function?",
    status: !srcVerified ? "unverifiable" : pauseFns.length > 0 ? "confirmed" : "failed",
    answer: !srcVerified
      ? srcUnavailable
      : pauseFns.length > 0
        ? `Yes — the verified ABI lists callable function(s): ${pauseFns.join(", ")}. Such a function can stop transfers when called by whoever is allowed to call it.`
        : "No — no callable pause or unpause function appears in the verified ABI. A pause under another name would not be matched.",
    evidence: { ...srcBase, rule: SOURCE_RULES.pauseFunction.label, matchedFunctions: pauseFns, abiFunctions: srcVerified ? abiFns : null },
    source: srcSource,
    retrievedAt: nowIso(),
  });

  // 3l. Fee / tax identifiers in verified source and ABI --------------------------------------
  const feeFns = srcVerified ? uniqueStrings(abiFns.filter((n) => SOURCE_RULES.feeFunction.pattern.test(n))) : null;
  const feeTerms = srcVerified ? SOURCE_RULES.feeTerms.filter((term) => srcText.includes(term)) : null;
  const feeFound = !!(feeFns && feeTerms && (feeFns.length > 0 || feeTerms.length > 0));
  addClaim(trace, {
    id: "source_fee_or_tax_logic",
    question: "Does the verified source or ABI mention fee or tax logic (function names containing fee/tax, or common fee/tax identifiers)?",
    status: !srcVerified ? "unverifiable" : feeFound ? "confirmed" : "failed",
    answer: !srcVerified
      ? srcUnavailable
      : feeFound
        ? `Yes — fee/tax identifiers appear in the verified source or ABI${feeFns.length ? ` (functions: ${feeFns.join(", ")})` : ""}${feeTerms.length ? ` (source terms: ${feeTerms.join(", ")})` : ""}. This does not say how much is charged, when, or to whom.`
        : "No — no fee/tax-named function and none of the listed fee/tax source identifiers were found in the verified source and ABI. A fee written under other names would not be matched.",
    evidence: {
      ...srcBase,
      rule: "ABI function name contains fee or tax; or source text contains one of the listed identifiers",
      matchedFunctions: feeFns,
      matchedSourceTerms: feeTerms,
      sourceTermsSearched: SOURCE_RULES.feeTerms,
    },
    source: { ...srcSource, method: "Blockscout verified source text + ABI function names: fee/tax identifier match" },
    retrievedAt: nowIso(),
  });

  // Limitations -----------------------------------------------------------------------
  addLimitation(
    trace,
    "Sentinel token_security_check is not an audit and gives no safety verdict. It reads bytecode, owner(), ERC-20 metadata and standard event logs over RPC, and function names plus access-control modifier text from verified source on Blockscout. It does not simulate transactions, read bytecode logic or audit the code; honeypots, transfer taxes in practice, hidden mint logic, proxy implementation code and renamed or custom logic are not covered."
  );
  addLimitation(
    trace,
    "Verified-source claims are text heuristics on what Blockscout lists: callable ABI function names (mint/mintTo/mintBatch/issue/issueTo; blacklist/blocklist/denylist; pause/unpause; fee/tax), the access-control modifiers onlyOwner, onlyAdmin, onlyRole(...), onlyMinter, onlyManager, onlyOperator, onlyController in function headers, and a fixed list of fee/tax source identifiers. Confirmed means the name or identifier was found, not that the behaviour is dangerous; failed means it was not found, not that it does not exist."
  );
  addLimitation(
    trace,
    "Mint detection counts only ERC-20 Transfer events from the zero address (0x0). Mints recorded without a Transfer event or with custom events are not counted. Mint events include the initial supply mint, so a confirmed mint claim does not by itself mean new tokens were created after launch."
  );
  addLimitation(
    trace,
    "Ownership checks rely on owner() and the standard OwnershipTransferred event (OpenZeppelin-style). Contracts using AccessControl roles, multisigs, proxy admins or custom ownership events are not covered; owner() reverting is reported as unverifiable, not as safe."
  );
  addLimitation(
    trace,
    "Pause detection counts only the standard Paused(address) / Unpaused(address) events. Contracts with custom pause or blacklist events are not covered, and the absence of these events does not prove a pause or blacklist function does not exist."
  );
  addLimitation(
    trace,
    "Free public data sources were used: the public Robinhood Chain RPC and the Blockscout API. Results depend on those services being available and accurate; an unavailable Blockscout makes the source claims unverifiable, never failed."
  );
  if (meta.decimals === null) {
    addLimitation(trace, "Token decimals() could not be read; mint amounts are reported in raw units where formatting was not possible.");
  }

  return finish();
}

// ---------- wallet_approvals ----------

/**
 * Review one wallet's ERC-20 Approval history for one token and read the current
 * allowance for every spender that appears in that history.
 *
 * @param {{ wallet: string, token: string }} input
 * @param {object} [options]
 * @param {boolean} [options.sign=true]
 * @param {string} [options.privateKeyPem]
 * @param {object} [options.scan] Scan overrides ({ chunkBlocks, maxChunks, maxLogs, maxQueries }).
 */
export async function checkWalletApprovals(input = {}, options = {}) {
  const { wallet, token } = input ?? {};
  const {
    sign = true,
    privateKeyPem,
    scan = {},
    getLogsFn = getLogs,
    getBlockNumberFn = getBlockNumber,
    ethCallFn = ethCall,
  } = options;

  if (!isAddress(wallet)) throw new Error(`invalid wallet address: ${wallet}`);
  if (!isAddress(token)) throw new Error(`invalid token address: ${token}`);
  const owner = wallet.toLowerCase();
  const tokenAddress = token.toLowerCase();

  const trace = createTrace({
    task: "wallet_approvals",
    subject: owner,
    subjectType: "wallet",
    agent: SENTINEL,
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

  const meta = await readFormatMeta(tokenAddress, ethCallFn);
  const symbol = meta.symbol ?? "TOKEN";
  const symbolLabel = meta.symbol ?? "tokens";
  const fmt = (raw) =>
    meta.decimals !== null ? `${formatUnits(raw, meta.decimals)} ${symbol}` : `${raw.toString()} raw units (decimals unreadable)`;
  const describeApprovedValue = (raw) =>
    raw === 0n ? "revoked (0)" : raw >= UNLIMITED_THRESHOLD ? "unlimited (≥ 2^255)" : fmt(raw);
  const describeCurrent = (raw) => (raw >= UNLIMITED_THRESHOLD ? "unlimited, ≥ 2^255" : fmt(raw));

  // 1. Scan the wallet's Approval history on this token ------------------------------
  const rawScan = await runScan(tokenAddress, [APPROVAL_TOPIC, padAddress(owner)], "Approval", {
    ...scan,
    getLogsFn,
    getBlockNumberFn,
  });
  let approvalScan;
  if (!rawScan.ok) {
    approvalScan = { ok: false, error: rawScan.error };
  } else {
    const parsed = parseApprovalLogs(rawScan.logs, owner);
    approvalScan = parsed.ok
      ? { ok: true, events: parsed.events, meta: rawScan.meta }
      : { ok: false, error: parsed.error };
  }
  const events = approvalScan.ok ? approvalScan.events : null;

  // Latest Approval event per spender (spender -> event).
  const latestBySpender = new Map();
  if (events) for (const ev of events) latestBySpender.set(ev.spender, ev);

  const approvalEventView = (ev) =>
    ev
      ? {
          blockNumber: ev.blockNumber,
          txHash: ev.txHash,
          spender: ev.spender,
          valueRaw: ev.valueRaw.toString(),
          valueFormatted: meta.decimals !== null ? formatUnits(ev.valueRaw, meta.decimals) : null,
          unlimited: ev.valueRaw >= UNLIMITED_THRESHOLD,
          revoked: ev.valueRaw === 0n,
        }
      : null;

  addClaim(trace, {
    id: "approval_history_scanned",
    question: `Was this wallet's full ERC-20 Approval history on token ${shortAddress(tokenAddress)} scanned from block 0 to the latest block?`,
    status: approvalScan.ok ? "confirmed" : "unverifiable",
    answer: approvalScan.ok
      ? `Yes — full Approval history for this wallet on token ${shortAddress(tokenAddress)} was scanned from block 0 to block ${approvalScan.meta.scannedToBlock} (${approvalScan.meta.rpcQueries} eth_getLogs queries, ${approvalScan.meta.totalLogs} Approval event(s) inspected, ${latestBySpender.size} distinct spender(s)).`
      : `Could not confirm — ${approvalScan.error}. Allowances are not reported from incomplete history.`,
    evidence: {
      complete: approvalScan.ok,
      token: tokenAddress,
      tokenSymbol: meta.symbol,
      scan: scanView(approvalScan),
    },
    source: { ...RPC_SOURCE, method: "eth_getLogs (Approval, address = token, topics[1] = wallet, chunks back to block 0)" },
    retrievedAt: nowIso(),
  });

  // 2. Approval events found -----------------------------------------------------------
  addClaim(trace, {
    id: "approvals_found",
    question: `Has this wallet ever set an ERC-20 Approval on token ${shortAddress(tokenAddress)}?`,
    status: !approvalScan.ok ? "unverifiable" : events.length > 0 ? "confirmed" : "failed",
    answer: !approvalScan.ok
      ? `Could not determine — ${approvalScan.error}.`
      : events.length > 0
        ? `Yes — ${events.length} Approval event(s) emitted by token ${shortAddress(tokenAddress)} for this wallet between block 0 and block ${approvalScan.meta.scannedToBlock}, covering ${latestBySpender.size} spender(s). Most recent: block ${events[events.length - 1].blockNumber}, spender ${shortAddress(events[events.length - 1].spender)}, ${describeApprovedValue(events[events.length - 1].valueRaw)}.`
        : `No — the full Approval history from block 0 to block ${approvalScan.meta.scannedToBlock} contains no Approval events emitted by token ${shortAddress(tokenAddress)} for this wallet.`,
    evidence: {
      complete: approvalScan.ok,
      token: tokenAddress,
      approvalEvents: events ? events.length : null,
      distinctSpenders: events ? latestBySpender.size : null,
      firstApproval: approvalEventView(events && events.length ? events[0] : null),
      mostRecentApproval: approvalEventView(events && events.length ? events[events.length - 1] : null),
      recentApprovals: events ? events.slice(-10).reverse().map(approvalEventView) : null,
      scan: scanView(approvalScan),
    },
    source: { ...RPC_SOURCE, method: "eth_getLogs (Approval emitted by the token contract)" },
    retrievedAt: nowIso(),
  });

  // 3. Current allowance per spender -----------------------------------------------------
  const rows = [];
  if (approvalScan.ok) {
    const entries = [...latestBySpender.entries()].sort(
      (a, b) => b[1].blockNumber - a[1].blockNumber || b[1].logIndexNum - a[1].logIndexNum
    );
    for (const [spender, lastApproval] of entries) {
      const read = await tryRead(async () => {
        const raw = await ethCallFn(
          tokenAddress,
          SELECTORS.allowance + padAddress(owner).slice(2) + padAddress(spender).slice(2)
        );
        return decodeAbiUint(raw);
      });
      rows.push({
        spender,
        lastApproval,
        readOk: read.ok,
        currentRaw: read.ok ? read.value : null,
        error: read.ok ? null : read.error,
      });
    }
  }
  const outstanding = rows.filter((r) => r.readOk && r.currentRaw > 0n);
  const unlimited = outstanding.filter((r) => r.currentRaw >= UNLIMITED_THRESHOLD);
  const unreadable = rows.filter((r) => !r.readOk);

  const rowView = (r) => ({
    spender: r.spender,
    lastApprovalBlock: r.lastApproval.blockNumber,
    lastApprovalTxHash: r.lastApproval.txHash,
    lastApprovedRaw: r.lastApproval.valueRaw.toString(),
    lastApprovedFormatted: meta.decimals !== null ? formatUnits(r.lastApproval.valueRaw, meta.decimals) : null,
    currentAllowanceRaw: r.currentRaw !== null ? r.currentRaw.toString() : null,
    currentAllowanceFormatted: r.currentRaw !== null && meta.decimals !== null ? formatUnits(r.currentRaw, meta.decimals) : null,
    unlimited: r.currentRaw !== null ? r.currentRaw >= UNLIMITED_THRESHOLD : null,
    readOk: r.readOk,
    error: r.error,
  });

  // 3a. Outstanding approvals --------------------------------------------------------------
  let outstandingStatus;
  let outstandingAnswer;
  if (!approvalScan.ok) {
    outstandingStatus = "unverifiable";
    outstandingAnswer = `Could not determine — ${approvalScan.error}.`;
  } else if (rows.length === 0) {
    outstandingStatus = "failed";
    outstandingAnswer = `No — no Approval events exist for this wallet on token ${shortAddress(tokenAddress)}, so no spender has an allowance from it in this token's Approval history.`;
  } else if (outstanding.length > 0) {
    outstandingStatus = "confirmed";
    outstandingAnswer = `Yes — ${outstanding.length} of ${rows.length} spender(s) can still move this wallet's ${symbolLabel}: ${outstanding
      .map((r) => `${shortAddress(r.spender)} (${describeCurrent(r.currentRaw)})`)
      .join("; ")}.${unreadable.length ? ` ${unreadable.length} allowance read(s) failed and could add more.` : ""}`;
  } else if (unreadable.length > 0) {
    outstandingStatus = "unverifiable";
    outstandingAnswer = `Could not fully determine — no readable allowance is above zero, but ${unreadable.length} allowance call(s) failed (${unreadable
      .map((r) => `${shortAddress(r.spender)}: ${r.error}`)
      .join("; ")}).`;
  } else {
    outstandingStatus = "failed";
    outstandingAnswer = `No — all ${rows.length} spender(s) from this wallet's Approval history currently have a zero allowance (revoked or spent).`;
  }
  addClaim(trace, {
    id: "outstanding_approvals",
    question: "Does the wallet still have an outstanding (non-zero) allowance to any spender that appears in its Approval history for this token?",
    status: outstandingStatus,
    answer: outstandingAnswer,
    evidence: {
      complete: approvalScan.ok,
      token: tokenAddress,
      tokenSymbol: meta.symbol,
      spendersChecked: rows.length,
      outstandingCount: outstanding.length,
      unreadableCount: unreadable.length,
      unlimitedCount: unlimited.length,
      pairs: rows.map(rowView),
    },
    source: { ...RPC_SOURCE, method: "eth_getLogs (Approval) + eth_call (allowance(owner, spender))" },
    retrievedAt: nowIso(),
  });

  // 3b. Unlimited approvals ------------------------------------------------------------------
  let unlimitedStatus;
  let unlimitedAnswer;
  if (!approvalScan.ok) {
    unlimitedStatus = "unverifiable";
    unlimitedAnswer = `Could not determine — ${approvalScan.error}.`;
  } else if (rows.length === 0) {
    unlimitedStatus = "failed";
    unlimitedAnswer = `No — no Approval events exist for this wallet on token ${shortAddress(tokenAddress)}, so no unlimited allowance is recorded.`;
  } else if (unlimited.length > 0) {
    unlimitedStatus = "confirmed";
    unlimitedAnswer = `Yes — ${unlimited.length} spender(s) have an unlimited allowance (≥ 2^255) from this wallet: ${unlimited
      .map((r) => shortAddress(r.spender))
      .join(", ")}. An unlimited allowance lets the spender transfer any amount of the wallet's ${symbolLabel} up to the full balance until the wallet lowers the allowance.${unreadable.length ? ` ${unreadable.length} allowance read(s) failed and may add more.` : ""}`;
  } else if (unreadable.length > 0) {
    unlimitedStatus = "unverifiable";
    unlimitedAnswer = `Could not fully determine — no readable allowance is unlimited, but ${unreadable.length} allowance call(s) failed (${unreadable
      .map((r) => `${shortAddress(r.spender)}: ${r.error}`)
      .join("; ")}).`;
  } else {
    unlimitedStatus = "failed";
    unlimitedAnswer = `No — none of the ${rows.length} current allowance(s) for spenders in this wallet's Approval history is at or above 2^255.`;
  }
  addClaim(trace, {
    id: "unlimited_approvals",
    question: "Does the wallet have any outstanding unlimited approval (allowance of at least 2^255) to a spender from its Approval history for this token?",
    status: unlimitedStatus,
    answer: unlimitedAnswer,
    evidence: {
      complete: approvalScan.ok,
      token: tokenAddress,
      tokenSymbol: meta.symbol,
      threshold: "2^255",
      thresholdRaw: UNLIMITED_THRESHOLD.toString(),
      unlimitedCount: unlimited.length,
      unreadableCount: unreadable.length,
      unlimited: unlimited.map(rowView),
    },
    source: { ...RPC_SOURCE, method: "eth_getLogs (Approval) + eth_call (allowance(owner, spender))" },
    retrievedAt: nowIso(),
  });

  // Limitations -------------------------------------------------------------------------------
  addLimitation(
    trace,
    "wallet_approvals covers ERC-20 Approval events emitted by the specified token contract only. Approvals to other tokens, ERC-721/ERC-1155 operator approvals, Permit2 signatures / off-chain permits and native ETH are not included."
  );
  addLimitation(
    trace,
    "Outstanding allowances are read with allowance(owner, spender) at the latest block for each spender seen in this wallet's Approval history. Allowances set without an Approval event (non-standard tokens) are not discovered."
  );
  addLimitation(
    trace,
    "An allowance of 2^255 or more is reported as unlimited. That is a risk signal, not proof of loss or malicious intent: Sentinel does not evaluate the spender or whether the wallet trusts it."
  );
  addLimitation(
    trace,
    "Free public data sources were used: the public Robinhood Chain RPC. Results depend on that service being available and accurate."
  );
  if (approvalScan.ok && unreadable.length > 0) {
    addLimitation(
      trace,
      `allowance() could not be read for ${unreadable.length} spender(s) (${unreadable
        .map((r) => `${shortAddress(r.spender)}: ${r.error}`)
        .join("; ")}); those allowances are unknown and are not counted as outstanding or zero.`
    );
  }

  return finish();
}
