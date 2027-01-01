export default function handler(req, res) {
  res.setHeader("content-type", "application/json");
  res.end(
    JSON.stringify({
      url: req.url,
      originalUrl: req.headers["x-vercel-original-url"] || null,
      matchedPath: req.headers["x-matched-path"] || null,
      rewrite: req.headers["x-vercel-rewrite"] || null,
      headerKeys: Object.keys(req.headers),
    }),
  );
}
