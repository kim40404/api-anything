<div align="center">

# api-anything

**Any website → a typed TypeScript & Python SDK, an MCP server, OpenAPI 3.1 spec, and an agent skill — compiled deterministically from your own browser session and verified against the live site.**

[![CI](https://github.com/kim40404/api-anything/actions/workflows/ci.yml/badge.svg)](https://github.com/kim40404/api-anything/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/kim40404/api-anything/badge)](https://scorecard.dev/viewer/?uri=github.com/kim40404/api-anything)
[![npm version](https://img.shields.io/npm/v/api-anything-cli?color=cb3837&logo=npm)](https://www.npmjs.com/package/api-anything-cli)
[![api-anything MCP server](https://glama.ai/mcp/servers/kim40404/api-anything/badges/score.svg)](https://glama.ai/mcp/servers/kim40404/api-anything)
[![Live Showcase](https://img.shields.io/badge/live%20demo-vercel-000000?logo=vercel)](https://kimsang-agent-suite.vercel.app/#api-anything)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.9%2B%20SDK-3776AB?logo=python&logoColor=white)
![Runtime Dependencies](https://img.shields.io/badge/runtime%20deps-0-brightgreen)
![Node](https://img.shields.io/badge/node-%3E%3D18.17-339933?logo=node.js&logoColor=white)
![Live Verified](https://img.shields.io/badge/live%20verified-100%25-success)
![License](https://img.shields.io/badge/license-MIT-blue)

Use any web application normally in a real browser for 60 seconds. `api-anything` captures the network trace, strips static noise and ad trackers, infers parameterized REST & GraphQL contracts with merged JSON Schemas, emits zero-dependency **TypeScript/ESM** (`index.mjs` + `.d.ts`) and **Python 3.9+** (`client.py`) SDKs + a stdio MCP server, and replays every read endpoint live to prove the contract holds — **without scraping HTML, calling an LLM, or writing a single secret to disk**.

```bash
npx api-anything-cli https://the-site-you-use.com
```

</div>

<p align="center">
  <a href="./docs/media/api-anything-motion.mp4">
    <img src="./docs/media/api-anything-motion.gif" alt="api-anything — Browser Session to Typed SDK & MCP Server Walkthrough" width="100%" />
  </a>
  <br/>
  <sub>▶ End-to-end HAR capture, schema synthesis & live contract verification walkthrough — <a href="./docs/media/api-anything-motion.mp4">watch full HD MP4</a></sub>
</p>

```text
12 requests → 10 API calls → 7 endpoints

  ✎ createCartItem      POST   shop.example/api/v1/cart/items             ×1
    getMe               GET    shop.example/api/v1/me                     ×1
    listProducts        GET    shop.example/api/v1/products               ×2
    getProduct          GET    shop.example/api/v1/products/{productId}   ×3
    listProductReviews  GET    shop.example/api/v1/products/{productId}/reviews  ×1
    search              GET    shop.example/api/v1/search                 ×1
    getCategories       POST   shop.example/graphql #GetCategories        ×1

✔ wrote 12 files to ./shop-api
  auth: authorization, query:api_key → set SHOP_TOKEN / SHOP_COOKIE / SHOP_HEADERS

Verifying against the live site (read endpoints only)…
  ·  createCartItem      (skipped: write endpoint (not replayed))
  ✔  getMe               14ms
  ✔  listProducts        9ms
  ✔  getProduct          8ms
  ✔  listProductReviews  7ms
  ✔  search              11ms
  ✔  getCategories       12ms

6/6 read endpoints verified live (100%)
```

---

## In Plain English — What Problem Does This Solve?

### The Real Problem
Half the web apps you use every day — internal company dashboards, vendor portals, regional marketplaces, legacy SaaS tools — **do not offer a public API, an official SDK, or an MCP server**. Automating them or connecting an AI coding agent usually leaves you with two bad options:
1. **Fragile browser scrapers** that boot headless Chromium on every call (`2s–15s` latency) and break the moment a frontend deploy changes a CSS class name.
2. **Naive HAR-to-code converters** that hardcode your live `Cookie` / `Bearer` tokens straight into source files and never test whether the generated code actually works.

### How `api-anything` Solves It
Every modern web app *already* talks to a clean JSON or GraphQL API under the hood. When you click through a site for 60 seconds in your own browser session, `api-anything` acts as a **deterministic API compiler**: it filters out static assets and ad trackers, collapses dynamic URLs (`/products/101`, `/products/102` → `/products/{productId}`), merges response schemas across every observed sample, **strips 100% of recorded credential values**, and replays read-only endpoints against the live server to prove the generated contracts pass.

### What You Get in 60 Seconds
One command produces a self-contained **12-file API bundle** ready for scripts, backend services, and AI agents:
- **Typed TypeScript / ESM SDK** (`index.mjs` + `index.d.ts` / `index.d.mts`) — zero dependencies, strict inferred types.
- **Zero-Dependency Python 3.9+ SDK** (`client.py`) — idiomatic `snake_case` methods built purely on Python's stdlib `urllib.request`.
- **Write-Safe MCP Server** (`mcp-server.mjs`) — drop into Claude Code, Cursor, Windsurf, or Claude Desktop (read-only tools exposed by default; mutations gated behind `<SLUG>_ALLOW_WRITES=1`).
- **OpenAPI 3.1 + Agent Skill + Live Contract Tests** (`openapi.json`, `SKILL.md`, `verify-contract.mjs`).

**Call it from TypeScript / Node.js / Bun / Deno:**

```ts
import { Client } from './shop-api/index.mjs';

const api = new Client(); // reads SHOP_TOKEN / SHOP_COOKIE / SHOP_BASE_URL from env
const { items } = await api.listProducts({ page: 1, limit: 20 });
const product = await api.getProduct({ productId: items[0].id });
console.log(product.name, product.price);
```

**Or call the exact same API from Python 3.9+ (zero `pip install` needed):**

```python
from client import Client

api = Client()  # reads SHOP_TOKEN / SHOP_COOKIE / SHOP_BASE_URL from os.environ
page = api.list_products(page=1, limit=20)
product = api.get_product(product_id=page["items"][0]["id"])
print(product["name"], product["price"])
```

---

## Zero-Code Quickstart (For Prompt Engineers, Vibe Coders & Beginners)

No CLI flags or reverse-engineering experience needed — pick whichever workflow matches how you build:

### 1. Copy-Paste 1 Prompt (Claude Code, Cursor, Windsurf, Codex)

Drop a saved `.har` capture (from browser *DevTools → Network → Right-click → Save all as HAR with content*) into your workspace, or give your AI coding agent a target URL and paste:

```text
Use npx -y api-anything-cli to inspect and compile my .har capture (or record https://the-site-i-use.com) into ./site-api, verify the read-only endpoints, add *.har to .gitignore so no session tokens are committed, and wire ./site-api/mcp-server.mjs into my MCP config.
```

### 2. 1-Line Chat Plugin (Built-in MCP Server)

Give your AI assistant native `api_anything_inspect_har`, `api_anything_build_sdk`, and `api_anything_verify_sdk` tools so it can turn `.har` captures into SDKs & MCP servers directly from chat:

```bash
claude mcp add api-anything -- npx -y api-anything-cli mcp
```

Or add to **Claude Desktop** (`claude_desktop_config.json`) / **Cursor** (`.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "api-anything": {
      "command": "npx",
      "args": ["-y", "api-anything-cli", "mcp"]
    }
  }
}
```

### 3. Interactive Guided Wizard

Run `api-anything` in an interactive terminal (or invoke `wizard` explicitly) for a step-by-step numbered menu covering live Chromium capture, `.har` compilation, endpoint inspection, and live contract verification:

```bash
npx api-anything-cli wizard
# Or simply run with no arguments in any interactive terminal:
npx api-anything-cli
```

### 4. 3-Line GitHub Action

Compile committed or CI-captured `.har` fixtures into fresh TypeScript & Python SDKs, MCP servers, and OpenAPI 3.1 specs automatically on every push:

```yaml
- uses: kim40404/api-anything@v0.1.2
  with:
    har: ./captures/shop.har
    out-dir: ./generated-shop-api
```

---

## Table of Contents

- [In Plain English — What Problem Does This Solve?](#in-plain-english--what-problem-does-this-solve)
- [Zero-Code Quickstart (For Prompt Engineers, Vibe Coders & Beginners)](#zero-code-quickstart-for-prompt-engineers-vibe-coders--beginners)
- [Before vs. After](#before-vs-after)
- [System Architecture](#system-architecture)
- [Endpoint & Schema Inference Internals](#endpoint--schema-inference-internals)
- [Generated Artifact Anatomy](#generated-artifact-anatomy)
- [Zero-Secret Guarantee & MCP Write-Safety Model](#zero-secret-guarantee--mcp-write-safety-model)
- [Programmatic TypeScript API](#programmatic-typescript-api)
- [Full CLI Reference](#full-cli-reference)
- [Contract Drift CI Recipe](#contract-drift-ci-recipe)
- [Agent Skill Integration](#agent-skill-integration)
- [Responsible Use](#responsible-use)
- [Development & Verification](#development--verification)
- [Roadmap](#roadmap)
- [License](#license)

---

## Before vs. After

Most tools for automating sites without public APIs force an unpleasant trade-off: spin up a headless browser on every agent turn and scrape brittle DOM selectors, or run a naive HAR-to-code dump that bakes live session cookies into generated files and never tests whether its output actually runs.

| Dimension | Headless DOM Scrapers / Browser Agents | Unverified HAR / LLM Codegen | **`api-anything`** |
|---|---|---|---|
| **Runtime latency** | `2s–15s` per action (Chromium boot, layout, hydration) | Fast (`fetch`), when the generated code works | **`5ms–80ms` direct HTTP (`globalThis.fetch`, zero deps)** |
| **Fragility** | Breaks on every CSS class hash or layout tweak | Hallucinated fields; single-sample required/null bugs | **Binds to backend JSON/GraphQL wire contracts merged across samples** |
| **Live contract proof** | None | None — emits unverified code | **Replays recorded read requests through the generated SDK & validates JSON Schemas live** |
| **Credential hygiene** | Persistent profile or plaintext cookies in scripts | Frequently leaks `Authorization`, `Cookie`, or `?api_key=` into code | **Zero-secret guarantee: auth detected by header/param name only; read from env vars at runtime** |
| **Agent write safety** | Arbitrary clicks can mutate or delete production state | Exposes `POST`/`DELETE` alongside `GET` indiscriminately | **Read-only MCP tools by default; mutating endpoints gated behind `<SLUG>_ALLOW_WRITES=1`** |
| **Determinism & cost** | Requires vision/DOM LLM tokens on every execution | Requires LLM tokens at generation time; non-repeatable | **100% deterministic TypeScript compiler pipeline — runs offline, free, reproducible** |
| **Deliverables** | Ad-hoc text or JSON snippets | Partial client stub | **Typed TS/ESM SDK + Python 3.9+ SDK (`client.py`) + stdio MCP server + OpenAPI 3.1 + `SKILL.md` + CI contract suite** |

**Before (`puppeteer` / DOM scraping + leaked tokens):**

```js
// Slow (3.4s/call), breaks when .product-card_x91a changes, leaks session cookie in git
const browser = await playwright.chromium.launch();
const page = await browser.newPage();
await page.setExtraHTTPHeaders({ cookie: 'sid=LIVE_SECRET_COMMITTED_TO_GIT' });
await page.goto('https://shop.example/products?page=1', { waitUntil: 'networkidle' });
const items = await page.$$eval('.product-card_x91a', (els) => els.map((e) => e.textContent));
```

**After (`api-anything` — 1-minute browser session → verified SDK + MCP server):**

```ts
import { Client } from './shop-api/index.mjs';

// Zero dependencies, strict TypeScript types, auth read from SHOP_TOKEN / SHOP_COOKIE
const api = new Client();
const { items, next } = await api.listProducts({ page: 1, limit: 20 });
const product = await api.getProduct({ productId: items[0].id });
//    ^? GetProductResponse — { id: number; name: string; price: number; rating: null | number; tags: string[]; ... }
```

---

## System Architecture

`api-anything` is architected as a **5-stage deterministic compiler** with zero runtime dependencies. Playwright is loaded dynamically only during interactive `record` sessions; `inspect`, `build`, and `verify` execute purely on Node's standard library (`node:fs`, `node:url`, `globalThis.fetch`).

### 1. Five-Stage Deterministic Compiler Pipeline

```mermaid
flowchart LR
  subgraph S1["1. Capture & Ingest"]
    PW["Playwright Persistent Context"]
    HAR["HAR 1.2 Archive"]
    PW --> HAR
  end

  subgraph S2["2. Noise & Tracker Filter"]
    FLT["Static, Preflight & 5xx Drop"]
    TRK["30+ Analytics/Ad Domain Filter"]
    DEC["Base64, JSON & Form Decoder"]
    FLT --> TRK --> DEC
  end

  subgraph S3["3. Route & Schema Inference"]
    PRM["ID, UUID, Date & 3-Sample Slug Parametrization"]
    GQL["GraphQL Operation Splitter"]
    SCH["Multi-Sample JSON Schema Lattice Merge"]
    AUT["Zero-Value Auth & Pagination Detector"]
    PRM --> GQL --> SCH --> AUT
  end

  subgraph S4["4. Multi-Target Codegen"]
    SDK["Typed TS/ESM SDK + Python 3.9+ client.py"]
    MCP["Stdio JSON-RPC 2.0 MCP Server"]
    OAS["OpenAPI 3.1 + SKILL.md + CI Suite"]
  end

  subgraph S5["5. Live Contract Verifier"]
    RPL["Read-Only Request Replay"]
    VAL["Response Schema Validator"]
    RPT["verify-report.json"]
    RPL --> VAL --> RPT
  end

  HAR --> FLT
  DEC --> PRM
  AUT --> SDK
  AUT --> MCP
  AUT --> OAS
  SDK --> RPL
```

### 2. End-to-End Lifecycle & MCP Write-Safety Sequence

```mermaid
sequenceDiagram
  autonumber
  actor User as Developer
  participant Browser as Chromium / DevTools
  participant Compiler as api-anything CLI
  participant Bundle as Generated Bundle (./site-api)
  participant Live as Target Upstream API
  participant Agent as Claude Code / Cursor (MCP)

  User->>Browser: Browse & authenticate normally (persistent local profile)
  Browser->>Live: Live XHR / Fetch / GraphQL traffic (with session headers)
  Live-->>Browser: JSON & status payloads
  Browser-->>Compiler: Export HAR 1.2 archive (kept local, gitignored)

  Compiler->>Compiler: Strip static assets, trackers & secret header/query values
  Compiler->>Compiler: Infer path templates, GraphQL ops & merged JSON Schemas
  Compiler->>Bundle: Emit index.mjs, index.d.ts, client.py, mcp-server.mjs, openapi.json, SKILL.md

  Compiler->>Bundle: Dynamic import Client (read-only endpoints only)
  Bundle->>Live: Replay sanitized GET & GraphQL query calls (env auth)
  Live-->>Bundle: Live JSON responses
  Bundle-->>Compiler: Validate against inferred schemas -> write verify-report.json

  Agent->>Bundle: JSON-RPC initialize & tools/list over stdio
  Note over Agent,Bundle: Mutating tools hidden unless <SLUG>_ALLOW_WRITES=1
  Bundle-->>Agent: Read-only tool definitions + JSON Schema input contracts
  Agent->>Bundle: tools/call (e.g. listProducts)
  Bundle->>Live: Direct HTTP fetch using runtime <SLUG>_TOKEN / <SLUG>_COOKIE
  Live-->>Bundle: JSON payload
  Bundle-->>Agent: Structured tool result (auto-truncated at <SLUG>_MAX_CHARS)
```

---

## Endpoint & Schema Inference Internals

Every stage of `src/` is deterministic and unit-tested against edge cases common in undocumented production SPAs:

### Dynamic Path Parameterization & Positional Slug Variance (`src/infer.ts`)

Path segments are decoded and classified in two passes so resource identifiers collapse cleanly into typed path parameters without merging distinct endpoints:

1. **Token-level classification (`isIdLike`)**:
   - **Numeric IDs**: `/products/101` → `{productId}` (`integer`)
   - **RFC 4122 UUIDs**: `/orders/550e8400-e29b-41d4-a716-446655440000` → `{orderId}` (`string`)
   - **MongoDB ObjectIds & hex hashes**: 12+ hex characters containing digits (`507f1f77bcf86cd799439011`) → `{...Id}`
   - **High-entropy opaque IDs**: 10+ mixed alphanumeric/base64url tokens (`a8Kx92mQp0Zt`) → `{...Id}`, explicitly excluding version prefixes (`v1`, `v2`) and versioned resource slugs (`user-profile-v2`)
   - **ISO-8601 dates**: `/reports/2026-12-24` → `{reportDate}`
   - **Numbered slugs**: `/items/kopi-gayo-250g-1234` → `{itemSlug}`
2. **Cross-sample positional variance**:
   - Human-readable slugs without digits (e.g., `/p/red-shoes`, `/p/blue-hat`, `/p/green-bag`) look identical to static routes (`/api/users`, `/api/orders`) in isolation.
   - `inferEndpoints` buckets requests by `(method, origin, segmentCount)` and inspects every fixed template position `i`. When **`>= 3` distinct hyphenated or digit-bearing values** appear at position `i` while all sibling segments match, position `i` is promoted to a path parameter (`{pSlug}`).
3. **Semantic operation naming (`operationName`)**:
   - Strips noise prefixes (`api`, `rest`, `v1`, `v2.1`, `public`, `private`, `internal`, `json`, `data`), singularizes parent/leaf resource nouns (`categories` → `category`, `addresses` → `address`, `boxes` → `box`, while preserving `status`), inspects whether `GET` responses return an array or paginated envelope (`listProducts` vs `getProduct`), and preserves action endpoints (`search`, `authLogin`, `checkout`).

### GraphQL Operation Splitting

Single-endpoint GraphQL gateways (`POST /graphql`) are automatically de-multiplexed into individual typed operations:

- Recognizes standard GraphQL payloads (`{ query, operationName, variables }`) as well as Apollo Automatic Persisted Queries (`extensions.persistedQuery`).
- Extracts `operationName` directly or parses `query | mutation | subscription <Name>` from the query document.
- Locks the recorded `query` string and `extensions` inside `endpoints.mjs`, exposing **only `variables`** as the typed SDK & MCP input schema.
- Classifies `query` and `subscription` operations as `readOnly: true` (eligible for live replay and default MCP exposure) while marking `mutation` operations as `readOnly: false` (write-gated).

### Multi-Sample JSON Schema Lattice Merging (`src/schema.ts`)

Single-sample schema generators routinely produce broken TypeScript definitions whenever a field happens to be `null`, an integer instead of a float, or omitted on one page. `inferSchema` and `mergeSchemas` fold all observed payloads (up to depth `12`, sampling up to `25` items per array) across an endpoint:

- **Numeric widening**: `integer` (`1`) merged with `number` (`2.5`) widens to `number`.
- **Nullability unions**: `null` merged with `integer` (`3`) produces `type: ["null", "integer"]` — valid OpenAPI 3.1 JSON Schema and rendered to TypeScript as `null | number`.
- **Required intersection**: Object `properties` take the set **union** across all samples, while `required` takes the set **intersection** (`required(A) ∩ required(B)`). Any field missing in even one `2xx` response is emitted as an optional TypeScript property (`extra?: null | number;`).
- **Format inference**: Strings matching ISO-8601 `date-time`, `date`, `uuid`, `email`, or `uri` receive OpenAPI `format` annotations, retained only if every string sample agrees.

### Zero-Value Auth & Pagination Detection (`src/har.ts`, `src/infer.ts`)

- **Header & query auth discovery (`detectAuth`)**: Scans request headers matching `Authorization`, `Cookie`, `X-Api-Key`, `Api-Key`, `X-Auth-Token`, `X-Access-Token`, `X-CSRF-Token`, `X-XSRF-Token`, `X-Amz-Security-Token`, and `Proxy-Authorization`, plus sensitive query parameters (`api_key`, `apikey`, `key`, `token`, `access_token`, `auth`). Classifies schemes (`bearer`, `basic`, `cookie`, `header`, `query:<name>`) while **discarding the raw credential string**.
- **Pagination hints**: Automatically detects `page`, `offset`, `cursor`, `after`, `before`, `skip`, `start`, `from`, `pageToken`, and `page_token` parameters and annotates SDK JSDoc, MCP tool descriptions, and `api-anything.json`.

---

## Generated Artifact Anatomy

Running `api-anything build shop.har -o ./shop-api` (or the one-shot `api-anything <url>`) produces a self-contained, zero-dependency package:

```text
shop-api/
├── index.mjs            # Zero-dependency ESM SDK (Client, createClient, ApiError, ENDPOINTS)
├── index.d.ts           # Strict TypeScript declarations for NodeNext / Bundler / CommonJS TS consumers
├── index.d.mts          # Strict ESM TypeScript declarations
├── client.py            # Zero-dependency Python 3.9+ typed SDK (Client, create_client, ApiError, ENDPOINTS)
├── endpoints.mjs        # Compact runtime routing table + JSON Schemas for params & responses
├── mcp-server.mjs       # Executable stdio MCP server (protocol 2025-06-18, zero external SDK needed)
├── SKILL.md             # Agent skill manifest: endpoint table, env-var auth instructions & safety rules
├── openapi.json         # Standards-compliant OpenAPI 3.1.0 specification (Scalar / Postman / Swagger)
├── verify-contract.mjs  # Standalone node:test suite replaying recorded GET calls against live schemas
├── verify-report.json   # Timestamped latency, pass/fail & schema diff report from `api-anything verify`
├── api-anything.json    # Canonical compiler IR (BundleMeta + InferredEndpoint[])
├── package.json         # Ready-to-import ESM package manifest with `<slug>-mcp` bin entry
└── README.md            # Quickstart documentation tailored to the target site
```

### Calling the Generated Typed SDK

Works out of the box in **Node.js >= 18.17**, **Bun**, **Deno**, **Cloudflare Workers**, and modern browsers (via custom `fetch` or CORS-compatible origins):

```ts
import { Client, ApiError } from './shop-api/index.mjs';

const api = new Client({
  // Defaults to process.env.SHOP_TOKEN, SHOP_COOKIE, SHOP_HEADERS
  token: process.env.SHOP_TOKEN,
  // Optional: point at staging, a local proxy, or remap specific origins
  baseUrls: { 'https://api.shop.example': 'https://staging-api.shop.example' },
});

try {
  const page1 = await api.listProducts({ page: 1, limit: 10 });
  const detail = await api.getProduct({ productId: page1.items[0].id });
  const cats = await api.getCategories({ variables: { limit: 5 } });
  console.log(detail.name, cats.data.categories);
} catch (err) {
  if (err instanceof ApiError) {
    console.error(`HTTP ${err.status} from ${err.url}:`, err.body);
  }
}
```

### Calling the Generated Python 3.9+ SDK (`client.py`)

Works out of the box on **Python >= 3.9** using only the standard library (`urllib.request`, `urllib.parse`, `json`, `os`) — no virtualenv or third-party dependencies required:

```python
from client import Client, ApiError

api = Client(
    # Defaults to SHOP_BASE_URL, SHOP_TOKEN, SHOP_COOKIE, SHOP_HEADERS in os.environ
    base_urls={"https://api.shop.example": "https://staging-api.shop.example"},
)

try:
    page1 = api.list_products(page=1, limit=10)
    detail = api.get_product(product_id=page1["items"][0]["id"])
    cats = api.get_categories(variables={"limit": 5})
    print(detail["name"], cats["data"]["categories"])
except ApiError as err:
    print(f"HTTP {err.status} from {err.url}: {err.body}")
```

A standalone Python CLI companion is also included at [`python/har_inspect.py`](python/har_inspect.py) to inspect HAR files, validate generated `client.py` bundles, or invoke endpoints directly from Python:

```bash
python python/har_inspect.py inspect shop.har
python python/har_inspect.py validate ./shop-api
python python/har_inspect.py call ./shop-api list_products --args '{"page": 1, "limit": 5}'
```

### Wiring the Generated MCP Server (Claude Code, Cursor, Windsurf, Claude Desktop)

Add the generated `mcp-server.mjs` directly to `.mcp.json` or `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "shop": {
      "command": "node",
      "args": ["./shop-api/mcp-server.mjs"],
      "env": {
        "SHOP_TOKEN": "your-session-bearer-token",
        "SHOP_COOKIE": "sid=your-logged-in-cookie"
      }
    }
  }
}
```

---

## Zero-Secret Guarantee & MCP Write-Safety Model

Reverse-engineered internal APIs run against real user accounts. `api-anything` enforces two hard security invariants verified on every CI run:

### 1. Zero-Secret Code Generation

- **Never persisted to generated files**: Request header values (`Authorization`, `Cookie`, `X-CSRF-Token`, `X-Api-Key`, etc.) are discarded during `extractSamples` / `writeAll`. Sensitive query parameters matching `SENSITIVE_QUERY` (`api_key`, `token`, `access_token`, `refresh_token`, `sig`, `signature`, `x-amz-*`, `sessionid`, `password`, `secret`, `client_secret`, `code`) are stripped from `endpoint.query` **and** scrubbed from `endpoint.replay[].url` before `api-anything.json` or `verify-contract.mjs` is written.
- **Automated leak assertions**: `test/e2e.test.js` records authenticated traffic containing live bearer tokens and `?api_key=SECRET-KEY-SHOULD-NOT-LEAK` query strings, builds the full 12-file bundle (including `index.mjs` and `client.py`), and scans every byte on disk to guarantee zero leakage.
- **Local-only artifacts**: Raw `*.har` recordings and `~/.api-anything/profiles/<host>` Chromium profiles contain your active session and must remain local (`.gitignore` excludes `*.har` by default).

### 2. Runtime Environment Variable Contract

Generated SDKs and MCP servers resolve credentials exclusively from environment variables derived from `<SLUG>` (e.g. `shop` → `SHOP`):

| Environment Variable | Consumer | Behavior |
|---|---|---|
| `<SLUG>_TOKEN` | SDK & MCP | Sent as `Authorization: Bearer <token>` (or verbatim if prefixed with `Bearer `, `Basic `, or `Token `) |
| `<SLUG>_COOKIE` | SDK & MCP | Sent as the `Cookie` request header |
| `<SLUG>_HEADERS` | SDK & MCP | JSON object of extra headers (e.g. `'{"x-csrf-token":"..."}'`) merged into every call |
| `<SLUG>_BASE_URL` | TS SDK, Python SDK & MCP | Overrides the upstream origin for all API and MCP tool calls |
| `<SLUG>_ALLOW_WRITES` | MCP | Set to `'1'` (or pass `--allow-writes`) to expose `POST` / `PUT` / `PATCH` / `DELETE` / GraphQL `mutation` tools |
| `<SLUG>_MAX_CHARS` | MCP | Truncates oversized JSON tool responses to protect agent context windows (default: `60000`) |

### 3. Default-Deny Write Isolation for AI Agents

By default, `mcp-server.mjs` filters `ENDPOINTS` to `e.readOnly === true`:
- Mutating REST endpoints (`POST`, `PUT`, `PATCH`, `DELETE`) and GraphQL `mutation` operations are **omitted from `tools/list`** and **rejected by `tools/call`** (`Unknown or disabled tool`).
- When `<SLUG>_ALLOW_WRITES=1` or `--allow-writes` is explicitly enabled, mutating tools are suffixed with `(WRITES DATA)`, annotated with MCP `annotations: { readOnlyHint: false, openWorldHint: true }`, and governed by `SKILL.md` rule #1 (*"Before calling a write endpoint, tell the user exactly what will change and wait for a yes"*).

---

## Programmatic TypeScript API

In addition to the CLI, `api-anything-cli` exports its full compiler pipeline with strict TypeScript declarations (`dist/index.d.ts`):

```ts
import {
  recordHar,
  parseHar,
  inferEndpoints,
  inferJsonSchema,
  mergeSchemas,
  generateBundle,
  verifyLive,
  type HarArchive,
  type InferredEndpoint,
  type GeneratedBundle,
  type VerifyReport,
} from 'api-anything-cli';

// 1. Record a live browser session (or bring an existing HAR file / in-memory HarArchive)
const harPath = await recordHar('https://shop.example', {
  out: './shop.har',
  headless: false,
  profile: true,
});

// 2. Parse & filter HAR traffic programmatically
const { entries, samples, auth } = parseHar(harPath, {
  includeHosts: ['shop.example', 'api.shop.example'],
  excludeHosts: ['cdn.shop.example'],
});
const endpoints: InferredEndpoint[] = inferEndpoints(samples);

// 3. Emit the complete 12-file TypeScript + Python SDK + MCP + OpenAPI bundle
const bundle: GeneratedBundle = generateBundle(harPath, {
  out: './shop-api',
  name: 'shop',
});

// 4. Replay read-only endpoints live and validate against inferred JSON Schemas
const report: VerifyReport = await verifyLive(bundle.outDir, {
  token: process.env.SHOP_TOKEN,
  timeoutMs: 15_000,
});

console.log(`Verified ${report.passed}/${report.tested} read endpoints (score: ${report.score})`);

// 5. Standalone multi-sample JSON Schema inference
const merged = mergeSchemas(
  inferJsonSchema({ id: 1, price: 85000, rating: 4.8 }),
  inferJsonSchema({ id: 2, price: 42000.5, rating: null }),
);
```

---

## Full CLI Reference

```text
api-anything <url>                         record → build → verify in one go
api-anything record <url> [options]        capture browser session traffic to a HAR file
api-anything inspect <file.har> [options]  preview inferred endpoints & auth schemes without writing files
api-anything build <file.har> [options]    compile a HAR archive into an SDK + MCP + OpenAPI bundle
api-anything verify <dir> [options]        replay read-only calls live & validate response schemas
api-anything wizard                        launch interactive step-by-step guided menu
api-anything mcp                           start built-in stdio MCP server (inspect, build & verify tools)
```

### Subcommands & Flags

| Command | Flag | Description |
|---|---|---|
| `<url>` / `record <url>` | `-o <path>` | Output directory (for `<url>`) or `.har` path (for `record`, default: `<host>.har`) |
| `<url>` / `record <url>` | `--headless` | Launch Chromium headlessly (ideal for CI or automated flows with `--wait`) |
| `<url>` / `record <url>` | `--wait <ms>` | Auto-stop recording after `<ms>` milliseconds instead of waiting for `Enter` |
| `<url>` / `record <url>` | `--no-profile` | Use an ephemeral browser context instead of `~/.api-anything/profiles/<host>` |
| `inspect` / `build` / `<url>` | `--host <hosts>` | Comma-separated allowlist of hosts (matches exact host and subdomains) |
| `inspect` / `build` / `<url>` | `--exclude <hosts>` | Comma-separated blocklist of hosts (e.g. `cdn.site.com,telemetry.site.com`) |
| `build` / `<url>` | `--name <slug>` | Override inferred package/env-prefix slug (e.g. `--name my-shop` → `MY_SHOP_*`) |
| `build` | `-o <dir>` | Output directory for generated package (default: `./<slug>-api`) |
| `verify` / `<url>` | `--token <token>` | Bearer/auth token for live verification replay |
| `verify` / `<url>` | `--cookie <cookie>` | `Cookie` header string for live verification replay |
| `verify` / `<url>` | `--header "K: V"` | Custom header (repeatable: `--header "X-Key: 1" --header "X-Org: 2"`) |
| `verify` | `--base-url <url>` | Override upstream origin during verification |

**Exit codes**: `0` on success (for `verify`, when `tested > 0` and `passed === tested`), `1` on runtime or verification failure, `2` on unknown CLI command.

> **Note on Playwright**: Only `record` (and one-shot `api-anything <url>`) requires Playwright (`npm i -g playwright && npx playwright install chromium`). If you export a HAR manually via browser DevTools (*Network → Right-click → Save all as HAR with content*), `inspect`, `build`, and `verify` require **zero external packages**.

---

## Contract Drift CI Recipe

Undocumented internal APIs evolve without changelogs. Every generated bundle includes `verify-contract.mjs` — a zero-dependency `node:test` suite that replays recorded `GET` requests through `Client` and checks every response field against `SCHEMAS` in `endpoints.mjs`.

Schedule it in GitHub Actions to detect upstream breaking changes before your agents hit them in production:

```yaml
# .github/workflows/contract-drift.yml
name: Upstream API Contract Check
on:
  schedule:
    - cron: '0 */6 * * *'   # Every 6 hours
  workflow_dispatch:

jobs:
  verify-contract:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Run generated schema contract tests
        env:
          SHOP_TOKEN: ${{ secrets.SHOP_TOKEN }}
          SHOP_COOKIE: ${{ secrets.SHOP_COOKIE }}
        run: node --test ./shop-api/verify-contract.mjs
```

When an upstream route changes shape, `node --test` fails with the exact JSONPath diff (e.g. `$.items[0].price: expected number, got string`), telling you it is time to re-run `api-anything record`.

For one-step shell automation across staging or CI environments (`record → build → live verify → contract suite → Python SDK validation` with automatic temporary HAR cleanup), use [`scripts/capture-and-verify.sh`](scripts/capture-and-verify.sh):

```bash
SHOP_TOKEN="$STAGING_TOKEN" ./scripts/capture-and-verify.sh https://staging.shop.example -n shop -o ./shop-api
```

---

## Agent Skill Integration

This repository ships [`skills/api-anything/SKILL.md`](skills/api-anything/SKILL.md) so coding agents (Claude Code, Cursor, Antigravity, Codex) can operate `api-anything` autonomously on your behalf:

1. Copy or symlink `skills/api-anything` into your agent's skills directory (e.g. `.claude/skills/api-anything` or `~/.agents/skills/api-anything`).
2. Prompt your agent: *"Build me an MCP server and typed SDK for the internal dashboard I use at `https://app.example.com`."*
3. The agent launches the persistent browser session so you log in directly, inspects and filters hosts, compiles the package, runs live read-only verification, adds `*.har` to `.gitignore`, and wires `.mcp.json` — without ever asking you to paste session cookies into chat.

---

## Responsible Use

`api-anything` is built for automating **your own account** on web applications you legitimately access, building internal workflow integrations, and interoperability research. You are solely responsible for complying with applicable laws and each website's Terms of Service:

- **Your own credentials only**: Never distribute HAR files or embed another user's session tokens inside shared tools.
- **Respect rate limits**: Neither the generated `Client` nor `mcp-server.mjs` performs hidden retries, concurrent scraping loops, or anti-bot evasion.
- **Do not bypass access controls**: Never use `api-anything` to circumvent paywalls, authentication gates, CAPTCHAs, or rate limiters, or to harvest third-party personal data.

---

## Development & Verification

```bash
npm install          # Installs devDependencies only (TypeScript, @types/node, Playwright)
npm run typecheck    # Strict tsc --noEmit check across src/**/*.ts
npm test             # Builds dist/ + runs unit & full E2E suite:
                     #   - local zero-dep demo shop server (REST + auth + form + GraphQL)
                     #   - synthetic HAR + real headless Chromium Playwright capture
                     #   - 12-file bundle codegen + zero-secret disk scan
                     #   - live verification (unauthenticated vs authenticated)
                     #   - generated TS/ESM SDK + live Python client.py execution + MCP stdio JSON-RPC server
                     #   - generated verify-contract.mjs execution + strict tsc check on generated .d.ts
python python/har_inspect.py --self-test   # Runs standalone Python HAR inspector & client.py self-tests
```

A complete reference bundle (demo shop HAR + generated 12-file TypeScript/Python client & verification report) is available in [`examples/demo-shop`](examples/demo-shop).

---

## Roadmap

- [ ] Auto-pagination async iterators (`for await (const item of api.listProductsAll())`)
- [ ] WebSocket & Server-Sent Events (`text/event-stream`) frame capture and typed stream generators
- [ ] Incremental HAR merge (`api-anything merge old.har new.har`) to expand existing bundles without losing prior endpoints
- [x] Zero-dependency Python 3.9+ (`client.py`) SDK codegen target
- [ ] Async Python (`httpx` + Pydantic v2) optional codegen flavor
- [ ] Community registry of verified, zero-secret site adapters

---

## Try it on Glama

The `api-anything` MCP server is listed on [Glama](https://glama.ai/mcp/servers/kim40404/api-anything), where you can:

- browse the server's tools and check its quality score
- test the server online using [MCP Inspector](https://glama.ai/mcp/inspector) before installing anything

---

## License

[MIT](LICENSE) © Kimsang Silalahi
