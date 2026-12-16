// A small, dependency-free MCP server (Streamable HTTP transport, stateless, JSON responses).
// Add it to Claude as a custom connector using the URL  https://<your-worker>/mcp

import { searchCatalog, getRecords, getAccessInfo, apiSnippets } from "./core.js";

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "india-open-data", title: "India Open Data (data.gov.in)", version: "1.0.0" };

const INSTRUCTIONS = `Search and fetch Indian government open data from data.gov.in (the live catalog of ~280,000 resources).
Typical flow: search_datasets -> get_dataset (to see fields, filters and how to access it) -> get_records (with filters).
Many datasets have an API (api_available=true). For those without one, the file download on data.gov.in is gated behind a short form; give the user the page_url.
Always cite the dataset title, publisher and page_url when you use data.`;

const TOOLS = [
  {
    name: "search_datasets",
    title: "Search data.gov.in datasets",
    description:
      "Search the live data.gov.in catalog by keywords (e.g. 'district wise rainfall', 'wheat production state', 'PM-KISAN beneficiaries'). Returns datasets with id, title, publisher, sector, last update, whether an API is available, and the dataset page link. Use short keyword queries, not full sentences.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search keywords" },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
        offset: { type: "integer", minimum: 0, default: 0, description: "For paging through results" },
        api_only: { type: "boolean", default: false, description: "Only return datasets that have an API (so records can be fetched)" },
      },
      required: ["query"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "get_dataset",
    title: "Get dataset details and access info",
    description:
      "Details for one dataset by id: fields (columns), which fields can be filtered, 5 sample records, total record count, and how to get it (API, direct file, or gated download page). Call this before get_records to learn the exact field names.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Dataset id from search_datasets" } },
      required: ["id"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "get_records",
    title: "Fetch records from a dataset",
    description:
      "Fetch rows from an API-enabled dataset. Supports paging (limit/offset), exact-match filters on filterable fields (use field ids from get_dataset, e.g. {\"State\": \"Kerala\", \"Year\": \"2024\"}), and sorting. Returns at most 1000 rows per call (10 if the server is using the public sample key).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Dataset id" },
        filters: { type: "object", additionalProperties: { type: ["string", "number"] }, description: "Field id -> exact value" },
        limit: { type: "integer", minimum: 1, maximum: 1000, default: 100 },
        offset: { type: "integer", minimum: 0, default: 0 },
        sort: { type: "object", additionalProperties: { type: "string", enum: ["asc", "desc"] }, description: "Field id -> asc|desc" },
      },
      required: ["id"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "get_api_code",
    title: "Code to use a dataset's API",
    description:
      "Copy-paste snippets (curl, Python, pandas, JavaScript, R, Excel) for calling the official data.gov.in API for one dataset, optionally with filters. The user needs their own free data.gov.in API key.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        filters: { type: "object", additionalProperties: { type: ["string", "number"] } },
      },
      required: ["id"],
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

async function callTool(env, name, args = {}) {
  switch (name) {
    case "search_datasets":
      return searchCatalog(args.query, { limit: args.limit, offset: args.offset, apiOnly: !!args.api_only });
    case "get_dataset":
      return getAccessInfo(env, String(args.id || ""));
    case "get_records": {
      const r = await getRecords(env, String(args.id || ""), {
        limit: args.limit,
        offset: args.offset,
        filters: args.filters,
        sort: args.sort,
      });
      return { ...r, source: `https://api.data.gov.in/resource/${r.id}` };
    }
    case "get_api_code":
      return apiSnippets(String(args.id || ""), args.filters || {});
    default: {
      const e = new Error(`Unknown tool: ${name}`);
      e.rpc = -32602;
      throw e;
    }
  }
}

async function handleMessage(env, msg) {
  const { id, method, params } = msg || {};
  const isNotification = id === undefined || id === null;
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  const err = (code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

  if (!msg || msg.jsonrpc !== "2.0" || typeof method !== "string") return err(-32600, "Invalid request");
  if (isNotification) return null; // e.g. notifications/initialized

  try {
    switch (method) {
      case "initialize": {
        const asked = params?.protocolVersion;
        return ok({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        });
      }
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: TOOLS });
      case "tools/call": {
        const name = params?.name;
        if (!TOOLS.some((t) => t.name === name)) return err(-32602, `Unknown tool: ${name}`);
        try {
          const result = await callTool(env, name, params?.arguments || {});
          return ok({
            content: [{ type: "text", text: JSON.stringify(result, null, 1) }],
            structuredContent: result,
            isError: false,
          });
        } catch (e) {
          // Tool errors go back to the model so it can recover.
          return ok({ content: [{ type: "text", text: "Error: " + (e.message || String(e)) }], isError: true });
        }
      }
      case "resources/list":
        return ok({ resources: [] });
      case "prompts/list":
        return ok({ prompts: [] });
      default:
        return err(-32601, `Method not found: ${method}`);
    }
  } catch (e) {
    return err(-32603, e.message || "Internal error");
  }
}

export async function handleMcp(request, env) {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS, DELETE",
    "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Authorization",
    "Access-Control-Expose-Headers": "Mcp-Session-Id",
  };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method === "GET" || request.method === "DELETE") {
    // Stateless server: no server-initiated stream, no sessions to delete.
    return new Response("Method Not Allowed", { status: 405, headers: { ...cors, Allow: "POST" } });
  }
  if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: cors });

  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400, headers: cors });
  }

  const batch = Array.isArray(body);
  const replies = (await Promise.all((batch ? body : [body]).map((m) => handleMessage(env, m)))).filter(Boolean);
  if (!replies.length) return new Response(null, { status: 202, headers: cors });
  return Response.json(batch ? replies : replies[0], { headers: cors });
}
