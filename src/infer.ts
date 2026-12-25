import type { ApiSample, AuthDescriptor } from './har.js';
import { inferSchema, mergeSchemas, type JsonSchemaNode } from './schema.js';

export type IdSegmentKind = 'id' | 'date' | 'slug';
export type PrimitiveParamType = 'integer' | 'number' | 'boolean' | 'string';

export interface PathParam {
  name: string;
  type: PrimitiveParamType;
  example: string;
  index: number;
}

export interface QueryParam {
  name: string;
  required: boolean;
  type: PrimitiveParamType;
  sensitive: boolean;
  example?: string;
}

export interface GraphqlOperationInfo {
  operationName: string;
  query: string | null;
  extensions: Record<string, unknown> | null;
}

export interface ReplaySample {
  url: string;
  body: unknown;
}

export type PaginationParamName =
  | 'page'
  | 'offset'
  | 'cursor'
  | 'after'
  | 'before'
  | 'skip'
  | 'start'
  | 'from'
  | 'pageToken'
  | 'page_token'
  | (string & {});

export type PaginationHint = PaginationParamName | null;

export interface InferredEndpoint {
  name: string;
  method: string;
  origin: string;
  pathTemplate: string;
  pathParams: PathParam[];
  query: QueryParam[];
  sensitiveQuery: string[];
  body: JsonSchemaNode | null;
  bodyType: 'json' | 'form' | null;
  graphql: GraphqlOperationInfo | null;
  response: JsonSchemaNode | null;
  statuses: number[];
  samples: number;
  pagination: PaginationHint;
  readOnly: boolean;
  replay: ReplaySample[];
}

export interface ApiSummary {
  origins: string[];
  auth: AuthDescriptor[];
  endpoints: number;
  readOnly: number;
}

interface GraphqlBodyPayload {
  operationName?: string;
  query?: string;
  variables?: unknown;
  extensions?: Record<string, unknown>;
}

interface NormalizedRow {
  s: ApiSample;
  segs: string[];
  norm: string[];
  op: string | null;
}

const SENSITIVE_QUERY = /^(?:api_?key|key|token|access_token|refresh_token|id_token|auth|authorization|sig|signature|x-amz-[\w-]+|session|sessionid|sid|password|pass|secret|client_secret|code)$/i;
const ACTION_WORDS = new Set([
  'search', 'login', 'logout', 'signin', 'signout', 'signup', 'register', 'refresh', 'upload', 'export', 'import',
  'checkout', 'verify', 'validate', 'autocomplete', 'suggest', 'subscribe', 'unsubscribe', 'track', 'batch', 'graphql', 'query',
]);

export function isIdLike(seg: string): IdSegmentKind | null {
  if (/^\d+$/.test(seg)) return 'id';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return 'id';
  if (/^\d{4}-\d{2}-\d{2}$/.test(seg)) return 'date';
  if (/^[0-9a-f]{12,}$/i.test(seg) && /\d/.test(seg)) return 'id';
  if (/^[A-Za-z0-9_-]{10,}$/.test(seg) && /\d/.test(seg) && /[A-Za-z]/.test(seg) && !/^v\d+$/i.test(seg) && !/^[a-z]+(?:-[a-z]+)*-?v?\d{1,2}$/i.test(seg)) return 'id';
  if (/^[a-z0-9]+(?:-[a-z0-9]+){1,}$/i.test(seg) && /\d/.test(seg) && seg.length > 8 && !/-v\d+$/i.test(seg)) return 'slug';
  return null;
}

export function singular(w: string): string {
  const s = String(w);
  if (/ies$/i.test(s)) return s.slice(0, -3) + 'y';
  if (/(?:x|ch|sh|ss|z)es$/i.test(s)) return s.slice(0, -2);
  if (/(ss|us|is)$/i.test(s)) return s;
  if (/s$/i.test(s) && s.length > 3) return s.slice(0, -1);
  return s;
}

export function camel(...words: string[]): string {
  const parts = words.join(' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!parts.length) return 'call';
  const s = parts.map((p, i) => (i === 0 ? p.toLowerCase() : p[0].toUpperCase() + p.slice(1).toLowerCase())).join('');
  return /^\d/.test(s) ? `op${s}` : s;
}

function asGraphqlBody(body: unknown): GraphqlBodyPayload | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const ext = b.extensions && typeof b.extensions === 'object' && !Array.isArray(b.extensions)
    ? (b.extensions as Record<string, unknown>)
    : null;
  if (typeof b.query !== 'string' && !ext?.persistedQuery) return null;
  return {
    operationName: typeof b.operationName === 'string' ? b.operationName : undefined,
    query: typeof b.query === 'string' ? b.query : undefined,
    variables: b.variables,
    extensions: ext ?? undefined,
  };
}

function graphqlOp(sample: ApiSample): string | null {
  const b = asGraphqlBody(sample.reqBody);
  if (!b) return null;
  if (b.operationName) return b.operationName;
  const m = typeof b.query === 'string' ? b.query.match(/\b(?:query|mutation|subscription)\s+([A-Za-z_]\w*)/) : null;
  return m ? m[1] : 'anonymous';
}

function valueType(values: string[]): PrimitiveParamType {
  if (values.every((v) => /^-?\d+$/.test(v))) return 'integer';
  if (values.every((v) => /^-?\d*\.?\d+$/.test(v))) return 'number';
  if (values.every((v) => /^(?:true|false)$/i.test(v))) return 'boolean';
  return 'string';
}

/** Turn API samples into endpoint definitions. */
export function inferEndpoints(samples: ApiSample[]): InferredEndpoint[] {
  // 1. normalize segments
  const rows: NormalizedRow[] = samples.map((s) => {
    const segs = s.path.split('/').filter(Boolean).map(decodeURIComponentSafe);
    return { s, segs, norm: segs.map((x) => (isIdLike(x) ? '{}' : x)), op: graphqlOp(s) };
  });

  // 2. slugs that vary at one position across >= 3 samples with the same shape become params
  const shapes = new Map<string, NormalizedRow[]>();
  for (const r of rows) {
    const key = `${r.s.method} ${r.s.origin} ${r.norm.length}`;
    let group = shapes.get(key);
    if (!group) {
      group = [];
      shapes.set(key, group);
    }
    group.push(r);
  }
  for (const group of shapes.values()) {
    const len = group[0].norm.length;
    for (let i = 0; i < len; i++) {
      const buckets = new Map<string, Set<string>>();
      for (const r of group) {
        if (r.norm[i] === '{}') continue;
        const k = r.norm.map((x, j) => (j === i ? '*' : x)).join('/');
        let set = buckets.get(k);
        if (!set) {
          set = new Set();
          buckets.set(k, set);
        }
        set.add(r.norm[i]);
      }
      for (const [k, vals] of buckets) {
        if (vals.size >= 3 && [...vals].every((v) => v.includes('-') || /\d/.test(v))) {
          for (const r of group) {
            if (r.norm.map((x, j) => (j === i ? '*' : x)).join('/') === k) r.norm[i] = '{}';
          }
        }
      }
    }
  }

  // 3. group into endpoints
  const groups = new Map<string, NormalizedRow[]>();
  for (const r of rows) {
    const key = `${r.s.method} ${r.s.origin}/${r.norm.join('/')}${r.op ? ` #${r.op}` : ''}`;
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(r);
  }

  const endpoints: InferredEndpoint[] = [];
  const usedNames = new Set<string>();
  for (const list of groups.values()) {
    const first = list[0];
    const { method, origin } = first.s;
    const norm = first.norm;
    // path params: name from the previous literal segment
    const pathParams: PathParam[] = [];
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
    const qmap = new Map<string, string[]>();
    for (const r of list) {
      for (const [k, v] of r.s.query) {
        let qvals = qmap.get(k);
        if (!qvals) {
          qvals = [];
          qmap.set(k, qvals);
        }
        qvals.push(v);
      }
    }
    const query: QueryParam[] = [...qmap.entries()].map(([name, values]) => ({
      name,
      required: list.every((r) => r.s.query.some(([k]) => k === name)),
      type: valueType(values),
      sensitive: SENSITIVE_QUERY.test(name),
      example: SENSITIVE_QUERY.test(name) ? undefined : values[0],
    }));

    // bodies
    let body: JsonSchemaNode | null = null;
    let response: JsonSchemaNode | null = null;
    for (const r of list) {
      if (r.s.reqBody != null) body = mergeSchemas(body, inferSchema(r.s.reqBody));
      if (r.s.resBody != null && r.s.status < 400) response = mergeSchemas(response, inferSchema(r.s.resBody));
    }
    if (first.op && body?.properties?.query) {
      // GraphQL: the query text is fixed per operation; only variables are input.
      body = body.properties.variables ? body.properties.variables : null;
    }
    const statuses = [...new Set(list.map((r) => r.s.status))].sort((a, b) => a - b);

    let name = first.op ? camel(first.op) : operationName(method, norm, response);
    const base = name;
    for (let n = 2; usedNames.has(name); n++) name = `${base}${n}`;
    usedNames.add(name);

    const pagination: PaginationHint =
      query.find((q) => /^(?:page|offset|cursor|after|before|skip|start|from|pageToken|page_token)$/i.test(q.name))?.name || null;
    const gqlBody = first.op ? asGraphqlBody(first.s.reqBody) : null;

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
      graphql: first.op
        ? {
            operationName: first.op,
            query: typeof gqlBody?.query === 'string' ? gqlBody.query : null,
            extensions: gqlBody?.extensions ?? null,
          }
        : null,
      response,
      statuses,
      samples: list.length,
      pagination,
      readOnly: method === 'GET' || Boolean(first.op && !/^\s*mutation\b/.test(gqlBody?.query || '')),
      replay: list.filter((r) => r.s.status < 400).slice(0, 3).map((r) => replayable(r.s)),
    });
  }
  return endpoints.sort((a, b) => a.pathTemplate.localeCompare(b.pathTemplate) || a.method.localeCompare(b.method));
}

function replayable(s: ApiSample): ReplaySample {
  const u = new URL(s.url);
  for (const k of [...u.searchParams.keys()]) {
    if (SENSITIVE_QUERY.test(k)) u.searchParams.delete(k);
  }
  return { url: u.href, body: s.method === 'GET' ? null : s.reqBody };
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function operationName(method: string, norm: string[], response?: JsonSchemaNode | null): string {
  const literals = norm.filter((x) => x !== '{}' && !/^(?:api|rest|v\d+(?:\.\d+)?|public|private|internal|json|data)$/i.test(x));
  const endsWithParam = norm[norm.length - 1] === '{}';
  const last = literals[literals.length - 1] || 'root';
  const parent = literals.length > 1 ? singular(literals[literals.length - 2]) : '';
  if (ACTION_WORDS.has(last.toLowerCase()) && !endsWithParam) {
    return camel(method === 'GET' || method === 'POST' ? '' : method.toLowerCase(), parent, last);
  }
  const returnsList = Boolean(
    response && (response.type === 'array' || Object.values(response.properties || {}).some((p) => p.type === 'array')),
  );
  const verbs: Record<string, string> = {
    GET: endsWithParam ? 'get' : returnsList ? 'list' : 'get',
    POST: 'create',
    PUT: 'update',
    PATCH: 'update',
    DELETE: 'delete',
  };
  const verb = verbs[method] || method.toLowerCase();
  const noun = endsWithParam || verb !== 'list' ? singular(last) : last;
  return camel(verb, parent, noun);
}

/** Summary of the API: base origins, auth kinds, counts. */
export function summarize(endpoints: InferredEndpoint[], auth: AuthDescriptor[]): ApiSummary {
  const origins = [...new Set(endpoints.map((e) => e.origin))];
  return { origins, auth, endpoints: endpoints.length, readOnly: endpoints.filter((e) => e.readOnly).length };
}
