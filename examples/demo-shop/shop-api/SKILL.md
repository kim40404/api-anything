---
name: shop-api
description: Use the localhost:4321 API (http://localhost:4321) from code or tools. Use when the user wants data from or actions on localhost:4321. Endpoints were reverse-engineered from browser traffic.
---

# localhost:4321 API

Unofficial, reverse-engineered client. 7 endpoints, 6 read-only.

## How to call it

- **MCP** (preferred inside agents): the `shop-api` server exposes every read-only endpoint as a tool.
- **TypeScript / JS**: `import { Client } from './shop-api/index.mjs'; const api = new Client(); await api.createCartItem({ ... })`
- **Python**: `from client import Client; api = Client(); api.create_cart_item(...)`
- Auth comes from environment variables, never from files in the repo: `authorization` (bearer), `query:api_key` (query) → set `SHOP_TOKEN`, `SHOP_COOKIE` or `SHOP_HEADERS` (JSON).

## Endpoints

| Name | Request | Params | Kind |
|---|---|---|---|
| `createCartItem` | `POST /api/v1/cart/items` | body | **write** |
| `getMe` | `GET /api/v1/me` | — | read |
| `listProducts` | `GET /api/v1/products` | page, limit | read |
| `getProduct` | `GET /api/v1/products/{productId}` | productId | read |
| `listProductReviews` | `GET /api/v1/products/{productId}/reviews` | productId | read |
| `search` | `GET /api/v1/search` | q | read |
| `getCategories` | GraphQL `GetCategories` | body | read |

## Rules

1. Prefer read endpoints. Before calling a **write** endpoint, tell the user exactly what will change and wait for a yes.
2. This API is undocumented. If a call fails with 4xx, re-check params against the table; if it keeps failing, the site has changed: suggest re-recording with `api-anything record`.
3. Respect the site's terms of service and rate limits. Do not loop over many pages quickly.
4. Never print or store the user's token or cookie.
