/** Source of the small runtime shared by the generated SDK and MCP server. Zero dependencies, Node >= 18 / browsers. */
export const RUNTIME = String.raw`
export class ApiError extends Error {
  constructor(status, body, url) {
    super('HTTP ' + status + ' from ' + url + (body ? ': ' + (typeof body === 'string' ? body : JSON.stringify(body)).slice(0, 300) : ''));
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
    this.url = url;
  }
}

export function buildRequest(ep, args = {}, opts = {}) {
  const a = { ...args };
  const path = ep.path.replace(/\{(\w+)\}/g, (_, k) => {
    if (a[k] === undefined || a[k] === null || a[k] === '') throw new Error(ep.name + ': missing path parameter "' + k + '"');
    const v = a[k];
    delete a[k];
    return encodeURIComponent(String(v));
  });
  const base = ((opts.baseUrls && opts.baseUrls[ep.origin]) || opts.baseUrl || ep.origin).replace(/\/+$/, '');
  const url = new URL(base + path);
  for (const q of ep.query) {
    if (a[q.name] !== undefined && a[q.name] !== null) url.searchParams.set(q.name, String(a[q.name]));
    delete a[q.name];
  }
  if (opts.query) for (const [k, v] of Object.entries(opts.query)) url.searchParams.set(k, String(v));
  const headers = { accept: 'application/json', ...(opts.headers || {}) };
  if (opts.token) headers.authorization = /^(bearer|basic|token)\s/i.test(opts.token) ? opts.token : 'Bearer ' + opts.token;
  if (opts.cookie) headers.cookie = opts.cookie;
  let body;
  if (ep.graphql) {
    headers['content-type'] = 'application/json';
    const variables = a.variables !== undefined ? a.variables : a;
    body = JSON.stringify({ operationName: ep.graphql.operationName, ...(ep.graphql.query ? { query: ep.graphql.query } : {}), ...(ep.graphql.extensions ? { extensions: ep.graphql.extensions } : {}), variables });
  } else if (ep.method !== 'GET') {
    // Either { body: {...} } or the remaining arguments themselves are the request body.
    const payload = a.body !== undefined ? a.body : Object.keys(a).length ? a : undefined;
    if (payload !== undefined) {
      if (ep.bodyType === 'form') {
        headers['content-type'] = 'application/x-www-form-urlencoded';
        body = new URLSearchParams(payload).toString();
      } else {
        headers['content-type'] = 'application/json';
        body = JSON.stringify(payload);
      }
    }
  }
  return { url: url.href, init: { method: ep.method, headers, body } };
}

export async function callEndpoint(ep, args, opts = {}) {
  const { url, init } = buildRequest(ep, args, opts);
  const f = opts.fetch || globalThis.fetch;
  const res = await f(url, { ...init, signal: opts.signal });
  const text = await res.text();
  let data = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) throw new ApiError(res.status, data, url);
  return data;
}
`;
