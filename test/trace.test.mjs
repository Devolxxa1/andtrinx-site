import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { attestTrace, canonicalize, traceDigest, verifyAttestation } from "../src/tracer/attest.mjs";
import {
  PROOF_STATUS,
  STATUSES,
  addClaim,
  addLimitation,
  createTrace,
  finalizeTrace,
  isTerminal,
  renderTrace,
} from "../src/tracer/trace.mjs";

function sampleTrace() {
  const trace = createTrace({ task: "inspect_token", subject: "0xabc", subjectType: "token" });
  addClaim(trace, {
    id: "c1",
    question: "Is it real?",
    status: "confirmed",
    answer: "Yes.",
    evidence: { b: 2, a: 1 },
    source: { name: "test" },
    retrievedAt: "2026-01-01T00:00:00.000Z",
  });
  addClaim(trace, {
    id: "c2",
    question: "Is it risky?",
    status: "failed",
    answer: "No — the evidence contradicts it.",
    evidence: null,
    source: { name: "test" },
    retrievedAt: "2026-01-01T00:00:00.000Z",
  });
  addLimitation(trace, "Test limitation.");
  return trace;
}

test("createTrace + addClaim + finalizeTrace summarize statuses", () => {
  const trace = sampleTrace();
  assert.equal(trace.status, "planned");
  finalizeTrace(trace);
  assert.equal(trace.status, "completed");
  assert.deepEqual(trace.summary, { confirmed: 1, failed: 1, unverifiable: 0, pending: 0 });
  assert.equal(isTerminal("confirmed"), true);
  assert.equal(isTerminal("unverifiable"), true);
  assert.equal(isTerminal("attempted"), false);
});

test("trace with pending claims is in_progress, empty trace is not completed", () => {
  const trace = sampleTrace();
  addClaim(trace, {
    id: "c3",
    question: "Still running?",
    status: "attempted",
    answer: "Waiting on a source.",
    source: { name: "test" },
  });
  finalizeTrace(trace);
  assert.equal(trace.status, "in_progress");
  assert.equal(trace.summary.pending, 1);

  const empty = createTrace({ task: "x", subject: "y" });
  finalizeTrace(empty);
  assert.equal(empty.status, "in_progress");
});

test("addClaim rejects invalid status and missing source/answer", () => {
  const trace = createTrace({ task: "x", subject: "y" });
  assert.throws(() => addClaim(trace, { id: "a", question: "q", status: "done", answer: "a", source: { name: "s" } }), /invalid claim status/);
  assert.throws(() => addClaim(trace, { id: "a", question: "q", status: "confirmed", answer: " ", source: { name: "s" } }), /non-empty answer/);
  assert.throws(() => addClaim(trace, { id: "a", question: "q", status: "confirmed", answer: "a" }), /requires a source/);
});

test("canonicalize is key-order independent and deterministic", () => {
  assert.equal(canonicalize({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } }), '{"a":{"c":[3,{"y":2,"z":1}],"d":2},"b":1}');
  assert.equal(canonicalize({ a: undefined, b: null }), '{"b":null}');
});

test("attestTrace signs and verifyAttestation accepts a valid trace", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const trace = sampleTrace();
  finalizeTrace(trace);
  const signed = attestTrace(trace, { privateKeyPem: pem, signedAt: "2026-01-01T00:00:01.000Z" });

  assert.equal(signed.attestation.algorithm, "ed25519");
  assert.equal(signed.attestation.signer.keySource, "env");
  assert.equal(signed.attestation.payloadHash, traceDigest(trace));
  assert.equal(signed.attestation.signer.publicKeyPem, publicKey.export({ type: "spki", format: "pem" }));
  assert.deepEqual(verifyAttestation(signed), { valid: true });
});

test("attestTrace uses an ephemeral key when no key is supplied and does not mutate the input", () => {
  const previous = process.env.ANDRINX_TRACE_PRIVATE_KEY;
  delete process.env.ANDRINX_TRACE_PRIVATE_KEY;
  try {
    const trace = sampleTrace();
    finalizeTrace(trace);
    const before = JSON.stringify(trace);
    const signed = attestTrace(trace);
    assert.equal(JSON.stringify(trace), before);
    assert.equal(signed.attestation.signer.keySource, "ephemeral");
    assert.match(signed.attestation.signer.identity, /no on-chain identity bound/);
    assert.deepEqual(verifyAttestation(signed), { valid: true });
  } finally {
    if (previous !== undefined) process.env.ANDRINX_TRACE_PRIVATE_KEY = previous;
  }
});

test("tampering with any trace field invalidates the attestation", () => {
  const trace = sampleTrace();
  finalizeTrace(trace);
  const signed = attestTrace(trace);
  const tampered = structuredClone(signed);
  tampered.claims[0].answer = "No.";
  assert.equal(verifyAttestation(tampered).valid, false);
  assert.match(verifyAttestation(tampered).reason, /payload hash/);

  const tampered2 = structuredClone(signed);
  tampered2.claims[1].status = "confirmed";
  assert.equal(verifyAttestation(tampered2).valid, false);
});

test("bad signature, missing attestation, unsupported scheme are rejected", () => {
  const trace = sampleTrace();
  finalizeTrace(trace);
  const signed = attestTrace(trace);

  const badSig = structuredClone(signed);
  badSig.attestation.signature = Buffer.from("not a signature").toString("base64");
  assert.equal(verifyAttestation(badSig).valid, false);

  assert.equal(verifyAttestation(trace).valid, false);
  assert.match(verifyAttestation(trace).reason, /no attestation/);

  const badScheme = structuredClone(signed);
  badScheme.attestation.scheme = "something-else";
  assert.equal(verifyAttestation(badScheme).valid, false);

  const badFingerprint = structuredClone(signed);
  badFingerprint.attestation.signer.keyFingerprint = "00".repeat(32);
  assert.equal(verifyAttestation(badFingerprint).valid, false);
});

test("attestTrace refuses to double-attest", () => {
  const trace = sampleTrace();
  finalizeTrace(trace);
  const signed = attestTrace(trace);
  assert.throws(() => attestTrace(signed), /already attested/);
});

test("renderTrace shows statuses, attestation and limitations", () => {
  const trace = sampleTrace();
  finalizeTrace(trace);
  const unsigned = renderTrace(trace);
  assert.match(unsigned, /ANDTRINX TRACE/);
  assert.match(unsigned, /attestation: none/);
  assert.match(unsigned, /\[failed\] c2/);
  assert.match(unsigned, /Test limitation/);

  const signed = attestTrace(trace);
  const rendered = renderTrace(signed);
  assert.match(rendered, /attestation: ed25519/);
  assert.match(rendered, /no on-chain identity bound/);
});

test("PROOF_STATUS maps the ecosystem vocabulary onto valid v0.1 Trace statuses", () => {
  assert.deepEqual(Object.keys(PROOF_STATUS), ["VERIFIED", "FAILED", "UNVERIFIED", "UNAVAILABLE"]);
  for (const value of Object.values(PROOF_STATUS)) assert.ok(STATUSES.includes(value), value);
  assert.equal(PROOF_STATUS.VERIFIED, "confirmed");
  assert.equal(PROOF_STATUS.FAILED, "failed");
  assert.equal(PROOF_STATUS.UNVERIFIED, "unverifiable");
  // UNAVAILABLE is folded into unverifiable in v0.1, never into failed.
  assert.equal(PROOF_STATUS.UNAVAILABLE, "unverifiable");
});
