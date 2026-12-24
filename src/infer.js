import { inferSchema, mergeSchemas } from './schema.js';

const SENSITIVE_QUERY = /^(?:api_?key|key|token|access_token|refresh_token|id_token|auth|authorization|sig|signature|x-amz-[\w-]+|session|sessionid|sid|password|pass|secret|client_secret|code)$/i;
const ACTION_WORDS = new Set(['search', 'login', 'logout', 'signin', 'signout', 'signup', 'register', 'refresh', 'upload', 'export', 'import', 'checkout', 'verify', 'validate', 'autocomplete', 'suggest', 'subscribe', 'unsubscribe', 'track', 'batch', 'graphql', 'query']);

export function isIdLike(seg) {
  if (/^\d+$/.test(seg)) return 'id';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return 'id';
  if (/^\d{4}-\d{2}-\d{2}$/.test(seg)) return 'date';
  if (/^[0-9a-f]{12,}$/i.test(seg) && /\d/.test(seg)) return 'id';
  if (/^[A-Za-z0-9_-]{10,}$/.test(seg) && /\d/.test(seg) && /[A-Za-z]/.test(seg) && !/^v\d+$/i.test(seg) && !/^[a-z]+(?:-[a-z]+)*-?v?\d{1,2}$/i.test(seg)) return 'id';
  if (/^[a-z0-9]+(?:-[a-z0-9]+){1,}$/i.test(seg) && /\d/.test(seg) && seg.length > 8 && !/-v\d+$/i.test(seg)) return 'slug';
  return null;
}

export function singular(w) {
  const s = String(w);
  if (/ies$/i.test(s)) return s.slice(0, -3) + 'y';
  if (/(?:x|ch|sh|ss|z)es$/i.test(s)) return s.slice(0, -2);
  if (/(ss|us|is)$/i.test(s)) return s;
  if (/s$/i.test(s) && s.length > 3) return s.slice(0, -1);
  return s;
}

export function camel(...words) {
  const parts = words.join(' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!parts.length) return 'call';
  const s = parts.map((p, i) => (i === 0 ? p.toLowerCase() : p[0].toUpperCase() + p.slice(1).toLowerCase())).join('');
  return /^\d/.test(s) ? `op${s}` : s;
}

function graphqlOp(sample) {
  const b = sample.reqBody;
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  if (typeof b.query !== 'string' && !b.extensions?.persistedQuery) return null;
  if (b.operationName) return b.operationName;
  const m = typeof b.query === 'string' && b.query.match(/\b(?:query|mutation|subscription)\s+([A-Za-z_]\w*)/);
  return m ? m[1] : 'anonymous';
}

function valueType(values) {
  if (values.every((v) => /^-?\d+$/.test(v))) return 'integer';
  if (values.every((v) => /^-?\d*\.?\d+$/.test(v))) return 'number';
  if (values.every((v) => /^(?:true|false)$/i.test(v))) return 'boolean';
  return 'string';
}

/** Turn API samples into endpoint definitions. */
export function inferEndpoints(samples) {
  // 1. normalize segments
  const rows = samples.map((s) => {
    const segs = s.path.split('/').filter(Boolean).map(decodeURIComponentSafe);
    return { s, segs, norm: segs.map((x) => (isIdLike(x) ? '{}' : x)), op: graphqlOp(s) };
  });

  // 2. slugs that vary at one position across >= 3 samples with the same shape become params
  const shapes = new Map();
  for (const r of rows) {
    const key = `${r.s.method} ${r.s.origin} ${r.norm.length}`;
    if (!shapes.has(key)) shapes.set(key, []);
    shapes.get(key).push(r);
  }
  for (const group of shapes.values()) {
    const len = group[0].norm.length;
    for (let i = 0; i < len; i++) {
      const buckets = new Map();
      for (const r of group) {
        if (r.norm[i] === '{}') continue;
        const k = r.norm.map((x, j) => (j === i ? '*' : x)).join('/');
        if (!buckets.has(k)) buckets.set(k, new Set());
        buckets.get(k).add(r.norm[i]);
      }
      for (const [k, vals] of buckets) {
        if (vals.size >= 3 && [...vals].every((v) => v.includes('-') || /\d/.test(v))) {
          for (const r of group) if (r.norm.map((x, j) => (j === i ? '*' : x)).join('/') === k) r.norm[i] = '{}';
        }
      }
    }
  }

  // 3. group into endpoints
  const groups = new Map();
  for (const r of rows) {
    const key = `${r.s.method} ${r.s.origin}/${r.norm.join('/')}${r.op ? ` #${r.op}` : ''}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }

  const endpoints = [];
  const usedNames = new Set();
  for (const list of groups.values()) {
    const first = list[0];
    const { method, origin } = first.s;
    const norm = first.norm;
    // path params: name from the previous literal segment
    const pathParams = [];
    const template = norm.map((seg, i) => {
      if (seg !== '{}') return seg;
      const prev = [...norm.slice(0, i)].reverse().find((x) => x !== '{}');
      const kind = isIdLike(first.segs[i]) || 'id';
      let name = camel(prev ? singular(prev) : '', kind === 'date' ? 'date' : kind === 'slug' ? 'slug' : 'id');
      while (pathParams.some((p) => p.name === name)) name += '2';
      const values = [...new Set(list.map((r) => r.segs[i]))];
      pathParams.push({ name, type: valueType(values), example: values[0], index: i });
      return `{${name}}`;
    });
    const pathTemplate = '/' + template.join('/');

    // query params
    const qmap = new Map();
    for (const r of list) for (const [k, v] of r.s.query) { if (!qmap.has(k)) qmap.set(k, []); qmap.get(k).push(v); }
    const query = [...qmap.entries()].map(([name, values]) => ({
      name,
      required: list.every((r) => r.s.query.some(([k]) => k === name)),
      type: valueType(values),
      sensitive: SENSITIVE_QUERY.test(name),
      example: SENSITIVE_QUERY.test(name) ? undefined : values[0],
    }));

    // bodies
    let body = null, response = null;
    for (const r of list) {
      if (r.s.reqBody != null) body = mergeSchemas(body, inferSchema(r.s.reqBody));
      if (r.s.resBody != null && r.s.status < 400) response = mergeSchemas(response, inferSchema(r.s.resBody));
    }
    if (first.op && body?.properties?.query) {
      // GraphQL: the query text is fixed per operation; only variables are input.
      body = body.properties.variables ? body.properties.variables : null;
    }
    const statuses = [...new Set(list.map((r) => r.s.status))].sort();

    let name = first.op ? camel(first.op) : operationName(method, norm, response);
    const base = name;
    for (let n = 2; usedNames.has(name); n++) name = `${base}${n}`;
    usedNames.add(name);

    const pagination = query.find((q) => /^(?:page|offset|cursor|after|before|skip|start|from|pageToken|page_token)$/i.test(q.name))?.name || null;
    endpoints.push({
      name,
      method,
      origin,
      pathTemplate,
      pathParams,
      query: query.filter((q) => !q.sensitive),
      sensitiveQuery: query.filter((q) => q.sensitive).map((q) => q.name),
      body,
      bodyType: list.find((r) => r.s.reqType)?.s.reqType || null,
      graphql: first.op ? { operationName: first.op, query: typeof first.s.reqBody?.query === 'string' ? first.s.reqBody.query : null, extensions: first.s.reqBody?.extensions || null } : null,
      response,
      statuses,
      samples: list.length,
      pagination,
      readOnly: method === 'GET' || (first.op && !/^\s*mutation\b/.test(first.s.reqBody?.query || '')),
      replay: list.filter((r) => r.s.status < 400).slice(0, 3).map((r) => replayable(r.s)),
    });
  }
  return endpoints.sort((a, b) => a.pathTemplate.localeCompare(b.pathTemplate) || a.method.localeCompare(b.method));
}

function replayable(s) {
  const u = new URL(s.url);
  for (const k of [...u.searchParams.keys()]) if (SENSITIVE_QUERY.test(k)) u.searchParams.delete(k);
  return { url: u.href, body: s.method === 'GET' ? null : s.reqBody };
}

function decodeURIComponentSafe(s) { try { return decodeURIComponent(s); } catch { return s; } }

export function operationName(method, norm, response) {
  const literals = norm.filter((x) => x !== '{}' && !/^(?:api|rest|v\d+(?:\.\d+)?|public|private|internal|json|data)$/i.test(x));
  const endsWithParam = norm[norm.length - 1] === '{}';
  const last = literals[literals.length - 1] || 'root';
  const lastIdx = norm.lastIndexOf(last);
  const parent = literals.length > 1 ? singular(literals[literals.length - 2]) : '';
  if (ACTION_WORDS.has(last.toLowerCase()) && !endsWithParam) {
    return camel(method === 'GET' || method === 'POST' ? '' : method.toLowerCase(), parent, last);
  }
  const returnsList = response && (response.type === 'array' || Object.values(response.properties || {}).some((p) => p.type === 'array'));
  const verb = {
    GET: endsWithParam ? 'get' : returnsList ? 'list' : 'get',
    POST: 'create', PUT: 'update', PATCH: 'update', DELETE: 'delete',
  }[method] || method.toLowerCase();
  const noun = endsWithParam || verb !== 'list' ? singular(last) : last;
  return camel(verb, parent, noun);
}

/** Summary of the API: base origins, auth kinds, counts. */
export function summarize(endpoints, auth) {
  const origins = [...new Set(endpoints.map((e) => e.origin))];
  return { origins, auth, endpoints: endpoints.length, readOnly: endpoints.filter((e) => e.readOnly).length };
}
