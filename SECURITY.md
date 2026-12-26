# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 0.1.x   | :white_check_mark: |
| < 0.1.0 | :x:                |

## Security Architecture & Invariants

`api-anything` is designed with strict credential hygiene and agent safety invariants:

1. **Zero-Secret Code Generation**: Authentication header values (`Authorization`, `Cookie`, `X-Api-Key`, `X-CSRF-Token`, etc.) and sensitive query parameters (`api_key`, `token`, `access_token`, `secret`, `sig`, etc.) are stripped during compilation and never written to generated TypeScript SDKs, Python clients, MCP servers, OpenAPI specs, or replay fixtures.
2. **Default-Deny MCP Write Isolation**: Generated `mcp-server.mjs` servers hide mutating REST (`POST`/`PUT`/`PATCH`/`DELETE`) and GraphQL `mutation` endpoints unless `<SLUG>_ALLOW_WRITES=1` or `--allow-writes` is explicitly set.
3. **Zero Runtime Dependencies**: Both the `api-anything-cli` compiler and generated SDK bundles run on standard Node.js / Python libraries with zero runtime third-party npm or PyPI dependencies.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues, discussions, or pull requests.

Instead, report vulnerabilities privately via **GitHub Security Advisories**:

- **Report URL**: https://github.com/kim40404/api-anything/security/advisories/new

### What to Include

- A clear description of the vulnerability and impacted component (`har.ts`, `infer.ts`, `gen/`, `mcp-server.ts`, `verify.ts`, etc.).
- Minimal reproduction steps or a sanitized synthetic `.har` fixture (never include real production tokens or cookies).
- Potential impact (e.g., credential leakage into generated artifacts, command/code injection in generated clients, or MCP write-gate bypass).

### Response SLA

- **Initial acknowledgment**: Within **48 hours** of submission.
- **Triage & severity assessment**: Within **5 business days**.
- **Patch & coordinated disclosure**: Critical fixes (such as credential leakage or code injection) are prioritized for an immediate patch release, with credit given in the security advisory unless anonymity is requested.
