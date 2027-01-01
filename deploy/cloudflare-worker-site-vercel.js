// ANDTRINX main site - Cloudflare Worker front door for the Vercel deployment.
//
// Why this file exists: on some networks *.vercel.app (like *.onrender.com) is blocked: the TCP
// connection opens but the HTTPS request hangs, so phones show a blank page / cannot open the site.
// Cloudflare's edge is reachable there, so this Worker forwards every request to the Vercel
// production URL and gives the site its stable *.workers.dev address.
//
// This is a copy of deploy/cloudflare-worker-site.js with ORIGIN changed from the Render service to
// Vercel. Use whichever origin is current: Vercel (this file) is the recommended one because the
// Vercel deployment does not sleep. The old Render/Worker file stays as a fallback.
//
// Deploy (dashboard, no CLI/npm):
//   dash.cloudflare.com -> Workers & Pages -> Create -> Worker -> name it `andtrinxsite` -> Deploy
//   -> Edit code -> replace everything with this whole file -> Deploy.
//   URL: https://andtrinxsite.<your-subdomain>.workers.dev   (admin: /admin on the same address)
//   (Existing Worker named andtrinx-site can be left as a fallback or deleted after the new one works.)
//
// It forwards the visitor's real IP in X-Andtrinx-Visitor-IP so the site's admin sign-in rate
// limit works per visitor (the server only trusts that header when TRUST_PROXY=1; Vercel mode
// sets that automatically). It passes the admin cookie and the custom admin header straight
// through, adds no caching, and keeps no state.

const ORIGIN = "https://andtrinxsite.vercel.app";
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
      return new Response(`ANDTRINX site front door could not reach the Vercel origin: ${message}\n`, {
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
