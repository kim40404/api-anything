import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createShop } from '../fixtures/shop-server.mjs';
import { buildFromHar } from '../dist/cli.js';
import { verify } from '../dist/verify.js';
import { record } from '../dist/record.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'api-anything-'));
const TOKEN = 'demo-token-123';
const EXPECTED = ['createCartItem', 'getCategories', 'getMe', 'getProduct', 'listProductReviews', 'listProducts', 'search'];

let server, base;
test.before(async () => {
  server = createShop();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections?.(); server.close(); });

/** Make a HAR the way a browser would, by really calling the server. */
async function syntheticHar(file) {
  const calls = [
    ['GET', '/'], ['GET', '/app.js'],
    ['GET', '/api/v1/products?page=1&limit=2'], ['GET', '/api/v1/products?page=2&limit=2'],
    ['GET', '/api/v1/products/101'], ['GET', '/api/v1/products/102'], ['GET', '/api/v1/products/103'],
    ['GET', '/api/v1/products/101/reviews'], ['GET', '/api/v1/me', { authorization: `Bearer ${TOKEN}` }],
    ['GET', '/api/v1/search?q=kopi&api_key=SECRET-KEY-SHOULD-NOT-LEAK'],
    ['POST', '/api/v1/cart/items', { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, { productId: 101, qty: 2 }],
    ['POST', '/graphql', { 'content-type': 'application/json' }, { operationName: 'GetCategories', query: 'query GetCategories($limit: Int) { categories(limit: $limit) { slug name } }', variables: { limit: 5 } }],
  ];
  const entries = [];
  for (const [method, p, headers = {}, body] of calls) {
    const res = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    entries.push({
      startedDateTime: new Date().toISOString(),
      request: { method, url: base + p, headers: Object.entries(headers).map(([name, value]) => ({ name, value })), ...(body ? { postData: { mimeType: 'application/json', text: JSON.stringify(body) } } : {}) },
      response: { status: res.status, headers: [], content: { mimeType: res.headers.get('content-type'), text } },
    });
  }
  fs.writeFileSync(file, JSON.stringify({ log: { version: '1.2', entries } }));
}

function mcp(dir, messages, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(dir, 'mcp-server.mjs')], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
    const out = new Map();
    let buf = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(`MCP timeout, got ${[...out.keys()]}`)); }, 8000);
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); out.set(m.id, m); }
      if ([...messages.filter((m) => m.id !== undefined)].every((m) => out.has(m.id))) {
        clearTimeout(timer);
        child.stdin.end();
        child.kill();
        resolve(out);
      }
    });
    for (const m of messages) child.stdin.write(JSON.stringify(m) + '\n');
  });
}

function runAsync(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('synthetic HAR → build → verify → SDK → MCP → contract tests → types', async () => {
  const dir = tmp();
  const har = path.join(dir, 'shop.har');
  await syntheticHar(har);
  const out = path.join(dir, 'shop-api');
  const r = buildFromHar(har, { out, name: 'shop' });
  assert.deepEqual(r.endpoints.map((e) => e.name).sort(), EXPECTED);
  assert.equal(r.meta.envPrefix, 'SHOP');
  assert.equal(r.files.length, 12);
  assert.ok(r.files.includes('client.py'));
  assert.ok(fs.existsSync(path.join(out, 'client.py')));

  // no secret from the recording may reach any generated file (including client.py)
  for (const f of fs.readdirSync(out)) {
    const text = fs.readFileSync(path.join(out, f), 'utf8');
    assert.ok(!text.includes(TOKEN), `${f} leaks the token`);
    assert.ok(!text.includes('SECRET-KEY-SHOULD-NOT-LEAK'), `${f} leaks the api_key`);
  }

  const noAuth = await verify(out, {});
  assert.equal(noAuth.tested, 6);
  assert.equal(noAuth.passed, 5, 'getMe needs the token');
  const withAuth = await verify(out, { token: TOKEN });
  assert.equal(withAuth.passed, 6, JSON.stringify(withAuth.results));
  assert.ok(fs.existsSync(path.join(out, 'verify-report.json')));

  // the SDK works on its own
  const { Client, ApiError } = await import(pathToFileURL(path.join(out, 'index.mjs')).href);
  const api = new Client({ token: TOKEN });
  assert.equal((await api.getProduct({ productId: 103 })).name, 'Bika Ambon');
  assert.equal((await api.listProducts({ page: 1, limit: 3 })).items.length, 3);
  assert.equal((await api.createCartItem({ body: { productId: 102, qty: 1 } })).total, 170000);
  assert.deepEqual((await api.getCategories({ variables: { limit: 1 } })).data.categories, [{ slug: 'coffee', name: 'Kopi' }]);
  await assert.rejects(new Client({}).getMe(), (e) => e instanceof ApiError && e.status === 401);

  // MCP server: read-only by default, writes behind a flag
  const msgs = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search', arguments: { q: 'bika' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'createCartItem', arguments: { body: { productId: 1, qty: 1 } } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'getMe', arguments: {} } },
    { jsonrpc: '2.0', id: 6, method: 'nope/unknown' },
  ];
  const res = await mcp(out, msgs, { SHOP_TOKEN: TOKEN });
  assert.equal(res.get(1).result.serverInfo.name, 'shop-api');
  const names = res.get(2).result.tools.map((t) => t.name);
  assert.ok(!names.includes('createCartItem'));
  assert.equal(names.length, 6);
  assert.match(res.get(3).result.content[0].text, /Bika Ambon/);
  assert.equal(res.get(4).result.isError, true);
  assert.match(res.get(5).result.content[0].text, /"plan": "pro"/);
  assert.equal(res.get(6).error.code, -32601);
  const writes = await mcp(out, [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }], { SHOP_ALLOW_WRITES: '1' });
  assert.equal(writes.get(1).result.tools.length, 7);

  // generated contract tests pass against the live server (async spawn so our in-process HTTP server can answer)
  const ctEnv = { ...process.env, SHOP_TOKEN: TOKEN };
  delete ctEnv.NODE_TEST_CONTEXT;
  const ct = await runAsync(process.execPath, ['--test', 'verify-contract.mjs'], { cwd: out, env: ctEnv });
  assert.equal(ct.status, 0, ct.stdout + ct.stderr);
  assert.doesNotMatch(ct.stderr, /skipping running files/);

  // openapi is well-formed
  const oa = JSON.parse(fs.readFileSync(path.join(out, 'openapi.json'), 'utf8'));
  assert.equal(oa.openapi, '3.1.0');
  assert.ok(oa.paths['/api/v1/products/{productId}'].get);
  assert.ok(oa.components.securitySchemes.authorization);

  // generated Python SDK (client.py) works end-to-end against the live server (when Python >= 3.9 is available)
  const pyBin = ['python3', 'python'].find((bin) => {
    const chk = spawnSync(bin, ['-c', 'import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)'], { encoding: 'utf8' });
    return chk.status === 0;
  });
  if (pyBin) {
    const pyScript = [
      'import sys',
      `sys.path.insert(0, ${JSON.stringify(out)})`,
      'from client import Client, ApiError',
      'api = Client()',
      'assert api.get_product(product_id=103)["name"] == "Bika Ambon"',
      'assert len(api.list_products(page=1, limit=3)["items"]) == 3',
      'assert api.get_me()["plan"] == "pro"',
      'assert api.create_cart_item(body={"productId": 102, "qty": 1})["total"] == 170000',
      'assert api.get_categories(variables={"limit": 1})["data"]["categories"] == [{"slug": "coffee", "name": "Kopi"}]',
      'assert api.getProduct({"productId": 101})["id"] == 101',
      'try:',
      '    Client(token="").get_me()',
      '    raise AssertionError("expected 401 ApiError")',
      'except ApiError as err:',
      '    assert err.status == 401',
    ].join('\n');
    const pyRun = await runAsync(pyBin, ['-c', pyScript], {
      cwd: out,
      env: { ...process.env, SHOP_TOKEN: TOKEN, SHOP_BASE_URL: base, PYTHONDONTWRITEBYTECODE: '1' },
    });
    assert.equal(pyRun.status, 0, pyRun.stdout + pyRun.stderr);

    const pyValidate = await runAsync(pyBin, [path.join(ROOT, 'python/har_inspect.py'), 'validate', out], {
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    assert.equal(pyValidate.status, 0, pyValidate.stdout + pyValidate.stderr);
  }

  // index.d.ts type-checks in strict mode (when TypeScript is available)
  const tscJs = [path.join(ROOT, 'node_modules/typescript/bin/tsc'), '/opt/npm-tools/node_modules/typescript/bin/tsc'].find((p) => fs.existsSync(p));
  if (tscJs) {
    fs.writeFileSync(path.join(out, 'use.ts'), `import { Client } from './index.mjs';\nconst c = new Client();\nasync function f() { const p = await c.getProduct({ productId: 1 }); const n: number = p.price; const t: string[] = p.tags; return [n, t]; }\nexport { f };\n`);
    const r2 = spawnSync(process.execPath, [tscJs, '--noEmit', '--strict', '--target', 'es2022', '--module', 'nodenext', '--moduleResolution', 'nodenext', 'use.ts'], { cwd: out, encoding: 'utf8' });
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
  }
});

test('real browser recording (Playwright) gives the same endpoints', async (t) => {
  let har;
  try {
    har = await record(`${base}/`, { out: path.join(tmp(), 'rec.har'), headless: true, waitMs: 2500, profile: false, log: () => {} });
  } catch (e) {
    if (/needs Playwright|Executable doesn't exist|browserType\.launch/.test(e.message)) return t.skip('Playwright/Chromium not installed');
    throw e;
  }
  const r = buildFromHar(har, { out: path.join(tmp(), 'out') });
  assert.deepEqual(r.endpoints.map((e) => e.name).sort(), EXPECTED);
  const v = await verify(r.outDir, { token: TOKEN });
  assert.equal(v.passed, v.tested);
});

test('CLI build with no API calls explains what to do', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'empty.har'), JSON.stringify({ log: { entries: [] } }));
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/api-anything.js'), 'build', path.join(dir, 'empty.har')], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /No API calls found/);
  const bad = spawnSync(process.execPath, [path.join(ROOT, 'bin/api-anything.js'), 'inspect', path.join(dir, 'nope.har')], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
});
