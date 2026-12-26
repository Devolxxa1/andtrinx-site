// Andtrinx Trace attestation.
//
// Every Trace is hashed and signed with Ed25519. By default a fresh ephemeral
// keypair is generated per process; set ANDRINX_TRACE_PRIVATE_KEY (PKCS8 PEM)
// to keep a stable signing key.
//
// Honest scope: this proves a Trace was not modified after signing and that
// the holder of the private key signed it. It does NOT prove who that key
// belongs to. Binding the key to an on-chain identity (ERC-8004) is a separate
// step and is reported explicitly via signer.identity.

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";

export const ATTESTATION_SCHEME = "andtrinx.attestation/v0.1";

/** Deterministic JSON: object keys sorted recursively, no whitespace. */
export function canonicalize(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((v) => canonicalize(v)).join(",") + "]";
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalize(value[k])).join(",") + "}";
}

/** The exact payload that is hashed and signed: the Trace without its attestation. */
export function tracePayload(trace) {
  const { attestation: _omit, ...rest } = trace;
  return rest;
}

export function traceDigest(trace) {
  return createHash("sha256").update(canonicalize(tracePayload(trace)), "utf8").digest("hex");
}

export function keyFingerprint(publicKey) {
  const der = publicKey.export({ type: "spki", format: "der" });
  return createHash("sha256").update(der).digest("hex");
}

function loadSigningKey(privateKeyPem) {
  const envKey = privateKeyPem ?? process.env.ANDRINX_TRACE_PRIVATE_KEY;
  if (envKey) {
    const pem = envKey.replace(/\\n/g, "\n");
    let privateKey;
    try {
      privateKey = createPrivateKey(pem);
    } catch {
      throw new Error("ANDRINX_TRACE_PRIVATE_KEY is not a valid PKCS8 PEM private key");
    }
    if (privateKey.asymmetricKeyType !== "ed25519") {
      throw new Error("ANDRINX_TRACE_PRIVATE_KEY must be an Ed25519 key");
    }
    return {
      privateKey,
      publicKey: createPublicKey(privateKey),
      keySource: "env",
      identity: process.env.ANDRINX_SIGNER_IDENTITY || "self-signed (key from ANDRINX_TRACE_PRIVATE_KEY; no on-chain identity bound)",
    };
  }
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey,
    publicKey,
    keySource: "ephemeral",
    identity: "self-signed (ephemeral key; no on-chain identity bound)",
  };
}

/**
 * Attach an attestation to a finalized Trace. Returns a new object; does not
 * mutate the input. Pass `privateKeyPem` to override the environment key.
 */
export function attestTrace(trace, { privateKeyPem, signedAt } = {}) {
  if (trace.attestation) throw new Error("trace is already attested");
  const { privateKey, publicKey, keySource, identity } = loadSigningKey(privateKeyPem);
  const payloadHash = traceDigest(trace);
  const signature = sign(null, Buffer.from(canonicalize(tracePayload(trace)), "utf8"), privateKey).toString("base64");
  return {
    ...trace,
    attestation: {
      scheme: ATTESTATION_SCHEME,
      algorithm: "ed25519",
      payloadHash,
      signedAt: signedAt ?? new Date().toISOString(),
      signer: {
        publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
        keyFingerprint: keyFingerprint(publicKey),
        keySource,
        identity,
      },
      signature,
    },
  };
}

/** Verify a Trace's attestation. Returns { valid, reason? }. */
export function verifyAttestation(trace) {
  const att = trace?.attestation;
  if (!att) return { valid: false, reason: "trace has no attestation" };
  if (att.scheme !== ATTESTATION_SCHEME) return { valid: false, reason: `unsupported scheme: ${att.scheme}` };
  if (att.algorithm !== "ed25519") return { valid: false, reason: `unsupported algorithm: ${att.algorithm}` };
  if (!att.signer?.publicKeyPem || !att.signature) return { valid: false, reason: "attestation is missing signer or signature" };
  try {
    const recomputed = traceDigest(trace);
    if (recomputed !== att.payloadHash) return { valid: false, reason: "payload hash does not match trace contents" };
    const publicKey = createPublicKey(att.signer.publicKeyPem);
    if (publicKey.asymmetricKeyType !== "ed25519") return { valid: false, reason: "signer key is not Ed25519" };
    if (keyFingerprint(publicKey) !== att.signer.keyFingerprint) {
      return { valid: false, reason: "signer key fingerprint does not match public key" };
    }
    const ok = verify(
      null,
      Buffer.from(canonicalize(tracePayload(trace)), "utf8"),
      publicKey,
      Buffer.from(att.signature, "base64")
    );
    return ok ? { valid: true } : { valid: false, reason: "signature is invalid" };
  } catch (err) {
    return { valid: false, reason: `could not verify attestation: ${err.message}` };
  }
}
