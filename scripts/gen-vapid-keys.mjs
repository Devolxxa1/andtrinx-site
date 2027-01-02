#!/usr/bin/env node
// Generates a VAPID key pair for Sentinel Web Push (P-256, raw base64url values for Worker secrets).
// Run once: npm run vapid-keys
// Put the output in the sentinel-monitor Worker as plain-text variables / secrets:
//   VAPID_PUBLIC_KEY   (goes to the browser too - not a secret)
//   VAPID_PRIVATE_KEY  (secret - never commit it, never put it in the site)
//   VAPID_SUBJECT      (your contact: mailto:you@example.com or https://your-site)

import { generateKeyPairSync } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");

export function generateVapidKeys() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pub = publicKey.export({ format: "jwk" });
  const priv = privateKey.export({ format: "jwk" });
  const rawPublic = Buffer.concat([Buffer.from([0x04]), Buffer.from(pub.x, "base64url"), Buffer.from(pub.y, "base64url")]);
  const rawPrivate = Buffer.from(priv.d, "base64url");
  return { publicKey: b64url(rawPublic), privateKey: b64url(rawPrivate) };
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const keys = generateVapidKeys();
  console.log("VAPID keys generated. Add these to the sentinel-monitor Worker (Settings -> Variables and Secrets):\n");
  console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
  console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
  console.log("VAPID_SUBJECT=mailto:you@example.com");
  console.log("\nKeep VAPID_PRIVATE_KEY secret. Changing these keys later means every device has to subscribe again.");
}
