// Shared core: talks to data.gov.in. Used by both the MCP server and the website.
// Nothing here stores user data. Catalog searches are cached briefly in memory.

const SEARCH_URL = "https://www.data.gov.in/backend/dmspublic/v1/resources";
const API_BASE = "https://api.data.gov.in/resource/";
const SITE = "https://www.data.gov.in";
// data.gov.in's public sample key: works, but returns at most 10 records per call.
export const SAMPLE_KEY = "579b464db66ec23bdd000001cdd3946e44ce4aad7209ff7b23ac571b";

const UA = "india-open-data-explorer/1.0";
const cache = new Map(); // key -> { at, value }
const CACHE_MS = 10 * 60 * 1000;

function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = fn().catch((e) => {
    cache.delete(key);
    throw e;
  });
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  return value;
}

const first = (v) => (Array.isArray(v) ? v[0] : v);
const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);

const FORMAT_NAMES = {
  "text/csv": "CSV",
  "application/vnd.ms-excel": "Excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel",
  "text/json": "JSON",
  "application/json": "JSON",
  "text/xml": "XML",
  "application/zip": "ZIP",
};

/** Turn one raw catalog row into a tidy dataset summary. */
export function tidyRow(row) {
  const uuid = first(row.uuid);
  const alias = first(row.node_alias);
  const apiAvailable = String(first(row.is_api_available)) === "1";
  const fileFormat = first(row.file_format);
  const ts = (t) => (t ? new Date(Number(t) * 1000).toISOString().slice(0, 10) : null);
  return {
    id: uuid,
    title: first(row.title),
    catalog: first(row.catalog_title) || null,
    publisher: list(row.ministry_department).concat(list(row.state_department)).filter(Boolean).join(" / ") ||
      first(row.cdos_state_ministry) || null,
    government: first(row.govt_type) || null,
    sector: list(row.sector).join(", ") || null,
    frequency: first(row.frequency) || null,
    note: first(row.note) || null,
    updated: ts(first(row.changed)),
    published: ts(first(row.published_date)),
    api_available: apiAvailable,
    file_format: FORMAT_NAMES[fileFormat] || fileFormat || null,
    file_url: first(row.datafile) || null,
    page_url: alias ? SITE + alias : null,
    access: apiAvailable ? "api" : "file_download_page",
  };
}

/**
 * Search the live data.gov.in catalog (all published resources, API or not).
 * opts: { limit, offset, apiOnly }
 */
export async function searchCatalog(query, opts = {}) {
  const limit = Math.min(Math.max(Number(opts.limit) || 10, 1), 50);
  const offset = Math.max(Number(opts.offset) || 0, 0);
  const q = String(query || "").trim();
  if (!q) throw new Error("Please give some search words, e.g. 'district rainfall'.");
  const extra = opts.apiOnly ? "&filters[is_api_available]=1" : "";
  const url = `${SEARCH_URL}?query=${encodeURIComponent(q)}&limit=${limit}&offset=${offset}&sort[_score]=desc${extra}`;
  const data = await catalogFetch(url);
  let rows = (data?.data?.rows || []).map(tidyRow).filter((r) => r.id && r.title);
  if (opts.apiOnly) rows = rows.filter((r) => r.api_available);
  return { query: q, total_matches: data?.total ?? rows.length, offset, results: rows.slice(0, limit) };
}

function apiKey(env) {
  return (env && env.DATA_GOV_API_KEY) || SAMPLE_KEY;
}

/**
 * Fetch records for an API-enabled dataset.
 * opts: { limit, offset, filters: {Field: value}, sort: {Field: 'asc'|'desc'} }
 */
export async function getRecords(env, id, opts = {}) {
  if (!/^[0-9a-f-]{20,}$/i.test(String(id || ""))) throw new Error("That doesn't look like a dataset id.");
  const usingSample = apiKey(env) === SAMPLE_KEY;
  const maxPerCall = usingSample ? 10 : 1000;
  const limit = Math.min(Math.max(Number(opts.limit) || 100, 1), maxPerCall);
  const offset = Math.max(Number(opts.offset) || 0, 0);
  const params = new URLSearchParams({ "api-key": apiKey(env), format: "json", limit: String(limit), offset: String(offset) });
  for (const [k, v] of Object.entries(opts.filters || {})) {
    if (v !== undefined && v !== null && v !== "") params.append(`filters[${k}]`, String(v));
  }
  for (const [k, v] of Object.entries(opts.sort || {})) params.append(`sort[${k}]`, v === "desc" ? "desc" : "asc");
  const target = API_BASE + encodeURIComponent(id) + "?" + params.toString();
  const get = () => fetch(target, { headers: { "User-Agent": UA, Accept: "application/json" } });
  let res = await get();
  if (res.status === 429) {
    await new Promise((r) => setTimeout(r, 1500));
    res = await get();
  }
  if (res.status === 429) {
    const e = new Error(
      usingSample
        ? "data.gov.in is limiting requests on the shared demo key. The site owner needs to add their own free data.gov.in API key."
        : "data.gov.in is limiting requests right now. Please try again in a minute."
    );
    e.status = 429;
    e.code = "RATE_LIMIT";
    throw e;
  }
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error(`data.gov.in API returned an unreadable answer (HTTP ${res.status}).`);
  }
  if (data.status === "error" || !res.ok) {
    const msg = data.message || `HTTP ${res.status}`;
    if (/meta not found/i.test(msg)) {
      const e = new Error("This dataset has no API on data.gov.in. Use its file download page instead.");
      e.code = "NO_API";
      throw e;
    }
    throw new Error("data.gov.in API error: " + msg);
  }
  const fields = (data.field || []).map((f) => ({ id: f.id, name: f.name, type: f.type }));
  const filterable = (data.field_exposed || []).map((f) => ({ id: f.id, name: f.name, required: !!f.mandatory }));
  return {
    id,
    title: (data.title || "").trim(),
    description: (data.desc || "").trim(),
    publisher: list(data.org).join(" / ") || null,
    sector: list(data.sector).join(", ") || null,
    updated: data.updated_date || null,
    total_records: Number(data.total) || 0,
    offset,
    count: (data.records || []).length,
    fields,
    filterable_fields: filterable,
    records: data.records || [],
    using_sample_key: usingSample,
    note: usingSample ? "Using data.gov.in's public sample key, so at most 10 records per call." : undefined,
  };
}

/** Fetch many records by paging (for downloads). Caps at maxRows. */
export async function getAllRecords(env, id, opts = {}) {
  const maxRows = Math.min(Number(opts.maxRows) || 5000, 20000);
  const firstPage = await getRecords(env, id, { ...opts, offset: 0, limit: 1000 });
  const out = [...firstPage.records];
  const pageSize = firstPage.count || 1;
  let offset = out.length;
  const total = Math.min(firstPage.total_records, maxRows);
  let calls = 1;
  // Cloudflare's free plan allows ~50 outgoing calls per request, so stay under that.
  while (offset < total && firstPage.count > 0 && calls < 40) {
    calls++;
    const page = await getRecords(env, id, { ...opts, offset, limit: 1000 });
    if (!page.records.length) break;
    out.push(...page.records);
    offset += page.records.length;
    if (page.records.length < pageSize) break;
  }
  return { ...firstPage, records: out.slice(0, maxRows), count: Math.min(out.length, maxRows), truncated: firstPage.total_records > out.length };
}

/**
 * Look a dataset up in the catalog by id (uuid). Search by id works because the
 * catalog indexes it; we confirm by exact match.
 */
export async function findDataset(id) {
  const url = `${SEARCH_URL}?filters[uuid]=${encodeURIComponent(id)}&limit=1&offset=0`;
  const data = await catalogFetch(url);
  const row = (data?.data?.rows || [])[0];
  return row ? tidyRow(row) : null;
}

function catalogFetch(url) {
  return cached("s:" + url, async () => {
    const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
    if (!res.ok) throw new Error(`data.gov.in catalog search failed (HTTP ${res.status})`);
    const data = await res.json();
    // Drop the large facet counts; we only need rows and total.
    return { total: data.total, data: { rows: data?.data?.rows || [] } };
  });
}

/**
 * Everything you need to get one dataset: details, how to access it, and whether
 * the direct file is openly downloadable or gated behind data.gov.in's form.
 */
export async function getAccessInfo(env, id) {
  const meta = await findDataset(id);
  let api = null;
  let apiError = null;
  let apiLimited = false;
  if (!meta || meta.api_available) {
    try {
      const r = await getRecords(env, id, { limit: 5 });
      api = { total_records: r.total_records, fields: r.fields, filterable_fields: r.filterable_fields, sample_records: r.records };
    } catch (e) {
      apiError = e.message;
      // A rate limit doesn't mean there's no API: trust the catalog then.
      if (e.code === "RATE_LIMIT" && meta?.api_available) apiLimited = true;
    }
  }
  let file = null;
  if (meta?.file_url) {
    const status = await probeFile(meta.file_url);
    file = {
      url: meta.file_url,
      format: meta.file_format,
      openly_downloadable: status === "open",
      note:
        status === "open"
          ? "Direct download works."
          : "data.gov.in blocks direct downloads of this file. Open the dataset page and use its Download button (it asks for a short form/captcha).",
    };
  }
  return {
    id,
    title: meta?.title || null,
    publisher: meta?.publisher || null,
    sector: meta?.sector || null,
    updated: meta?.updated || null,
    page_url: meta?.page_url || null,
    api_available: !!api || apiLimited,
    api,
    api_error: apiError || undefined,
    file,
    how_to_get_it: apiLimited
      ? "This dataset has an API, but data.gov.in is rate-limiting right now. Try get_records again shortly, or open page_url."
      : api
      ? "Use the API (get_records). Full downloads in CSV/Excel/PDF are available on the website."
      : file?.openly_downloadable
        ? "No API. Download the file directly from file.url."
        : "No API and the file is gated. Open page_url and use the Download button.",
  };
}

async function probeFile(url) {
  try {
    const res = await fetch(url, { method: "HEAD", headers: { "User-Agent": UA, Referer: SITE + "/" } });
    return res.ok ? "open" : "gated";
  } catch {
    return "gated";
  }
}

/** Ready-to-paste code for calling the official data.gov.in API. */
export function apiSnippets(id, filters = {}) {
  const fq = Object.entries(filters)
    .map(([k, v]) => `&filters[${k}]=${encodeURIComponent(v)}`)
    .join("");
  const url = `https://api.data.gov.in/resource/${id}?api-key=YOUR_API_KEY&format=json&limit=100${fq}`;
  const pyParams = Object.entries(filters)
    .map(([k, v]) => `    "filters[${k}]": ${JSON.stringify(String(v))},\n`)
    .join("");
  return {
    get_a_key: "Sign up free at https://www.data.gov.in, then copy your API key from My Account. Replace YOUR_API_KEY below.",
    url,
    curl: `curl "${url}"`,
    python: `import requests

url = "https://api.data.gov.in/resource/${id}"
params = {
    "api-key": "YOUR_API_KEY",
    "format": "json",
    "limit": 100,
    "offset": 0,
${pyParams}}
data = requests.get(url, params=params).json()
print(data["total"], "records in total")
for row in data["records"]:
    print(row)`,
    pandas: `import pandas as pd

url = ("https://api.data.gov.in/resource/${id}"
       "?api-key=YOUR_API_KEY&format=csv&limit=1000${fq}")
df = pd.read_csv(url)
print(df.head())`,
    javascript: `const url = new URL("https://api.data.gov.in/resource/${id}");
url.search = new URLSearchParams({
  "api-key": "YOUR_API_KEY",
  format: "json",
  limit: "100",
${Object.entries(filters)
  .map(([k, v]) => `  "filters[${k}]": ${JSON.stringify(String(v))},\n`)
  .join("")}});
const data = await (await fetch(url)).json();
console.log(data.total, "records");
console.table(data.records);`,
    r: `library(jsonlite)
url <- "${url}"
data <- fromJSON(url)
head(data$records)`,
    excel_power_query: `In Excel: Data > Get Data > From Web, paste:
${url.replace("format=json", "format=csv")}`,
  };
}

/** Convert records to CSV text. */
export function toCSV(records, fields) {
  const cols = fields && fields.length ? fields.map((f) => f.id) : Array.from(new Set(records.flatMap((r) => Object.keys(r))));
  const head = fields && fields.length ? fields.map((f) => f.name || f.id) : cols;
  const esc = (v) => {
    if (v === null || v === undefined) return "";
    const s = typeof v === "object" ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [head.map(esc).join(","), ...records.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\r\n");
}
