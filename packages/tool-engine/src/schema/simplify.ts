import type { JsonSchemaObject } from '../types';
import { isDangerousKey, isPlainObject } from '../util/json';

/** Keywords stripped from MCP-facing schemas (serialisation / noise only). */
export const MCP_STRIP_KEYS: ReadonlySet<string> = new Set([
  'xml',
  'example',
  'examples',
  '$schema',
  'externalDocs',
  'discriminator',
]);

/** Swagger 2 `type: file` is not JSON Schema; express it as a binary string. */
export function normalizeFileType(node: JsonSchemaObject): JsonSchemaObject {
  return node.type === 'file' ? { ...node, type: 'string', format: 'binary' } : node;
}

/** OAS 3.0 `nullable: true` → JSON Schema type union. */
export function applyNullable(node: JsonSchemaObject): JsonSchemaObject {
  if (node.nullable !== true) {
    if ('nullable' in node) {
      const { nullable: _drop, ...rest } = node;
      return rest;
    }
    return node;
  }
  const { nullable: _drop, ...rest } = node;
  const type = rest.type;
  if (typeof type === 'string') {
    return { ...rest, type: [type, 'null'] };
  }
  if (Array.isArray(type)) {
    return type.includes('null') ? rest : { ...rest, type: [...type, 'null'] };
  }
  // No explicit type: nothing to widen.
  return rest;
}

function mergeInto(
  target: JsonSchemaObject,
  source: JsonSchemaObject,
  sourceWins: boolean,
): void {
  for (const [key, value] of Object.entries(source)) {
    if (isDangerousKey(key)) continue;
    if (key === 'properties' && isPlainObject(value)) {
      const props = isPlainObject(target.properties) ? { ...target.properties } : {};
      for (const [pk, pv] of Object.entries(value)) {
        if (isDangerousKey(pk)) continue;
        if (sourceWins || !(pk in props)) props[pk] = pv;
      }
      target.properties = props;
    } else if (key === 'required' && Array.isArray(value)) {
      const existing = Array.isArray(target.required) ? target.required : [];
      target.required = [...new Set([...existing, ...value])];
    } else if (sourceWins || !(key in target)) {
      target[key] = value;
    }
  }
}

/** Merges `allOf` (already simplified children) into one schema when safe. */
export function mergeAllOf(node: JsonSchemaObject): JsonSchemaObject {
  const parts = node.allOf;
  if (!Array.isArray(parts) || parts.length === 0) return node;
  const subs = parts.filter(isPlainObject);
  const mergeable =
    subs.length === parts.length &&
    subs.every((s) => !('oneOf' in s) && !('anyOf' in s) && !('not' in s));
  if (!mergeable) return node;

  const { allOf: _allOf, ...own } = node;
  const merged: JsonSchemaObject = {};
  for (const sub of subs) mergeInto(merged, sub, false);
  mergeInto(merged, own, true);
  if (merged.properties !== undefined && merged.type === undefined) {
    merged.type = 'object';
  }
  return merged;
}

function describeBranch(branch: JsonSchemaObject, index: number): string {
  const type = branch.type;
  if (isPlainObject(branch.properties)) {
    const keys = Object.keys(branch.properties).slice(0, 3);
    return keys.length > 0 ? `object{${keys.join(',')}}` : 'object';
  }
  if (typeof type === 'string') return type;
  if (Array.isArray(type) && type.length > 0) return type.join('|');
  return `option ${index + 1}`;
}

/** Gives each `oneOf`/`anyOf` branch a title so LLMs can tell them apart. */
export function titleUnionBranches(node: JsonSchemaObject): JsonSchemaObject {
  const out: JsonSchemaObject = { ...node };
  for (const key of ['oneOf', 'anyOf'] as const) {
    const branches = out[key];
    if (!Array.isArray(branches)) continue;
    out[key] = branches.map((b, i) =>
      isPlainObject(b) && typeof b.title !== 'string'
        ? { title: describeBranch(b, i), ...b }
        : b,
    );
  }
  return out;
}

function isObjectBranch(b: unknown): b is JsonSchemaObject {
  return (
    isPlainObject(b) &&
    (b.type === 'object' || (b.type === undefined && isPlainObject(b.properties)))
  );
}

/**
 * Collapses a `oneOf`/`anyOf` of object branches into a single object (union
 * of properties; `required` = intersection). Other unions are left as-is.
 */
export function collapseObjectUnions(node: JsonSchemaObject): JsonSchemaObject {
  for (const key of ['oneOf', 'anyOf'] as const) {
    const branches = node[key];
    if (!Array.isArray(branches) || branches.length < 2) continue;
    if (!branches.every(isObjectBranch)) continue;
    const objs = branches as JsonSchemaObject[];

    const props: Record<string, unknown> = {};
    for (const b of objs) {
      for (const [k, v] of Object.entries(b.properties ?? {})) {
        if (!isDangerousKey(k) && !(k in props)) props[k] = v;
      }
    }
    const requiredSets = objs.map((b) =>
      Array.isArray(b.required) ? (b.required as string[]) : [],
    );
    const first = requiredSets[0] ?? [];
    const required = first.filter((r) => requiredSets.every((s) => s.includes(r)));

    const { [key]: _drop, ...rest } = node;
    const out: JsonSchemaObject = { ...rest, type: 'object', properties: props };
    if (required.length > 0) out.required = required;
    return out;
  }
  return node;
}
