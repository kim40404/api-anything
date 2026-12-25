import fs from 'node:fs';

export interface HarHeader {
  name: string;
  value: string;
}

export interface HarPostData {
  mimeType?: string;
  text?: string;
}

export interface HarContent {
  size?: number;
  mimeType?: string | null;
  text?: string;
  encoding?: string;
}

export interface HarRequest {
  method?: string;
  url: string;
  headers?: HarHeader[];
  postData?: HarPostData;
}

export interface HarResponse {
  status: number;
  statusText?: string;
  headers?: HarHeader[];
  content?: HarContent;
}

export interface HarEntry {
  startedDateTime?: string;
  time?: number;
  request: HarRequest;
  response: HarResponse;
}

export interface HarArchive {
  log: {
    version?: string;
    creator?: { name: string; version: string };
    entries: HarEntry[];
  };
}

export interface ExtractSamplesOptions {
  includeHosts?: string[] | null;
  excludeHosts?: string[];
}

export interface ApiSample {
  method: string;
  url: string;
  origin: string;
  host: string;
  path: string;
  query: Array<[string, string]>;
  reqHeaders: HarHeader[];
  reqBody: unknown;
  reqType: 'json' | 'form' | null;
  status: number;
  resBody: unknown;
  startedAt: string | null;
}

export type AuthType = 'bearer' | 'basic' | 'custom' | 'cookie' | 'header' | 'query';

export interface AuthDescriptor {
  name: string;
  type: AuthType;
}

export interface ParsedHar {
  entries: HarEntry[];
  samples: ApiSample[];
  auth: AuthDescriptor[];
}

const STATIC_EXT = /\.(?:js|mjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|pdf|zip|wasm|html?)(?:$|\?)/i;
const TRACKERS = [
  'google-analytics.com', 'googletagmanager.com', 'doubleclick.net', 'googlesyndication.com', 'googleadservices.com',
  'facebook.com/tr', 'connect.facebook.net', 'segment.io', 'segment.com', 'sentry.io', 'hotjar.com', 'mixpanel.com',
  'amplitude.com', 'clarity.ms', 'newrelic.com', 'nr-data.net', 'browser-intake-datadoghq', 'fullstory.com', 'intercom.io',
  'tiktok.com/api/v2/pixel', 'analytics.tiktok.com', 'bat.bing.com', 'ads.linkedin.com', 'snap.licdn.com', 'cloudflareinsights.com',
  'plausible.io', 'posthog.com', 'heapanalytics.com', 'stats.g.doubleclick.net', 'pagead2', 'adservice.google',
];
export const SENSITIVE_HEADERS = /^(?:authorization|cookie|x-api-key|api-key|x-auth-token|x-access-token|x-csrf-token|x-xsrf-token|x-amz-security-token|proxy-authorization)$/i;

export function loadHar(file: string): HarEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`Cannot read HAR ${file}: ${msg}`);
  }
  const archive = data as Partial<HarArchive> | null;
  if (!archive?.log?.entries || !Array.isArray(archive.log.entries)) {
    throw new Error(`${file} is not a HAR file (missing log.entries). Export it from DevTools → Network → "Save all as HAR".`);
  }
  return archive.log.entries;
}

/**
 * Parse a HAR file path or in-memory HAR archive object into normalized API samples and zero-value auth descriptors.
 */
export function parseHar(source: string | HarArchive, options: ExtractSamplesOptions = {}): ParsedHar {
  const entries = typeof source === 'string' ? loadHar(source) : source.log.entries;
  const samples = extractSamples(entries, options);
  const auth = detectAuth(samples);
  return { entries, samples, auth };
}

function header(list: HarHeader[] | undefined, name: string): string | undefined {
  const h = (list || []).find((x) => x.name.toLowerCase() === name);
  return h ? h.value : undefined;
}

function decodeBody(content?: HarContent): string | null {
  if (!content || content.text == null) return null;
  if (content.encoding === 'base64') {
    try {
      return Buffer.from(content.text, 'base64').toString('utf8');
    } catch {
      return null;
    }
  }
  return content.text;
}

function tryJson(text: string | null): unknown {
  if (text == null || text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Keep only API calls: JSON (or empty) responses that are not static assets or trackers.
 * Returns normalized samples: { method, url, origin, host, path, query, reqHeaders, reqBody, reqType, status, resBody, startedAt }
 */
export function extractSamples(
  entries: HarEntry[],
  { includeHosts = null, excludeHosts = [] }: ExtractSamplesOptions = {},
): ApiSample[] {
  const out: ApiSample[] = [];
  for (const e of entries) {
    const req: Partial<HarRequest> = e.request || {};
    const res: Partial<HarResponse> = e.response || {};
    let u: URL;
    try {
      u = new URL(req.url ?? '');
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol)) continue;
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'OPTIONS' || method === 'HEAD') continue;
    if (STATIC_EXT.test(u.pathname)) continue;
    if (TRACKERS.some((t) => (u.host + u.pathname).includes(t))) continue;
    if (includeHosts && !includeHosts.some((h) => u.host === h || u.host.endsWith('.' + h))) continue;
    if (excludeHosts.some((h) => u.host === h || u.host.endsWith('.' + h))) continue;
    const resType = (res.content?.mimeType || header(res.headers, 'content-type') || '').toLowerCase();
    const resText = decodeBody(res.content);
    const resBody = tryJson(resText);
    const status = res.status ?? 0;
    const isJson = /json/.test(resType) || (resBody !== undefined && typeof resBody === 'object');
    const isEmpty = !resText && [200, 201, 202, 204].includes(status);
    if (!isJson && !isEmpty) continue;
    if (status === 0 || status >= 500) continue;
    const reqText = req.postData?.text ?? null;
    const reqType = (req.postData?.mimeType || header(req.headers, 'content-type') || '').toLowerCase();
    let reqBody = tryJson(reqText);
    if (reqBody === undefined && reqText && /x-www-form-urlencoded/.test(reqType)) {
      reqBody = Object.fromEntries(new URLSearchParams(reqText));
    }
    out.push({
      method,
      url: u.href,
      origin: u.origin,
      host: u.host,
      path: u.pathname.replace(/\/+$/, '') || '/',
      query: [...u.searchParams.entries()],
      reqHeaders: (req.headers || []).filter((h) => !h.name.startsWith(':')),
      reqBody: reqBody === undefined ? null : reqBody,
      reqType: reqBody != null && !/x-www-form-urlencoded/.test(reqType) ? 'json' : reqBody != null ? 'form' : null,
      status,
      resBody: resBody === undefined ? null : resBody,
      startedAt: e.startedDateTime || null,
    });
  }
  return out;
}

/** Which kinds of auth the site uses (names only, never values). */
export function detectAuth(samples: ApiSample[]): AuthDescriptor[] {
  const kinds = new Map<string, AuthType>();
  for (const s of samples) {
    for (const h of s.reqHeaders) {
      const n = h.name.toLowerCase();
      if (!SENSITIVE_HEADERS.test(n)) continue;
      if (n === 'authorization') {
        kinds.set('authorization', /^bearer\s/i.test(h.value) ? 'bearer' : /^basic\s/i.test(h.value) ? 'basic' : 'custom');
      } else if (n === 'cookie') {
        kinds.set('cookie', 'cookie');
      } else {
        kinds.set(n, 'header');
      }
    }
    for (const [k] of s.query) {
      if (/^(?:api_?key|key|token|access_token|auth)$/i.test(k)) kinds.set(`query:${k}`, 'query');
    }
  }
  return [...kinds.entries()].map(([name, type]) => ({ name, type }));
}
