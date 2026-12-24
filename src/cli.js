import fs from 'node:fs';
import path from 'node:path';
import { loadHar, extractSamples, detectAuth } from './har.js';
import { inferEndpoints, summarize } from './infer.js';
import { writeAll, describe } from './gen/index.js';
import { verify } from './verify.js';
import { record } from './record.js';

const HELP = `api-anything — any website → typed SDK + MCP server + agent skill, from your own browser session

  api-anything <url>                         record → build → verify in one go
  api-anything record <url> [-o site.har] [--headless] [--wait ms] [--no-profile]
  api-anything build <file.har> [-o dir] [--name slug] [--host a.com,b.com] [--exclude cdn.com]
  api-anything inspect <file.har> [--host ...]  list the endpoints that would be generated
  api-anything verify <dir> [--token T] [--cookie C] [--header "K: V"] [--base-url URL]

Output (<dir>): index.mjs + index.d.ts (SDK), mcp-server.mjs, SKILL.md, openapi.json, verify-contract.mjs
Secrets (tokens, cookies, api keys) are never written to the output. Auth is read from env vars at run time.`;

export function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '-o') { a.out = argv[++i]; continue; }
    if (x.startsWith('--no-')) { a[x.slice(5)] = false; continue; }
    if (x.startsWith('--')) {
      const k = x.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) a[k] = true;
      else if (a[k] !== undefined) a[k] = [].concat(a[k], argv[++i]);
      else a[k] = argv[++i];
      continue;
    }
    a._.push(x);
  }
  return a;
}

export function slugFor(host) {
  const h = host.replace(/:\d+$/, '').replace(/^(?:www|api|app|m)\./, '');
  if (/^\d{1,3}(?:\.\d{1,3}){3}$|^\[.*\]$/.test(h)) return 'local';
  const parts = h.split('.');
  const label = parts.length >= 2 && !/^\d+$/.test(parts[parts.length - 1]) ? parts[parts.length - (/^(?:co|com|net|org|ac|go|or)$/.test(parts[parts.length - 2]) && parts.length > 2 ? 3 : 2)] : parts[0];
  return label.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'site';
}

export function analyzeHar(file, { host, exclude } = {}) {
  const entries = loadHar(file);
  const includeHosts = host ? String(host).split(',').map((s) => s.trim()).filter(Boolean) : null;
  const excludeHosts = exclude ? [].concat(exclude).flatMap((s) => String(s).split(',')).map((s) => s.trim()) : [];
  const samples = extractSamples(entries, { includeHosts, excludeHosts });
  const endpoints = inferEndpoints(samples);
  const auth = detectAuth(samples);
  return { entries, samples, endpoints, auth };
}

export function buildFromHar(file, { out, name, host, exclude } = {}) {
  const { entries, samples, endpoints, auth } = analyzeHar(file, { host, exclude });
  if (!endpoints.length) throw new Error(`No API calls found in ${file} (${entries.length} requests, none returned JSON). Use the site's dynamic features while recording (search, open items, paginate), then try again.`);
  const counts = {};
  for (const e of endpoints) counts[new URL(e.origin).host] = (counts[new URL(e.origin).host] || 0) + e.samples;
  const mainHost = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  const slug = name || slugFor(mainHost);
  const meta = {
    slug,
    title: mainHost,
    source: path.basename(file),
    envPrefix: envPrefixFor(slug),
    ...summarize(endpoints, auth),
  };
  const outDir = path.resolve(out || `${slug}-api`);
  const files = writeAll(outDir, endpoints, meta);
  return { outDir, files, endpoints, meta, samples: samples.length, requests: entries.length };
}

export function envPrefixFor(slug) {
  const p = slug.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return /^[A-Z]/.test(p) ? p : `API_${p}`;
}

function headersFrom(list) {
  if (!list) return undefined;
  const out = {};
  for (const h of [].concat(list)) {
    const i = String(h).indexOf(':');
    if (i > 0) out[h.slice(0, i).trim()] = h.slice(i + 1).trim();
  }
  return out;
}

function printEndpoints(endpoints) {
  const w = Math.max(...endpoints.map((e) => e.name.length), 4);
  for (const e of endpoints) {
    console.log(`  ${e.readOnly ? ' ' : '✎'} ${e.name.padEnd(w)}  ${e.method.padEnd(6)} ${new URL(e.origin).host}${e.pathTemplate}${e.graphql ? ` #${e.graphql.operationName}` : ''}  ×${e.samples}`);
  }
}

function printVerify(r) {
  for (const x of r.results) {
    if (x.skipped) console.log(`  ·  ${x.name}  (skipped: ${x.skipped})`);
    else console.log(`  ${x.ok ? '✔' : '✖'}  ${x.name}  ${x.ms}ms${x.ok ? '' : `  ${x.problems.slice(0, 2).join('; ')}`}`);
  }
  console.log(`\n${r.passed}/${r.tested} read endpoints verified live${r.score != null ? ` (${Math.round(r.score * 100)}%)` : ''}`);
}

export async function main(argv = process.argv.slice(2)) {
  const a = parseArgs(argv);
  let [cmd, target] = a._;
  if (cmd && /^https?:\/\//.test(cmd)) { target = cmd; cmd = 'go'; }
  try {
    switch (cmd) {
      case 'record': {
        if (!target) throw new Error('usage: api-anything record <url> [-o site.har]');
        const har = await record(target, { out: a.out, headless: Boolean(a.headless), waitMs: Number(a.wait) || 0, profile: a.profile !== false });
        console.log(`✔ saved ${har}\nNext: api-anything build ${path.relative(process.cwd(), har)}`);
        return 0;
      }
      case 'inspect': {
        if (!target) throw new Error('usage: api-anything inspect <file.har>');
        const { entries, samples, endpoints, auth } = analyzeHar(target, a);
        console.log(`${entries.length} requests → ${samples.length} API calls → ${endpoints.length} endpoints (✎ = writes data)\n`);
        printEndpoints(endpoints);
        console.log(`\nauth: ${auth.length ? auth.map((x) => `${x.name} (${x.type})`).join(', ') : 'none detected'}`);
        return 0;
      }
      case 'build': {
        if (!target) throw new Error('usage: api-anything build <file.har> [-o dir]');
        const r = buildFromHar(target, a);
        console.log(`${r.requests} requests → ${r.samples} API calls → ${r.endpoints.length} endpoints\n`);
        printEndpoints(r.endpoints);
        console.log(`\n✔ wrote ${r.files.length} files to ${r.outDir}`);
        console.log(`  auth: ${r.meta.auth.length ? `${r.meta.auth.map((x) => x.name).join(', ')} → set ${r.meta.envPrefix}_TOKEN / ${r.meta.envPrefix}_COOKIE / ${r.meta.envPrefix}_HEADERS` : 'none needed'}`);
        console.log(`  next: api-anything verify ${path.relative(process.cwd(), r.outDir) || '.'}`);
        return 0;
      }
      case 'verify': {
        if (!target) throw new Error('usage: api-anything verify <dir>');
        const r = await verify(path.resolve(target), { token: a.token, cookie: a.cookie, headers: headersFrom(a.header), baseUrl: a.baseUrl });
        printVerify(r);
        return r.tested && r.passed === r.tested ? 0 : 1;
      }
      case 'go': {
        const har = await record(target, { out: a.out ? `${a.out}.har` : undefined, headless: Boolean(a.headless), waitMs: Number(a.wait) || 0, profile: a.profile !== false });
        const r = buildFromHar(har, { ...a, out: a.out });
        console.log(`\n${r.endpoints.length} endpoints → ${r.outDir}\n`);
        printEndpoints(r.endpoints);
        console.log('\nVerifying against the live site (read endpoints only)…');
        const v = await verify(r.outDir, { token: a.token, cookie: a.cookie, headers: headersFrom(a.header) });
        printVerify(v);
        if (r.meta.auth.length && v.passed < v.tested) console.log(`\nSome calls need your login. Set ${r.meta.envPrefix}_COOKIE / _TOKEN (copy from DevTools) and run verify again.`);
        return 0;
      }
      case undefined: case 'help': case '--help':
        console.log(HELP);
        return 0;
      default:
        console.error(`unknown command "${cmd}"\n\n${HELP}`);
        return 2;
    }
  } catch (e) {
    console.error(`✖ ${e.message}`);
    return 1;
  }
}

export { describe };
