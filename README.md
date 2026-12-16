# India Open Data – MCP server + simple website

One small Cloudflare Worker that gives you:

- **A website** (`/`): ask a question in plain language, see the answer and the matching data, download it as CSV, Excel or PDF, or copy code to use the official API (Python, pandas, JavaScript, curl, R, Excel).
- **An MCP server** (`/mcp`): add it to Claude (or any MCP client) as a custom connector. Tools: `search_datasets`, `get_dataset`, `get_records`, `get_api_code`.

Data comes live from [data.gov.in](https://www.data.gov.in): the catalog search covers all ~280,000 published resources, records come from the official OGD API, and datasets without an API are flagged with a link to their download page (data.gov.in asks for a short form there).

**Nothing is stored.** Questions go to Google Gemini to be understood; catalog searches are cached in memory for 10 minutes.

## Keys (all free)

| Secret | Where to get it | Without it |
|---|---|---|
| `DATA_GOV_API_KEY` | Sign up at data.gov.in → My Account → API key | Uses the public sample key: max 10 rows per call |
| `GEMINI_API_KEY` | https://aistudio.google.com/apikey | Website works as a plain search box, no AI answers |

Optional variable `GEMINI_MODEL` (default `gemini-flash-latest`).

The server uses *your* data.gov.in key for everyone. That's simplest for visitors; the trade-off is that heavy use by others counts against your key's rate limit. The API code snippets ask people to use their own key.

## Deploy to Cloudflare (free)

```sh
npm install
npx wrangler login          # opens Cloudflare in your browser; click Allow
npx wrangler deploy         # prints your URL, e.g. https://india-open-data-mcp.<you>.workers.dev
```

Then add the keys: Cloudflare dashboard → Workers & Pages → india-open-data-mcp → Settings → Variables and Secrets → Add → type *Secret*. (Or `npx wrangler secret put DATA_GOV_API_KEY`.)

Check it: open `https://<your-url>/health`.

## Use the MCP server in Claude

claude.ai → Settings → Connectors → Add custom connector → URL `https://<your-url>/mcp`. Works on the phone app once added.

## Develop

```sh
npm test       # offline smoke test (mocks data.gov.in and Gemini)
npx wrangler dev
```

Files: `src/core.js` (data.gov.in access), `src/mcp.js` (MCP server), `src/ask.js` (Gemini Q&A), `src/page.html` (website), `src/index.js` (routes).

Limits: the Cloudflare free plan allows ~50 outgoing calls per request, so downloads stop at 20,000 rows (40 pages of 1,000 with your own key; 400 rows with the sample key).
