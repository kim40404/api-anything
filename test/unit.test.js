import test from 'node:test';
import assert from 'node:assert/strict';
import { isIdLike, singular, camel, operationName, inferEndpoints } from '../dist/infer.js';
import { inferSchema, mergeSchemas, validate, toTs } from '../dist/schema.js';
import { extractSamples, detectAuth } from '../dist/har.js';
import { slugFor, parseArgs, envPrefixFor } from '../dist/cli.js';
import {
  parseHar,
  inferJsonSchema,
  generateBundle,
  verifyLive,
  recordHar,
  snake,
  genPythonClient,
  runWizard,
  WIZARD_MENU,
  startMcpServer,
  MCP_TOOLS,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
} from '../dist/index.js';
import { buildRequest } from './helpers.js';

test('id-like path segments', () => {
  for (const s of ['123', '550e8400-e29b-41d4-a716-446655440000', '507f1f77bcf86cd799439011', 'a8Kx92mQp0Zt', '2026-12-24', 'kopi-gayo-250g-1234']) assert.ok(isIdLike(s), s);
  for (const s of ['products', 'v1', 'v2', 'api', 'graphql', 'order-history', 'me', 'search', 'user-profile-v2']) assert.ok(!isIdLike(s), s);
});

test('naming', () => {
  assert.equal(singular('categories'), 'category');
  assert.equal(singular('addresses'), 'address');
  assert.equal(singular('status'), 'status');
  assert.equal(singular('boxes'), 'box');
  assert.equal(camel('get', 'user', 'profile'), 'getUserProfile');
  assert.equal(camel('list', 'order-items'), 'listOrderItems');
  const arr = { type: 'array', items: {} };
  assert.equal(operationName('GET', ['api', 'v1', 'products'], arr), 'listProducts');
  assert.equal(operationName('GET', ['api', 'v1', 'products', '{}'], { type: 'object' }), 'getProduct');
  assert.equal(operationName('GET', ['users', '{}', 'orders'], arr), 'listUserOrders');
  assert.equal(operationName('POST', ['api', 'cart', 'items'], null), 'createCartItem');
  assert.equal(operationName('DELETE', ['api', 'cart', 'items', '{}'], null), 'deleteCartItem');
  assert.equal(operationName('GET', ['api', 'search'], { type: 'object' }), 'search');
  assert.equal(operationName('GET', ['api', 'me'], { type: 'object' }), 'getMe');
  assert.equal(operationName('POST', ['auth', 'login'], null), 'authLogin');
});

test('schema inference, merge, validation and TypeScript', () => {
  const a = inferSchema({ id: 1, name: 'x', tags: ['a'], at: '2026-01-01T00:00:00Z', extra: null });
  const b = inferSchema({ id: 2.5, name: 'y', tags: [], at: '2026-01-02T00:00:00Z', extra: 3 });
  const m = mergeSchemas(a, b);
  assert.equal(m.properties.id.type, 'number');
  assert.equal(m.properties.at.format, 'date-time');
  assert.deepEqual(m.properties.extra.type, ['null', 'integer']);
  assert.equal(m.properties.tags.items.type, 'string');
  const c = mergeSchemas(m, inferSchema({ id: 3, name: 'z', tags: [] , at: '2026-01-03'}));
  assert.ok(!c.required.includes('extra'));
  assert.deepEqual(validate({ id: 1, name: 'n', tags: [], at: 'x' }, c), []);
  assert.match(validate({ id: 'no', name: 'n', tags: [], at: 'x' }, c)[0], /\$\.id: expected number, got string/);
  assert.match(validate({ name: 'n', tags: [], at: 'x' }, c)[0], /id: missing/);
  const ts = toTs(c);
  assert.match(ts, /id: number;/);
  assert.match(ts, /extra\?: null \| number;/);
  assert.equal(toTs(inferSchema([{ 'a-b': 1 }])), '{\n  "a-b": number;\n}[]');
});

const entry = (method, url, status, mime, text, extra = {}) => ({
  startedDateTime: '2026-12-24T00:00:00Z',
  request: { method, url, headers: extra.headers || [], postData: extra.postData },
  response: { status, headers: [], content: { mimeType: mime, text, encoding: extra.encoding } },
});

test('HAR filtering keeps only API calls', () => {
  const entries = [
    entry('GET', 'https://shop.test/api/items?page=1', 200, 'application/json', '{"items":[1]}', { headers: [{ name: 'Authorization', value: 'Bearer abc' }, { name: ':authority', value: 'x' }] }),
    entry('GET', 'https://shop.test/app.js', 200, 'application/javascript', 'x'),
    entry('GET', 'https://shop.test/logo.png', 200, 'image/png', ''),
    entry('GET', 'https://shop.test/', 200, 'text/html', '<html>'),
    entry('POST', 'https://www.google-analytics.com/g/collect', 204, '', ''),
    entry('GET', 'https://shop.test/api/boom', 500, 'application/json', '{}'),
    entry('OPTIONS', 'https://shop.test/api/items', 204, '', ''),
    entry('GET', 'https://shop.test/api/b64', 200, 'application/json', Buffer.from('{"ok":true}').toString('base64'), { encoding: 'base64' }),
    entry('DELETE', 'https://shop.test/api/items/9', 204, '', ''),
    entry('POST', 'https://shop.test/api/login', 200, 'application/json', '{"ok":1}', { postData: { mimeType: 'application/x-www-form-urlencoded', text: 'user=a&pw=b' } }),
  ];
  const s = extractSamples(entries);
  assert.deepEqual(s.map((x) => `${x.method} ${x.path}`), ['GET /api/items', 'GET /api/b64', 'DELETE /api/items/9', 'POST /api/login']);
  assert.deepEqual(s[1].resBody, { ok: true });
  assert.deepEqual(s[3].reqBody, { user: 'a', pw: 'b' });
  assert.equal(s[3].reqType, 'form');
  assert.ok(!s[0].reqHeaders.some((h) => h.name.startsWith(':')));
  assert.deepEqual(detectAuth(s), [{ name: 'authorization', type: 'bearer' }]);
  assert.deepEqual(extractSamples(entries, { includeHosts: ['other.test'] }), []);
});

test('slug variance turns repeated slugs into params; different resources stay apart', () => {
  const mk = (p) => ({ method: 'GET', url: 'https://s.t' + p, origin: 'https://s.t', host: 's.t', path: p, query: [], reqHeaders: [], reqBody: null, reqType: null, status: 200, resBody: { ok: 1 } });
  const eps = inferEndpoints([mk('/p/red-shoes'), mk('/p/blue-hat'), mk('/p/green-bag'), mk('/api/users'), mk('/api/orders')]);
  const paths = eps.map((e) => e.pathTemplate).sort();
  assert.deepEqual(paths, ['/api/orders', '/api/users', '/p/{pSlug}'.replace('pSlug', eps.find((e) => e.pathTemplate.startsWith('/p/')).pathParams[0].name)]);
});

test('cli helpers', () => {
  assert.equal(slugFor('www.tokopedia.com'), 'tokopedia');
  assert.equal(slugFor('api.shop.co.id'), 'shop');
  assert.equal(slugFor('localhost:4321'), 'localhost');
  assert.equal(slugFor('10.0.0.5:80'), 'local');
  assert.equal(envPrefixFor('9gag'), 'API_9GAG');
  assert.equal(envPrefixFor('my-shop'), 'MY_SHOP');
  const a = parseArgs(['build', 'x.har', '-o', 'out', '--header', 'A: 1', '--header', 'B: 2', '--headless', '--no-profile']);
  assert.deepEqual(a, { _: ['build', 'x.har'], out: 'out', header: ['A: 1', 'B: 2'], headless: true, profile: false });
});

test('runtime request builder', async () => {
  const ep = { name: 'getP', method: 'GET', origin: 'https://s.t', path: '/p/{id}', query: [{ name: 'q' }], bodyType: null, graphql: null };
  const r = await buildRequest(ep, { id: 'a b', q: 'x', ignored: 1 }, { token: 'T', baseUrls: { 'https://s.t': 'http://localhost:1' } });
  assert.equal(r.url, 'http://localhost:1/p/a%20b?q=x');
  assert.equal(r.init.headers.authorization, 'Bearer T');
  assert.equal(r.init.body, undefined);
  await assert.rejects(async () => buildRequest(ep, {}, {}), /missing path parameter "id"/);
  const post = await buildRequest({ ...ep, method: 'POST', path: '/c', bodyType: 'json' }, { qty: 2 }, { token: 'Basic zz' });
  assert.equal(post.init.body, '{"qty":2}');
  assert.equal(post.init.headers.authorization, 'Basic zz');
  const gql = await buildRequest({ ...ep, method: 'POST', path: '/graphql', graphql: { operationName: 'Op', query: 'query Op { a }' } }, { variables: { x: 1 } });
  assert.deepEqual(JSON.parse(gql.init.body), { operationName: 'Op', query: 'query Op { a }', variables: { x: 1 } });
});

test('programmatic public API exports', () => {
  const parsed = parseHar({
    log: {
      version: '1.2',
      entries: [
        entry('GET', 'https://shop.test/api/v1/orders/42', 200, 'application/json', '{"id":42,"paid":true}', {
          headers: [{ name: 'X-Api-Key', value: 'top-secret' }],
        }),
      ],
    },
  });
  assert.equal(parsed.samples.length, 1);
  assert.deepEqual(parsed.auth, [{ name: 'x-api-key', type: 'header' }]);
  assert.deepEqual(inferJsonSchema({ ok: true }), { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] });
  assert.equal(typeof generateBundle, 'function');
  assert.equal(typeof verifyLive, 'function');
  assert.equal(typeof recordHar, 'function');
  assert.equal(typeof genPythonClient, 'function');
  assert.equal(typeof runWizard, 'function');
  assert.match(WIZARD_MENU, /1\) Record a live website/);
  assert.equal(typeof startMcpServer, 'function');
  assert.equal(MCP_SERVER_NAME, 'api-anything');
  assert.equal(MCP_SERVER_VERSION, '0.1.2');
  assert.equal(MCP_TOOLS.length, 3);
  assert.equal(snake('listProductReviews'), 'list_product_reviews');
  assert.equal(snake('getOAuthToken'), 'get_oauth_token');
  assert.equal(snake('import'), 'import_');
});
