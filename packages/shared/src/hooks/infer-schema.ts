/**
 * A JSON Schema guessed from one sample (S14 "derive output schema from
 * sample"). Types and required keys only; depth ≤ 6, first 20 array items.
 * The result is wrapped the way hooked output is shaped for MCP: an object
 * as is, an array as `{items}`, anything else as `{result}`.
 */

const MAX_DEPTH = 6;
const MAX_ITEMS = 20;

type Schema = Record<string, unknown>;

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

/** Two schemas for the same slot: types joined, object keys merged. */
function merge(a: Schema, b: Schema): Schema {
  if (JSON.stringify(a) === JSON.stringify(b)) return a;
  if (a.type === 'object' && b.type === 'object') {
    const pa = (a.properties ?? {}) as Record<string, Schema>;
    const pb = (b.properties ?? {}) as Record<string, Schema>;
    const keys = [...new Set([...Object.keys(pa), ...Object.keys(pb)])];
    const required = ((a.required ?? []) as string[]).filter((k) =>
      ((b.required ?? []) as string[]).includes(k),
    );
    return {
      type: 'object',
      properties: Object.fromEntries(
        keys.map((k) => [k, pa[k] && pb[k] ? merge(pa[k], pb[k]) : (pa[k] ?? pb[k])!]),
      ),
      ...(required.length ? { required } : {}),
    };
  }
  if (a.type === 'integer' && b.type === 'number') return b;
  if (a.type === 'number' && b.type === 'integer') return a;
  return {};
}

function infer(value: unknown, depth: number): Schema {
  const type = typeOf(value);
  if (depth >= MAX_DEPTH) return {};
  if (type === 'array') {
    const items = (value as unknown[])
      .slice(0, MAX_ITEMS)
      .map((v) => infer(v, depth + 1));
    return items.length
      ? { type: 'array', items: items.reduce((acc, s) => merge(acc, s)) }
      : { type: 'array' };
  }
  if (type === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    return {
      type: 'object',
      properties: Object.fromEntries(entries.map(([k, v]) => [k, infer(v, depth + 1)])),
      ...(entries.length ? { required: entries.map(([k]) => k) } : {}),
    };
  }
  return { type };
}

export function inferJsonSchema(sample: unknown): Schema {
  const type = typeOf(sample);
  if (type === 'object') return infer(sample, 0);
  const key = type === 'array' ? 'items' : 'result';
  return {
    type: 'object',
    properties: { [key]: infer(sample, 1) },
    required: [key],
  };
}
