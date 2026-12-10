import type { JsonSchemaObject } from '../types';
import { isDangerousKey, isPlainObject } from '../util/json';

/** Keys whose values are data (examples, enum members…), never schemas. */
const DATA_KEYS = new Set(['enum', 'const', 'default', 'examples', 'example']);

function validUnicodePattern(pattern: string): boolean {
  try {
    new RegExp(pattern, 'u');
    return true;
  } catch {
    return false;
  }
}

function walk(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(walk);
  if (!isPlainObject(node)) return node;
  const out = new Map<string, unknown>();
  for (const [key, value] of Object.entries(node)) {
    if (isDangerousKey(key)) continue;
    if (key === 'pattern' && typeof value === 'string' && !validUnicodePattern(value))
      continue;
    if ((key === 'exclusiveMinimum' || key === 'exclusiveMaximum') && value === false)
      continue;
    if (key === 'exclusiveMinimum' && value === true) {
      if (typeof node.minimum === 'number') out.set(key, node.minimum);
      continue;
    }
    if (key === 'exclusiveMaximum' && value === true) {
      if (typeof node.maximum === 'number') out.set(key, node.maximum);
      continue;
    }
    if (key === 'minimum' && node.exclusiveMinimum === true) continue;
    if (key === 'maximum' && node.exclusiveMaximum === true) continue;
    out.set(key, DATA_KEYS.has(key) ? value : walk(value));
  }
  return Object.fromEntries(out);
}

/**
 * Makes a schema safe for MCP clients, which compile it with their own Ajv
 * (the SDK `Client` compiles every `outputSchema` on `tools/list`, with
 * unicode regexes): OAS 3.0 boolean `exclusiveMinimum/Maximum` become the
 * numeric form, and a `pattern` that isn't a valid `u`-mode regex is dropped
 * (one bad pattern would otherwise break the whole tool list).
 */
export function wireSafeSchema(schema: JsonSchemaObject): JsonSchemaObject {
  return walk(schema) as JsonSchemaObject;
}
