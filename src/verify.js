import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { validate } from './schema.js';
import { replayArgs } from './gen/index.js';

/**
 * Replay every recorded read request against the live site with the generated SDK
 * and check the status and the response shape. Writes verify-report.json.
 */
export async function verify(outDir, { token, cookie, headers, baseUrl, fetchImpl, timeoutMs = 20000 } = {}) {
  const spec = JSON.parse(fs.readFileSync(path.join(outDir, 'api-anything.json'), 'utf8'));
  const mod = await import(pathToFileURL(path.join(outDir, 'index.mjs')).href + `?t=${Date.now()}`);
  const api = new mod.Client({ token, cookie, headers, baseUrl, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  const results = [];
  for (const e of spec.endpoints) {
    if (!e.readOnly || !e.replay?.length) { results.push({ name: e.name, skipped: e.readOnly ? 'no successful sample' : 'write endpoint (not replayed)' }); continue; }
    const args = e.graphql ? { variables: e.replay[0].body?.variables ?? {} } : replayArgs(e);
    const t0 = Date.now();
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      const data = await api[e.name](args, { signal: ctl.signal });
      clearTimeout(timer);
      const problems = validate(data, e.response);
      results.push({ name: e.name, ok: problems.length === 0, problems, ms: Date.now() - t0 });
    } catch (err) {
      results.push({ name: e.name, ok: false, status: err.status ?? null, problems: [String(err.message || err).slice(0, 300)], ms: Date.now() - t0 });
    }
  }
  const tested = results.filter((r) => !r.skipped);
  const passed = tested.filter((r) => r.ok).length;
  const report = { date: new Date().toISOString(), passed, tested: tested.length, score: tested.length ? passed / tested.length : null, results };
  fs.writeFileSync(path.join(outDir, 'verify-report.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}
