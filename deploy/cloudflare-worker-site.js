// ANDTRINX main site — its OWN free Cloudflare Worker front door for the site's Render origin.
//
// This is separate from the Tracer front door (deploy/cloudflare-worker.js) and the Sentinel
// front door (deploy/cloudflare-worker-sentinel.js): own Worker, own name, own Render origin.
//
// Why: some networks (including the owner's) drop Render's serving IPs (216.24.57.x), so
// *.onrender.com never loads there even though the service is healthy. Cloudflare's edge is
// reachable, so this Worker forwards every request to the site origin and gives the site and
// its admin a free *.workers.dev address. Free plan, no card, 100,000 requests/day.
//
// Deploy (dashboard, no CLI/npm):
//   dash.cloudflare.com -> Workers & Pages -> Create -> Worker -> name it (e.g. andtrinx-site)
//   -> Deploy -> Edit code -> paste this whole file -> Deploy.
//   URL: https://<worker-name>.<your-subdomain>.workers.dev   (admin: /admin on the same address)
//
// ORIGIN must match the Render service name in render-site.yaml
// (andtrinx-site -> https://andtrinx-site.onrender.com). If you rename the Render service,
// update ORIGIN here too.
//
// It forwards the visitor's real IP in X-Andtrinx-Visitor-IP so the site's admin sign-in rate
// limit works per visitor behind the Worker (the server only trusts that header when
// TRUST_PROXY=1, which render-site.yaml sets). It passes the admin cookie and the custom
// admin header straight through, adds no caching, and keeps no state.

const ORIGIN = "https://andtrinx-site.onrender.com";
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
    // Tell the origin this visitor connected over HTTPS so the admin cookie gets the Secure flag
    // even if a proxy in front of the Worker did not add the header itself.
    headers.set("X-Forwarded-Proto", incoming.protocol.replace(":", ""));

    const init = { method: request.method, headers, redirect: "manual" };
    if (request.method !== "GET" && request.method !== "HEAD") {
      init.body = await request.arrayBuffer();
    }

    let upstream;
    try {
      upstream = await fetch(target.toString(), init);
    } catch (err) {
      const message = err && err.message ? err.message : "unknown error";
      return new Response(`ANDTRINX site front door could not reach the site origin: ${message}\n`, {
        status: 502,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      });
    }
    // Pass status, headers (including Set-Cookie and Retry-After) and body through unchanged,
    // with cache-control forced to no-store so no edge cache keeps the admin API or pages.
    const outHeaders = new Headers(upstream.headers);
    outHeaders.set("cache-control", "no-store");
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: outHeaders });
  },
};
