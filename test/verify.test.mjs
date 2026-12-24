import test from "node:test";
import assert from "node:assert/strict";
import { KNOWN_ADDRESSES, SELECTORS, TRANSFER_TOPIC, padAddress } from "../src/chain.mjs";
import { verifyAttestation } from "../src/tracer/attest.mjs";
import { verifyTransfer } from "../src/tracer/verify.mjs";

const TOKEN = "0x1111111111111111111111111111111111111111";
const SENDER = "0x4444444444444444444444444444444444444444";
const RECIPIENT = "0x2222222222222222222222222222222222222222";
const OTHER = "0x3333333333333333333333333333333333333333";
const NOBODY = "0x9999999999999999999999999999999999999999";
const TXHASH = "0x" + "ab".repeat(32);
const BLOCK_HASH = "0x" + "cd".repeat(32);

const word = (n) => BigInt(n).toString(16).padStart(64, "0");

function encodeString(str) {
  const hex = Buffer.from(str, "utf8").toString("hex").padEnd(64, "0");
  return "0x" + word(32) + word(str.length) + hex;
}

function transferLog({ token = TOKEN, from, to, value, logIndex = 0 }) {
  return {
    address: token,
    topics: [TRANSFER_TOPIC, padAddress(from), padAddress(to)],
    data: "0x" + BigInt(value).toString(16).padStart(64, "0"),
    logIndex: "0x" + logIndex.toString(16),
  };
}

function receipt({ status = "0x1", logs = [], blockNumber = 100 } = {}) {
  return {
    transactionHash: TXHASH,
    status,
    blockNumber: "0x" + blockNumber.toString(16),
    blockHash: BLOCK_HASH,
    from: SENDER,
    to: TOKEN,
    logs,
    gasUsed: "0x5208",
    effectiveGasPrice: "0x3b9aca00",
  };
}

function tx({ to = TOKEN, value = "0x0", from = SENDER } = {}) {
  return { hash: TXHASH, from, to, value };
}

function deps({ receiptValue = receipt(), txValue = tx(), symbol = "MEME", decimals = 6n, throwEthCall = false } = {}) {
  return {
    sign: false,
    getTransactionFn: async () => txValue,
    getTransactionReceiptFn: async () => receiptValue,
    ethCallFn: async (_to, data) => {
      if (throwEthCall) throw new Error("execution reverted");
      if (data === SELECTORS.symbol) return encodeString(symbol);
      if (data === SELECTORS.decimals) return "0x" + word(decimals);
      throw new Error("unexpected eth_call selector");
    },
  };
}

const claim = (trace, id) => trace.claims.find((c) => c.id === id);

test("ERC-20 payment: confirmed tx, transfer, recipient and minimum", async () => {
  const logs = [
    transferLog({ from: SENDER, to: OTHER, value: 5_000_000n, logIndex: 0 }),
    transferLog({ from: SENDER, to: RECIPIENT, value: 12_345_678n, logIndex: 1 }),
    transferLog({ from: SENDER, to: RECIPIENT, value: 1_000_000n, logIndex: 2 }),
    // A different token's Transfer event must be ignored.
    transferLog({ token: OTHER, from: SENDER, to: RECIPIENT, value: 999_000_000n, logIndex: 3 }),
  ];
  const trace = await verifyTransfer(
    { txHash: TXHASH, token: TOKEN, recipient: RECIPIENT, minAmount: "10" },
    deps({ receiptValue: receipt({ logs }) })
  );
  assert.equal(trace.status, "completed");
  assert.deepEqual(trace.summary, { confirmed: 4, failed: 0, unverifiable: 0, pending: 0 });
  assert.equal(claim(trace, "tx_confirmed").status, "confirmed");
  assert.equal(claim(trace, "transfer_observed").status, "confirmed");
  assert.equal(claim(trace, "recipient_received").status, "confirmed");
  assert.equal(claim(trace, "min_amount_received").status, "confirmed");
  const ev = claim(trace, "recipient_received").evidence;
  assert.equal(ev.observedRaw, "13345678");
  assert.equal(ev.observedFormatted, "13.345678");
  assert.equal(ev.matchingTransfers.count, 2);
  assert.equal(ev.allTransfers.count, 3);
  assert.match(claim(trace, "recipient_received").answer, /13\.345678 MEME reached/);
  assert.equal(trace.attestation, undefined);
});

test("ERC-20 signed trace verifies and tampering invalidates it", async () => {
  const logs = [transferLog({ from: SENDER, to: RECIPIENT, value: 2_000_000n })];
  const options = { ...deps({ receiptValue: receipt({ logs }) }), sign: true };
  const trace = await verifyTransfer({ txHash: TXHASH, token: TOKEN, recipient: RECIPIENT, minAmount: "2" }, options);
  assert.ok(trace.attestation);
  assert.deepEqual(verifyAttestation(trace), { valid: true });
  const tampered = structuredClone(trace);
  tampered.claims[2].answer = "tampered";
  assert.equal(verifyAttestation(tampered).valid, false);
});

test("ERC-20: wrong recipient makes recipient and minimum claims fail while transfer is still observed", async () => {
  const logs = [transferLog({ from: SENDER, to: OTHER, value: 5_000_000n })];
  const trace = await verifyTransfer(
    { txHash: TXHASH, token: TOKEN, recipient: NOBODY, minAmount: "10" },
    deps({ receiptValue: receipt({ logs }) })
  );
  assert.equal(claim(trace, "tx_confirmed").status, "confirmed");
  assert.equal(claim(trace, "transfer_observed").status, "confirmed");
  assert.equal(claim(trace, "recipient_received").status, "failed");
  assert.equal(claim(trace, "min_amount_received").status, "failed");
  assert.match(claim(trace, "recipient_received").answer, /No — no MEME Transfer event/);
  assert.match(claim(trace, "min_amount_received").answer, /only 0 MEME observed/);
  assert.equal(trace.status, "completed");
});

test("ERC-20: recipient receives less than the minimum -> recipient confirmed, minimum failed", async () => {
  const logs = [transferLog({ from: SENDER, to: RECIPIENT, value: 5_000_000n })];
  const trace = await verifyTransfer(
    { txHash: TXHASH, token: TOKEN, recipient: RECIPIENT, minAmount: "10" },
    deps({ receiptValue: receipt({ logs }) })
  );
  assert.equal(claim(trace, "recipient_received").status, "confirmed");
  assert.equal(claim(trace, "min_amount_received").status, "failed");
  assert.match(claim(trace, "min_amount_received").answer, /only 5 MEME observed/);
});

test("ERC-20 burn claim: Transfer to dead address is confirmed", async () => {
  const logs = [transferLog({ from: SENDER, to: KNOWN_ADDRESSES.DEAD, value: 1_000_000_000n })];
  const trace = await verifyTransfer(
    { txHash: TXHASH, token: TOKEN, recipient: KNOWN_ADDRESSES.DEAD, minAmount: "1000" },
    deps({ receiptValue: receipt({ logs }), decimals: 6n })
  );
  assert.equal(claim(trace, "recipient_received").status, "confirmed");
  assert.match(claim(trace, "recipient_received").answer, /sent to burn address/);
  assert.match(claim(trace, "recipient_received").answer, /1000 MEME/);
  assert.equal(claim(trace, "min_amount_received").status, "confirmed");
});

test("ERC-20 reverted transaction: every claim fails honestly", async () => {
  const trace = await verifyTransfer(
    { txHash: TXHASH, token: TOKEN, recipient: RECIPIENT, minAmount: "1" },
    deps({ receiptValue: receipt({ status: "0x0", logs: [] }) })
  );
  assert.equal(trace.status, "completed");
  assert.deepEqual(trace.summary, { confirmed: 0, failed: 4, unverifiable: 0, pending: 0 });
  assert.match(claim(trace, "tx_confirmed").answer, /reverted/);
  assert.match(claim(trace, "transfer_observed").answer, /reverted/);
  assert.match(claim(trace, "recipient_received").answer, /reverted/);
  assert.match(claim(trace, "min_amount_received").answer, /reverted/);
});

test("pending / unknown transaction: all claims unverifiable", async () => {
  const trace = await verifyTransfer(
    { txHash: TXHASH, token: TOKEN, recipient: RECIPIENT, minAmount: "1" },
    { ...deps(), sign: false, getTransactionReceiptFn: async () => null, getTransactionFn: async () => null }
  );
  assert.equal(trace.status, "completed");
  assert.deepEqual(trace.summary, { confirmed: 0, failed: 0, unverifiable: 3, pending: 0 });
  assert.equal(claim(trace, "tx_confirmed").status, "unverifiable");
  assert.match(claim(trace, "tx_confirmed").answer, /may be pending/);
  assert.equal(claim(trace, "recipient_received").status, "unverifiable");
  assert.equal(claim(trace, "min_amount_received").status, "unverifiable");
});

test("receipt RPC error: unverifiable, not a crash", async () => {
  const trace = await verifyTransfer(
    { txHash: TXHASH },
    { ...deps(), sign: false, getTransactionReceiptFn: async () => { throw new Error("RPC timeout"); } }
  );
  assert.equal(claim(trace, "tx_confirmed").status, "unverifiable");
  assert.match(claim(trace, "tx_confirmed").answer, /RPC timeout/);
});

test("native ETH payment: confirmed when value, recipient and minimum all match", async () => {
  const trace = await verifyTransfer(
    { txHash: TXHASH, recipient: RECIPIENT, minAmount: "0.05" },
    deps({
      receiptValue: receipt({ logs: [], to: RECIPIENT }),
      txValue: tx({ to: RECIPIENT, value: "0x10a741a46278000" }), // 0.075 ETH
    })
  );
  assert.equal(trace.task, "verify_native_transfer");
  assert.deepEqual(trace.summary, { confirmed: 4, failed: 0, unverifiable: 0, pending: 0 });
  assert.equal(claim(trace, "transfer_observed").status, "confirmed");
  assert.match(claim(trace, "transfer_observed").answer, /0\.075 ETH/);
  assert.equal(claim(trace, "recipient_received").status, "confirmed");
  assert.equal(claim(trace, "min_amount_received").status, "confirmed");
});

test("native ETH: wrong recipient fails recipient and minimum claims", async () => {
  const trace = await verifyTransfer(
    { txHash: TXHASH, recipient: OTHER, minAmount: "0.05" },
    deps({
      receiptValue: receipt({ logs: [], to: RECIPIENT }),
      txValue: tx({ to: RECIPIENT, value: "0x10a741a46278000" }),
    })
  );
  assert.equal(claim(trace, "transfer_observed").status, "confirmed");
  assert.equal(claim(trace, "recipient_received").status, "failed");
  assert.equal(claim(trace, "min_amount_received").status, "failed");
  assert.match(claim(trace, "recipient_received").answer, /top-level recipient is/);
});

test("native ETH: zero-value transaction fails transfer claim", async () => {
  const trace = await verifyTransfer(
    { txHash: TXHASH, recipient: RECIPIENT },
    deps({ receiptValue: receipt({ logs: [], to: RECIPIENT }), txValue: tx({ to: RECIPIENT, value: "0x0" }) })
  );
  assert.equal(claim(trace, "transfer_observed").status, "failed");
  assert.equal(claim(trace, "recipient_received").status, "failed");
});

test("native ETH: missing transaction value leaves transfer claims unverifiable", async () => {
  const trace = await verifyTransfer(
    { txHash: TXHASH, recipient: RECIPIENT, minAmount: "0.05" },
    {
      ...deps({ receiptValue: receipt({ logs: [], to: RECIPIENT }) }),
      getTransactionFn: async () => { throw new Error("tx lookup failed"); },
    }
  );
  assert.equal(claim(trace, "tx_confirmed").status, "confirmed");
  assert.equal(claim(trace, "transfer_observed").status, "unverifiable");
  assert.equal(claim(trace, "recipient_received").status, "unverifiable");
  assert.equal(claim(trace, "min_amount_received").status, "unverifiable");
  assert.match(claim(trace, "transfer_observed").answer, /tx lookup failed/);
});

test("ERC-20 metadata fallback: unreadable symbol/decimals defaults to 18 and adds a limitation", async () => {
  const logs = [transferLog({ from: SENDER, to: RECIPIENT, value: 5_000_000_000_000_000_000n })];
  const trace = await verifyTransfer(
    { txHash: TXHASH, token: TOKEN, recipient: RECIPIENT, minAmount: "5" },
    deps({ receiptValue: receipt({ logs }), throwEthCall: true })
  );
  assert.equal(claim(trace, "recipient_received").status, "confirmed");
  assert.match(claim(trace, "recipient_received").answer, /5 TOKEN/);
  assert.equal(claim(trace, "min_amount_received").status, "confirmed");
  assert.ok(trace.limitations.some((l) => /default 18 decimals/.test(l)));
});

test("excess decimal precision in minAmount becomes an unverifiable claim, not a crash", async () => {
  const logs = [transferLog({ from: SENDER, to: RECIPIENT, value: 1_000_000n })];
  const trace = await verifyTransfer(
    { txHash: TXHASH, token: TOKEN, recipient: RECIPIENT, minAmount: "1.1234567" },
    deps({ receiptValue: receipt({ logs }), decimals: 6n })
  );
  assert.equal(claim(trace, "recipient_received").status, "confirmed");
  assert.equal(claim(trace, "min_amount_received").status, "unverifiable");
  assert.match(claim(trace, "min_amount_received").answer, /could not be parsed/);
});

test("invalid inputs are rejected before any RPC call", async () => {
  const never = async () => { throw new Error("should not be called"); };
  const options = { sign: false, getTransactionFn: never, getTransactionReceiptFn: never, ethCallFn: never };
  await assert.rejects(() => verifyTransfer({ txHash: "0x1234" }, options), /invalid transaction hash/);
  await assert.rejects(() => verifyTransfer({ txHash: TXHASH, recipient: "0xnope" }, options), /invalid recipient/);
  await assert.rejects(() => verifyTransfer({ txHash: TXHASH, token: "0xnope" }, options), /invalid token/);
  await assert.rejects(() => verifyTransfer({ txHash: TXHASH, minAmount: "-1" }, options), /invalid minAmount/);
});
