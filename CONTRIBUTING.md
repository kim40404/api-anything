# Contributing to `api-anything`

Thank you for your interest in improving `api-anything`! This guide covers local setup, repository architecture, and the hard security/quality invariants every change must maintain.

## Prerequisites

- **Node.js `>= 18.17`** (uses native `globalThis.fetch` and `node:test`)
- **Python `>= 3.9`** *(optional, recommended)* — exercises live end-to-end tests for generated `client.py` SDKs and `python/har_inspect.py`
- **Playwright Chromium** *(optional, recommended)* — exercises real headless browser recording in `test/e2e.test.js` (`npx playwright install chromium`)

## Quick Start

```bash
npm install
npm run typecheck
npm test
python python/har_inspect.py --self-test
```

## Codebase Layout

| Path | Responsibility |
|---|---|
| `src/har.ts` | HAR 1.2 parsing, static/tracker filtering, JSON/form/base64 decoding, zero-value auth detection |
| `src/infer.ts` | Dynamic ID/UUID/date/slug path parameterization, GraphQL operation splitting, semantic naming |
| `src/schema.ts` | Multi-sample JSON Schema inference, lattice merging (nullable unions, required intersection), `toTs` |
| `src/gen/index.ts` | Multi-target codegen (`index.mjs`, `index.d.ts`, `client.py`, `mcp-server.mjs`, `openapi.json`, `SKILL.md`, `verify-contract.mjs`) |
| `src/gen/runtime.ts` | Zero-dependency JS/ESM HTTP request builder shared by generated SDKs and MCP servers |
| `src/verify.ts` | Read-only live replay runner and response JSON Schema validator |
| `src/record.ts` | Optional Playwright browser session recorder |
| `src/cli.ts` | CLI parser and command dispatcher (`record`, `inspect`, `build`, `verify`, `<url>`) |
| `python/har_inspect.py` | Zero-dependency Python 3.9+ HAR inspector, `client.py` validator, and CLI runner |
| `scripts/capture-and-verify.sh` | End-to-end staging/CI shell automation (`record → build → verify → contract check`) |
| `fixtures/shop-server.mjs` | Local zero-dependency REST + GraphQL demo server used by E2E tests |

## Core Invariants (Must Hold on Every PR)

1. **Zero Runtime Dependencies**: Neither `api-anything-cli` nor any generated artifact (`index.mjs`, `client.py`, `mcp-server.mjs`, `verify-contract.mjs`) may introduce runtime npm or pip dependencies. Playwright remains an optional peer dependency loaded dynamically only during `record`.
2. **Zero-Secret Guarantee**: Never persist recorded `Authorization`, `Cookie`, `X-Api-Key`, CSRF header values, or sensitive query parameters (`api_key`, `token`, `secret`, `sig`, etc.) into any generated file. Credentials must only be read from `<SLUG>_TOKEN`, `<SLUG>_COOKIE`, and `<SLUG>_HEADERS` environment variables at runtime.
3. **Never Commit Live `.har` Recordings**: Real browser `.har` exports contain active session cookies and bearer tokens. Only synthetic fixture HARs against local test servers (such as `examples/demo-shop/shop.har`) belong in version control.
4. **Default-Deny Agent Write Safety**: Generated MCP servers must expose `readOnly: true` tools by default and gate mutating REST (`POST`/`PUT`/`PATCH`/`DELETE`) and GraphQL `mutation` endpoints behind `<SLUG>_ALLOW_WRITES=1` or `--allow-writes`.
5. **Deterministic Compilation**: Compiling the same `.har` archive twice must produce identical endpoint definitions, merged JSON Schemas, TypeScript declarations, and Python methods without calling external services or LLMs.

## Submitting a Pull Request

1. Create a focused branch for your fix or feature.
2. Add or update unit tests in `test/unit.test.js` and/or end-to-end assertions in `test/e2e.test.js`.
3. If you change `src/gen/index.ts`, regenerate the tracked reference bundle (`node bin/api-anything.js build examples/demo-shop/shop.har --name shop -o examples/demo-shop/shop-api`) so `examples/demo-shop/shop-api` stays in sync.
4. Verify all checks pass cleanly:
   - `npm run typecheck`
   - `npm test`
   - `python python/har_inspect.py --self-test`
5. Ensure no temporary `.har` files or scratch directories remain in the working tree before opening your PR.
