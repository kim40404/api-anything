---
name: api-anything
description: Reverse-engineer a website's private API from the user's own browser session into a typed SDK, MCP server and skill with the api-anything CLI. Use when the user wants programmatic or agent access to a site that has no public API, or wants an MCP server for a site they use.
---

# api-anything

## Steps

1. **Confirm scope.** Ask which site and which features they need (e.g. "search products and read orders"). Remind them in one line: only their own account, and they are responsible for the site's terms.
2. **Record.** Run `npx api-anything-cli record <url> -o <site>.har`. A browser opens: the user logs in and uses exactly those features, then presses Enter in the terminal. (If Playwright is missing: `npm i -g playwright && npx playwright install chromium`, or let the user export a HAR from DevTools.)
3. **Inspect.** `npx api-anything-cli inspect <site>.har`. If third-party hosts show up, rebuild with `--host <main-host>`.
4. **Build.** `npx api-anything-cli build <site>.har -o <site>-api`.
5. **Verify.** `npx api-anything-cli verify <site>-api`. If endpoints fail with 401/403, the user must set `<SLUG>_COOKIE` or `<SLUG>_TOKEN` from their logged-in DevTools session. Never ask them to paste the cookie into the chat; tell them to set the env var themselves.
6. **Wire it up** (with the user's OK): add the MCP server to `.mcp.json`:
   `{"mcpServers": {"<site>": {"command": "node", "args": ["./<site>-api/mcp-server.mjs"]}}}`.
7. **Protect the session.** Add `*.har` to `.gitignore`. The HAR contains the user's session.

## Rules

- Write endpoints stay disabled unless the user asks. Before any write call, describe the change and wait for a yes.
- Never commit, print or upload HAR files, cookies or tokens.
- If verification drops later, the site changed: re-record.
