// Andtrinx Tracer — free Cloudflare Worker front door for the Render demo.
//
// Why: some networks (including the owner's) drop Render's serving IPs (216.24.57.x), so
// *.onrender.com never loads there even though the service is healthy. Cloudflare's edge
// is reachable, so this Worker forwards every request to the Render origin and gives the
// demo a free *.workers.dev address. Free plan, no card, 100,000 requests/day.
//
// Deploy (dashboard, no CLI/npm):
//   dash.cloudflare.com -> Workers & Pages -> Create -> Worker -> name it (e.g. andtrinx-tracer-demo)
//   -> Deploy -> Edit code -> paste this whole file -> Deploy.
//   URL: https://<worker-name>.<your-subdomain>.workers.dev
//
// It forwards the visitor's real IP in X-Andtrinx-Visitor-IP so the demo's per-visitor
// quota still works behind the Worker (the server only trusts that header when
// TRUST_PROXY=1). It does not read, store or modify request bodies or responses.

const ORIGIN = "https://andtrinx-tracer-demo.onrender.com";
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
      return new Response(`Andtrinx front door could not reach the demo origin: ${message}\n`, {
        status: 502,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      });
    }
    // Pass status, headers (including Retry-After) and body through unchanged.
    return upstream;
  },
};
