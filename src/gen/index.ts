import fs from 'node:fs';
import path from 'node:path';
import { RUNTIME } from './runtime.js';
import { toTs, type JsonSchemaNode } from '../schema.js';
import type { AuthDescriptor } from '../har.js';
import type { ApiSummary, GraphqlOperationInfo, InferredEndpoint, PrimitiveParamType } from '../infer.js';

const VERSION = '0.1.2';

export interface BundleMeta extends ApiSummary {
  slug: string;
  title: string;
  source: string;
  envPrefix: string;
}

export interface InferredApiSpec {
  generator: string;
  meta: BundleMeta;
  endpoints: InferredEndpoint[];
}

export interface RuntimeEndpointSpec {
  name: string;
  method: string;
  origin: string;
  path: string;
  query: Array<{ name: string; type: PrimitiveParamType; required: boolean }>;
  bodyType: 'json' | 'form' | null;
  graphql: GraphqlOperationInfo | null;
  readOnly: boolean;
  description: string;
}

export function pascal(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const PY_KEYWORDS = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue',
  'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import',
  'in', 'is', 'lambda', 'match', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try',
  'while', 'with', 'yield', 'case', 'call',
]);

/** Convert an operation name (camelCase / PascalCase) into a safe Python snake_case identifier. */
export function snake(s: string): string {
  const raw = s
    .replace(/([A-Z]{2,})([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
  const base = !raw ? 'call_endpoint' : /^\d/.test(raw) ? `op_${raw}` : raw;
  return PY_KEYWORDS.has(base) ? `${base}_` : base;
}

function pyStr(s: string): string {
  return JSON.stringify(s).replace(/\\u([dD][89abAB][0-9a-fA-F]{2})\\u([dD][c-fC-F][0-9a-fA-F]{2})/g, (_, hi: string, lo: string) => {
    const cp = ((parseInt(hi, 16) - 0xd800) << 10) + (parseInt(lo, 16) - 0xdc00) + 0x10000;
    return `\\U${cp.toString(16).padStart(8, '0')}`;
  });
}

function toPyLiteral(value: unknown, indent = ''): string {
  if (value === null || value === undefined) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'None';
  if (typeof value === 'string') return pyStr(value);
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    const next = indent + '    ';
    return `[\n${value.map((v) => `${next}${toPyLiteral(v, next)},`).join('\n')}\n${indent}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (!entries.length) return '{}';
    const next = indent + '    ';
    return `{\n${entries.map(([k, v]) => `${next}${pyStr(k)}: ${toPyLiteral(v, next)},`).join('\n')}\n${indent}}`;
  }
  return 'None';
}

function pySchemaSummary(schema?: JsonSchemaNode | null, depth = 0): string {
  if (!schema || !schema.type || depth > 2) return 'Any';
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const parts = types.map((t) => {
    switch (t) {
      case 'null':
        return 'None';
      case 'boolean':
        return 'bool';
      case 'integer':
        return 'int';
      case 'number':
        return 'float';
      case 'string':
        return 'str';
      case 'array':
        return `list[${pySchemaSummary(schema.items, depth + 1)}]`;
      case 'object': {
        const props = Object.entries(schema.properties || {});
        if (!props.length || depth >= 2) return 'dict[str, Any]';
        const req = new Set(schema.required || []);
        const preview = props
          .slice(0, 8)
          .map(([k, v]) => `${k}${req.has(k) ? '' : '?'}: ${pySchemaSummary(v, depth + 1)}`)
          .join(', ');
        return `{${preview}${props.length > 8 ? ', ...' : ''}}`;
      }
      default:
        return 'Any';
    }
  });
  return parts.join(' | ');
}

function pyReturnAnnotation(schema?: JsonSchemaNode | null): string {
  if (!schema || !schema.type) return 'Any';
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const mapped = types.map((t) => {
    if (t === 'null') return 'None';
    if (t === 'boolean') return 'bool';
    if (t === 'integer') return 'int';
    if (t === 'number') return 'float';
    if (t === 'string') return 'str';
    if (t === 'array') return 'list[Any]';
    if (t === 'object') return 'dict[str, Any]';
    return 'Any';
  });
  return [...new Set(mapped)].join(' | ');
}

/** Compact runtime description of each endpoint (what the SDK and MCP server need). */
export function runtimeSpec(endpoints: InferredEndpoint[]): Record<string, RuntimeEndpointSpec> {
  const out: Record<string, RuntimeEndpointSpec> = {};
  for (const e of endpoints) {
    out[e.name] = {
      name: e.name,
      method: e.method,
      origin: e.origin,
      path: e.pathTemplate,
      query: e.query.map((q) => ({ name: q.name, type: q.type, required: q.required })),
      bodyType: e.bodyType,
      graphql: e.graphql,
      readOnly: e.readOnly,
      description: describe(e),
    };
  }
  return out;
}

export function describe(e: InferredEndpoint): string {
  const what = e.graphql
    ? `GraphQL ${/mutation/.test(e.graphql.query || '') ? 'mutation' : 'operation'} ${e.graphql.operationName}`
    : `${e.method} ${e.pathTemplate}`;
  const r = e.response;
  let returns = '';
  if (r?.type === 'array') {
    returns = ` Returns a list${r.items?.properties ? ` of objects with ${Object.keys(r.items.properties).slice(0, 6).join(', ')}` : ''}.`;
  } else if (r?.properties) {
    returns = ` Returns an object with ${Object.keys(r.properties).slice(0, 8).join(', ')}.`;
  }
  const page = e.pagination ? ` Paginated with "${e.pagination}".` : '';
  return `${what}.${returns}${page}`;
}

function paramsSchema(e: InferredEndpoint): JsonSchemaNode & { required: string[] } {
  const properties: Record<string, JsonSchemaNode> = {};
  const required: string[] = [];
  for (const p of e.pathParams) {
    properties[p.name] = { type: p.type === 'integer' ? 'integer' : 'string', description: `Path parameter, e.g. ${p.example}` };
    required.push(p.name);
  }
  for (const q of e.query) {
    // Query params are optional: a recording only shows which ones the site happened to send.
    properties[q.name] = { type: q.type, ...(q.example !== undefined ? { description: `e.g. ${String(q.example).slice(0, 60)}` } : {}) };
  }
  if (e.graphql) {
    properties.variables = e.body && Object.keys(e.body).length ? e.body : { type: 'object' };
  } else if (e.body && e.method !== 'GET') {
    properties.body = e.body;
    required.push('body');
  }
  return { type: 'object', properties, required: [...new Set(required)] };
}

export function genEndpointsModule(endpoints: InferredEndpoint[]): string {
  return `// Generated by api-anything ${VERSION}. Re-generate instead of editing.\nexport const ENDPOINTS = ${JSON.stringify(runtimeSpec(endpoints), null, 2)};\n\nexport const SCHEMAS = ${JSON.stringify(Object.fromEntries(endpoints.map((e) => [e.name, { params: paramsSchema(e), response: e.response || {} }])), null, 2)};\n`;
}

export function genIndex(endpoints: InferredEndpoint[], meta: BundleMeta): string {
  const methods = endpoints
    .map((e) => `  /** ${describe(e)} */\n  ${e.name}(args = {}, opts = {}) { return callEndpoint(ENDPOINTS.${e.name}, args, { ...this.options, ...opts }); }`)
    .join('\n\n');
  return `// Generated by api-anything ${VERSION} from ${meta.source}. Zero dependencies.
import { ENDPOINTS } from './endpoints.mjs';
${RUNTIME}
export { ENDPOINTS };

const ENV = (typeof process !== 'undefined' && process.env) || {};

/**
 * Client for ${meta.title}.
 * @param {{ baseUrl?: string, baseUrls?: Record<string,string>, token?: string, cookie?: string, headers?: Record<string,string>, fetch?: typeof fetch }} options
 */
export class Client {
  constructor(options = {}) {
    this.options = {
      baseUrl: ENV.${meta.envPrefix}_BASE_URL,
      token: ENV.${meta.envPrefix}_TOKEN,
      cookie: ENV.${meta.envPrefix}_COOKIE,
      headers: ENV.${meta.envPrefix}_HEADERS ? JSON.parse(ENV.${meta.envPrefix}_HEADERS) : undefined,
      ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)),
    };
  }

  /** Call any endpoint by name. */
  call(name, args = {}, opts = {}) {
    const ep = ENDPOINTS[name];
    if (!ep) throw new Error('Unknown endpoint ' + name + '. Known: ' + Object.keys(ENDPOINTS).join(', '));
    return callEndpoint(ep, args, { ...this.options, ...opts });
  }

${methods}
}

export function createClient(options) { return new Client(options); }
`;
}

export function genDts(endpoints: InferredEndpoint[], meta: BundleMeta): string {
  const blocks: string[] = [];
  const methods: string[] = [];
  for (const e of endpoints) {
    const P = pascal(e.name);
    const ps = paramsSchema(e);
    blocks.push(`/** ${describe(e)} */\nexport type ${P}Params = ${toTs(ps)};\nexport type ${P}Response = ${toTs(e.response)};`);
    const optional = ps.required.length ? '' : '?';
    methods.push(`  /** ${describe(e)} */\n  ${e.name}(args${optional}: ${P}Params, opts?: Partial<ClientOptions>): Promise<${P}Response>;`);
  }
  return `// Generated by api-anything ${VERSION}. Types inferred from recorded traffic of ${meta.title}.
export interface ClientOptions {
  /** Override the origin for every endpoint. */
  baseUrl?: string;
  /** Override origins one by one: { "https://api.example.com": "http://localhost:4000" }. */
  baseUrls?: Record<string, string>;
  /** Sent as "Authorization: Bearer <token>" (or as-is if it starts with Bearer/Basic/Token). Default: $${meta.envPrefix}_TOKEN */
  token?: string;
  /** Sent as the Cookie header. Default: $${meta.envPrefix}_COOKIE */
  cookie?: string;
  /** Extra headers. Default: JSON in $${meta.envPrefix}_HEADERS */
  headers?: Record<string, string>;
  query?: Record<string, string | number | boolean>;
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

export declare class ApiError extends Error {
  status: number;
  body: unknown;
  url: string;
}

${blocks.join('\n\n')}

export declare class Client {
  constructor(options?: ClientOptions);
  call(name: EndpointName, args?: Record<string, unknown>, opts?: Partial<ClientOptions>): Promise<unknown>;
${methods.join('\n')}
}

export type EndpointName = ${endpoints.map((e) => JSON.stringify(e.name)).join(' | ') || 'never'};
export declare function createClient(options?: ClientOptions): Client;
export declare const ENDPOINTS: Record<EndpointName, { name: string; method: string; origin: string; path: string; readOnly: boolean; description: string }>;
`;
}

export function genPythonClient(endpoints: InferredEndpoint[], meta: BundleMeta): string {
  const usedSnake = new Set<string>();
  const methodBlocks: string[] = [];
  const snakeMap: Record<string, string> = {};

  for (const e of endpoints) {
    let pyName = snake(e.name);
    const base = pyName;
    for (let n = 2; usedSnake.has(pyName); n++) pyName = `${base}_${n}`;
    usedSnake.add(pyName);
    snakeMap[pyName] = e.name;

    const paramLines: string[] = [];
    for (const p of e.pathParams) {
      const sName = snake(p.name);
      const label = sName !== p.name ? `${sName} / ${p.name}` : p.name;
      paramLines.push(`            ${label} (${p.type === 'integer' ? 'int' : 'str'}, required): Path parameter.`);
    }
    for (const q of e.query) {
      const sName = snake(q.name);
      const label = sName !== q.name ? `${sName} / ${q.name}` : q.name;
      const pyT = q.type === 'integer' ? 'int' : q.type === 'number' ? 'float' : q.type === 'boolean' ? 'bool' : 'str';
      paramLines.push(`            ${label} (${pyT}, optional): Query parameter.`);
    }
    if (e.graphql) {
      paramLines.push(`            variables (${pySchemaSummary(e.body)}, optional): GraphQL variables for ${e.graphql.operationName}.`);
    } else if (e.body && e.method !== 'GET') {
      paramLines.push(`            body (${pySchemaSummary(e.body)}, required): Request ${e.bodyType === 'form' ? 'form' : 'JSON'} payload.`);
    }

    const retType = pyReturnAnnotation(e.response);
    const retDoc = pySchemaSummary(e.response);
    const docBody = [
      `        """${describe(e).replace(/"""/g, '\\"\\"\\"')}`,
      ...(paramLines.length ? ['', '        Params:', ...paramLines] : []),
      '',
      `        Returns:`,
      `            ${retDoc}`,
      `        """`,
    ].join('\n');

    const aliasLine =
      e.name !== pyName && !PY_KEYWORDS.has(e.name) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(e.name) && !usedSnake.has(e.name)
        ? `\n    ${e.name} = ${pyName}`
        : '';

    methodBlocks.push(`    def ${pyName}(
        self,
        args: dict[str, Any] | None = None,
        /,
        *,
        _opts: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> ${retType}:
${docBody}
        merged: dict[str, Any] = {}
        if args is not None:
            merged.update(args)
        if kwargs:
            merged.update(kwargs)
        return self.call(${pyStr(e.name)}, merged, _opts=${'_opts'})${aliasLine}`);
  }

  return `"""Generated by api-anything ${VERSION} from ${meta.source}. Zero dependencies (Python 3.9+).

Auth & configuration are read from environment variables at runtime (never stored on disk):
  - ${meta.envPrefix}_BASE_URL: Override the upstream origin URL
  - ${meta.envPrefix}_TOKEN: Sent as Authorization: Bearer <token> (or verbatim if prefixed)
  - ${meta.envPrefix}_COOKIE: Sent as the Cookie request header
  - ${meta.envPrefix}_HEADERS: Extra request headers as a JSON object string
"""
from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

ENDPOINTS: dict[str, dict[str, Any]] = ${toPyLiteral(runtimeSpec(endpoints))}

_SNAKE_TO_ENDPOINT: dict[str, str] = ${toPyLiteral(snakeMap)}


class ApiError(Exception):
    """Raised when the upstream API returns a non-2xx HTTP response."""

    def __init__(self, status: int, body: Any, url: str) -> None:
        preview = body if isinstance(body, str) else json.dumps(body)
        suffix = f": {preview[:300]}" if body not in (None, "") else ""
        super().__init__(f"HTTP {status} from {url}{suffix}")
        self.status = status
        self.body = body
        self.url = url


def _to_snake(name: str) -> str:
    s = re.sub(r"([A-Z]{2,})([A-Z][a-z])", r"\\1_\\2", name)
    s = re.sub(r"([a-z0-9])([A-Z])", r"\\1_\\2", s)
    return re.sub(r"[^A-Za-z0-9]+", "_", s).strip("_").lower()


def _format_scalar(value: Any) -> str:
    if value is True:
        return "true"
    if value is False:
        return "false"
    return str(value)


def build_request(
    ep: dict[str, Any],
    args: dict[str, Any] | None = None,
    opts: dict[str, Any] | None = None,
) -> tuple[str, str, dict[str, str], bytes | None]:
    """Build (url, method, headers, body_bytes) for an endpoint specification."""
    a: dict[str, Any] = dict(args or {})
    o: dict[str, Any] = dict(opts or {})

    def _replace_param(match: re.Match[str]) -> str:
        key = match.group(1)
        snake_key = _to_snake(key)
        if key in a and a[key] not in (None, ""):
            val = a.pop(key)
            a.pop(snake_key, None)
        elif snake_key in a and a[snake_key] not in (None, ""):
            val = a.pop(snake_key)
        else:
            raise ValueError(f'{ep["name"]}: missing path parameter "{key}"')
        return urllib.parse.quote(_format_scalar(val), safe="")

    path = re.sub(r"\\{(\\w+)\\}", _replace_param, ep["path"])
    base_urls = o.get("base_urls") or {}
    base = str(base_urls.get(ep["origin"]) or o.get("base_url") or ep["origin"]).rstrip("/")

    query_pairs: list[tuple[str, str]] = []
    for q in ep.get("query", ()):
        q_name = q["name"]
        q_snake = _to_snake(q_name)
        val = None
        if q_name in a:
            val = a.pop(q_name)
            a.pop(q_snake, None)
        elif q_snake in a:
            val = a.pop(q_snake)
        if val is not None:
            query_pairs.append((q_name, _format_scalar(val)))

    extra_query = o.get("query") or {}
    for k, v in extra_query.items():
        if v is not None:
            query_pairs.append((str(k), _format_scalar(v)))

    url = f"{base}{path}"
    if query_pairs:
        url = f"{url}?{urllib.parse.urlencode(query_pairs)}"

    headers: dict[str, str] = {
        "Accept": "application/json",
        "User-Agent": "api-anything-python/${VERSION}",
    }
    if o.get("headers"):
        headers.update({str(k): str(v) for k, v in o["headers"].items()})
    token = o.get("token")
    if token:
        headers["Authorization"] = (
            token if re.match(r"^(?:bearer|basic|token)\\s", str(token), re.IGNORECASE) else f"Bearer {token}"
        )
    cookie = o.get("cookie")
    if cookie:
        headers["Cookie"] = str(cookie)

    body_bytes: bytes | None = None
    gql = ep.get("graphql")
    if gql:
        headers["Content-Type"] = "application/json"
        variables = a["variables"] if "variables" in a else a
        gql_payload: dict[str, Any] = {"operationName": gql["operationName"]}
        if gql.get("query"):
            gql_payload["query"] = gql["query"]
        if gql.get("extensions"):
            gql_payload["extensions"] = gql["extensions"]
        gql_payload["variables"] = variables
        body_bytes = json.dumps(gql_payload).encode("utf-8")
    elif ep["method"] != "GET":
        payload = a["body"] if "body" in a else (a if a else None)
        if payload is not None:
            if ep.get("bodyType") == "form" and isinstance(payload, dict):
                headers["Content-Type"] = "application/x-www-form-urlencoded"
                body_bytes = urllib.parse.urlencode({k: _format_scalar(v) for k, v in payload.items()}).encode("utf-8")
            else:
                headers["Content-Type"] = "application/json"
                body_bytes = json.dumps(payload).encode("utf-8")

    return url, str(ep["method"]), headers, body_bytes


def call_endpoint(
    ep: dict[str, Any],
    args: dict[str, Any] | None = None,
    opts: dict[str, Any] | None = None,
) -> Any:
    """Execute an HTTP call for an endpoint specification using stdlib urllib.request."""
    url, method, headers, body_bytes = build_request(ep, args, opts)
    timeout = float((opts or {}).get("timeout") or 30.0)
    req = urllib.request.Request(url, data=body_bytes, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            if not raw:
                return None
            try:
                return json.loads(raw)
            except json.JSONDecodeError:
                return raw
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        parsed: Any = None
        if raw:
            try:
                parsed = json.loads(raw)
            except json.JSONDecodeError:
                parsed = raw
        raise ApiError(exc.code, parsed, url) from None


class Client:
    """Zero-dependency Python client for ${meta.title}."""

    def __init__(
        self,
        options: dict[str, Any] | None = None,
        *,
        base_url: str | None = None,
        base_urls: dict[str, str] | None = None,
        token: str | None = None,
        cookie: str | None = None,
        headers: dict[str, str] | None = None,
        query: dict[str, Any] | None = None,
        timeout: float = 30.0,
    ) -> None:
        env_headers_raw = os.environ.get(${pyStr(`${meta.envPrefix}_HEADERS`)})
        env_headers: dict[str, str] = json.loads(env_headers_raw) if env_headers_raw else {}
        opts = dict(options or {})
        merged_headers = dict(env_headers)
        if opts.get("headers"):
            merged_headers.update(opts["headers"])
        if headers:
            merged_headers.update(headers)

        resolved_base_url = (
            base_url
            if base_url is not None
            else opts.get("base_url", opts.get("baseUrl", os.environ.get(${pyStr(`${meta.envPrefix}_BASE_URL`)})))
        )
        resolved_base_urls = (
            base_urls if base_urls is not None else opts.get("base_urls", opts.get("baseUrls"))
        )
        resolved_token = (
            token if token is not None else opts.get("token", os.environ.get(${pyStr(`${meta.envPrefix}_TOKEN`)}))
        )
        resolved_cookie = (
            cookie if cookie is not None else opts.get("cookie", os.environ.get(${pyStr(`${meta.envPrefix}_COOKIE`)}))
        )
        resolved_query = query if query is not None else opts.get("query")
        resolved_timeout = float(opts.get("timeout", timeout))

        self.options: dict[str, Any] = {
            "base_url": resolved_base_url,
            "base_urls": resolved_base_urls,
            "token": resolved_token,
            "cookie": resolved_cookie,
            "headers": merged_headers or None,
            "query": resolved_query,
            "timeout": resolved_timeout,
        }

    def call(
        self,
        name: str,
        args: dict[str, Any] | None = None,
        *,
        _opts: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> Any:
        """Call any inferred endpoint by camelCase or snake_case name."""
        ep_key = name if name in ENDPOINTS else _SNAKE_TO_ENDPOINT.get(name, "")
        ep = ENDPOINTS.get(ep_key)
        if not ep:
            known = ", ".join(ENDPOINTS.keys())
            raise KeyError(f"Unknown endpoint {name!r}. Known: {known}")
        merged_args: dict[str, Any] = {}
        if args is not None:
            merged_args.update(args)
        if kwargs:
            merged_args.update(kwargs)
        merged_opts = dict(self.options)
        if _opts:
            merged_opts.update({k: v for k, v in _opts.items() if v is not None})
        return call_endpoint(ep, merged_args, merged_opts)

${methodBlocks.join('\n\n')}


def create_client(options: dict[str, Any] | None = None, **kwargs: Any) -> Client:
    """Create a configured Client instance."""
    return Client(options, **kwargs)
`;
}

export function genMcpServer(meta: BundleMeta): string {
  return `#!/usr/bin/env node
// Generated by api-anything ${VERSION}: MCP server (stdio) for ${meta.title}.
// Read-only endpoints only, unless ${meta.envPrefix}_ALLOW_WRITES=1 or --allow-writes.
// Auth: ${meta.envPrefix}_TOKEN, ${meta.envPrefix}_COOKIE, ${meta.envPrefix}_HEADERS (JSON), ${meta.envPrefix}_BASE_URL.
import readline from 'node:readline';
import { ENDPOINTS, SCHEMAS } from './endpoints.mjs';
import { callEndpoint } from './index.mjs';

const env = process.env;
const allowWrites = env.${meta.envPrefix}_ALLOW_WRITES === '1' || process.argv.includes('--allow-writes');
const opts = {
  token: env.${meta.envPrefix}_TOKEN,
  cookie: env.${meta.envPrefix}_COOKIE,
  headers: env.${meta.envPrefix}_HEADERS ? JSON.parse(env.${meta.envPrefix}_HEADERS) : undefined,
  baseUrl: env.${meta.envPrefix}_BASE_URL,
};
const MAX = Number(env.${meta.envPrefix}_MAX_CHARS || 60000);
const tools = Object.values(ENDPOINTS).filter((e) => e.readOnly || allowWrites).map((e) => ({
  name: e.name,
  description: e.description + (e.readOnly ? '' : ' (WRITES DATA)'),
  inputSchema: SCHEMAS[e.name].params,
  annotations: { readOnlyHint: e.readOnly, openWorldHint: true },
}));

const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  try {
    if (method === 'initialize') {
      return reply(id, { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: ${JSON.stringify(meta.slug + '-api')}, version: '1.0.0' } });
    }
    if (method === 'ping') return reply(id, {});
    if (method === 'tools/list') return reply(id, { tools });
    if (method === 'tools/call') {
      const tool = tools.find((t) => t.name === params?.name);
      if (!tool) return reply(id, { content: [{ type: 'text', text: 'Unknown or disabled tool: ' + params?.name }], isError: true });
      try {
        const data = await callEndpoint(ENDPOINTS[tool.name], params.arguments || {}, opts);
        let text = typeof data === 'string' ? data : JSON.stringify(data, null, 1);
        if (text.length > MAX) text = text.slice(0, MAX) + '\\n…[truncated ' + (text.length - MAX) + ' chars]';
        return reply(id, { content: [{ type: 'text', text }] });
      } catch (e) {
        return reply(id, { content: [{ type: 'text', text: String(e.message || e) }], isError: true });
      }
    }
    if (id !== undefined && !String(method).startsWith('notifications/')) fail(id, -32601, 'Method not found: ' + method);
  } catch (e) {
    if (id !== undefined) fail(id, -32603, String(e.message || e));
  }
});
`;
}

export function genOpenApi(endpoints: InferredEndpoint[], meta: BundleMeta): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const e of endpoints) {
    const key = e.graphql ? `${e.pathTemplate}#${e.graphql.operationName}` : e.pathTemplate;
    paths[key] = paths[key] || {};
    const parameters = [
      ...e.pathParams.map((p) => ({
        name: p.name,
        in: 'path',
        required: true,
        schema: { type: p.type === 'integer' ? 'integer' : 'string' },
        example: p.type === 'integer' ? Number(p.example) : p.example,
      })),
      ...e.query.map((q) => ({ name: q.name, in: 'query', required: q.required, schema: { type: q.type } })),
    ];
    const op: Record<string, unknown> = {
      operationId: e.name,
      summary: describe(e),
      ...(e.pathParams.length && parameters.length ? { parameters } : {}),
      responses: Object.fromEntries(
        (e.statuses.length ? e.statuses : [200]).map((s) => [
          String(s),
          {
            description: `Observed ${s}`,
            ...(s < 400 && e.response ? { content: { 'application/json': { schema: e.response } } } : {}),
          },
        ]),
      ),
      'x-samples': e.samples,
    };
    if (e.body && e.method !== 'GET') {
      op.requestBody = {
        required: true,
        content: {
          [e.bodyType === 'form' ? 'application/x-www-form-urlencoded' : 'application/json']: {
            schema: e.graphql
              ? {
                  type: 'object',
                  properties: {
                    operationName: { type: 'string' },
                    query: { type: 'string' },
                    variables: e.body,
                  },
                }
              : e.body,
          },
        },
      };
    }
    paths[key][e.method.toLowerCase()] = op;
  }
  const security = meta.auth.length ? meta.auth.map((a) => ({ [schemeName(a)]: [] })) : undefined;
  return {
    openapi: '3.1.0',
    info: {
      title: `${meta.title} (reverse-engineered)`,
      version: '0.0.0',
      description: `Inferred by api-anything from recorded traffic (${meta.source}). Undocumented API: it can change without notice.`,
    },
    servers: meta.origins.map((url) => ({ url })),
    paths,
    ...(security
      ? { security, components: { securitySchemes: Object.fromEntries(meta.auth.map((a) => [schemeName(a), scheme(a)])) } }
      : {}),
  };
}

function schemeName(a: AuthDescriptor): string {
  return a.name.replace(/[^A-Za-z0-9]/g, '_');
}

function scheme(a: AuthDescriptor): Record<string, string> {
  if (a.type === 'bearer') return { type: 'http', scheme: 'bearer' };
  if (a.type === 'basic') return { type: 'http', scheme: 'basic' };
  if (a.type === 'cookie') return { type: 'apiKey', in: 'header', name: 'Cookie' };
  if (a.type === 'query') return { type: 'apiKey', in: 'query', name: a.name.replace(/^query:/, '') };
  return { type: 'apiKey', in: 'header', name: a.name };
}

export function genSkill(endpoints: InferredEndpoint[], meta: BundleMeta): string {
  const rows = endpoints
    .map(
      (e) =>
        `| \`${e.name}\` | ${e.graphql ? `GraphQL \`${e.graphql.operationName}\`` : `\`${e.method} ${e.pathTemplate}\``} | ${
          [
            ...e.pathParams.map((p) => p.name),
            ...e.query.map((q) => q.name + (q.required ? '' : '?')),
            ...(e.body && e.method !== 'GET' ? ['body'] : []),
          ].join(', ') || '—'
        } | ${e.readOnly ? 'read' : '**write**'} |`,
    )
    .join('\n');
  return `---
name: ${meta.slug}-api
description: Use the ${meta.title} API (${meta.origins.join(', ')}) from code or tools. Use when the user wants data from or actions on ${meta.title}. Endpoints were reverse-engineered from browser traffic.
---

# ${meta.title} API

Unofficial, reverse-engineered client. ${endpoints.length} endpoints, ${endpoints.filter((e) => e.readOnly).length} read-only.

## How to call it

- **MCP** (preferred inside agents): the \`${meta.slug}-api\` server exposes every read-only endpoint as a tool.
- **TypeScript / JS**: \`import { Client } from './${meta.slug}-api/index.mjs'; const api = new Client(); await api.${endpoints[0]?.name || 'call'}({ ... })\`
- **Python**: \`from client import Client; api = Client(); api.${endpoints[0] ? snake(endpoints[0].name) : 'call'}(...)\`
- Auth comes from environment variables, never from files in the repo: ${meta.auth.length ? meta.auth.map((a) => `\`${a.name}\` (${a.type})`).join(', ') : 'none detected'} → set \`${meta.envPrefix}_TOKEN\`, \`${meta.envPrefix}_COOKIE\` or \`${meta.envPrefix}_HEADERS\` (JSON).

## Endpoints

| Name | Request | Params | Kind |
|---|---|---|---|
${rows}

## Rules

1. Prefer read endpoints. Before calling a **write** endpoint, tell the user exactly what will change and wait for a yes.
2. This API is undocumented. If a call fails with 4xx, re-check params against the table; if it keeps failing, the site has changed: suggest re-recording with \`api-anything record\`.
3. Respect the site's terms of service and rate limits. Do not loop over many pages quickly.
4. Never print or store the user's token or cookie.
`;
}

export function genContractTest(endpoints: InferredEndpoint[]): string {
  const gets = endpoints.filter((e) => e.method === 'GET' && !e.graphql && e.replay.length);
  return `// Generated by api-anything. Replays recorded GET requests and checks the responses still match the inferred schema.
// Run: node --test verify-contract.mjs   (set the same auth env vars as the client)
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from './index.mjs';
import { SCHEMAS } from './endpoints.mjs';

const api = new Client();
const CASES = ${JSON.stringify(gets.map((e) => ({ name: e.name, args: replayArgs(e) })), null, 2)};

function check(value, schema, at = '$', problems = []) {
  if (!schema || !schema.type || problems.length > 10) return problems;
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const t = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'number' ? (Number.isInteger(value) ? 'integer' : 'number') : typeof value;
  if (!types.includes(t) && !(t === 'integer' && types.includes('number'))) { problems.push(at + ': expected ' + types.join('|') + ', got ' + t); return problems; }
  if (t === 'object' && schema.properties) {
    for (const k of schema.required || []) if (!(k in value)) problems.push(at + '.' + k + ': missing');
    for (const [k, v] of Object.entries(value)) if (schema.properties[k]) check(v, schema.properties[k], at + '.' + k, problems);
  }
  if (t === 'array' && schema.items) value.slice(0, 3).forEach((v, i) => check(v, schema.items, at + '[' + i + ']', problems));
  return problems;
}

for (const c of CASES) {
  test(c.name, async () => {
    const data = await api[c.name](c.args);
    assert.deepEqual(check(data, SCHEMAS[c.name].response), []);
  });
}
`;
}

/** Arguments that reproduce the first recorded request of an endpoint. */
export function replayArgs(e: InferredEndpoint): Record<string, unknown> {
  const firstReplay = e.replay[0];
  if (!firstReplay) return {};
  const u = new URL(firstReplay.url);
  const segs = u.pathname.split('/').filter(Boolean);
  const args: Record<string, unknown> = {};
  for (const p of e.pathParams) {
    const v = decodeURIComponent(segs[p.index] ?? p.example);
    args[p.name] = p.type === 'integer' ? Number(v) : v;
  }
  for (const q of e.query) {
    const v = u.searchParams.get(q.name);
    if (v !== null) args[q.name] = q.type === 'integer' || q.type === 'number' ? Number(v) : q.type === 'boolean' ? v === 'true' : v;
  }
  if (firstReplay.body && e.method !== 'GET') args.body = firstReplay.body;
  return args;
}

export function genReadme(endpoints: InferredEndpoint[], meta: BundleMeta): string {
  return `# ${meta.slug}-api

Unofficial client for **${meta.title}**, generated by [api-anything](https://github.com/kim40404/api-anything) from recorded browser traffic.

| File | What |
|---|---|
| \`index.mjs\` + \`index.d.ts\`/\`.d.mts\` | Typed, zero-dependency JS/TS SDK (Node ≥ 18, Deno, Bun, browsers) |
| \`client.py\` | Typed, zero-dependency Python 3.9+ SDK (\`urllib.request\`) |
| \`mcp-server.mjs\` | MCP server: every read-only endpoint is a tool |
| \`SKILL.md\` | Agent skill describing the API |
| \`openapi.json\` | OpenAPI 3.1 spec |
| \`verify-contract.mjs\` | Replays recorded requests and checks the schema still matches |

## TypeScript / JS SDK

\`\`\`js
import { Client } from './index.mjs';
const api = new Client({ token: process.env.${meta.envPrefix}_TOKEN });
console.log(await api.${endpoints[0]?.name || 'call'}(${JSON.stringify(endpoints[0] && endpoints[0].replay.length ? replayArgs(endpoints[0]) : {})}));
\`\`\`

## Python SDK

\`\`\`python
from client import Client

api = Client()  # reads ${meta.envPrefix}_TOKEN / ${meta.envPrefix}_COOKIE / ${meta.envPrefix}_BASE_URL
print(api.${endpoints[0] ? snake(endpoints[0].name) : 'call'}())
\`\`\`

## MCP

\`\`\`json
{ "mcpServers": { "${meta.slug}": { "command": "node", "args": ["/absolute/path/to/${meta.slug}-api/mcp-server.mjs"], "env": { "${meta.envPrefix}_TOKEN": "..." } } } }
\`\`\`

Write endpoints are hidden unless \`${meta.envPrefix}_ALLOW_WRITES=1\`.

## Endpoints

${endpoints.map((e) => `- \`${e.name}\`: ${describe(e)}`).join('\n')}

> Undocumented API. It can change or break at any time. Use your own account, respect the site's terms and rate limits.
`;
}

export function writeAll(outDir: string, endpoints: InferredEndpoint[], meta: BundleMeta): string[] {
  fs.mkdirSync(outDir, { recursive: true });
  const specDoc: InferredApiSpec = { generator: `api-anything@${VERSION}`, meta, endpoints };
  const files: Record<string, string> = {
    'endpoints.mjs': genEndpointsModule(endpoints),
    'index.mjs': genIndex(endpoints, meta),
    'index.d.ts': genDts(endpoints, meta),
    'index.d.mts': genDts(endpoints, meta),
    'client.py': genPythonClient(endpoints, meta),
    'mcp-server.mjs': genMcpServer(meta),
    'openapi.json': JSON.stringify(genOpenApi(endpoints, meta), null, 2) + '\n',
    'SKILL.md': genSkill(endpoints, meta),
    'verify-contract.mjs': genContractTest(endpoints),
    'README.md': genReadme(endpoints, meta),
    'api-anything.json': JSON.stringify(specDoc, null, 2) + '\n',
    'package.json':
      JSON.stringify(
        {
          name: `${meta.slug}-api`,
          version: '0.1.0',
          private: true,
          type: 'module',
          description: `Unofficial client for ${meta.title} (generated by api-anything)`,
          main: './index.mjs',
          types: './index.d.ts',
          exports: { '.': { types: './index.d.mts', default: './index.mjs' } },
          bin: { [`${meta.slug}-mcp`]: './mcp-server.mjs' },
          scripts: { test: 'node --test verify-contract.mjs', mcp: 'node mcp-server.mjs' },
        },
        null,
        2,
      ) + '\n',
  };
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(outDir, name), content);
  try {
    fs.chmodSync(path.join(outDir, 'mcp-server.mjs'), 0o755);
  } catch {
    /* windows */
  }
  return Object.keys(files);
}
