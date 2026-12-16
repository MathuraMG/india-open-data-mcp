// Plain-language questions for the website, answered with Gemini + live data.gov.in data.
// The question is sent to Google's Gemini API to understand it; nothing is stored.

import { searchCatalog, getRecords } from "./core.js";

// Try the configured model, then lighter/older ones if it's busy or unavailable.
function modelList(env) {
  const first = env.GEMINI_MODEL || "gemini-flash-latest";
  return [...new Set([first, "gemini-flash-latest", "gemini-flash-lite-latest", "gemini-2.5-flash", "gemini-2.5-flash-lite"])];
}

async function gemini(env, prompt, json = true) {
  let lastErr;
  for (const model of modelList(env)) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.2, ...(json ? { responseMimeType: "application/json" } : {}) },
      }),
    }).catch((e) => ({ ok: false, status: 0, json: async () => ({ error: { message: e.message } }) }));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || `HTTP ${res.status}`;
      lastErr = new Error(res.status === 429 || res.status === 503 ? "The AI helper is busy right now." : "AI helper error: " + msg);
      lastErr.status = res.status;
      // Busy, missing or overloaded model: try the next one. Bad key etc.: stop.
      if ([0, 404, 429, 500, 503].includes(res.status)) continue;
      throw lastErr;
    }
    const text = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
    if (!json) return text;
    try {
      return JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
    } catch {
      return {};
    }
  }
  throw lastErr || new Error("AI helper unavailable");
}

const clip = (s, n) => (s && s.length > n ? s.slice(0, n) + "…" : s);

export async function answerQuestion(env, question) {
  question = String(question || "").trim().slice(0, 500);
  if (!question) throw new Error("Please type a question.");

  // Without a Gemini key, behave like a plain search box.
  if (!env.GEMINI_API_KEY) {
    const r = await searchCatalog(question, { limit: 10 });
    return { question, answer: null, ai: false, datasets: r.results };
  }

  // 1) Turn the question into catalog search keywords. If the AI is down, fall back to plain search.
  let plan;
  try {
    plan = await gemini(
    env,
    `You help people find Indian government open data on data.gov.in.
Question: ${JSON.stringify(question)}
Return JSON: {"queries": [1 to 3 short keyword searches, most specific first, e.g. "district wise rainfall", "rice production state"], "not_data_question": true|false}
Keyword searches should name the topic and geography/granularity words that dataset titles would use. No years unless essential.`
    );
  } catch (e) {
    const r = await searchCatalog(question, { limit: 10 });
    return { question, ai: false, answer: e.message + " Here are matching datasets from a plain search; open one to see and download the data.", datasets: r.results };
  }
  if (plan.not_data_question) {
    return { question, ai: true, answer: "I can only help find Indian government open data. Try asking about a topic, place or year.", datasets: [] };
  }
  const queries = (Array.isArray(plan.queries) && plan.queries.length ? plan.queries : [question]).slice(0, 3);

  // 2) Search the live catalog for each and merge.
  const seen = new Map();
  const results = await Promise.all(queries.map((q) => searchCatalog(q, { limit: 8 }).catch(() => ({ results: [] }))));
  for (const r of results) for (const d of r.results) if (!seen.has(d.id)) seen.set(d.id, d);
  const candidates = [...seen.values()].slice(0, 15);
  if (!candidates.length) {
    return { question, ai: true, queries, answer: "I couldn't find a matching dataset on data.gov.in. Try different words.", datasets: [] };
  }

  // 3) Peek at the top API datasets so the AI can pick the best one and the right filters.
  const apiOnes = candidates.filter((d) => d.api_available).slice(0, 3);
  const peeks = await Promise.all(
    apiOnes.map((d) =>
      getRecords(env, d.id, { limit: 3 })
        .then((r) => ({ id: d.id, total_records: r.total_records, fields: r.fields.map((f) => f.id), filterable: r.filterable_fields.map((f) => f.id), sample: r.records }))
        .catch(() => null)
    )
  );
  const peekById = Object.fromEntries(peeks.filter(Boolean).map((p) => [p.id, p]));

  const choice = await gemini(
    env,
    `Question: ${JSON.stringify(question)}
Candidate datasets from data.gov.in (JSON):
${JSON.stringify(
  candidates.map((d) => ({ id: d.id, title: d.title, publisher: clip(d.publisher, 80), updated: d.updated, api: d.api_available, ...(peekById[d.id] || {}) })),
  null,
  0
).slice(0, 14000)}
Pick the dataset that best answers the question. Prefer ones with api=true and a "sample". If it has filterable fields, choose exact filter values that match the question (use the value spelling seen in the sample, e.g. "Kerala").
Return JSON: {"ranked_ids": [ids most relevant first, up to 8], "best_id": "id or null", "filters": {"FieldId": "value"}, "why": "one short sentence"}`
  ).catch(() => ({ best_id: apiOnes[0]?.id || null, filters: {} }));

  const ranked = Array.isArray(choice.ranked_ids) ? choice.ranked_ids.filter((id) => seen.has(id)) : [];
  const ordered = [...ranked.map((id) => seen.get(id)), ...candidates.filter((d) => !ranked.includes(d.id))];
  const best = seen.get(choice.best_id) || null;
  const filters = choice.filters && typeof choice.filters === "object" ? choice.filters : {};

  // 4) Fetch matching rows from the best dataset and summarise them.
  let preview = null;
  if (best?.api_available) {
    let r = await getRecords(env, best.id, { limit: 100, filters }).catch(() => null);
    let usedFilters = filters;
    if (r && r.total_records === 0 && Object.keys(filters).length) {
      r = await getRecords(env, best.id, { limit: 100 }).catch(() => null);
      usedFilters = {};
    }
    if (r) preview = { id: best.id, title: best.title, filters: usedFilters, total_records: r.total_records, fields: r.fields, records: r.records, using_sample_key: r.using_sample_key };
  }

  let answer;
  if (preview && preview.records.length) {
    answer = await gemini(
      env,
      `Answer the question in 2 to 4 plain sentences for a non-expert, using ONLY the data below. Say which dataset it came from. If the rows shown are only part of the data (shown ${preview.records.length} of ${preview.total_records}), say the answer is based on those rows and suggest downloading the full data. Don't invent numbers.
Question: ${JSON.stringify(question)}
Dataset: ${best.title} (${best.publisher || "data.gov.in"}), filters: ${JSON.stringify(preview.filters)}
Rows (JSON): ${JSON.stringify(preview.records).slice(0, 20000)}`,
      false
    ).catch((e) => "Found the data, but the AI summary failed: " + e.message);
  } else {
    answer = best
      ? `The best match is "${best.title}". ${best.api_available ? "" : "It has no API, so open its page on data.gov.in to download it."}`.trim()
      : "Here are the closest datasets I found on data.gov.in.";
    if (choice.why) answer += " " + choice.why;
  }

  return { question, ai: true, queries, answer: String(answer).trim(), best_id: best?.id || null, preview, datasets: ordered.slice(0, 10) };
}
