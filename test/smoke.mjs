// Offline smoke test: mocks data.gov.in and Gemini, drives the built worker.
// Run: npm test
import assert from "node:assert/strict";

const catalogRow = (uuid, title, api) => ({
  uuid: [uuid], title: [title], node_alias: ["/resource/" + title.toLowerCase().replace(/\W+/g, "-")],
  is_api_available: [api ? "1" : "0"], file_format: ["text/csv"], changed: [1767198952],
  ministry_department: ["Ministry of Jal Shakti"], sector: ["Water Resources"], frequency: ["Daily"],
  datafile: ["https://www.data.gov.in/files/x.csv"],
});
const RAIN = "6c05cd1b-ed59-40c2-bc31-e314f39c6971", DHULE = "280ecdd0-0136-41cb-a82d-2c406a261431";
const records = Array.from({ length: 25 }, (_, i) => ({ State: "Kerala", District: "Ernakulam", Date: `2024-09-${String(i + 1).padStart(2, "0")}`, Year: "2024", Avg_rainfall: i * 1.5 }));
const calls = [];
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  calls.push(url);
  const u = new URL(url);
  if (u.host === "www.data.gov.in" && u.pathname.startsWith("/backend")) {
    if (u.searchParams.get("filters[uuid]") === DHULE) return Response.json({ total: 1, data: { rows: [catalogRow(DHULE, "Rainfall Data of Dhule district July 2025", false)] } });
    if (u.searchParams.get("filters[uuid]") === RAIN) return Response.json({ total: 1, data: { rows: [catalogRow(RAIN, "Daily District-wise Rainfall Data", true)] } });
    return Response.json({ total: 2, data: { rows: [catalogRow(RAIN, "Daily District-wise Rainfall Data", true), catalogRow(DHULE, "Rainfall Data of Dhule district July 2025", false)] } });
  }
  if (u.host === "www.data.gov.in") return new Response("denied", { status: 403 });
  if (u.host === "api.data.gov.in") {
    const id = u.pathname.split("/").pop();
    if (id !== RAIN) return Response.json({ message: "Meta not found", status: "error", records: [] });
    const limit = +u.searchParams.get("limit"), offset = +u.searchParams.get("offset");
    return Response.json({ title: "Daily District-wise Rainfall Data", status: "ok", total: records.length, org: ["NWIC"],
      field: [{ id: "State", name: "State" }, { id: "District", name: "District" }, { id: "Date", name: "Date" }, { id: "Year", name: "Year" }, { id: "Avg_rainfall", name: "Avg_rainfall" }],
      field_exposed: [{ id: "Year", name: "Year", mandatory: true }, { id: "State", name: "State" }],
      records: records.slice(offset, offset + limit) });
  }
  if (u.host === "generativelanguage.googleapis.com") {
    const prompt = JSON.parse(init.body).contents[0].parts[0].text;
    const text = prompt.includes('"queries"') ? JSON.stringify({ queries: ["district rainfall"], not_data_question: false })
      : prompt.includes("ranked_ids") ? JSON.stringify({ ranked_ids: [RAIN, DHULE], best_id: RAIN, filters: { State: "Kerala", Year: "2024" }, why: "Daily district rainfall." })
      : "Ernakulam got rain in September 2024 (from Daily District-wise Rainfall Data).";
    return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
  }
  throw new Error("unexpected fetch " + url);
};

const worker = (await import(new URL("../src/index.js", import.meta.url))).default;
const env = { GEMINI_API_KEY: "test", DATA_GOV_API_KEY: "test" };
const req = (path, init) => worker.fetch(new Request("https://example.workers.dev" + path, init), env);
const rpc = async (method, params, id = 1) => (await req("/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) })).json();

// MCP
const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
assert.equal(init.result.serverInfo.name, "india-open-data");
const note = await req("/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
assert.equal(note.status, 202);
const tl = await rpc("tools/list");
assert.deepEqual(tl.result.tools.map((t) => t.name), ["search_datasets", "get_dataset", "get_records", "get_api_code"]);
const s = await rpc("tools/call", { name: "search_datasets", arguments: { query: "rainfall" } });
assert.equal(s.result.structuredContent.results[0].id, RAIN);
assert.equal(s.result.structuredContent.results[1].access, "file_download_page");
const g = await rpc("tools/call", { name: "get_dataset", arguments: { id: DHULE } });
assert.equal(g.result.structuredContent.api_available, false);
assert.equal(g.result.structuredContent.file.openly_downloadable, false);
const g2 = await rpc("tools/call", { name: "get_dataset", arguments: { id: RAIN } });
assert.equal(g2.result.structuredContent.api.total_records, 25);
const r = await rpc("tools/call", { name: "get_records", arguments: { id: RAIN, filters: { State: "Kerala" }, limit: 5 } });
assert.equal(r.result.structuredContent.count, 5);
assert.ok(calls.some((c) => c.includes("filters%5BState%5D=Kerala") || c.includes("filters[State]=Kerala")));
const bad = await rpc("tools/call", { name: "get_records", arguments: { id: DHULE } });
assert.equal(bad.result.isError, true);
const code = await rpc("tools/call", { name: "get_api_code", arguments: { id: RAIN, filters: { State: "Kerala" } } });
assert.match(code.result.structuredContent.python, /filters\[State\]/);
assert.equal((await rpc("nope")).error.code, -32601);
assert.equal((await req("/mcp")).status, 405);

// Website
const home = await (await req("/")).text();
assert.match(home, /https:\/\/example\.workers\.dev\/mcp/);
const ask = await (await req("/api/ask", { method: "POST", body: JSON.stringify({ question: "rain in kerala 2024" }) })).json();
assert.equal(ask.best_id, RAIN);
assert.equal(ask.preview.records.length, 25);
assert.match(ask.answer, /Ernakulam/);
const csv = await req(`/api/records/${RAIN}?all=1&format=csv&filters[State]=Kerala`);
assert.match(csv.headers.get("content-type"), /text\/csv/);
const csvText = await csv.text();
assert.equal(csvText.trim().split("\r\n").length, 26);
const health = await (await req("/health")).json();
assert.equal(health.gemini, "configured");
// No Gemini key → plain search
const plain = await (await worker.fetch(new Request("https://x.dev/api/ask", { method: "POST", body: JSON.stringify({ question: "rainfall" }) }), {})).json();
assert.equal(plain.ai, false);
assert.equal(plain.datasets.length, 2);
console.log("All smoke tests passed");

// Gemini overloaded on first model → falls back to next model
{
  const realFetch = globalThis.fetch;
  let busy = 0;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.includes("gemini-flash-latest:generateContent")) { busy++; return Response.json({ error: { message: "high demand" } }, { status: 503 }); }
    return realFetch(input, init);
  };
  const r = await (await req("/api/ask", { method: "POST", body: JSON.stringify({ question: "rain in kerala 2024" }) })).json();
  assert.ok(busy >= 1);
  assert.equal(r.best_id, RAIN);
  // All models down → plain search, no error
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.includes("generativelanguage")) return Response.json({ error: { message: "high demand" } }, { status: 503 });
    return realFetch(input, init);
  };
  const r2 = await req("/api/ask", { method: "POST", body: JSON.stringify({ question: "rainfall" }) });
  assert.equal(r2.status, 200);
  const j2 = await r2.json();
  assert.equal(j2.ai, false);
  assert.ok(j2.datasets.length > 0);
  globalThis.fetch = realFetch;
  console.log("Gemini fallback tests passed");
}
