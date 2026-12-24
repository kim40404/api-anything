// Demo shop used by tests and the README demo. Zero dependencies.
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PRODUCTS = [
  { id: 101, name: 'Kopi Gayo 250g', price: 85000, currency: 'IDR', tags: ['coffee'], rating: 4.8, stock: 12, updatedAt: '2026-12-01T10:00:00Z' },
  { id: 102, name: 'Teh Tarik Mix', price: 42000.5, currency: 'IDR', tags: [], rating: null, stock: 0, updatedAt: '2026-11-20T08:30:00Z' },
  { id: 103, name: 'Bika Ambon', price: 60000, currency: 'IDR', tags: ['cake', 'medan'], rating: 4.9, stock: 5, updatedAt: '2026-12-10T12:00:00Z' },
];
const TOKEN = 'demo-token-123';

const PAGE = `<!doctype html><html><head><title>Toko Demo</title><script src="/app.js" defer></script></head>
<body><h1>Toko Demo</h1><div id="out">loading…</div></body></html>`;
const APP = `
const H = { authorization: 'Bearer ${TOKEN}' };
const j = (r) => r.json();
(async () => {
  const list = await fetch('/api/v1/products?page=1&limit=2').then(j);
  await fetch('/api/v1/products?page=2&limit=2').then(j);
  for (const id of [101, 102, 103]) await fetch('/api/v1/products/' + id).then(j);
  await fetch('/api/v1/products/101/reviews').then(j);
  await fetch('/api/v1/me', { headers: H }).then(j);
  await fetch('/api/v1/search?q=kopi&api_key=SECRET-KEY-SHOULD-NOT-LEAK').then(j);
  await fetch('/api/v1/cart/items', { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ productId: 101, qty: 2 }) }).then(j);
  await fetch('/graphql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operationName: 'GetCategories', query: 'query GetCategories($limit: Int) { categories(limit: $limit) { slug name } }', variables: { limit: 5 } }) }).then(j);
  document.getElementById('out').textContent = 'done ' + list.items.length;
  document.title = 'ready';
})();`;

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'content-type': type });
  res.end(type.includes('json') ? JSON.stringify(body) : body);
}

export function createShop() {
  return http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const auth = req.headers.authorization === `Bearer ${TOKEN}`;
    let body = '';
    for await (const c of req) body += c;
    const p = u.pathname;
    if (p === '/') return send(res, 200, PAGE, 'text/html');
    if (p === '/app.js') return send(res, 200, APP, 'application/javascript');
    if (p === '/favicon.ico') return send(res, 404, '', 'text/plain');
    if (p === '/api/v1/products' && req.method === 'GET') {
      const page = Number(u.searchParams.get('page') || 1), limit = Number(u.searchParams.get('limit') || 10);
      return send(res, 200, { items: PRODUCTS.slice((page - 1) * limit, page * limit), page, total: PRODUCTS.length, next: page * limit < PRODUCTS.length ? page + 1 : null });
    }
    let m;
    if ((m = p.match(/^\/api\/v1\/products\/(\d+)$/))) {
      const prod = PRODUCTS.find((x) => x.id === Number(m[1]));
      return prod ? send(res, 200, prod) : send(res, 404, { error: 'not found' });
    }
    if ((m = p.match(/^\/api\/v1\/products\/(\d+)\/reviews$/))) return send(res, 200, [{ id: 'r1', author: 'Butet', stars: 5, text: 'Mantap', createdAt: '2026-12-02T09:00:00Z' }]);
    if (p === '/api/v1/me') return auth ? send(res, 200, { id: 7, name: 'Kim', email: 'kim@example.com', plan: 'pro' }) : send(res, 401, { error: 'unauthorized' });
    if (p === '/api/v1/search') return send(res, 200, { query: u.searchParams.get('q'), results: PRODUCTS.filter((x) => x.name.toLowerCase().includes(String(u.searchParams.get('q')).toLowerCase())).map(({ id, name }) => ({ id, name })) });
    if (p === '/api/v1/cart/items' && req.method === 'POST') {
      if (!auth) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(body || '{}');
      return send(res, 201, { cartId: 'c-1', items: [{ productId: b.productId, qty: b.qty }], total: 170000 });
    }
    if (p === '/graphql' && req.method === 'POST') {
      const b = JSON.parse(body || '{}');
      if (b.operationName === 'GetCategories') return send(res, 200, { data: { categories: [{ slug: 'coffee', name: 'Kopi' }, { slug: 'cake', name: 'Kue' }].slice(0, b.variables?.limit ?? 10) } });
      return send(res, 400, { errors: [{ message: 'unknown operation' }] });
    }
    return send(res, 404, { error: 'no route' });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const port = Number(process.argv[2] || 4321);
  createShop().listen(port, () => console.log(`demo shop on http://localhost:${port}`));
}
