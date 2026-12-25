import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeAbiAddress,
  decodeAbiString,
  decodeAbiUint,
  formatUnits,
  isAddress,
  isRpcFailure,
  isTxHash,
  padAddress,
  parseUnits,
  sharePct,
  shortAddress,
} from "../src/chain.mjs";

const word = (n) => BigInt(n).toString(16).padStart(64, "0");

function encodeString(str) {
  const hex = Buffer.from(str, "utf8").toString("hex").padEnd(64, "0");
  return "0x" + word(32) + word(str.length) + hex;
}

test("decodeAbiString decodes dynamic strings", () => {
  assert.equal(decodeAbiString(encodeString("Memoria")), "Memoria");
  assert.equal(decodeAbiString(encodeString("")), "");
});

test("decodeAbiString decodes bytes32 names/symbols", () => {
  const bytes32 = "0x" + Buffer.from("MKR").toString("hex").padEnd(64, "0");
  assert.equal(decodeAbiString(bytes32), "MKR");
});

test("decodeAbiUint / decodeAbiAddress decode first word", () => {
  assert.equal(decodeAbiUint("0x" + word(18)), 18n);
  assert.equal(decodeAbiAddress("0x" + word("0x0000000000000000000000008366a39cc670b4001a1121b8f6a443a643e40951")), "0x8366a39cc670b4001a1121b8f6a443a643e40951");
  assert.throws(() => decodeAbiUint("0x"));
  assert.throws(() => decodeAbiAddress("0x12"));
});

test("formatUnits and parseUnits round-trip common values", () => {
  assert.equal(formatUnits(1_000_000_000_000_000_000n, 18), "1");
  assert.equal(formatUnits(150_000_000_000_000_000n, 18), "0.15");
  assert.equal(formatUnits(1_000_000n, 6), "1");
  assert.equal(formatUnits(0n, 18), "0");
  assert.equal(parseUnits("1", 18), 1_000_000_000_000_000_000n);
  assert.equal(parseUnits("0.15", 18), 150_000_000_000_000_000n);
  assert.equal(parseUnits("123.456789", 6), 123_456_789n);
  assert.equal(parseUnits("0", 18), 0n);
});

test("parseUnits rejects malformed values and excess precision", () => {
  assert.throws(() => parseUnits("-1", 18), /invalid decimal/);
  assert.throws(() => parseUnits("1e18", 18), /invalid decimal/);
  assert.throws(() => parseUnits("abc", 18), /invalid decimal/);
  assert.throws(() => parseUnits("1.1234567", 6), /more than 6 decimal/);
});

test("address / tx validation and formatting helpers", () => {
  assert.equal(isAddress("0x8366a39cc670b4001a1121b8f6a443a643e40951"), true);
  assert.equal(isAddress("0x8366a39cc670b4001a1121b8f6a443a643e4095"), false);
  assert.equal(isAddress("8366a39cc670b4001a1121b8f6a443a643e40951"), false);
  assert.equal(isTxHash("0x" + "ab".repeat(32)), true);
  assert.equal(isTxHash("0x" + "ab".repeat(31)), false);
  assert.equal(padAddress("0xAbCd"), "0x" + "0".repeat(60) + "abcd");
  assert.equal(shortAddress("0x8366a39cc670b4001a1121b8f6a443a643e40951"), "0x8366…0951");
});

test("sharePct computes basis-point-free 4dp shares with BigInt", () => {
  assert.equal(sharePct(1n, 4n), 25);
  assert.equal(sharePct(1n, 3n), 33.3333);
  assert.equal(sharePct(0n, 0n), 0);
  assert.equal(sharePct(4n, 5n), 80);
});

test("isRpcFailure separates RPC/transport errors from contract reverts and empty results", () => {
  for (const msg of [
    "RPC HTTP 429 for eth_call",
    "RPC request failed for eth_call after 5 attempts: RPC HTTP 429 for eth_call",
    "eth_getLogs failed after 7 attempts: Too Many Requests",
    "failed to call backend endpoint",
    "fetch failed",
    "The operation was aborted due to timeout",
    "connect ECONNREFUSED 127.0.0.1:8545",
    "temporarily unavailable",
  ]) {
    assert.equal(isRpcFailure(msg), true, msg);
  }
  for (const msg of ["execution reverted", "empty result", "", null, undefined, "invalid token address"]) {
    assert.equal(isRpcFailure(msg), false, String(msg));
  }
});
