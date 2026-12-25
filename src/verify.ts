import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { validate } from './schema.js';
import { replayArgs, type InferredApiSpec } from './gen/index.js';

export interface VerifyOptions {
  token?: string;
  cookie?: string;
  headers?: Record<string, string>;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export type VerifyEndpointResult =
  | {
      name: string;
      skipped: string;
      ok?: undefined;
      status?: undefined;
      problems?: undefined;
      ms?: undefined;
    }
  | {
      name: string;
      skipped?: undefined;
      ok: boolean;
      status?: number | null;
      problems: string[];
      ms: number;
    };

export interface VerifyReport {
  date: string;
  passed: number;
  tested: number;
  score: number | null;
  results: VerifyEndpointResult[];
}

type GeneratedSdkClient = Record<
  string,
  (args: Record<string, unknown>, opts?: { signal?: AbortSignal }) => Promise<unknown>
>;

interface GeneratedSdkModule {
  Client: new (options: Record<string, unknown>) => GeneratedSdkClient;
}

/**
 * Replay every recorded read request against the live site with the generated SDK
 * and check the status and the response shape. Writes verify-report.json.
 */
export async function verify(
  outDir: string,
  { token, cookie, headers, baseUrl, fetchImpl, timeoutMs = 20000 }: VerifyOptions = {},
): Promise<VerifyReport> {
  const spec = JSON.parse(fs.readFileSync(path.join(outDir, 'api-anything.json'), 'utf8')) as InferredApiSpec;
  const mod = (await import(pathToFileURL(path.join(outDir, 'index.mjs')).href + `?t=${Date.now()}`)) as GeneratedSdkModule;
  const api = new mod.Client({ token, cookie, headers, baseUrl, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  const results: VerifyEndpointResult[] = [];
  for (const e of spec.endpoints) {
    if (!e.readOnly || !e.replay?.length) {
      results.push({ name: e.name, skipped: e.readOnly ? 'no successful sample' : 'write endpoint (not replayed)' });
      continue;
    }
    const firstBody = e.replay[0].body;
    const gqlVariables =
      firstBody && typeof firstBody === 'object' && !Array.isArray(firstBody) && 'variables' in firstBody
        ? ((firstBody as { variables?: unknown }).variables ?? {})
        : {};
    const args = e.graphql ? { variables: gqlVariables } : replayArgs(e);
    const t0 = Date.now();
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      const data = await api[e.name](args, { signal: ctl.signal });
      clearTimeout(timer);
      const problems = validate(data, e.response);
      results.push({ name: e.name, ok: problems.length === 0, problems, ms: Date.now() - t0 });
    } catch (err: unknown) {
      const status =
        err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
          ? (err as { status: number }).status
          : null;
      const message = err instanceof Error ? err.message : String(err);
      results.push({ name: e.name, ok: false, status, problems: [message.slice(0, 300)], ms: Date.now() - t0 });
    }
  }
  const tested = results.filter((r) => !r.skipped);
  const passed = tested.filter((r) => r.ok).length;
  const report: VerifyReport = {
    date: new Date().toISOString(),
    passed,
    tested: tested.length,
    score: tested.length ? passed / tested.length : null,
    results,
  };
  fs.writeFileSync(path.join(outDir, 'verify-report.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}

export const verifyLive = verify;
