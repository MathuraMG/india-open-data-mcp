# India Open Data – MCP server + simple website

One small Node app (also runs as a Cloudflare Worker) that gives you:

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

## Deploy to Render (free)

1. Sign in at https://dashboard.render.com with GitHub.
2. **New → Blueprint**, pick this repo. Render reads `render.yaml` and asks for `DATA_GOV_API_KEY` and `GEMINI_API_KEY` (you can leave them blank and add later under the service's **Environment** tab).
3. **Apply**. After a few minutes your site is at `https://india-open-data-mcp.onrender.com` (or similar).

Free Render services sleep after 15 minutes without visitors; the first visit after that takes about a minute to wake up.

Check it: open `https://<your-url>/health`.

## Or deploy to Cloudflare Workers

```sh
npm install
npx wrangler login
npx wrangler deploy
```
Add the keys under Workers & Pages → india-open-data-mcp → Settings → Variables and Secrets. On Cloudflare's free plan downloads stop at 20,000 rows (it allows ~50 outgoing calls per request).

## Use the MCP server in Claude

claude.ai → Settings → Connectors → Add custom connector → URL `https://<your-url>/mcp`. Works on the phone app once added.

## Develop

```sh
npm test       # offline smoke test (mocks data.gov.in and Gemini)
npm start      # http://localhost:8787
```

Files: `src/core.js` (data.gov.in access), `src/mcp.js` (MCP server), `src/ask.js` (Gemini Q&A), `src/page.html` (website), `src/index.js` (routes), `server.js` (Node/Render wrapper).

Downloads stop at 20,000 rows (400 with the sample key); use filters or the API for more.
