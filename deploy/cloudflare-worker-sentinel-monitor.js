// Andtrinx Sentinel - hosted watch monitor Worker (Cloudflare Workers, free plan OK).
//
// GENERATED FILE - do not edit by hand. Source:
//   src/tracer/watch-rules.mjs + src/tracer/sentinel-worker.template.js
// Rebuild: npm run build:sentinel-worker
//
// What it does (one Worker, own name: sentinel-monitor):
//   1. Cron Trigger -> env watches (SENTINEL_WATCHES) and every device watch stored in KV are
//      re-checked through the Sentinel API, diffed against their baselines, and a change receipt
//      is recorded when a rule fires. Env watches POST to SENTINEL_ALERT_WEBHOOK; device watches
//      get a Web Push notification on that device (failed pushes retry on the next tick).
//   2. HTTP API (used by the Sentinel page):
//        GET  /api/push/config        { enabled, publicKey }   (no KV needed)
//        POST /api/push/register      { subscription }         -> { deviceId, deviceSecret }
//        GET  /api/push/watches       (device headers)         -> watch list + alert history
//        POST /api/push/watches       { add | remove }         -> add/remove a watch
//        POST /api/push/test          (device headers)         -> send a test notification
//        POST /api/push/unsubscribe   { delete? }              -> stop notifications / delete device
//        GET  /api/watch              env-configured watches + webhook delivery status
//   3. Every other request is forwarded to the Sentinel Vercel origin (front door).
//
// Deploy (dashboard only, no CLI/npm):
//   dash.cloudflare.com -> Workers & Pages -> Create -> Worker -> name it `sentinel-monitor`
//   -> Deploy -> Edit code -> paste this whole file -> Deploy.
//   -> Storage & Databases -> KV -> create namespace `sentinel-watch`
//   -> Worker -> Settings -> Bindings -> KV namespace: variable name SENTINEL_KV -> `sentinel-watch`
//   -> Settings -> Variables and Secrets:
//        VAPID_PUBLIC_KEY       from `npm run vapid-keys` (plain text)
//        VAPID_PRIVATE_KEY      from `npm run vapid-keys` (secret!)
//        VAPID_SUBJECT          mailto:you@example.com (plain text)
//        SENTINEL_WATCHES       (optional) [{"kind":"token","address":"0x...","label":"MEMORIA"}]
//        SENTINEL_ALERT_WEBHOOK (optional) https://discord.com/api/webhooks/... for the whole feed
//        SENTINEL_ORIGIN        (optional) defaults to https://and-sentinel-site.vercel.app
//   -> Settings -> Triggers -> Cron Triggers -> Add: e.g. `*/15 * * * *` (every 15 minutes;
//      every 5 minutes is the fastest sensible setting, every minute is allowed but wasteful).
//   Device watches: first tick stores the baseline (no alert); later ticks alert only on changes.
//   Open the Sentinel page through a Worker/origin that reaches this Worker's /api/push/* paths
//   (same-origin), tap "Watch + alert my device", allow notifications, add watches.
//
// Not an audit, not a safety verdict: every alert is a change receipt with evidence.

// Andtrinx Sentinel - Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID), pure WebCrypto.
//
// No imports, no Node built-ins: shared by the Cloudflare Worker (sentinel-monitor) and tests.
// Requires globalThis.crypto.subtle (Cloudflare Workers and Node >= 20 both have it).
//
// Payload limit: one aes128gcm record, so keep the JSON payload under ~3800 bytes (the monitor
// truncates alert text before calling this). Nothing here talks to the Sentinel API.

const te = new TextEncoder();

export function b64urlEncode(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  for (let i = 0; i < view.length; i++) bin += String.fromCharCode(view[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function b64urlDecode(text) {
  const s = String(text || "").trim().replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw new Error("not base64url");
  const padded = s + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concat(...parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function hmacSha256(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, dataBytes));
}

function splitPublicKey(raw) {
  if (raw.length !== 65 || raw[0] !== 0x04) throw new Error("expected a 65-byte uncompressed P-256 public key");
  return { x: b64urlEncode(raw.slice(1, 33)), y: b64urlEncode(raw.slice(33, 65)) };
}

/** Validate a browser PushSubscription JSON: https endpoint + p256dh (65 bytes) + auth (16 bytes). */
export function validSubscription(sub) {
  if (!sub || typeof sub !== "object") return false;
  if (typeof sub.endpoint !== "string") return false;
  let url;
  try {
    url = new URL(sub.endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (!sub.keys || typeof sub.keys.p256dh !== "string" || typeof sub.keys.auth !== "string") return false;
  try {
    return b64urlDecode(sub.keys.p256dh).length === 65 && b64urlDecode(sub.keys.auth).length === 16;
  } catch {
    return false;
  }
}

/**
 * Encrypt one push message for a browser subscription (RFC 8291, content-coding aes128gcm).
 * Returns { body, salt, localPublicKey } - `body` is what gets POSTed to the push endpoint.
 * `salt` and `ephemeralKeyPair` ({privateKey, publicKey}) are injectable for deterministic tests.
 */
export async function encryptPushPayload({ payload, userPublicKey, userAuthSecret, salt, ephemeralKeyPair }) {
  const plaintext = typeof payload === "string" ? te.encode(payload) : payload;
  if (!plaintext || !plaintext.length) throw new Error("push payload is empty");
  const uaPubRaw = b64urlDecode(userPublicKey);
  const { x, y } = splitPublicKey(uaPubRaw);
  const authSecret = b64urlDecode(userAuthSecret);
  if (authSecret.length !== 16) throw new Error("push auth secret must be 16 bytes");

  const uaKey = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x, y, ext: true }, { name: "ECDH", namedCurve: "P-256" }, false, []);

  let privateKey = ephemeralKeyPair && ephemeralKeyPair.privateKey;
  let publicKey = ephemeralKeyPair && ephemeralKeyPair.publicKey;
  if (!privateKey || !publicKey) {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    privateKey = pair.privateKey;
    publicKey = pair.publicKey;
  }
  const asPubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", publicKey));
  if (asPubRaw.length !== 65) throw new Error("ephemeral public key must be 65 bytes");

  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, privateKey, 256));

  // RFC 8291 section 3.3: combine the ECDH secret with the receiver's auth secret.
  const prkKey = await hmacSha256(authSecret, shared);
  const keyInfo = concat(te.encode("WebPush: info\0"), uaPubRaw, asPubRaw, new Uint8Array([1]));
  const ikm = await hmacSha256(prkKey, keyInfo);

  const saltBytes = salt ?? crypto.getRandomValues(new Uint8Array(16));
  if (saltBytes.length !== 16) throw new Error("salt must be 16 bytes");
  const prk = await hmacSha256(saltBytes, ikm);
  const cek = (await hmacSha256(prk, concat(te.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmacSha256(prk, concat(te.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);

  const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  // Single (last) record: delimiter 0x02 tells the browser this is the end of the message.
  const record = concat(plaintext, new Uint8Array([2]));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, record));

  // aes128gcm header: salt(16) | record size(4, big-endian = 4096) | key id length(1 = 65) | key id (sender public key)
  const header = concat(saltBytes, new Uint8Array([0x00, 0x00, 0x10, 0x00]), new Uint8Array([asPubRaw.length]), asPubRaw);
  return { body: concat(header, ciphertext), salt: saltBytes, localPublicKey: asPubRaw };
}

/**
 * Decrypt an aes128gcm push body with the receiver's private key (verification / tests; the
 * Worker never calls this). `receiverPrivateKey` is a CryptoKey from crypto.subtle.
 */
export async function decryptPushPayload({ body, receiverPrivateKey, userPublicKey, userAuthSecret }) {
  if (!(body instanceof Uint8Array) || body.length < 16 + 4 + 1 + 65 + 17) throw new Error("push body is too short");
  const salt = body.slice(0, 16);
  const idlen = body[20];
  if (idlen !== 65) throw new Error("unexpected key id length");
  const asPubRaw = body.slice(21, 21 + idlen);
  const ciphertext = body.slice(21 + idlen);
  const { x, y } = splitPublicKey(asPubRaw);
  const asKey = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x, y, ext: true }, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: asKey }, receiverPrivateKey, 256));
  const uaPubRaw = b64urlDecode(userPublicKey);
  const authSecret = b64urlDecode(userAuthSecret);
  const prkKey = await hmacSha256(authSecret, shared);
  const ikm = await hmacSha256(prkKey, concat(te.encode("WebPush: info\0"), uaPubRaw, asPubRaw, new Uint8Array([1])));
  const prk = await hmacSha256(salt, ikm);
  const cek = (await hmacSha256(prk, concat(te.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmacSha256(prk, concat(te.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);
  const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["decrypt"]);
  const record = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, ciphertext));
  if (record[record.length - 1] !== 0x02) throw new Error("unexpected record delimiter (expected a single final record)");
  return new TextDecoder().decode(record.slice(0, -1));
}

/**
 * VAPID Authorization header value (RFC 8292): "vapid t=<ES256 JWT>, k=<public key>".
 * Keys are the raw P-256 values: public = 65-byte uncompressed point, private = 32-byte scalar
 * (what `npm run vapid-keys` prints as VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY).
 */
export async function createVapidAuth({ audience, publicKey, privateKey, subject, now = Date.now(), expSeconds = 12 * 3600 }) {
  const pubRaw = b64urlDecode(publicKey);
  const { x, y } = splitPublicKey(pubRaw);
  const dRaw = b64urlDecode(privateKey);
  if (dRaw.length !== 32) throw new Error("VAPID private key must be 32 bytes");
  if (!subject || !/^(mailto:|https:)/.test(subject)) throw new Error("VAPID subject must be a mailto: or https: URL");
  if (!audience || !/^https:\/\//.test(audience)) throw new Error("VAPID audience must be an https origin");
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x, y, d: b64urlEncode(dRaw), ext: true },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  const exp = Math.floor(now / 1000) + Math.min(Math.max(1, expSeconds), 24 * 3600);
  const header = b64urlEncode(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64urlEncode(te.encode(JSON.stringify({ aud: audience, exp, sub: subject })));
  const signingInput = `${header}.${claims}`;
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(signingInput)));
  const jwt = `${signingInput}.${b64urlEncode(signature)}`;
  return `vapid t=${jwt}, k=${b64urlEncode(pubRaw)}`;
}

/**
 * Send one Web Push message. Returns { ok, status?, gone?, error? }; `gone` is true on 404/410
 * (the subscription is dead and should be dropped by the caller).
 */
export async function sendWebPush(subscription, payload, vapid, { fetchFn = globalThis.fetch, ttl = 600, now = Date.now(), topic } = {}) {
  if (!validSubscription(subscription)) return { ok: false, status: null, gone: false, error: "invalid push subscription" };
  if (!vapid || !vapid.publicKey || !vapid.privateKey || !vapid.subject) {
    return { ok: false, status: null, gone: false, error: "VAPID keys are not configured" };
  }
  const endpoint = subscription.endpoint;
  let auth;
  let encrypted;
  try {
    auth = await createVapidAuth({ audience: new URL(endpoint).origin, publicKey: vapid.publicKey, privateKey: vapid.privateKey, subject: vapid.subject, now });
    encrypted = await encryptPushPayload({ payload, userPublicKey: subscription.keys.p256dh, userAuthSecret: subscription.keys.auth });
  } catch (err) {
    return { ok: false, status: null, gone: false, error: err && err.message ? String(err.message) : String(err) };
  }
  const headers = {
    TTL: String(ttl),
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
    Authorization: auth,
    Urgency: "normal",
  };
  if (topic) headers.Topic = String(topic).slice(0, 32);
  try {
    const res = await fetchFn(endpoint, { method: "POST", headers, body: encrypted.body });
    if (res && res.ok) return { ok: true, status: res.status, gone: false };
    const status = res ? res.status : null;
    return {
      ok: false,
      status,
      gone: status === 404 || status === 410,
      error: `push service returned HTTP ${status ?? "error"}`,
    };
  } catch (err) {
    return { ok: false, status: null, gone: false, error: err && err.message ? String(err.message) : String(err) };
  }
}

// =====================================================================================
// Watch rules (src/tracer/watch-rules.mjs)
// =====================================================================================

// Andtrinx Sentinel watch rules — pure, dependency-free (no Node built-ins, no imports).
// Shared by src/tracer/watch.mjs (CLI, Node) and the Cloudflare Worker monitor (built into a
// single self-contained file by scripts/build-sentinel-worker.mjs). Keep this file free of
// Node-only APIs: crypto.randomUUID() is used for alert ids.
//
// Deterministic change detection only: a rule fires only when the baseline and the new Trace
// both have the data it needs; incomplete scans / unavailable sources stay silent. Every change
// is an observation (what changed, with evidence), never a threat/safety verdict.

const nowIso = () => new Date().toISOString();
const errText = (err) => (err?.message ? String(err.message) : String(err));

export function subjectOf(watch) {
  return watch.kind === "wallet" ? `wallet ${watch.wallet} on token ${watch.token}` : `token ${watch.address}`;
}

export function watchTitle(watch) {
  return watch.label ? `${watch.label} (${subjectOf(watch)})` : subjectOf(watch);
}


// ---------- baseline snapshots ----------

/** Compact snapshot of a Trace: claim status + evidence only (what the diff rules read). */
export function snapshotFromTrace(trace) {
  if (!trace || !Array.isArray(trace.claims)) throw new Error("snapshotFromTrace needs a Trace with claims");
  return {
    traceId: trace.traceId,
    task: trace.task,
    subject: trace.subject,
    createdAt: trace.createdAt,
    finalizedAt: trace.finalizedAt ?? null,
    summary: trace.summary ?? null,
    claims: trace.claims.map((c) => ({ id: c.id, status: c.status, evidence: c.evidence ?? null })),
  };
}

// ---------- diff helpers ----------

function claimOf(trace, id) {
  if (!trace || !Array.isArray(trace.claims)) return null;
  return trace.claims.find((c) => c.id === id) ?? null;
}

function statusOf(trace, id) {
  return claimOf(trace, id)?.status ?? null;
}

function evidenceOf(trace, id) {
  return claimOf(trace, id)?.evidence ?? null;
}

function toBig(value) {
  if (typeof value === "bigint") return value;
  if (typeof value === "string" && /^\d+$/.test(value)) {
    try {
      return BigInt(value);
    } catch {
      return null;
    }
  }
  return null;
}

const addrEq = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();

// Verified-source claims that match names. Each maps to a rule + how to read matched names.
const SOURCE_MATCH_RULES = Object.freeze([
  {
    claimId: "source_owner_restricted_functions",
    rule: "restricted_functions_detected",
    label: "Functions with a common access-control modifier",
    names: (ev) =>
      Array.isArray(ev?.restrictedFunctions)
        ? ev.restrictedFunctions.map((f) => `${f.function} (${f.modifier})`)
        : [],
  },
  {
    claimId: "source_mint_function",
    rule: "mint_function_detected",
    label: "Mint-style ABI function(s)",
    names: (ev) => (Array.isArray(ev?.matchedFunctions) ? ev.matchedFunctions : []),
  },
  {
    claimId: "source_blacklist_function",
    rule: "blacklist_function_detected",
    label: "Blacklist-style ABI function(s)",
    names: (ev) => (Array.isArray(ev?.matchedFunctions) ? ev.matchedFunctions : []),
  },
  {
    claimId: "source_pause_function",
    rule: "pause_function_detected",
    label: "Pause-style ABI function(s)",
    names: (ev) => (Array.isArray(ev?.matchedFunctions) ? ev.matchedFunctions : []),
  },
  {
    claimId: "source_fee_or_tax_logic",
    rule: "fee_or_tax_detected",
    label: "Fee/tax identifiers",
    names: (ev) => [
      ...(Array.isArray(ev?.matchedFunctions) ? ev.matchedFunctions : []),
      ...(Array.isArray(ev?.matchedSourceTerms) ? ev.matchedSourceTerms.map((t) => `source term ${t}`) : []),
    ],
  },
]);

// ---------- token diff ----------

/**
 * Deterministic change rules for token_security_check. Returns
 * `[{ rule, claimIds, summary, evidence }]`. Never fires on an incomplete scan or an
 * unavailable Blockscout lookup, and never asserts intent — only observed changes.
 */
export function diffTokenTraces(prev, next) {
  const changes = [];
  const add = (rule, claimIds, summary, evidence) => changes.push({ rule, claimIds, summary, evidence });

  // 1. Contract bytecode disappeared ------------------------------------------------
  if (statusOf(prev, "contract_exists") === "confirmed" && statusOf(next, "contract_exists") === "failed") {
    add("contract_removed", ["contract_exists"], "Contract bytecode is no longer present at this address.", {
      previousCodeSizeBytes: evidenceOf(prev, "contract_exists")?.codeSizeBytes ?? null,
      codeSizeBytes: 0,
    });
  }

  // 2. New mint Transfer events from 0x0 ---------------------------------------------
  const pMint = evidenceOf(prev, "mint_events_observed");
  const nMint = evidenceOf(next, "mint_events_observed");
  if (pMint?.complete === true && nMint?.complete === true && Number.isInteger(pMint.mintCount) && nMint.mintCount > pMint.mintCount) {
    const delta = nMint.mintCount - pMint.mintCount;
    const symbol = nMint.lastMint?.symbol ?? "";
    add(
      "new_mint_events",
      ["mint_events_observed"],
      `${delta} new mint Transfer${delta === 1 ? "" : "s"} from 0x0 observed (mint events ${pMint.mintCount} → ${nMint.mintCount}; total minted ${pMint.totalMintedFormatted ?? "?"} → ${nMint.totalMintedFormatted ?? "?"}${symbol ? ` ${symbol}` : ""}).`,
      {
        previousMintCount: pMint.mintCount,
        mintCount: nMint.mintCount,
        newMintCount: delta,
        previousTotalMintedFormatted: pMint.totalMintedFormatted ?? null,
        totalMintedFormatted: nMint.totalMintedFormatted ?? null,
        largestMint: nMint.largestMint ?? null,
        lastMint: nMint.lastMint ?? null,
      }
    );
  }

  // 3. New OwnershipTransferred events -------------------------------------------------
  const pOwn = evidenceOf(prev, "ownership_transfers");
  const nOwn = evidenceOf(next, "ownership_transfers");
  if (pOwn?.complete === true && nOwn?.complete === true && Number.isInteger(pOwn.count) && nOwn.count > pOwn.count) {
    const delta = nOwn.count - pOwn.count;
    add(
      "ownership_transferred",
      ["ownership_transfers"],
      `${delta} new OwnershipTransferred event${delta === 1 ? "" : "s"} observed (total ${pOwn.count} → ${nOwn.count}).`,
      { previousCount: pOwn.count, count: nOwn.count, newCount: delta, lastEvent: nOwn.lastEvent ?? null, recentEvents: nOwn.recentEvents ?? null }
    );
  }

  // 4. owner() address changed / renounced --------------------------------------------
  const pOwner = evidenceOf(prev, "ownership_active");
  const nOwner = evidenceOf(next, "ownership_active");
  if (pOwner && nOwner && !pOwner.error && !nOwner.error) {
    // A zero-address owner() result means renounced / no active owner, not an address change.
    const before = pOwner.owner && pOwner.renounced !== true ? String(pOwner.owner).toLowerCase() : null;
    const after = nOwner.owner && nOwner.renounced !== true ? String(nOwner.owner).toLowerCase() : null;
    if (before && after && before !== after) {
      add("owner_changed", ["ownership_active"], `owner() address changed from ${before} to ${after}.`, {
        previousOwner: before,
        owner: after,
        renounced: nOwner.renounced === true,
      });
    } else if (before && nOwner.renounced === true) {
      add("owner_changed", ["ownership_active"], `owner() now returns the zero address (was ${before}); ownership appears renounced.`, {
        previousOwner: before,
        owner: null,
        renounced: true,
      });
    } else if (pOwner.renounced === true && after) {
      add("owner_changed", ["ownership_active"], `owner() returned the zero address before; it now returns ${after}.`, {
        previousOwner: null,
        owner: after,
        renounced: false,
      });
    }
  }

  // 5. New Paused / Unpaused events -----------------------------------------------------
  const pPause = evidenceOf(prev, "pause_events_observed");
  const nPause = evidenceOf(next, "pause_events_observed");
  if (pPause?.complete === true && nPause?.complete === true) {
    if (Number.isInteger(pPause.pausedCount) && Number.isInteger(nPause.pausedCount) && nPause.pausedCount > pPause.pausedCount) {
      const delta = nPause.pausedCount - pPause.pausedCount;
      add("pause_event", ["pause_events_observed"], `${delta} new Paused event${delta === 1 ? "" : "s"} observed (Paused count ${pPause.pausedCount} → ${nPause.pausedCount}).`, {
        previousPausedCount: pPause.pausedCount,
        pausedCount: nPause.pausedCount,
        newPausedCount: delta,
        lastPaused: nPause.lastPaused ?? null,
        latestEvent: nPause.latestEvent ?? null,
      });
    }
    if (Number.isInteger(pPause.unpausedCount) && Number.isInteger(nPause.unpausedCount) && nPause.unpausedCount > pPause.unpausedCount) {
      const delta = nPause.unpausedCount - pPause.unpausedCount;
      add("unpause_event", ["pause_events_observed"], `${delta} new Unpaused event${delta === 1 ? "" : "s"} observed (Unpaused count ${pPause.unpausedCount} → ${nPause.unpausedCount}).`, {
        previousUnpausedCount: pPause.unpausedCount,
        unpausedCount: nPause.unpausedCount,
        newUnpausedCount: delta,
        lastUnpaused: nPause.lastUnpaused ?? null,
        latestEvent: nPause.latestEvent ?? null,
      });
    }
  }

  // 6. Verified source / ABI on Blockscout ----------------------------------------------
  const pSrcStatus = statusOf(prev, "verified_source_available");
  const nSrcStatus = statusOf(next, "verified_source_available");
  if (nSrcStatus === "confirmed" && pSrcStatus !== "confirmed") {
    const ev = evidenceOf(next, "verified_source_available") ?? {};
    add(
      "source_verified",
      ["verified_source_available"],
      `Verified source and ABI are now available on Blockscout (contract ${ev.contractName || "unnamed"}, ${ev.abiFunctionCount ?? "?"} ABI function(s)).`,
      {
        previousStatus: pSrcStatus,
        contractName: ev.contractName ?? null,
        abiFunctionCount: ev.abiFunctionCount ?? null,
        sourceChars: ev.sourceChars ?? null,
        compilerVersion: ev.compilerVersion ?? null,
        verifiedAt: ev.verifiedAt ?? null,
      }
    );
  } else if (pSrcStatus === "confirmed" && nSrcStatus === "failed") {
    const ev = evidenceOf(next, "verified_source_available") ?? {};
    add("source_verification_lost", ["verified_source_available"], "Blockscout no longer reports verified source and ABI for this address.", {
      notFound: ev.notFound ?? null,
      error: ev.error ?? null,
    });
  }

  // 7. Proxy now reported -----------------------------------------------------------------
  if (statusOf(next, "proxy_contract") === "confirmed" && statusOf(prev, "proxy_contract") !== "confirmed") {
    const ev = evidenceOf(next, "proxy_contract") ?? {};
    add(
      "proxy_reported",
      ["proxy_contract"],
      `Blockscout now reports this contract as a proxy${ev.proxyType ? ` (${ev.proxyType})` : ""}${Array.isArray(ev.implementations) && ev.implementations.length ? ` with implementation ${ev.implementations.join(", ")}` : ""}.`,
      { previousStatus: statusOf(prev, "proxy_contract"), proxyType: ev.proxyType ?? null, implementations: ev.implementations ?? [], contractName: ev.contractName ?? null }
    );
  }

  // 8. New names matched in verified source / ABI -------------------------------------------
  for (const rule of SOURCE_MATCH_RULES) {
    const nClaim = claimOf(next, rule.claimId);
    if (!nClaim || nClaim.status !== "confirmed") continue;
    const nNames = rule.names(nClaim.evidence);
    const pClaim = claimOf(prev, rule.claimId);
    const pNames = pClaim?.status === "confirmed" ? rule.names(pClaim.evidence) : [];
    const added = nNames.filter((n) => !pNames.includes(n));
    if (!added.length) continue;
    const fresh = pClaim?.status !== "confirmed";
    add(
      rule.rule,
      [rule.claimId],
      fresh
        ? `${rule.label} matched in verified source/ABI: ${added.join(", ")}.`
        : `New ${rule.label.toLowerCase()} matched in verified source/ABI: ${added.join(", ")}.`,
      {
        claimId: rule.claimId,
        previousStatus: pClaim?.status ?? null,
        status: "confirmed",
        matched: nNames,
        added,
        source: "Blockscout verified source/ABI (name match only)",
      }
    );
  }

  return changes;
}

// ---------- wallet diff ----------

/**
 * Deterministic change rules for wallet_approvals. Only fires when both the baseline and
 * the new scan completed; an incomplete scan is never treated as "no change".
 */
export function diffWalletTraces(prev, next) {
  const changes = [];
  const add = (rule, claimIds, summary, evidence) => changes.push({ rule, claimIds, summary, evidence });

  const pScan = evidenceOf(prev, "approval_history_scanned");
  const nScan = evidenceOf(next, "approval_history_scanned");
  if (pScan?.complete !== true || nScan?.complete !== true) return changes;

  // 1. New Approval events emitted by the token for this wallet -------------------------
  const pFound = evidenceOf(prev, "approvals_found");
  const nFound = evidenceOf(next, "approvals_found");
  if (pFound?.complete === true && nFound?.complete === true && Number.isInteger(pFound.approvalEvents) && nFound.approvalEvents > pFound.approvalEvents) {
    const delta = nFound.approvalEvents - pFound.approvalEvents;
    add(
      "new_approval_events",
      ["approvals_found"],
      `${delta} new Approval event${delta === 1 ? "" : "s"} emitted by the token for this wallet (approval events ${pFound.approvalEvents} → ${nFound.approvalEvents}; distinct spenders ${pFound.distinctSpenders} → ${nFound.distinctSpenders}).`,
      {
        previousApprovalEvents: pFound.approvalEvents,
        approvalEvents: nFound.approvalEvents,
        newApprovalEvents: delta,
        distinctSpenders: nFound.distinctSpenders ?? null,
        mostRecentApproval: nFound.mostRecentApproval ?? null,
        recentApprovals: nFound.recentApprovals ?? null,
      }
    );
  }

  // 2. Per-spender current allowance changes ---------------------------------------------
  const pairsOf = (trace) => {
    const ev = evidenceOf(trace, "outstanding_approvals");
    const map = new Map();
    if (Array.isArray(ev?.pairs)) {
      for (const row of ev.pairs) map.set(String(row.spender).toLowerCase(), row);
    }
    return map;
  };
  const prevPairs = pairsOf(prev);
  const nextPairs = pairsOf(next);
  const allowanceView = (row) => ({
    spender: String(row.spender).toLowerCase(),
    lastApprovalBlock: row.lastApprovalBlock ?? null,
    lastApprovalTxHash: row.lastApprovalTxHash ?? null,
    previousAllowanceRaw: row.previousAllowanceRaw ?? null,
    currentAllowanceRaw: row.currentAllowanceRaw ?? null,
    previousAllowanceFormatted: row.previousAllowanceFormatted ?? null,
    currentAllowanceFormatted: row.currentAllowanceFormatted ?? null,
    unlimited: row.unlimited === true,
  });

  for (const [spender, nRow] of nextPairs) {
    if (nRow.readOk !== true) continue;
    const nRaw = toBig(nRow.currentAllowanceRaw) ?? 0n;
    const pRow = prevPairs.get(spender);
    if (!pRow) {
      // Spender did not appear in the baseline history at all.
      if (nRaw > 0n) {
        const unlimited = nRow.unlimited === true;
        add(
          unlimited ? "new_unlimited_approval" : "new_outstanding_approval",
          ["outstanding_approvals", "unlimited_approvals"],
          unlimited
            ? `New unlimited approval to spender ${spender} (allowance ≥ 2^255).`
            : `New outstanding approval to spender ${spender}: ${nRow.currentAllowanceFormatted ?? "?"} (raw ${nRow.currentAllowanceRaw}).`,
          allowanceView({ ...nRow, previousAllowanceRaw: null, previousAllowanceFormatted: null })
        );
      }
      continue;
    }
    if (pRow.readOk !== true) {
      // Previous allowance read failed: cannot tell whether this is new. Still flag a
      // current unlimited allowance that was not confirmed unlimited before? No — without
      // a baseline number a change cannot be asserted. It stays silent.
      continue;
    }
    const pRaw = toBig(pRow.currentAllowanceRaw) ?? 0n;
    if (nRaw <= pRaw) continue;
    const pUnlimited = pRow.unlimited === true;
    const nUnlimited = nRow.unlimited === true;
    if (nUnlimited && !pUnlimited) {
      add(
        "unlimited_approval_granted",
        ["unlimited_approvals"],
        `Approval to spender ${spender} is now unlimited (was ${pRow.currentAllowanceFormatted ?? "raw " + pRow.currentAllowanceRaw}).`,
        allowanceView({ ...nRow, previousAllowanceRaw: pRow.currentAllowanceRaw, previousAllowanceFormatted: pRow.currentAllowanceFormatted ?? null })
      );
    } else if (!nUnlimited) {
      add(
        "allowance_increased",
        ["outstanding_approvals"],
        `Allowance to spender ${spender} increased from ${pRow.currentAllowanceFormatted ?? "raw " + pRow.currentAllowanceRaw} to ${nRow.currentAllowanceFormatted ?? "raw " + nRow.currentAllowanceRaw}.`,
        allowanceView({ ...nRow, previousAllowanceRaw: pRow.currentAllowanceRaw, previousAllowanceFormatted: pRow.currentAllowanceFormatted ?? null })
      );
    }
  }

  return changes;
}

/** Diff a previous baseline (Trace or snapshot) against a new Trace. */
export function diffTraces(prev, next) {
  if (!prev || !next) return { changes: [], statusChanges: [] };
  const statusChanges = [];
  for (const nc of next.claims ?? []) {
    const pc = claimOf(prev, nc.id);
    if (pc && pc.status !== nc.status) statusChanges.push({ id: nc.id, from: pc.status, to: nc.status });
  }
  let changes = [];
  if (next.task === "token_security_check") changes = diffTokenTraces(prev, next);
  else if (next.task === "wallet_approvals") changes = diffWalletTraces(prev, next);
  return { changes, statusChanges };
}

// ---------- alerts ----------

export const ALERT_EVENT = "sentinel.watch.alert";

function hash32(text, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** Stable dedupe key for a change set (non-cryptographic; pure JS so Workers and Node agree). */
export function fingerprintChanges(watch, changes) {
  const text = JSON.stringify({ watch: watch.id, changes: changes.map((c) => ({ rule: c.rule, evidence: c.evidence })) });
  return `${hash32(text, 0x811c9dc5)}${hash32(text, 0x9e3779b9)}${text.length.toString(16)}`;
}

export const CHANGE_RULE_PUBLIC = {
  contract_removed: "Contract bytecode no longer present",
  new_mint_events: "New mint Transfer(s) from 0x0",
  ownership_transferred: "New OwnershipTransferred event(s)",
  owner_changed: "owner() changed",
  pause_event: "New Paused event(s)",
  unpause_event: "New Unpaused event(s)",
  source_verified: "Verified source/ABI now available",
  source_verification_lost: "Verified source/ABI no longer reported",
  proxy_reported: "Proxy now reported by Blockscout",
  restricted_functions_detected: "Access-restricted function names matched",
  mint_function_detected: "Mint-style function name(s) matched",
  blacklist_function_detected: "Blacklist-style function name(s) matched",
  pause_function_detected: "Pause-style function name(s) matched",
  fee_or_tax_detected: "Fee/tax identifiers matched",
  new_approval_events: "New Approval event(s)",
  new_outstanding_approval: "New outstanding approval",
  new_unlimited_approval: "New unlimited approval",
  unlimited_approval_granted: "Approval is now unlimited",
  allowance_increased: "Allowance increased",
};

/** Plain-English text for one alert (also sent as the webhook `text` / `content`). */
export function alertText(watch, alert) {
  const lines = [];
  lines.push(`Sentinel watch: ${watchTitle(watch)}`);
  lines.push(`${alert.changes.length} change${alert.changes.length === 1 ? "" : "s"} since the previous check (${alert.at}):`);
  for (const c of alert.changes) {
    lines.push(`- [${CHANGE_RULE_PUBLIC[c.rule] ?? c.rule}] ${c.summary}`);
  }
  lines.push(`trace: ${alert.traceId} · alert: ${alert.id}`);
  lines.push("This is a change receipt, not an audit or safety verdict. Each line is an observation from the named source; check the evidence before acting.");
  return lines.join("\n");
}

export function newAlertId() {
  const uuid = globalThis.crypto && typeof globalThis.crypto.randomUUID === "function" ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  return `a_${String(uuid).replace(/-/g, "").slice(0, 10)}`;
}

export function buildAlert(watch, trace, changes, at = new Date().toISOString()) {
  const alert = {
    id: newAlertId(),
    at,
    traceId: trace.traceId ?? null,
    traceSummary: trace.summary ?? null,
    fingerprint: fingerprintChanges(watch, changes),
    changes,
    text: "",
    delivered: false,
    deliveredAt: null,
    attempts: 0,
    lastError: null,
  };
  alert.text = alertText(watch, alert);
  return alert;
}

/** Webhook payload for one alert (also used by deliverAlert). */
export function alertPayload(watch, alert) {
  return {
    source: "andtrinx-sentinel-watch",
    event: ALERT_EVENT,
    alertId: alert.id,
    at: alert.at,
    watch: { id: watch.id, kind: watch.kind, label: watch.label || null, subject: subjectOf(watch) },
    traceId: alert.traceId,
    traceSummary: alert.traceSummary ?? null,
    text: alert.text,
    content: alert.text,
    changes: alert.changes,
  };
}

/**
 * POST one alert to a webhook URL. Never throws. 2xx counts as delivered.
 * Generic JSON webhook; `content` is included so a Discord webhook URL works as-is.
 */
export async function deliverAlert(watch, alert, { webhookUrl, fetchFn = globalThis.fetch } = {}) {
  if (!webhookUrl) return { ok: false, skipped: true, error: "no webhook URL configured" };
  if (typeof fetchFn !== "function") return { ok: false, error: "fetch is not available in this Node runtime" };
  try {
    const res = await fetchFn(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(alertPayload(watch, alert)),
    });
    if (res && res.ok) return { ok: true, status: res.status };
    return { ok: false, status: res?.status ?? null, error: `webhook returned HTTP ${res?.status ?? "error"}` };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
}

/** Try to deliver every undelivered alert (optionally for one watch only). */
export async function deliverPendingAlerts(store, { webhookUrl, fetchFn, now = nowIso, watchId = null } = {}) {
  const summary = { configured: !!webhookUrl, attempted: 0, delivered: 0, failed: 0, skipped: !webhookUrl };
  if (!webhookUrl) return summary;
  for (const watch of store.watches) {
    if (watchId && watch.id !== watchId) continue;
    for (const alert of watch.alerts ?? []) {
      if (alert.delivered) continue;
      summary.attempted++;
      const result = await deliverAlert(watch, alert, { webhookUrl, fetchFn });
      alert.attempts = (alert.attempts ?? 0) + 1;
      if (result.ok) {
        alert.delivered = true;
        alert.deliveredAt = now();
        alert.lastError = null;
        summary.delivered++;
      } else {
        alert.lastError = result.error ?? "delivery failed";
        summary.failed++;
      }
    }
  }
  return summary;
}

// =====================================================================================
// Worker glue (src/tracer/sentinel-worker.template.js)
// =====================================================================================

// =====================================================================================
// Worker glue — sentinel front door + hosted watch monitor + per-device Web Push alerts.
// This file is inlined after src/tracer/webpush.mjs and src/tracer/watch-rules.mjs by
// scripts/build-sentinel-worker.mjs.
// =====================================================================================

const DEFAULT_ORIGIN = "https://and-sentinel-site.vercel.app";
const STATE_KEY = "sentinel:watch-state";
const STATE_VERSION = 1;
const DEVICES_KEY = "sentinel:devices";
const DEVICES_VERSION = 1;
const VISITOR_HEADER = "X-Andtrinx-Visitor-IP";
const WORKER_ALERT_LIMIT = 50;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const MAX_DEVICES = 5000;
const MAX_DEVICE_WATCHES = 25;
const MAX_PUSH_PER_DEVICE_TICK = 10;
const PUSH_PAYLOAD_LIMIT = 3600;
const PUSH_ALERT_LIMIT = 20;
const DEVICE_ID_HEADER = "x-sentinel-device-id";
const DEVICE_SECRET_HEADER = "x-sentinel-device-secret";

/** Normalise one watch definition ({kind:"token",address,label?} or {kind:"wallet",wallet,token,label?}). */
function normalizeWatch(item) {
  if (!item || typeof item !== "object") return null;
  const label = typeof item.label === "string" ? item.label.slice(0, 80) : "";
  if (item.kind === "token") {
    if (typeof item.address !== "string" || !ADDRESS_RE.test(item.address)) return null;
    const address = item.address.toLowerCase();
    return { id: `token_${address}`, kind: "token", label, address };
  }
  if (item.kind === "wallet") {
    if (typeof item.wallet !== "string" || !ADDRESS_RE.test(item.wallet)) return null;
    if (typeof item.token !== "string" || !ADDRESS_RE.test(item.token)) return null;
    const wallet = item.wallet.toLowerCase();
    const token = item.token.toLowerCase();
    return { id: `wallet_${wallet}_${token}`, kind: "wallet", label, wallet, token };
  }
  return null;
}

function parseWatches(env) {
  let list;
  try {
    list = JSON.parse(env.SENTINEL_WATCHES);
  } catch {
    throw new Error("SENTINEL_WATCHES is not valid JSON");
  }
  if (!Array.isArray(list)) throw new Error("SENTINEL_WATCHES must be a JSON array");
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const watch = normalizeWatch(item);
    if (!watch || seen.has(watch.id)) continue;
    seen.add(watch.id);
    out.push(watch);
  }
  return out;
}

function freshWatch(w) {
  return { ...w, baseline: null, lastRunAt: null, lastRunStatus: null, lastError: null, lastAlertFingerprint: null, alerts: [] };
}

function watchDef(w) {
  const base = { id: w.id, kind: w.kind, label: w.label || "" };
  if (w.kind === "wallet") return { ...base, wallet: w.wallet, token: w.token };
  return { ...base, address: w.address };
}

function requireKv(env) {
  const kv = env && env.SENTINEL_KV;
  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") {
    throw new Error("SENTINEL_KV binding is missing (create a KV namespace and bind it as SENTINEL_KV)");
  }
  return kv;
}

// Sync the configured watch list (env) with stored state: existing watches keep their
// baseline, alert history and delivery state; new ones start empty; removed ones are dropped.
// An empty/absent SENTINEL_WATCHES keeps whatever is stored (so a typo cannot wipe baselines).
function syncWatches(env, state) {
  const raw = env && env.SENTINEL_WATCHES;
  if (raw === undefined || raw === null || String(raw).trim() === "") return state.watches ?? [];
  const stored = new Map((state.watches ?? []).map((w) => [w.id, w]));
  return parseWatches(env).map((def) => {
    const old = stored.get(def.id);
    if (!old) return freshWatch(def);
    return {
      ...old,
      ...def,
      alerts: Array.isArray(old.alerts) ? old.alerts : [],
    };
  });
}

async function loadState(env) {
  const kv = requireKv(env);
  const raw = await kv.get(STATE_KEY);
  let state = null;
  if (raw) {
    try {
      state = JSON.parse(raw);
    } catch {
      state = null;
    }
  }
  if (!state || typeof state !== "object" || !Array.isArray(state.watches)) {
    state = { version: STATE_VERSION, updatedAt: null, watches: [] };
  }
  return state;
}

async function saveState(env, state) {
  await requireKv(env).put(STATE_KEY, JSON.stringify(state));
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errMessage(err) {
  return err && err.message ? String(err.message) : String(err);
}

function randomHex(bytes) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let out = "";
  for (let i = 0; i < buf.length; i++) out += buf[i].toString(16).padStart(2, "0");
  return out;
}

async function fetchJson(fetchFn, url, init) {
  const res = await fetchFn(url, init);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, ok: !!res.ok, json };
}

/**
 * Run one Sentinel check through the Vercel origin's public job API and return its Trace.
 * POST /api/sentinel/token|wallet -> job (202, or 200 when a finished cached job exists);
 * GET /api/sentinel/jobs/:id -> poll until done|error.
 */
export async function runCheck(origin, watch, { fetchFn = globalThis.fetch, sleep = sleepMs, pollMs = 5000, maxPollMs = 240000 } = {}) {
  const base = String(origin || DEFAULT_ORIGIN).replace(/\/+$/, "");
  const path = watch.kind === "wallet" ? "/api/sentinel/wallet" : "/api/sentinel/token";
  const body = watch.kind === "wallet" ? { wallet: watch.wallet, token: watch.token } : { address: watch.address };
  const first = await fetchJson(fetchFn, base + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (!first.ok && first.status !== 202) throw new Error(`Sentinel API ${path} returned HTTP ${first.status}`);
  let job = first.json;
  if (!job || typeof job !== "object") throw new Error("Sentinel API returned no job");
  if (job.status === "done" && job.trace) return job.trace;
  if (!job.id) throw new Error("Sentinel API returned a job without an id");
  const started = Date.now();
  while (Date.now() - started <= maxPollMs) {
    await sleep(pollMs);
    const poll = await fetchJson(fetchFn, `${base}/api/sentinel/jobs/${encodeURIComponent(job.id)}`, {
      headers: { accept: "application/json" },
    });
    if (!poll.ok) throw new Error(`Sentinel job poll returned HTTP ${poll.status}`);
    job = poll.json;
    if (job && job.status === "done" && job.trace) return job.trace;
    if (job && job.status === "error") throw new Error(job.error || "Sentinel job failed");
  }
  throw new Error(`Sentinel job did not finish within ${Math.round(maxPollMs / 1000)} s`);
}

/** Compare a fresh Trace with the watch's baseline, record an alert if a rule fired and the change is new. */
export function applyTraceToWatch(watch, trace, at = new Date().toISOString()) {
  watch.alerts = Array.isArray(watch.alerts) ? watch.alerts : [];
  // A baseline only diffs against a Trace of the same task; anything else is a fresh baseline.
  const isFirst = !watch.baseline || watch.baseline.task !== trace.task;
  const diff = isFirst ? { changes: [], statusChanges: [] } : diffTraces(watch.baseline, trace);
  let alert = null;
  if (diff.changes.length > 0) {
    const fingerprint = fingerprintChanges(watch, diff.changes);
    if (fingerprint !== watch.lastAlertFingerprint) {
      alert = buildAlert(watch, trace, diff.changes, at);
      watch.lastAlertFingerprint = fingerprint;
      watch.alerts = [...watch.alerts, alert].slice(-WORKER_ALERT_LIMIT);
    }
  }
  watch.baseline = snapshotFromTrace(trace);
  watch.lastRunAt = at;
  watch.lastRunStatus = "ok";
  watch.lastError = null;
  return { isFirst, changes: diff.changes, statusChanges: diff.statusChanges, alert };
}

/**
 * One env-configured tick: re-run every watch in SENTINEL_WATCHES, diff against the stored
 * baseline, save state, deliver pending alerts to SENTINEL_ALERT_WEBHOOK (retried next tick on failure).
 */
export async function runTick(env, { fetchFn = globalThis.fetch, now = () => new Date().toISOString(), sleep = sleepMs, pollMs = 5000, maxPollMs = 240000 } = {}) {
  const origin = (env && env.SENTINEL_ORIGIN) || DEFAULT_ORIGIN;
  const webhookUrl = (env && env.SENTINEL_ALERT_WEBHOOK) || "";
  const state = await loadState(env);
  const watches = syncWatches(env, state);
  const results = [];
  for (const watch of watches) {
    const at = now();
    try {
      const trace = await runCheck(origin, watch, { fetchFn, sleep, pollMs, maxPollMs });
      const applied = applyTraceToWatch(watch, trace, at);
      results.push({
        id: watch.id,
        ok: true,
        first: applied.isFirst,
        changes: applied.changes,
        statusChanges: applied.statusChanges,
        alertId: applied.alert ? applied.alert.id : null,
        traceId: trace.traceId ?? null,
      });
    } catch (err) {
      watch.lastRunAt = at;
      watch.lastRunStatus = "error";
      watch.lastError = errMessage(err);
      results.push({ id: watch.id, ok: false, error: watch.lastError, changes: [], alertId: null });
    }
  }
  const delivery = await deliverPendingAlerts({ watches }, { webhookUrl, fetchFn, now });
  const next = { version: STATE_VERSION, updatedAt: now(), watches };
  await saveState(env, next);
  return { ok: true, at: next.updatedAt, results, delivery };
}

// ---------- per-device push state (KV) ----------

async function loadDevices(env) {
  const kv = requireKv(env);
  const raw = await kv.get(DEVICES_KEY);
  let doc = null;
  if (raw) {
    try {
      doc = JSON.parse(raw);
    } catch {
      doc = null;
    }
  }
  if (!doc || typeof doc !== "object" || typeof doc.devices !== "object" || doc.devices === null || Array.isArray(doc.devices)) {
    doc = { version: DEVICES_VERSION, updatedAt: null, devices: {} };
  }
  return doc;
}

async function saveDevices(env, doc) {
  doc.version = DEVICES_VERSION;
  doc.updatedAt = new Date().toISOString();
  await requireKv(env).put(DEVICES_KEY, JSON.stringify(doc));
}

function deviceWatchesView(device) {
  return (device.watches ?? []).map((w) => ({
    id: w.id,
    kind: w.kind,
    label: w.label || null,
    subject: subjectOf(w),
    baselineAt: (w.baseline && (w.baseline.finalizedAt || w.baseline.createdAt)) || null,
    lastRunAt: w.lastRunAt ?? null,
    lastRunStatus: w.lastRunStatus ?? null,
    lastError: w.lastError ?? null,
    alerts: (w.alerts ?? []).slice(-PUSH_ALERT_LIMIT).reverse().map((a) => ({
      id: a.id,
      at: a.at,
      traceId: a.traceId ?? null,
      changes: a.changes,
      text: a.text,
      pushed: a.pushed === true,
      pushedAt: a.pushedAt ?? null,
      pushError: a.pushError ?? null,
    })),
  }));
}

function pushVapid(env) {
  return {
    publicKey: env && env.VAPID_PUBLIC_KEY ? String(env.VAPID_PUBLIC_KEY) : "",
    privateKey: env && env.VAPID_PRIVATE_KEY ? String(env.VAPID_PRIVATE_KEY) : "",
    subject: env && env.VAPID_SUBJECT ? String(env.VAPID_SUBJECT) : "",
  };
}

function vapidReady(vapid) {
  return !!(vapid.publicKey && vapid.privateKey && vapid.subject);
}

/** JSON payload for one device notification, kept small enough for a single aes128gcm record. */
export function buildPushPayload(watch, alert) {
  const title = `Sentinel watch: ${watch.label || subjectOf(watch)}`;
  let body = String(alert.text || "A watched subject changed.");
  const payload = { title, body, alertId: alert.id ?? null, at: alert.at ?? null, traceId: alert.traceId ?? null, url: "/#watch" };
  let json = JSON.stringify(payload);
  while (json.length > PUSH_PAYLOAD_LIMIT && body.length > 120) {
    body = body.slice(0, Math.max(120, Math.floor(body.length * 0.8))).trimEnd() + "…";
    payload.body = body;
    json = JSON.stringify(payload);
  }
  return json;
}

/**
 * Per-device tick: scan each unique subject once, diff every device's watch against its own
 * baseline, record alerts, and send Web Push notifications to each device's subscription.
 * Failed pushes are retried on the next tick; 404/410 drops the dead subscription.
 */
export async function runPushTick(env, { fetchFn = globalThis.fetch, now = () => new Date().toISOString(), sleep = sleepMs, pollMs = 5000, maxPollMs = 240000, sendPush = sendWebPush } = {}) {
  const origin = (env && env.SENTINEL_ORIGIN) || DEFAULT_ORIGIN;
  const doc = await loadDevices(env);
  const devices = Object.values(doc.devices).filter((d) => d && d.subscription);
  const unique = new Map();
  for (const d of devices) {
    for (const w of d.watches ?? []) {
      if (!unique.has(w.id)) unique.set(w.id, w);
    }
  }
  const scanAt = now();
  const scans = new Map();
  for (const [id, w] of unique) {
    try {
      scans.set(id, { ok: true, trace: await runCheck(origin, w, { fetchFn, sleep, pollMs, maxPollMs }), at: scanAt });
    } catch (err) {
      scans.set(id, { ok: false, error: errMessage(err), at: scanAt });
    }
  }
  const vapid = pushVapid(env);
  const ready = vapidReady(vapid);
  const summary = {
    devices: devices.length,
    subjects: unique.size,
    scansOk: 0,
    scansFailed: 0,
    alerts: 0,
    pushes: { attempted: 0, sent: 0, failed: 0, gone: 0, skipped: !ready },
  };
  const results = [];
  for (const id of scans.keys()) {
    if (scans.get(id).ok) summary.scansOk++;
    else summary.scansFailed++;
  }
  for (const device of devices) {
    const at = now();
    let pushesThisTick = 0;
    for (const watch of device.watches ?? []) {
      watch.alerts = Array.isArray(watch.alerts) ? watch.alerts : [];
      const seen = scans.get(watch.id);
      if (!seen || !seen.ok) {
        watch.lastRunAt = at;
        watch.lastRunStatus = "error";
        watch.lastError = (seen && seen.error) || "no scan result";
        results.push({ device: device.id, watch: watch.id, ok: false, error: watch.lastError });
        continue;
      }
      const applied = applyTraceToWatch(watch, seen.trace, at);
      if (applied.alert) summary.alerts++;
      results.push({
        device: device.id,
        watch: watch.id,
        ok: true,
        first: applied.isFirst,
        changes: applied.changes.length,
        alertId: applied.alert ? applied.alert.id : null,
      });
    }
    // Deliver pending notifications for this device (new alerts + earlier failures).
    if (!device.subscription) continue;
    let subscriptionGone = false;
    for (const watch of device.watches ?? []) {
      for (const alert of watch.alerts ?? []) {
        if (alert.pushed === true || alert.pushGone === true) continue;
        alert.pushed = false;
        if (!ready) {
          alert.pushError = "VAPID keys are not configured";
          continue;
        }
        if (pushesThisTick >= MAX_PUSH_PER_DEVICE_TICK) {
          alert.pushError = "queued for the next tick";
          continue;
        }
        pushesThisTick++;
        summary.pushes.attempted++;
        const res = await sendPush(device.subscription, buildPushPayload(watch, alert), vapid, { fetchFn });
        alert.pushAttempts = (alert.pushAttempts ?? 0) + 1;
        if (res && res.ok) {
          alert.pushed = true;
          alert.pushedAt = now();
          alert.pushError = null;
          summary.pushes.sent++;
        } else {
          alert.pushError = (res && res.error) || "push failed";
          summary.pushes.failed++;
          if (res && res.gone) {
            summary.pushes.gone++;
            subscriptionGone = true;
            device.subscription = null;
            device.subscriptionGoneAt = now();
            alert.pushGone = true;
            break;
          }
        }
      }
      if (subscriptionGone) break;
    }
    if (subscriptionGone) {
      // Do not retry notifications for a dead subscription; the device must re-subscribe.
      for (const watch of device.watches ?? []) {
        for (const alert of watch.alerts ?? []) {
          if (alert.pushed !== true && alert.pushGone !== true) {
            alert.pushGone = true;
            alert.pushError = "push subscription is no longer valid";
          }
        }
      }
    }
  }
  await saveDevices(env, doc);
  return { ok: true, at: doc.updatedAt, summary, results };
}

// ---------- HTTP API for push devices ----------

function jsonRes(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function readJson(request) {
  const text = await request.text();
  if (!text || text.length > 20000) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function authenticate(doc, request) {
  const id = request.headers.get(DEVICE_ID_HEADER);
  const secret = request.headers.get(DEVICE_SECRET_HEADER);
  if (!id || !secret) return { device: null, error: "missing device credentials" };
  const device = doc.devices[id];
  if (!device || typeof device.secret !== "string" || device.secret !== secret) return { device: null, error: "unknown or invalid device credentials" };
  return { device, error: null };
}

async function pushApi(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  if (method === "GET" && path === "/api/push/config") {
    const vapid = pushVapid(env);
    return jsonRes(200, { ok: true, enabled: vapidReady(vapid), publicKey: vapidReady(vapid) ? vapid.publicKey : null });
  }

  let doc;
  try {
    doc = await loadDevices(env);
  } catch (err) {
    return jsonRes(503, { ok: false, error: errMessage(err) });
  }

  if (method === "POST" && path === "/api/push/register") {
    const body = await readJson(request);
    const sub = body && body.subscription;
    if (!validSubscription(sub)) return jsonRes(400, { ok: false, error: "invalid push subscription" });
    const cleanSub = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } };
    // Re-attach a browser subscription to an existing device (re-enabling alerts after a 404/410
    // or a browser subscription rotation): keeps the watches and the device credentials.
    if (body.deviceId && body.deviceSecret) {
      const existing = doc.devices[String(body.deviceId)];
      if (existing && typeof existing.secret === "string" && existing.secret === String(body.deviceSecret)) {
        existing.subscription = cleanSub;
        delete existing.subscriptionGoneAt;
        existing.updatedAt = new Date().toISOString();
        await saveDevices(env, doc);
        return jsonRes(200, {
          ok: true,
          deviceId: existing.id,
          deviceSecret: existing.secret,
          publicKey: env.VAPID_PUBLIC_KEY || null,
          reattached: true,
        });
      }
    }
    if (Object.keys(doc.devices).length >= MAX_DEVICES) {
      return jsonRes(503, { ok: false, error: "device capacity reached. Try again later." });
    }
    const id = `d_${randomHex(8)}`;
    const secret = randomHex(24);
    const at = new Date().toISOString();
    doc.devices[id] = {
      id,
      secret,
      createdAt: at,
      subscription: cleanSub,
      watches: [],
    };
    await saveDevices(env, doc);
    return jsonRes(201, { ok: true, deviceId: id, deviceSecret: secret, publicKey: env.VAPID_PUBLIC_KEY || null });
  }

  const authedPaths = ["/api/push/watches", "/api/push/test", "/api/push/unsubscribe"];
  if (!authedPaths.includes(path)) return jsonRes(404, { ok: false, error: "unknown push endpoint" });
  const auth = authenticate(doc, request);
  if (!auth.device) return jsonRes(401, { ok: false, error: auth.error });
  const device = auth.device;

  if (method === "GET" && path === "/api/push/watches") {
    return jsonRes(200, {
      ok: true,
      deviceId: device.id,
      pushEnabled: !!device.subscription,
      watches: deviceWatchesView(device),
    });
  }

  if (method === "POST" && path === "/api/push/watches") {
    const body = await readJson(request);
    if (!body) return jsonRes(400, { ok: false, error: "invalid JSON body" });
    device.watches = Array.isArray(device.watches) ? device.watches : [];

    if (body.remove === true) {
      device.watches = [];
      await saveDevices(env, doc);
      return jsonRes(200, { ok: true, removed: "all", watches: deviceWatchesView(device) });
    }
    if (typeof body.remove === "string") {
      const before = device.watches.length;
      device.watches = device.watches.filter((w) => w.id !== body.remove);
      await saveDevices(env, doc);
      return jsonRes(200, { ok: true, removed: before - device.watches.length, watches: deviceWatchesView(device) });
    }
    if (body.add !== undefined) {
      const def = normalizeWatch(body.add);
      if (!def) return jsonRes(400, { ok: false, error: "invalid watch: send {kind:\"token\",address} or {kind:\"wallet\",wallet,token}" });
      const existing = device.watches.find((w) => w.id === def.id);
      if (existing) {
        if (def.label) existing.label = def.label;
        await saveDevices(env, doc);
        return jsonRes(200, { ok: true, added: false, watchId: existing.id, watches: deviceWatchesView(device) });
      }
      if (device.watches.length >= MAX_DEVICE_WATCHES) {
        return jsonRes(400, { ok: false, error: `watch limit reached (${MAX_DEVICE_WATCHES} per device)` });
      }
      device.watches.push(freshWatch(def));
      await saveDevices(env, doc);
      return jsonRes(200, { ok: true, added: true, watchId: def.id, watches: deviceWatchesView(device) });
    }
    return jsonRes(400, { ok: false, error: "send {add}, {remove: watchId} or {remove: true}" });
  }

  if (method === "POST" && path === "/api/push/test") {
    const vapid = pushVapid(env);
    if (!vapidReady(vapid)) return jsonRes(503, { ok: false, error: "VAPID keys are not configured on the Worker" });
    if (!device.subscription) return jsonRes(400, { ok: false, error: "this device has no push subscription; enable alerts again" });
    const payload = JSON.stringify({
      title: "Sentinel watch test",
      body: "This device will get a notification when a watched token or wallet changes. Not an audit or safety verdict.",
      test: true,
      url: "/#watch",
    });
    const res = await sendWebPush(device.subscription, payload, vapid, { fetchFn: globalThis.fetch });
    if (res.ok) return jsonRes(200, { ok: true, sent: true });
    if (res.gone) {
      device.subscription = null;
      await saveDevices(env, doc);
    }
    return jsonRes(502, { ok: false, error: res.error || "push failed", gone: !!res.gone });
  }

  if (method === "POST" && path === "/api/push/unsubscribe") {
    const body = await readJson(request);
    if (body && body.delete === true) {
      delete doc.devices[device.id];
      await saveDevices(env, doc);
      return jsonRes(200, { ok: true, deleted: true });
    }
    device.subscription = null;
    await saveDevices(env, doc);
    return jsonRes(200, { ok: true, pushEnabled: false, watches: deviceWatchesView(device) });
  }

  return jsonRes(404, { ok: false, error: "unknown push endpoint" });
}

// ---------- status + front door ----------

async function watchStatusResponse(env) {
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
  try {
    const state = await loadState(env);
    const watches = (state.watches ?? []).map((w) => ({
      id: w.id,
      kind: w.kind,
      label: w.label || null,
      subject: subjectOf(w),
      baselineAt: (w.baseline && (w.baseline.finalizedAt || w.baseline.createdAt)) || null,
      lastRunAt: w.lastRunAt ?? null,
      lastRunStatus: w.lastRunStatus ?? null,
      lastError: w.lastError ?? null,
      alerts: (w.alerts ?? []).map((a) => ({
        id: a.id,
        at: a.at,
        traceId: a.traceId ?? null,
        changes: a.changes,
        text: a.text,
        delivered: a.delivered === true,
        deliveredAt: a.deliveredAt ?? null,
        attempts: a.attempts ?? 0,
      })),
    }));
    return new Response(JSON.stringify({ ok: true, updatedAt: state.updatedAt ?? null, watches }), { status: 200, headers });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: errMessage(err) }), { status: 503, headers });
  }
}

async function proxyToOrigin(request, env) {
  const origin = (env && env.SENTINEL_ORIGIN) || DEFAULT_ORIGIN;
  const incoming = new URL(request.url);
  const target = new URL(incoming.pathname + incoming.search, origin);
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete(VISITOR_HEADER);
  const visitor = request.headers.get("CF-Connecting-IP");
  if (visitor) {
    headers.set(VISITOR_HEADER, visitor);
    headers.set("X-Forwarded-For", visitor);
  }
  const init = { method: request.method, headers, redirect: "manual" };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = await request.arrayBuffer();
  let upstream;
  try {
    upstream = await fetch(target.toString(), init);
  } catch (err) {
    const message = err && err.message ? err.message : "unknown error";
    return new Response(`Andtrinx Sentinel front door could not reach the Vercel origin: ${message}\n`, {
      status: 502,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  const outHeaders = new Headers(upstream.headers);
  outHeaders.set("cache-control", "no-store");
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: outHeaders });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/api/watch") return watchStatusResponse(env);
    if (url.pathname.startsWith("/api/push/")) {
      try {
        return await pushApi(request, env, url);
      } catch (err) {
        return jsonRes(500, { ok: false, error: errMessage(err) });
      }
    }
    return proxyToOrigin(request, env);
  },

  async scheduled(event, env, ctx) {
    try {
      const out = await runTick(env);
      console.log("sentinel-watch tick", JSON.stringify({ at: out.at, results: out.results, delivery: out.delivery }));
    } catch (err) {
      // Missing KV binding or bad SENTINEL_WATCHES: log and let the next tick try again.
      console.error("sentinel-watch tick failed:", errMessage(err));
    }
    try {
      const out = await runPushTick(env);
      console.log("sentinel-push tick", JSON.stringify({ at: out.at, summary: out.summary }));
    } catch (err) {
      console.error("sentinel-push tick failed:", errMessage(err));
    }
  },
};
