type Schema = Record<string, unknown>;

const MAX_DEPTH = 5;
const MAX_FIELDS = 30;

const STRINGS = new Map([
  ['date-time', '2026-01-15T09:30:00Z'],
  ['date', '2026-01-15'],
  ['time', '09:30:00Z'],
  ['email', 'person@example.com'],
  ['uuid', '3f2b8c1e-5d4a-4f6b-9c7d-8e1f2a3b4c5d'],
  ['uri', 'https://example.com/item'],
  ['url', 'https://example.com/item'],
]);

/**
 * A made-up response with the shape of `schema`, for dry runs: enough for an
 * agent to take an id from a list and open it. Deterministic.
 */
export function sampleOf(schema: unknown, depth = 0): unknown {
  if (typeof schema !== 'object' || schema === null) return null;
  const node = schema as Schema;
  if (node.const !== undefined) return node.const;
  if (node.example !== undefined) return node.example;
  for (const list of [node.examples, node.enum]) {
    if (Array.isArray(list) && list.length > 0) return list[0];
  }
  if (node.default !== undefined) return node.default;
  for (const list of [node.oneOf, node.anyOf, node.allOf]) {
    if (Array.isArray(list) && list.length > 0) return sampleOf(list[0], depth);
  }
  const type = Array.isArray(node.type)
    ? node.type.find((name) => name !== 'null')
    : node.type;
  switch (type) {
    case 'string':
      return STRINGS.get(String(node.format)) ?? 'sample';
    case 'integer':
    case 'number':
      return typeof node.minimum === 'number' ? Math.max(1, node.minimum) : 1;
    case 'boolean':
      return true;
    case 'array':
      return depth >= MAX_DEPTH ? [] : [sampleOf(node.items, depth + 1)];
    case 'null':
      return null;
    default: {
      if (depth >= MAX_DEPTH) return {};
      const properties = Object.entries((node.properties ?? {}) as Schema);
      return Object.fromEntries(
        properties
          .slice(0, MAX_FIELDS)
          .map(([name, value]) => [name, sampleOf(value, depth + 1)]),
      );
    }
  }
}
