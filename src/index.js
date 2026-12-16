// India Open Data: one Cloudflare Worker that serves
//   /        a simple website (ask a question, preview, download CSV/Excel/PDF, API code)
//   /mcp     an MCP server you can add to Claude as a custom connector
//   /api/*   small JSON/CSV endpoints the website uses
// No user data is stored. Catalog searches are cached in memory for a few minutes.

import page from "./page.html";
import { handleMcp } from "./mcp.js";
import { answerQuestion } from "./ask.js";
import { searchCatalog, getRecords, getAllRecords, getAccessInfo, apiSnippets, toCSV } from "./core.js";

const JSON_HEADERS = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };

function filtersFrom(url) {
  const f = {};
  for (const [k, v] of url.searchParams) {
    const m = k.match(/^filters\[(.+)\]$/);
    if (m && v !== "") f[m[1]] = v;
  }
  return f;
}

const safeName = (s) => String(s || "data").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "_").slice(0, 80) || "data";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    try {
      if (path === "/mcp") return handleMcp(request, env);

      if (path === "/" && request.method === "GET") {
        const html = page.replaceAll("{{ORIGIN}}", url.origin);
        return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" } });
      }

      if (path === "/health") {
        return Response.json({
          ok: true,
          data_gov_key: env.DATA_GOV_API_KEY ? "own key" : "public sample key (10 rows per call)",
          gemini: env.GEMINI_API_KEY ? "configured" : "not set (search-only mode)",
        });
      }

      if (path === "/api/ask" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        return Response.json(await answerQuestion(env, body.question), { headers: JSON_HEADERS });
      }

      if (path === "/api/search") {
        const r = await searchCatalog(url.searchParams.get("q"), {
          limit: url.searchParams.get("limit"),
          offset: url.searchParams.get("offset"),
          apiOnly: url.searchParams.get("api_only") === "1",
        });
        return Response.json(r, { headers: JSON_HEADERS });
      }

      let m;
      if ((m = path.match(/^\/api\/dataset\/([\w-]+)$/))) {
        return Response.json(await getAccessInfo(env, m[1]), { headers: JSON_HEADERS });
      }

      if ((m = path.match(/^\/api\/code\/([\w-]+)$/))) {
        return Response.json(apiSnippets(m[1], filtersFrom(url)), { headers: JSON_HEADERS });
      }

      if ((m = path.match(/^\/api\/records\/([\w-]+)$/))) {
        const id = m[1];
        const filters = filtersFrom(url);
        const all = url.searchParams.get("all") === "1";
        const r = all
          ? await getAllRecords(env, id, { filters, maxRows: url.searchParams.get("max") || 20000 })
          : await getRecords(env, id, { filters, limit: url.searchParams.get("limit"), offset: url.searchParams.get("offset") });
        if (url.searchParams.get("format") === "csv") {
          const name = safeName(url.searchParams.get("name") || r.title) + ".csv";
          // BOM so Excel opens Indian-language text correctly.
          return new Response("﻿" + toCSV(r.records, r.fields), {
            headers: { ...JSON_HEADERS, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"` },
          });
        }
        return Response.json(r, { headers: JSON_HEADERS });
      }

      return new Response("Not found", { status: 404 });
    } catch (e) {
      const status = e.code === "NO_API" ? 404 : e.status === 429 ? 429 : 502;
      return Response.json({ error: e.message || String(e) }, { status, headers: JSON_HEADERS });
    }
  },
};

