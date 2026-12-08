import type { JsonSchemaObject, OutputWrap } from '../types';
import { isPlainObject } from '../util/json';
import { mediaTypeBase } from './request-body';

function isJsonMedia(base: string): boolean {
  return (
    base === 'application/json' ||
    base === 'text/json' ||
    (base.startsWith('application/') && base.endsWith('+json'))
  );
}

function schemaOfResponse(response: unknown): unknown {
  if (!isPlainObject(response)) return undefined;
  // Swagger 2
  if (isPlainObject(response.schema)) return response.schema;
  const content = response.content;
  if (!isPlainObject(content)) return undefined;

  const entries = Object.entries(content).filter(
    (e): e is [string, Record<string, unknown>] =>
      isPlainObject(e[1]) && isPlainObject(e[1].schema),
  );
  const byBase = (pred: (b: string) => boolean) =>
    entries.find(([mt]) => pred(mediaTypeBase(mt)))?.[1].schema;
  return (
    byBase((b) => b === 'application/json') ??
    byBase((b) => b === 'text/json') ??
    byBase((b) => isJsonMedia(b)) ??
    entries[0]?.[1].schema
  );
}

/**
 * Response body schema selection: 200/201/202/203, then any other 2xx
 * (ascending), then `default`.
 */
export function selectOutputSchema(operation: Record<string, unknown>): unknown {
  const responses = operation.responses;
  if (!isPlainObject(responses)) return undefined;

  const preferred = ['200', '201', '202', '203'];
  const others = Object.keys(responses)
    .filter((k) => /^2\d\d$/.test(k) && !preferred.includes(k))
    .sort();
  for (const code of [...preferred, ...others, 'default']) {
    const schema = schemaOfResponse(responses[code]);
    if (schema !== undefined) return schema;
  }
  return undefined;
}

function isObjectRoot(schema: JsonSchemaObject): boolean {
  if (schema.type === 'object') return true;
  if (schema.type !== undefined) return false;
  if (isPlainObject(schema.properties)) return true;
  for (const key of ['oneOf', 'anyOf'] as const) {
    const branches = schema[key];
    if (Array.isArray(branches) && branches.length > 0) {
      return branches.every((b) => isPlainObject(b) && isObjectRoot(b));
    }
  }
  return false;
}

/**
 * MCP requires an object root for `outputSchema` / `structuredContent`.
 * Arrays wrap as `{ items }`, everything else as `{ result }`.
 */
export function wrapOutputRoot(schema: JsonSchemaObject): {
  schema: JsonSchemaObject;
  wrap?: OutputWrap;
} {
  if (isObjectRoot(schema)) {
    return {
      schema: schema.type === undefined ? { type: 'object', ...schema } : schema,
    };
  }
  const isArray = schema.type === 'array';
  const key: OutputWrap = isArray ? 'items' : 'result';
  return {
    schema: {
      type: 'object',
      properties: { [key]: schema },
      required: [key],
    },
    wrap: key,
  };
}
