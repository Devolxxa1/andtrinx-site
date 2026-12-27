// Andtrinx Sentinel — its OWN free Cloudflare Worker front door for the Sentinel Render demo.
//
// This is separate from the Tracer front door (deploy/cloudflare-worker.js): own Worker, own
// name, own address, own Render origin. Deploying or changing this file must never touch the
// Tracer Worker, and vice versa.
//
// Why: some networks (including the owner's) drop Render's serving IPs (216.24.57.x), so
// *.onrender.com never loads there even though the service is healthy. Cloudflare's edge
// is reachable, so this Worker forwards every request to the Sentinel origin and gives the
// Sentinel demo a free *.workers.dev address. Free plan, no card, 100,000 requests/day.
//
// Deploy (dashboard, no CLI/npm):
//   dash.cloudflare.com -> Workers & Pages -> Create -> Worker -> name it (e.g. andtrinx-sentinel-demo)
//   -> Deploy -> Edit code -> paste this whole file -> Deploy.
//   URL: https://<worker-name>.<your-subdomain>.workers.dev
//
// ORIGIN must match the Sentinel Render service name in render-sentinel.yaml
// (andtrinx-sentinel-demo -> https://andtrinx-sentinel-demo.onrender.com).
//
// It forwards the visitor's real IP in X-Andtrinx-Visitor-IP so the Sentinel demo's per-visitor
// quota still works behind the Worker (the server only trusts that header when TRUST_PROXY=1).
// It does not read, store or modify request bodies or responses.

const ORIGIN = "https://andtrinx-sentinel-demo.onrender.com";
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
      return new Response(`Andtrinx Sentinel front door could not reach the Sentinel demo origin: ${message}\n`, {
        status: 502,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      });
    }
    // Pass status, headers (including Retry-After) and body through unchanged.
    return upstream;
  },
};
