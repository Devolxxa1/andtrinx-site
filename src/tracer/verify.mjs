// Andtrinx Tracer v0.1 — verify_transfer.
// Checks a real Robinhood Chain transaction against a claimed payment or burn:
//   - native ETH transfer, or
//   - ERC-20 Transfer events emitted by a specified token contract.
// Use recipient = 0x000…0000 (or 0x…dEaD) to check a burn claim.

import {
  KNOWN_ADDRESSES,
  ROBINHOOD_CHAIN,
  SELECTORS,
  TRANSFER_TOPIC,
  decodeAbiString,
  decodeAbiUint,
  ethCall,
  formatUnits,
  getTransaction,
  getTransactionReceipt,
  isAddress,
  isTxHash,
  parseUnits,
} from "../chain.mjs";
import { attestTrace } from "./attest.mjs";
import { addClaim, addLimitation, createTrace, finalizeTrace } from "./trace.mjs";

const nowIso = () => new Date().toISOString();
const errText = (err) => (err?.message ? String(err.message) : String(err));
const sameAddress = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();

async function tryRead(fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
}

function parseTransfers(receipt, token) {
  const transfers = [];
  const logs = Array.isArray(receipt.logs) ? receipt.logs : [];
  for (const log of logs) {
    if (!sameAddress(log.address, token)) continue;
    if (!Array.isArray(log.topics) || log.topics.length < 3) continue;
    if (log.topics[0].toLowerCase() !== TRANSFER_TOPIC) continue;
    let value;
    try {
      value = BigInt(log.data);
    } catch {
      continue;
    }
    transfers.push({
      from: "0x" + log.topics[1].slice(26).toLowerCase(),
      to: "0x" + log.topics[2].slice(26).toLowerCase(),
      valueRaw: value,
      logIndex: log.logIndex ?? null,
    });
  }
  return transfers;
}

function serializeTransfers(transfers, decimals, symbol) {
  const MAX = 25;
  return {
    count: transfers.length,
    truncated: transfers.length > MAX,
    items: transfers.slice(0, MAX).map((t) => ({
      from: t.from,
      to: t.to,
      amountRaw: t.valueRaw.toString(),
      amountFormatted: formatUnits(t.valueRaw, decimals),
      symbol,
      logIndex: t.logIndex,
    })),
  };
}

/**
 * Verify a transaction against a payment or burn claim and return a Trace.
 *
 * @param {object} input
 * @param {string} input.txHash       Transaction hash (0x + 64 hex)
 * @param {string} [input.recipient]  Claimed recipient (use zero/dead address for a burn claim)
 * @param {string} [input.token]      ERC-20 contract; omit for native ETH
 * @param {string} [input.minAmount]  Minimum human-readable amount (e.g. "0.5")
 * @param {object} [options]          { sign = true, privateKeyPem? }
 */
export async function verifyTransfer(input, options = {}) {
  const { txHash, recipient, token, minAmount } = input ?? {};
  const {
    sign = true,
    privateKeyPem,
    getTransactionFn = getTransaction,
    getTransactionReceiptFn = getTransactionReceipt,
    ethCallFn = ethCall,
  } = options;

  if (!isTxHash(txHash)) throw new Error(`invalid transaction hash: ${txHash}`);
  if (recipient !== undefined && recipient !== null && !isAddress(recipient)) {
    throw new Error(`invalid recipient address: ${recipient}`);
  }
  if (token !== undefined && token !== null && !isAddress(token)) {
    throw new Error(`invalid token address: ${token}`);
  }
  if (minAmount !== undefined && minAmount !== null && !/^\d+(\.\d+)?$/.test(String(minAmount).trim())) {
    throw new Error(`invalid minAmount: ${minAmount}`);
  }

  const hash = txHash.toLowerCase();
  const recipientLc = recipient ? recipient.toLowerCase() : null;
  const tokenLc = token ? token.toLowerCase() : null;
  const hasMin = minAmount !== undefined && minAmount !== null && String(minAmount).trim() !== "";
  const assetLabel = tokenLc ? "ERC-20 token" : "native ETH";

  const trace = createTrace({
    task: tokenLc ? "verify_erc20_transfer" : "verify_native_transfer",
    subject: hash,
    subjectType: "transaction",
  });
  const explorerTx = `${ROBINHOOD_CHAIN.explorer}/tx/${hash}`;

  const [txRes, receiptRes] = await Promise.all([
    tryRead(() => getTransactionFn(hash)),
    tryRead(() => getTransactionReceiptFn(hash)),
  ]);
  const tx = txRes.ok ? txRes.value : null;
  const receipt = receiptRes.ok ? receiptRes.value : null;

  // Transaction not found / pending -------------------------------------------------
  if (!receipt) {
    const reason = !receiptRes.ok
      ? `receipt lookup failed (${receiptRes.error})`
      : "no receipt was returned; the transaction may be pending or unknown to this RPC";
    addClaim(trace, {
      id: "tx_confirmed",
      question: `Is transaction ${hash} included in a block and did it succeed?`,
      status: "unverifiable",
      answer: `Could not determine — ${reason}.`,
      evidence: { txFound: Boolean(tx), receiptFound: false, receiptError: receiptRes.ok ? null : receiptRes.error, explorerTx },
      source: { name: "Robinhood Chain RPC", url: ROBINHOOD_CHAIN.rpc, method: "eth_getTransactionReceipt" },
      retrievedAt: nowIso(),
    });
    if (recipientLc) {
      addClaim(trace, {
        id: "recipient_received",
        question: `Did ${recipientLc} receive ${assetLabel} in this transaction?`,
        status: "unverifiable",
        answer: "Could not determine — the transaction is not confirmed yet.",
        evidence: { recipient: recipientLc },
        source: { name: "Robinhood Chain RPC", url: ROBINHOOD_CHAIN.rpc, method: "eth_getTransactionReceipt" },
        retrievedAt: nowIso(),
      });
    }
    if (hasMin) {
      addClaim(trace, {
        id: "min_amount_received",
        question: `Did at least ${minAmount} ${assetLabel === "native ETH" ? "ETH" : "tokens"} reach ${recipientLc ?? "the transaction's recipients"}?`,
        status: "unverifiable",
        answer: "Could not determine — the transaction is not confirmed yet.",
        evidence: { minAmount: String(minAmount), recipient: recipientLc },
        source: { name: "Robinhood Chain RPC", url: ROBINHOOD_CHAIN.rpc, method: "eth_getTransactionReceipt" },
        retrievedAt: nowIso(),
      });
    }
    addLimitation(trace, "No receipt was available, so no transfer claims could be evaluated.");
    finalizeTrace(trace);
    return sign ? attestTrace(trace, { privateKeyPem }) : trace;
  }

  // Receipt exists ---------------------------------------------------------------
  const succeeded = BigInt(receipt.status) === 1n;
  const blockNumber = Number(BigInt(receipt.blockNumber));
  const txFrom = (tx?.from ?? receipt.from ?? "").toLowerCase();
  const txTo = (tx?.to ?? receipt.to ?? null);
  const txToLc = txTo ? txTo.toLowerCase() : null;
  const txValueWei = txRes.ok && tx?.value !== undefined && tx?.value !== null ? BigInt(tx.value) : null;
  const gasUsed = receipt.gasUsed ? BigInt(receipt.gasUsed).toString() : null;
  const effectiveGasPrice = receipt.effectiveGasPrice ? BigInt(receipt.effectiveGasPrice).toString() : null;
  const feeWei = gasUsed !== null && effectiveGasPrice !== null ? (BigInt(gasUsed) * BigInt(effectiveGasPrice)).toString() : null;

  addClaim(trace, {
    id: "tx_confirmed",
    question: `Is transaction ${hash} included in a block and did it succeed?`,
    status: succeeded ? "confirmed" : "failed",
    answer: succeeded
      ? `Yes — included in block ${blockNumber} and executed successfully.`
      : `No — the transaction is included in block ${blockNumber} but reverted; no state changes or transfers from it took effect.`,
    evidence: {
      transactionHash: hash,
      blockNumber,
      blockHash: receipt.blockHash ?? null,
      from: txFrom || null,
      to: txToLc,
      valueWei: txValueWei !== null ? txValueWei.toString() : null,
      status: succeeded ? "success" : "reverted",
      gasUsed,
      effectiveGasPriceWei: effectiveGasPrice,
      feeWei,
      explorerTx,
    },
    source: { name: "Robinhood Chain RPC", url: ROBINHOOD_CHAIN.rpc, method: "eth_getTransactionReceipt + eth_getTransactionByHash" },
    retrievedAt: nowIso(),
  });

  const rpcSource = (method) => ({ name: "Robinhood Chain RPC", url: ROBINHOOD_CHAIN.rpc, method });

  if (!succeeded) {
    addClaim(trace, {
      id: "transfer_observed",
      question: tokenLc ? `Does the transaction contain a ${assetLabel} transfer?` : "Did this transaction move native ETH?",
      status: "failed",
      answer: "No — the transaction reverted, so no funds moved.",
      evidence: { transactionReverted: true, token: tokenLc },
      source: rpcSource("eth_getTransactionReceipt"),
      retrievedAt: nowIso(),
    });
    if (recipientLc) {
      addClaim(trace, {
        id: "recipient_received",
        question: `Did ${recipientLc} receive ${assetLabel} in this transaction?`,
        status: "failed",
        answer: "No — the transaction reverted, so no funds moved.",
        evidence: { recipient: recipientLc, token: tokenLc, transactionReverted: true },
        source: rpcSource("eth_getTransactionReceipt"),
        retrievedAt: nowIso(),
      });
    }
    if (hasMin) {
      addClaim(trace, {
        id: "min_amount_received",
        question: `Did at least ${minAmount} ${assetLabel === "native ETH" ? "ETH" : "tokens"} reach ${recipientLc ?? "the transaction's recipients"}?`,
        status: "failed",
        answer: "No — the transaction reverted, so nothing was received.",
        evidence: { minAmount: String(minAmount), recipient: recipientLc, transactionReverted: true },
        source: rpcSource("eth_getTransactionReceipt"),
        retrievedAt: nowIso(),
      });
    }
    addLimitation(trace, "The transaction reverted; transfer claims are failed because no funds moved, not because of a tool error.");
    finalizeTrace(trace);
    return sign ? attestTrace(trace, { privateKeyPem }) : trace;
  }

  // Transaction succeeded — evaluate the selected asset ------------------------------
  if (tokenLc) {
    const [symbolRes, decimalsRes] = await Promise.all([
      tryRead(async () => decodeAbiString(await ethCallFn(tokenLc, SELECTORS.symbol))),
      tryRead(async () => decodeAbiUint(await ethCallFn(tokenLc, SELECTORS.decimals))),
    ]);
    let decimals = 18;
    let decimalsSource = "default (18)";
    if (decimalsRes.ok && decimalsRes.value <= 36n) {
      decimals = Number(decimalsRes.value);
      decimalsSource = "decimals()";
    } else {
      addLimitation(trace, "Token decimals() could not be read; amounts are formatted with the default 18 decimals.");
    }
    const symbol = symbolRes.ok && symbolRes.value.trim() ? symbolRes.value.trim() : "TOKEN";
    const allTransfers = parseTransfers(receipt, tokenLc);
    const matching = recipientLc ? allTransfers.filter((t) => t.to === recipientLc) : allTransfers;
    const observedRaw = matching.reduce((acc, t) => acc + t.valueRaw, 0n);
    const totalRaw = allTransfers.reduce((acc, t) => acc + t.valueRaw, 0n);

    const baseEvidence = {
      token: tokenLc,
      symbol,
      decimals,
      decimalsSource,
      recipient: recipientLc,
      transferEventsForTokenInTx: allTransfers.length,
      matchingTransfers: serializeTransfers(matching, decimals, symbol),
      allTransfers: recipientLc ? serializeTransfers(allTransfers, decimals, symbol) : undefined,
      observedRaw: observedRaw.toString(),
      observedFormatted: formatUnits(observedRaw, decimals),
      totalTokenTransfersRaw: totalRaw.toString(),
    };

    addClaim(trace, {
      id: "transfer_observed",
      question: `Does the transaction contain at least one ${symbol} Transfer event emitted by ${tokenLc}?`,
      status: allTransfers.length > 0 ? "confirmed" : "failed",
      answer:
        allTransfers.length > 0
          ? `Yes — ${allTransfers.length} ${symbol} Transfer event(s) found in the transaction logs (total ${formatUnits(totalRaw, decimals)} ${symbol}).`
          : `No — the transaction emitted no ${symbol} Transfer events from token contract ${tokenLc}.`,
      evidence: { token: tokenLc, symbol, transferCount: allTransfers.length, totalFormatted: formatUnits(totalRaw, decimals), totalRaw: totalRaw.toString() },
      source: rpcSource("eth_getTransactionReceipt (logs)"),
      retrievedAt: nowIso(),
    });

    if (recipientLc) {
      const isBurn = recipientLc === KNOWN_ADDRESSES.ZERO || recipientLc === KNOWN_ADDRESSES.DEAD;
      addClaim(trace, {
        id: "recipient_received",
        question: isBurn
          ? `Were ${symbol} tokens sent to burn address ${recipientLc} in this transaction?`
          : `Did ${recipientLc} receive ${symbol} in this transaction?`,
        status: observedRaw > 0n ? "confirmed" : "failed",
        answer:
          observedRaw > 0n
            ? isBurn
              ? `Yes — ${formatUnits(observedRaw, decimals)} ${symbol} was sent to burn address ${recipientLc} across ${matching.length} Transfer event(s).`
              : `Yes — ${formatUnits(observedRaw, decimals)} ${symbol} reached ${recipientLc} across ${matching.length} Transfer event(s).`
            : isBurn
              ? `No — no ${symbol} Transfer event in this transaction credits burn address ${recipientLc}.`
              : `No — no ${symbol} Transfer event in this transaction credits ${recipientLc}.`,
        evidence: baseEvidence,
        source: rpcSource("eth_getTransactionReceipt (logs)"),
        retrievedAt: nowIso(),
      });
    }

    if (hasMin) {
      let minRaw = null;
      let parseError = null;
      try {
        minRaw = parseUnits(String(minAmount), decimals);
      } catch (err) {
        parseError = errText(err);
      }
      const threshold = recipientLc ? recipientLc : "the transaction's recipients";
      if (minRaw === null) {
        addClaim(trace, {
          id: "min_amount_received",
          question: `Did at least ${minAmount} ${symbol} reach ${threshold}?`,
          status: "unverifiable",
          answer: `Could not determine — minAmount could not be parsed with ${decimals} decimals (${parseError}).`,
          evidence: { minAmount: String(minAmount), decimals, parseError, observedFormatted: formatUnits(observedRaw, decimals) },
          source: rpcSource("eth_getTransactionReceipt (logs)"),
          retrievedAt: nowIso(),
        });
      } else {
        const enough = observedRaw >= minRaw;
        addClaim(trace, {
          id: "min_amount_received",
          question: `Did at least ${minAmount} ${symbol} reach ${threshold}?`,
          status: enough ? "confirmed" : "failed",
          answer: enough
            ? `Yes — ${formatUnits(observedRaw, decimals)} ${symbol} observed, meeting the ${minAmount} ${symbol} minimum.`
            : `No — only ${formatUnits(observedRaw, decimals)} ${symbol} observed, below the ${minAmount} ${symbol} minimum.`,
          evidence: {
            minAmount: String(minAmount),
            minAmountRaw: minRaw.toString(),
            observedRaw: observedRaw.toString(),
            observedFormatted: formatUnits(observedRaw, decimals),
            decimals,
            symbol,
            recipient: recipientLc,
          },
          source: rpcSource("eth_getTransactionReceipt (logs)"),
          retrievedAt: nowIso(),
        });
      }
    }
    addLimitation(
      trace,
      "ERC-20 verification reads Transfer events emitted by the specified token contract in this transaction. It does not detect internal transfers, bridge messages or off-chain payments, and it treats the amount reported by the token's own Transfer event as the amount moved."
    );
  } else {
    // Native ETH -----------------------------------------------------------------
    if (txValueWei === null) {
      const reason = txRes.ok ? "transaction value was missing from eth_getTransactionByHash" : txRes.error;
      addClaim(trace, {
        id: "transfer_observed",
        question: "Did this transaction move native ETH?",
        status: "unverifiable",
        answer: `Could not determine — ${reason}.`,
        evidence: { error: reason, token: null },
        source: rpcSource("eth_getTransactionByHash"),
        retrievedAt: nowIso(),
      });
      if (recipientLc) {
        addClaim(trace, {
          id: "recipient_received",
          question: `Did ${recipientLc} receive native ETH in this transaction?`,
          status: "unverifiable",
          answer: `Could not determine — ${reason}.`,
          evidence: { recipient: recipientLc, error: reason },
          source: rpcSource("eth_getTransactionByHash"),
          retrievedAt: nowIso(),
        });
      }
      if (hasMin) {
        addClaim(trace, {
          id: "min_amount_received",
          question: `Did at least ${minAmount} ETH reach ${recipientLc ?? "the transaction's recipients"}?`,
          status: "unverifiable",
          answer: `Could not determine — ${reason}.`,
          evidence: { minAmount: String(minAmount), recipient: recipientLc, error: reason },
          source: rpcSource("eth_getTransactionByHash"),
          retrievedAt: nowIso(),
        });
      }
      addLimitation(trace, "The transaction value could not be read, so native-ETH transfer claims were not evaluated.");
      finalizeTrace(trace);
      return sign ? attestTrace(trace, { privateKeyPem }) : trace;
    }

    const recipientMatched = recipientLc ? txToLc === recipientLc : null;
    const observedRaw = recipientLc ? (recipientMatched ? txValueWei : 0n) : txValueWei;
    const moved = txValueWei > 0n;

    addClaim(trace, {
      id: "transfer_observed",
      question: "Did this transaction move native ETH?",
      status: moved ? "confirmed" : "failed",
      answer: moved
        ? `Yes — ${formatUnits(txValueWei, 18)} ETH was attached to the transaction (from ${txFrom || "unknown"} to ${txToLc ?? "contract creation"}).`
        : "No — the transaction attached 0 ETH. (Internal ETH transfers are not inspected by this check.)",
      evidence: {
        valueWei: txValueWei.toString(),
        valueFormatted: formatUnits(txValueWei, 18),
        from: txFrom || null,
        to: txToLc,
        blockNumber,
      },
      source: rpcSource("eth_getTransactionByHash"),
      retrievedAt: nowIso(),
    });

    if (recipientLc) {
      addClaim(trace, {
        id: "recipient_received",
        question: `Did ${recipientLc} receive native ETH in this transaction?`,
        status: recipientMatched && moved ? "confirmed" : "failed",
        answer:
          recipientMatched && moved
            ? `Yes — ${formatUnits(txValueWei, 18)} ETH was sent to ${recipientLc}.`
            : recipientMatched
              ? `No — the transaction was addressed to ${recipientLc} but attached 0 ETH.`
              : `No — the transaction's top-level recipient is ${txToLc ?? "none (contract creation)"}, not ${recipientLc}.`,
        evidence: { recipient: recipientLc, txTo: txToLc, valueWei: txValueWei.toString(), recipientMatched },
        source: rpcSource("eth_getTransactionByHash"),
        retrievedAt: nowIso(),
      });
    }

    if (hasMin) {
      let minRaw = null;
      let parseError = null;
      try {
        minRaw = parseUnits(String(minAmount), 18);
      } catch (err) {
        parseError = errText(err);
      }
      const threshold = recipientLc ? recipientLc : "the transaction's top-level recipient";
      if (minRaw === null) {
        addClaim(trace, {
          id: "min_amount_received",
          question: `Did at least ${minAmount} ETH reach ${threshold}?`,
          status: "unverifiable",
          answer: `Could not determine — minAmount could not be parsed as ETH (${parseError}).`,
          evidence: { minAmount: String(minAmount), parseError, observedWei: observedRaw.toString() },
          source: rpcSource("eth_getTransactionByHash"),
          retrievedAt: nowIso(),
        });
      } else {
        const enough = observedRaw >= minRaw;
        addClaim(trace, {
          id: "min_amount_received",
          question: `Did at least ${minAmount} ETH reach ${threshold}?`,
          status: enough ? "confirmed" : "failed",
          answer: enough
            ? `Yes — ${formatUnits(observedRaw, 18)} ETH observed, meeting the ${minAmount} ETH minimum.`
            : `No — only ${formatUnits(observedRaw, 18)} ETH observed, below the ${minAmount} ETH minimum.`,
          evidence: { minAmount: String(minAmount), minAmountWei: minRaw.toString(), observedWei: observedRaw.toString(), observedFormatted: formatUnits(observedRaw, 18), recipient: recipientLc, txTo: txToLc },
          source: rpcSource("eth_getTransactionByHash"),
          retrievedAt: nowIso(),
        });
      }
    }
    addLimitation(
      trace,
      "Native-ETH verification checks the top-level transaction value and recipient only. It does not inspect internal transfers, contract execution payouts or bridge messages."
    );
  }

  addLimitation(
    trace,
    "Tracer checks the selected asset and transaction only. A confirmed transfer proves funds moved to the stated address; it does not by itself prove what the payment was for."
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
