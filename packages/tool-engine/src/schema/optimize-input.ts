import { SYSTEM_GENERATED_FIELDS } from '../constants';
import type { JsonSchemaObject } from '../types';
import { isPlainObject } from '../util/json';

const DATE_NAME =
  /^(?:date|time|timestamp)$|(?:^|[_-])(?:at|date|time|timestamp)$|[a-z0-9](?:At|Date|Time|Timestamp)$/;

/** True when the property name suggests an ISO date/time string. */
export function propertyNameSuggestsDateTime(name: string): boolean {
  return DATE_NAME.test(name);
}

export function isSystemGeneratedField(name: string): boolean {
  return SYSTEM_GENERATED_FIELDS.has(name);
}

function allowsString(node: JsonSchemaObject): boolean {
  const t = node.type;
  return t === 'string' || (Array.isArray(t) && t.includes('string'));
}

/**
 * Sets `format: "date-time"` on string properties whose names suggest
 * timestamps (only when no `format`/`enum` is present). Returns a new object.
 */
export function inferDateTimeFormats(schema: JsonSchemaObject): JsonSchemaObject {
  const out: JsonSchemaObject = { ...schema };

  if (isPlainObject(out.properties)) {
    const props: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(out.properties)) {
      let next = isPlainObject(value) ? inferDateTimeFormats(value) : value;
      if (
        isPlainObject(next) &&
        allowsString(next) &&
        typeof next.format !== 'string' &&
        next.enum === undefined &&
        propertyNameSuggestsDateTime(name)
      ) {
        next = { ...next, format: 'date-time' };
      }
      props[name] = next;
    }
    out.properties = props;
  }
  if (isPlainObject(out.items)) out.items = inferDateTimeFormats(out.items);
  for (const key of ['allOf', 'anyOf', 'oneOf'] as const) {
    const arr = out[key];
    if (Array.isArray(arr)) {
      out[key] = arr.map((x) => (isPlainObject(x) ? inferDateTimeFormats(x) : x));
    }
  }
  if (isPlainObject(out.additionalProperties)) {
    out.additionalProperties = inferDateTimeFormats(out.additionalProperties);
  }
  return out;
}

/** Root object with `additionalProperties: false` to stop hallucinated args. */
export function enforceStrictRoot(schema: JsonSchemaObject): JsonSchemaObject {
  return schema.additionalProperties === false
    ? schema
    : { ...schema, additionalProperties: false };
}
