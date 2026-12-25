/**
 * Infer a JSON Schema from example values and merge schemas of several samples.
 * Output is a small subset of JSON Schema (type, properties, required, items, format, enum-free)
 * that is valid for OpenAPI 3.1 and easy to turn into TypeScript.
 */

export type JsonSchemaPrimitiveType = 'null' | 'boolean' | 'integer' | 'number' | 'string' | 'array' | 'object';

export interface JsonSchemaNode {
  type?: JsonSchemaPrimitiveType | JsonSchemaPrimitiveType[];
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  items?: JsonSchemaNode;
  format?: string;
  description?: string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URI = /^https?:\/\/\S+$/;

export function inferSchema(value: unknown, depth = 0): JsonSchemaNode {
  if (depth > 12) return {};
  if (value === null) return { type: 'null' };
  if (Array.isArray(value)) {
    const items = value.slice(0, 25).map((v) => inferSchema(v, depth + 1));
    return { type: 'array', items: items.length ? items.reduce((acc, cur) => mergeSchemas(acc, cur)) : {} };
  }
  switch (typeof value) {
    case 'boolean':
      return { type: 'boolean' };
    case 'number':
      return { type: Number.isInteger(value) ? 'integer' : 'number' };
    case 'string': {
      const s: JsonSchemaNode = { type: 'string' };
      if (ISO_DATE.test(value)) s.format = value.length > 10 ? 'date-time' : 'date';
      else if (UUID.test(value)) s.format = 'uuid';
      else if (EMAIL.test(value)) s.format = 'email';
      else if (URI.test(value)) s.format = 'uri';
      return s;
    }
    case 'object': {
      const properties: Record<string, JsonSchemaNode> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        properties[k] = inferSchema(v, depth + 1);
      }
      return { type: 'object', properties, required: Object.keys(properties) };
    }
    default:
      return {};
  }
}

export const inferJsonSchema = inferSchema;

function types(s?: JsonSchemaNode | null): JsonSchemaPrimitiveType[] {
  if (!s || !s.type) return [];
  return Array.isArray(s.type) ? s.type : [s.type];
}

/** Merge two schemas: union of types, union of properties, intersection of required. */
export function mergeSchemas(a?: JsonSchemaNode | null, b?: JsonSchemaNode | null): JsonSchemaNode {
  if (!a || !Object.keys(a).length) return b || {};
  if (!b || !Object.keys(b).length) return a;
  let t = [...new Set([...types(a), ...types(b)])];
  if (t.includes('number') && t.includes('integer')) t = t.filter((x) => x !== 'integer');
  const out: JsonSchemaNode = { type: t.length === 1 ? t[0] : t };
  if (t.includes('object')) {
    const pa = a.properties || {};
    const pb = b.properties || {};
    const keys = new Set([...Object.keys(pa), ...Object.keys(pb)]);
    out.properties = {};
    for (const k of keys) out.properties[k] = mergeSchemas(pa[k], pb[k]);
    const ra = types(a).includes('object') ? new Set(a.required || []) : null;
    const rb = types(b).includes('object') ? new Set(b.required || []) : null;
    out.required = [...keys].filter((k) => (ra ? ra.has(k) : true) && (rb ? rb.has(k) : true));
  }
  if (t.includes('array')) out.items = mergeSchemas(a.items, b.items);
  if (t.includes('string')) {
    const fa = a.format;
    const fb = b.format;
    if (fa && fa === fb) out.format = fa;
    else if (fa && !types(b).includes('string')) out.format = fa;
    else if (fb && !types(a).includes('string')) out.format = fb;
  }
  return out;
}

/** Lenient validation used by `verify`: returns a list of problems (empty = conforms). */
export function validate(
  value: unknown,
  schema?: JsonSchemaNode | null,
  at = '$',
  problems: string[] = [],
  depth = 0,
): string[] {
  if (!schema || !schema.type || depth > 12 || problems.length > 20) return problems;
  const t = types(schema);
  const actual =
    value === null
      ? 'null'
      : Array.isArray(value)
        ? 'array'
        : typeof value === 'number'
          ? Number.isInteger(value)
            ? 'integer'
            : 'number'
          : typeof value;
  const ok = (t as string[]).includes(actual) || (actual === 'integer' && t.includes('number'));
  if (!ok) {
    problems.push(`${at}: expected ${t.join('|')}, got ${actual}`);
    return problems;
  }
  if (actual === 'object' && value !== null && typeof value === 'object' && !Array.isArray(value) && schema.properties) {
    const record = value as Record<string, unknown>;
    for (const k of schema.required || []) {
      if (!(k in record)) problems.push(`${at}.${k}: missing`);
    }
    for (const [k, v] of Object.entries(record)) {
      if (schema.properties[k]) validate(v, schema.properties[k], `${at}.${k}`, problems, depth + 1);
    }
  }
  if (actual === 'array' && Array.isArray(value) && schema.items) {
    const itemSchema = schema.items;
    value.slice(0, 5).forEach((v, i) => validate(v, itemSchema, `${at}[${i}]`, problems, depth + 1));
  }
  return problems;
}

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** TypeScript type expression for a schema. */
export function toTs(schema?: JsonSchemaNode | null, indent = ''): string {
  if (!schema || !schema.type) return 'unknown';
  const parts = types(schema).map((t) => {
    switch (t) {
      case 'null':
        return 'null';
      case 'boolean':
        return 'boolean';
      case 'integer':
      case 'number':
        return 'number';
      case 'string':
        return 'string';
      case 'array': {
        const inner = toTs(schema.items, indent);
        return /[|&{]/.test(inner) && !inner.startsWith('{') ? `Array<${inner}>` : `${inner}[]`;
      }
      case 'object': {
        const props = Object.entries(schema.properties || {});
        if (!props.length) return 'Record<string, unknown>';
        const req = new Set(schema.required || []);
        const next = indent + '  ';
        const lines = props.map(([k, v]) => `${next}${IDENT.test(k) ? k : JSON.stringify(k)}${req.has(k) ? '' : '?'}: ${toTs(v, next)};`);
        return `{\n${lines.join('\n')}\n${indent}}`;
      }
      default:
        return 'unknown';
    }
  });
  return parts.length > 1 ? parts.join(' | ') : parts[0];
}
