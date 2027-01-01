// Andtrinx Tracer - free Cloudflare Worker front door for the Vercel deployment.
//
// Why this file exists: on some networks *.vercel.app (and *.onrender.com before it) is blocked:
// the TCP connection opens but the HTTPS request hangs, so phones never load the page. Cloudflare's
// edge is reachable there, so this Worker forwards every request to the Tracer Vercel production
// URL and keeps a stable *.workers.dev address.
//
// This is a copy of deploy/cloudflare-worker.js with ORIGIN changed from the Render demo to Vercel.
// deploy/cloudflare-worker.js is left untouched as the Render fallback.
//
// Deploy (dashboard, no CLI/npm):
//   dash.cloudflare.com -> Workers & Pages -> Create -> Worker -> name it `and-tracer-site`
//   -> Deploy -> Edit code -> replace everything with this whole file -> Deploy.
//   URL: https://and-tracer-site.<your-subdomain>.workers.dev   (here: and-tracer-site.devolxxa1.workers.dev)
//   The older Worker `andtrinx-tracer` still forwards to the Render fallback until retired.
//
// It forwards the visitor's real IP in X-Andtrinx-Visitor-IP so the demo's per-visitor
// limits still work behind the Worker (the Tracer server only trusts that header when
// TRUST_PROXY=1, which Vercel mode sets automatically). It passes request bodies and
// responses through unchanged and keeps no state.

const ORIGIN = "https://and-tracer-site.vercel.app";
const VISITOR_HEADER = "X-Andtrinx-Visitor-IP";

export default {
  async fetch(request) {
    const incoming = new URL(request.url);
    const target = new URL(incoming.pathname + incoming.search, ORIGIN);

    const headers = new Headers(request.headers);
    headers.delete("host");
    headers.delete(VISITOR_HEADER);
    const visitor = request.headers.get("CF-Connecting-IP");
    if (visitor) {
      headers.set(VISITOR_HEADER, visitor);
      headers.set("X-Forwarded-For", visitor);
    }

    const init = { method: request.method, headers, redirect: "manual" };
    if (request.method !== "GET" && request.method !== "HEAD") {
      init.body = await request.arrayBuffer();
    }

    let upstream;
    try {
      upstream = await fetch(target.toString(), init);
    } catch (err) {
      const message = err && err.message ? err.message : "unknown error";
      return new Response(`Andtrinx Tracer front door could not reach the Vercel origin: ${message}\n`, {
        status: 502,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      });
    }
    // Pass status, headers (including Retry-After and Set-Cookie) and body through unchanged.
    // Live scans and their JSON responses must never be cached at the edge.
    const outHeaders = new Headers(upstream.headers);
    outHeaders.set("cache-control", "no-store");
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: outHeaders });
  },
};
