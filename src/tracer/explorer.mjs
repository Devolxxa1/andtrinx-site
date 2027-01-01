// Verified source / ABI lookup for Sentinel (Blockscout v2 API, free, keyless).
//
// Source: https://robinhoodchain.blockscout.com/api/v2/smart-contracts/<address>
// Returns a normalised object instead of throwing, so callers can report an honest
// `unverifiable` claim when the explorer is down, rate-limited or answers garbage.
//
// Nothing here is an audit: it returns the verified contract name, the ABI function
// names and the verified source text. Sentinel only matches documented names and
// access-control modifiers against them (see sentinel.mjs).

import { isAddress } from "../chain.mjs";

export const BLOCKSCOUT_BASE = "https://robinhoodchain.blockscout.com";
// Blockscout sits behind a Cloudflare bot check that answers Node's fetch (OpenSSL
// TLS fingerprint) with an HTTP 403 challenge page, while browsers and PowerShell get
// the JSON. The keyless r.jina.ai reader fetches the same URL and returns the JSON
// body as plain text; it is used only as a fallback when the direct request is
// challenged. The URL in the Trace evidence stays the Blockscout URL.
export const READER_RELAY = "https://r.jina.ai/";

export const VERIFIED_SOURCE_SOURCE = Object.freeze({
  name: "Blockscout (Robinhood Chain)",
  url: `${BLOCKSCOUT_BASE}/api/v2/smart-contracts`,
});

/**
 * Fetch verified source + ABI for one contract from Blockscout.
 *
 * @param {string} address Contract address.
 * @param {object} [options]
 * @param {Function} [options.fetchFn=fetch] Injectable fetch (tests).
 * @param {number} [options.timeoutMs=15000]
 * @param {string} [options.baseUrl]
 * @returns {Promise<{ok:boolean, error?:string, verified?:boolean, notFound?:boolean, isVerifiedFlag?:boolean,
 *   name?:string|null, abi?:Array, functions?:string[], source?:string, proxyType?:string|null,
 *   implementations?:string[], url?:string, verifiedAt?:string|null}>}
 */
export async function fetchVerifiedSource(address, options = {}) {
  const { fetchFn = globalThis.fetch, timeoutMs = 15000, baseUrl = BLOCKSCOUT_BASE } = options;
  if (!isAddress(address)) return { ok: false, error: `invalid address: ${address}` };
  const url = `${baseUrl}/api/v2/smart-contracts/${String(address).toLowerCase()}`;
  if (typeof fetchFn !== "function") return { ok: false, error: "no fetch implementation available", url };

  async function get(target, headers) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const r = await fetchFn(target, { headers, signal: controller.signal });
      let body = "";
      try {
        body = await r.text();
      } catch (err) {
        return { status: r.status, ok: false, text: "", error: `Blockscout response could not be read (${err?.message || err})` };
      }
      return { status: r.status, ok: r.ok, text: body };
    } catch (err) {
      const aborted = err && (err.name === "AbortError" || /abort/i.test(String(err.message || "")));
      return { status: 0, ok: false, text: "", error: aborted ? `Blockscout request timed out after ${timeoutMs} ms` : `Blockscout request failed (${err?.message || err})` };
    } finally {
      clearTimeout(timer);
    }
  }

  const looksLikeChallenge = (r) => r.status === 403 || (!r.ok && /Just a moment|challenge|cloudflare/i.test(r.text || ""));

  let res = await get(url, { accept: "application/json" });
  if (res.status === 0 && res.error) return { ok: false, url, error: res.error };
  if (looksLikeChallenge(res)) {
    // Fallback: fetch the same Blockscout URL through the keyless reader relay.
    const relay = await get(`${READER_RELAY}${url}`, { accept: "text/plain", "x-return-format": "text" });
    if (relay.ok && relay.status === 200) res = relay;
  }
  if (res.status === 0 && res.error) return { ok: false, url, error: res.error };

  if (res.status === 404) {
    // Blockscout answers 404 for addresses it has no contract record for.
    return { ok: true, url, verified: false, notFound: true, isVerifiedFlag: false, name: null, abi: [], functions: [], source: "", proxyType: null, implementations: [], verifiedAt: null };
  }
  if (!res.ok) {
    return { ok: false, url, error: `Blockscout answered HTTP ${res.status}` };
  }

  let data;
  try {
    data = JSON.parse(res.text);
  } catch {
    return { ok: false, url, error: "Blockscout returned unparseable JSON" };
  }
  if (!data || typeof data !== "object") return { ok: false, url, error: "Blockscout returned an unexpected payload" };

  const abi = Array.isArray(data.abi) ? data.abi : [];
  const functions = abi
    .filter((item) => item && item.type === "function" && typeof item.name === "string" && item.name)
    .map((item) => item.name);
  const isVerifiedFlag = data.is_verified === true;
  const source = typeof data.source_code === "string" ? data.source_code : "";
  const implementations = Array.isArray(data.implementations)
    ? data.implementations.map((impl) => (typeof impl === "string" ? impl : impl?.address_hash || impl?.address || null)).filter(Boolean)
    : [];
  const verified = isVerifiedFlag && abi.length > 0 && source.length > 0;

  return {
    ok: true,
    url,
    verified,
    notFound: false,
    isVerifiedFlag,
    name: typeof data.name === "string" && data.name ? data.name : null,
    abi,
    functions,
    source,
    proxyType: data.proxy_type ? String(data.proxy_type) : null,
    implementations,
    compilerVersion: typeof data.compiler_version === "string" ? data.compiler_version : null,
    verifiedAt: typeof data.verified_at === "string" ? data.verified_at : null,
  };
}
