// Node server for hosts like Render: wraps the same handler the Cloudflare Worker uses.
// Start with: npm start   (Render sets PORT automatically)
import http from "node:http";
import worker from "./src/index.js";

const env = {
  DATA_GOV_API_KEY: process.env.DATA_GOV_API_KEY || process.env.DATA_GOV_IN_API_KEY,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  GEMINI_MODEL: process.env.GEMINI_MODEL || "gemini-flash-latest",
};
const port = Number(process.env.PORT) || 8787;

http
  .createServer(async (req, res) => {
    try {
      const proto = req.headers["x-forwarded-proto"] || "http";
      const url = `${proto}://${req.headers.host}${req.url}`;
      const hasBody = !["GET", "HEAD"].includes(req.method);
      const chunks = [];
      if (hasBody) for await (const c of req) chunks.push(c);
      const request = new Request(url, {
        method: req.method,
        headers: Object.entries(req.headers).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, x]) : [[k, v]])),
        body: hasBody && chunks.length ? Buffer.concat(chunks) : undefined,
      });
      const response = await worker.fetch(request, env);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("Server error: " + (e.message || e));
    }
  })
  .listen(port, () => console.log(`India Open Data running on port ${port}`));
