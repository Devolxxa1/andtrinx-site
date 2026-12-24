#!/usr/bin/env node
// Generate an Ed25519 signing key for stable Trace attestations.
// Usage: npm run keygen
// Put the printed private key in ANDRINX_TRACE_PRIVATE_KEY (keep it secret).
// The public key is embedded in every Trace your Tracer signs.

import { generateKeyPairSync } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });
const publicPem = publicKey.export({ type: "spki", format: "pem" });

console.log("# Andtrinx Trace signing key (Ed25519, PKCS8). Keep the private key secret.\n");
console.log("# Private key — set as ANDRINX_TRACE_PRIVATE_KEY (single line with \\n escapes also works):");
console.log(privatePem.trimEnd());
console.log("\n# Public key — embedded in Traces signed with this key:");
console.log(publicPem.trimEnd());
