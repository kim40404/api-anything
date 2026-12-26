import path from 'node:path';
import readline from 'node:readline';
import { analyzeHar, buildFromHar } from './cli.js';
import { describe } from './gen/index.js';
import { verify } from './verify.js';

export const MCP_SERVER_NAME = 'api-anything';
export const MCP_SERVER_VERSION = '0.1.2';
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_PROTOCOLS = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);

export interface McpServerOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface McpToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'api_anything_inspect_har',
    description:
      'Inspect a browser .har network capture, filter static/tracker noise, and list inferred parameterized REST & GraphQL endpoints and auth schemes without leaking raw secrets.',
    inputSchema: {
      type: 'object',
      properties: {
        harPath: {
          type: 'string',
          description: 'Path to the .har network capture file to inspect.',
        },
        host: {
          type: 'string',
          description: 'Optional comma-separated allowlist of hosts to include.',
        },
        exclude: {
          type: 'string',
          description: 'Optional comma-separated blocklist of hosts to exclude.',
        },
      },
      required: ['harPath'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'api_anything_build_sdk',
    description:
      'Compile a browser .har capture into a zero-secret 12-file bundle: typed TypeScript/ESM SDK (index.mjs + index.d.ts), Python 3.9+ SDK (client.py), stdio MCP server (mcp-server.mjs), OpenAPI 3.1 spec (openapi.json), SKILL.md, and contract test suite.',
    inputSchema: {
      type: 'object',
      properties: {
        harPath: {
          type: 'string',
          description: 'Path to the .har network capture file to compile.',
        },
        outDir: {
          type: 'string',
          description: 'Destination directory for the generated SDK & MCP bundle.',
        },
        name: {
          type: 'string',
          description: 'Optional package slug and environment variable prefix override (e.g. "shop" -> SHOP_TOKEN).',
        },
        host: {
          type: 'string',
          description: 'Optional comma-separated allowlist of hosts to include.',
        },
        exclude: {
          type: 'string',
          description: 'Optional comma-separated blocklist of hosts to exclude.',
        },
      },
      required: ['harPath', 'outDir'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'api_anything_verify_sdk',
    description:
      'Replay recorded read-only endpoints from a generated api-anything SDK directory against the live server and validate response payloads against inferred JSON Schemas.',
    inputSchema: {
      type: 'object',
      properties: {
        sdkDir: {
          type: 'string',
          description: 'Path to the generated SDK bundle directory containing api-anything.json and index.mjs.',
        },
        baseUrl: {
          type: 'string',
          description: 'Optional upstream base URL override (e.g. local test server or staging URL).',
        },
      },
      required: ['sdkDir'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
];

function requireNonEmptyString(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== 'string' || !val.trim()) {
    throw new Error(`Missing or invalid required string parameter "${key}".`);
  }
  return val.trim();
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const val = args[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'string') {
    throw new Error(`Parameter "${key}" must be a string when provided.`);
  }
  const trimmed = val.trim();
  return trimmed || undefined;
}

async function callMcpTool(name: string, rawArgs: unknown): Promise<McpToolResult> {
  if (rawArgs !== undefined && (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))) {
    return {
      content: [{ type: 'text', text: 'Tool arguments must be a JSON object.' }],
      isError: true,
    };
  }
  const args = (rawArgs as Record<string, unknown> | undefined) ?? {};

  try {
    if (name === 'api_anything_inspect_har') {
      const harPath = path.resolve(requireNonEmptyString(args, 'harPath'));
      const host = optionalString(args, 'host');
      const exclude = optionalString(args, 'exclude');
      const { entries, samples, endpoints, auth } = analyzeHar(harPath, { host, exclude });
      const payload = {
        harPath,
        totalRequests: entries.length,
        apiCalls: samples.length,
        endpointCount: endpoints.length,
        readOnlyCount: endpoints.filter((e) => e.readOnly).length,
        origins: [...new Set(endpoints.map((e) => e.origin))],
        auth: auth.map((a) => ({ name: a.name, type: a.type })),
        endpoints: endpoints.map((e) => ({
          name: e.name,
          method: e.method,
          origin: e.origin,
          pathTemplate: e.pathTemplate,
          pathParams: e.pathParams.map((p) => ({ name: p.name, type: p.type })),
          queryParams: e.query.map((q) => ({ name: q.name, type: q.type, required: q.required })),
          graphqlOperation: e.graphql?.operationName ?? null,
          readOnly: e.readOnly,
          pagination: e.pagination,
          statuses: e.statuses,
          samples: e.samples,
          description: describe(e),
        })),
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      };
    }

    if (name === 'api_anything_build_sdk') {
      const harPath = path.resolve(requireNonEmptyString(args, 'harPath'));
      const outDir = path.resolve(requireNonEmptyString(args, 'outDir'));
      const pkgName = optionalString(args, 'name');
      const host = optionalString(args, 'host');
      const exclude = optionalString(args, 'exclude');
      const bundle = buildFromHar(harPath, { out: outDir, name: pkgName, host, exclude });
      const payload = {
        outDir: bundle.outDir,
        slug: bundle.meta.slug,
        envPrefix: bundle.meta.envPrefix,
        totalRequests: bundle.requests,
        apiCalls: bundle.samples,
        endpointCount: bundle.endpoints.length,
        readOnlyCount: bundle.meta.readOnly,
        fileCount: bundle.files.length,
        files: bundle.files,
        auth: bundle.meta.auth.map((a) => ({ name: a.name, type: a.type })),
        endpoints: bundle.endpoints.map((e) => ({
          name: e.name,
          method: e.method,
          origin: e.origin,
          pathTemplate: e.pathTemplate,
          readOnly: e.readOnly,
        })),
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      };
    }

    if (name === 'api_anything_verify_sdk') {
      const sdkDir = path.resolve(requireNonEmptyString(args, 'sdkDir'));
      const baseUrl = optionalString(args, 'baseUrl');
      const report = await verify(sdkDir, { baseUrl });
      const payload = {
        sdkDir,
        passed: report.passed,
        tested: report.tested,
        total: report.results.length,
        score: report.score,
        summary: `${report.passed}/${report.tested} read endpoints verified live`,
        results: report.results,
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      };
    }

    return {
      content: [{ type: 'text', text: `Unknown tool: ${name}` }],
      isError: true,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      content: [{ type: 'text', text: message }],
      isError: true,
    };
  }
}

/**
 * Start the built-in zero-dependency JSON-RPC 2.0 newline-delimited stdio MCP server.
 * Writes strictly JSON-RPC 2.0 messages to output (stdout).
 */
export async function startMcpServer(options: McpServerOptions = {}): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;

  const send = (msg: Record<string, unknown>): void => {
    output.write(`${JSON.stringify(msg)}\n`);
  };
  const reply = (id: string | number | null, result: unknown): void => {
    send({ jsonrpc: '2.0', id, result });
  };
  const fail = (id: string | number | null, code: number, message: string): void => {
    send({ jsonrpc: '2.0', id, error: { code, message } });
  };

  const handleLine = async (line: string): Promise<void> => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg: JsonRpcRequest;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        fail(null, -32600, 'Invalid Request');
        return;
      }
      msg = parsed as JsonRpcRequest;
    } catch {
      fail(null, -32700, 'Parse error');
      return;
    }

    const { id, method, params } = msg;
    const hasId = id !== undefined;

    try {
      if (method === 'initialize') {
        if (!hasId) return;
        const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';
        const protocolVersion = SUPPORTED_PROTOCOLS.has(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
        reply(id ?? null, {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: {
            name: MCP_SERVER_NAME,
            version: MCP_SERVER_VERSION,
          },
        });
        return;
      }

      if (method === 'notifications/initialized' || (typeof method === 'string' && method.startsWith('notifications/'))) {
        return;
      }

      if (method === 'ping') {
        if (hasId) reply(id ?? null, {});
        return;
      }

      if (method === 'tools/list') {
        if (hasId) reply(id ?? null, { tools: MCP_TOOLS });
        return;
      }

      if (method === 'tools/call') {
        if (!hasId) return;
        const toolName = typeof params?.name === 'string' ? params.name : '';
        if (!toolName) {
          reply(id ?? null, {
            content: [{ type: 'text', text: 'Missing tool name in tools/call params.' }],
            isError: true,
          });
          return;
        }
        const result = await callMcpTool(toolName, params?.arguments);
        reply(id ?? null, result);
        return;
      }

      if (hasId) {
        fail(id ?? null, -32601, `Method not found: ${String(method)}`);
      }
    } catch (err: unknown) {
      if (hasId) {
        const message = err instanceof Error ? err.message : String(err);
        fail(id ?? null, -32603, message);
      }
    }
  };

  await new Promise<void>((resolve) => {
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    let chain = Promise.resolve();

    rl.on('line', (line: string) => {
      chain = chain.then(() => handleLine(line));
    });

    rl.on('close', () => {
      chain.then(() => resolve(), () => resolve());
    });
  });
}
