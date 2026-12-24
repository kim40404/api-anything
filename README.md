<div align="center">

# api-anything

**Any website → a typed SDK, an MCP server and an agent skill. Verified against the live site.**

Use the site normally in a real browser for a minute. api-anything watches the network, reverse-engineers
the private API behind it, and writes code your agent can call, with no scraping of HTML and no API key
from the vendor.

[![CI](https://github.com/kim40404/api-anything/actions/workflows/ci.yml/badge.svg)](https://github.com/kim40404/api-anything/actions)
![deps](https://img.shields.io/badge/runtime%20deps-0-brightgreen)
![license](https://img.shields.io/badge/license-MIT-blue)

```bash
npx api-anything-cli https://the-site-you-use.com
```

</div>

```
12 requests → 10 API calls → 7 endpoints

  ✎ createCartItem      POST   shop.example/api/v1/cart/items
    getMe               GET    shop.example/api/v1/me
    listProducts        GET    shop.example/api/v1/products            (paginated: page)
    getProduct          GET    shop.example/api/v1/products/{productId}
    listProductReviews  GET    shop.example/api/v1/products/{productId}/reviews
    search              GET    shop.example/api/v1/search
    getCategories       POST   shop.example/graphql #GetCategories

✔ wrote 11 files to ./shop-api
Verifying against the live site (read endpoints only)…
6/6 read endpoints verified live (100%)
```

## What you get

```
shop-api/
├── index.mjs            typed, zero-dependency SDK (Node ≥ 18, Bun, Deno, browsers)
├── index.d.ts/.d.mts    TypeScript types inferred from real responses
├── mcp-server.mjs       MCP server: every read endpoint is a tool (Claude, Cursor, any MCP client)
├── SKILL.md             agent skill: what each endpoint does, auth, safety rules
├── openapi.json         OpenAPI 3.1 spec (import into Postman, Scalar, Swagger UI…)
├── verify-contract.mjs  replays recorded calls and checks the schema still matches (CI-ready)
├── verify-report.json   result of the live verification
└── README.md
```

```js
import { Client } from './shop-api/index.mjs';

const api = new Client();                               // auth from SHOP_TOKEN / SHOP_COOKIE env vars
const { items, next } = await api.listProducts({ page: 1, limit: 20 });
const product = await api.getProduct({ productId: items[0].id });   // fully typed
```

```jsonc
// .mcp.json
{ "mcpServers": { "shop": { "command": "node", "args": ["./shop-api/mcp-server.mjs"], "env": { "SHOP_COOKIE": "…" } } } }
```

## Why it is different

| | Scrapers / browser agents | HAR → client generators | **api-anything** |
|---|---|---|---|
| Speed per call | seconds (renders pages) | fast | **fast (direct HTTP)** |
| Output | text | client code | **SDK + types + MCP + skill + OpenAPI + contract tests** |
| Checks that it works | no | no | **replays every read call live and validates the schema** |
| Needs an LLM | yes | often | **no: deterministic, runs offline, free** |
| Secrets in output | n/a | sometimes | **never (tested): auth only via env vars** |
| Writes by default | n/a | yes | **read-only by default; writes behind a flag** |

## How it works

1. **Record** (`record`): opens Chromium with a persistent profile (log in once), saves every request as a HAR.
   Or bring your own HAR: DevTools → Network → right-click → *Save all as HAR with content*.
2. **Filter**: keeps only JSON API calls. Drops static files, HTML, analytics/ad trackers, 5xx, preflights.
3. **Infer**:
   - path templates: numeric IDs, UUIDs, Mongo IDs, hashes, dates, and slugs that vary across calls become `{params}`, named from the resource (`/products/{productId}`),
   - GraphQL: one endpoint per `operationName`, variables as input,
   - query params, request bodies (JSON and form), response JSON Schemas merged across samples (optional vs required, nullable, formats),
   - names: `listProducts`, `getProduct`, `listUserOrders`, `createCartItem`, `search`…,
   - auth kinds (Bearer, cookie, API-key headers/query) **by name only**,
   - pagination hints (`page`, `cursor`, `offset`…).
4. **Generate** the files above.
5. **Verify** (`verify`): calls every read endpoint with the recorded arguments through the generated SDK and validates the response against the inferred schema.

## Commands

```bash
api-anything <url>                         # record → build → verify
api-anything record <url> [-o site.har] [--headless] [--wait ms] [--no-profile]
api-anything inspect <file.har> [--host api.site.com,site.com]
api-anything build <file.har> [-o dir] [--name slug] [--host …] [--exclude cdn.site.com]
api-anything verify <dir> [--token T] [--cookie "a=b"] [--header "X-Key: v"] [--base-url URL]
```

Recording needs Playwright once: `npm i -g playwright && npx playwright install chromium`. Everything else has zero dependencies.

### Auth

Generated code reads `<SLUG>_TOKEN` (sent as `Authorization: Bearer …`), `<SLUG>_COOKIE` and
`<SLUG>_HEADERS` (JSON) from the environment. Copy the values from DevTools of your own logged-in session.
Nothing from your recording's headers, cookies or secret query params is written to disk outside the HAR
itself, and **the HAR contains your session: do not commit or share it**.

### MCP options

| Env var | Effect |
|---|---|
| `<SLUG>_ALLOW_WRITES=1` (or `--allow-writes`) | also expose POST/PUT/PATCH/DELETE endpoints (marked "WRITES DATA") |
| `<SLUG>_BASE_URL` | point every endpoint at another origin (staging, a mock) |
| `<SLUG>_MAX_CHARS` | truncate long responses (default 60000) |

## Use it from your agent

Install [`skills/api-anything/SKILL.md`](skills/api-anything/SKILL.md) and ask: *"make me an API for the site I use for X"*.
The agent runs the recording, builds, verifies, and wires the MCP server into your project.

## Responsible use

This is for automating **your own account** on sites you already use, building integrations for your own
business, and research. You are responsible for following each site's terms of service and the law where you live.
- Use your own session. Do not share generated clients that embed someone else's access.
- Keep rate low; the generated MCP server never loops or retries on its own.
- Do not use it to bypass paywalls, access controls or rate limits, or to collect other people's personal data.

## Development

```bash
npm test   # unit tests + end-to-end: a demo shop server, a synthetic HAR AND a real headless-Chromium recording,
           # build, live verify, the SDK, the MCP server over stdio, generated contract tests, strict tsc on the types,
           # and a check that no token or secret query param leaks into any generated file
```

A runnable example (demo shop + recorded HAR + generated client) lives in [`examples/demo-shop`](examples/demo-shop).

## Roadmap

- [ ] Community registry of verified adapters (e-commerce, marketplaces, local services)
- [ ] Auto-pagination helpers (`for await (const p of api.listProductsAll())`)
- [ ] WebSocket / SSE capture
- [ ] Python SDK output

## License

MIT
