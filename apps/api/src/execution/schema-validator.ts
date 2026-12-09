import Ajv2020, { type ErrorObject, type ValidateFunction } from 'ajv/dist/2020';
import addFormats from 'ajv-formats';

export type ArgIssue = { path: string; message: string };
export type ValidationOutcome =
  | { ok: true }
  | { ok: false; reason: 'invalid'; issues: ArgIssue[] }
  | { ok: false; reason: 'schema' };

const MAX_ISSUES = 20;
const MAX_CACHED = 500;

/** OpenAPI formats Ajv doesn't know: accepted as-is (documentation only). */
const OAS_FORMATS = ['int32', 'int64', 'float', 'double', 'byte', 'binary', 'password'];

/**
 * Spec patterns are often not valid `u`-mode regexes (`\_`, `\Z`, `(?i)`). An
 * unusable pattern must not make the whole tool uncallable: it matches
 * everything, like a pattern the validator doesn't enforce.
 */
function lenientRegExp(pattern: string, flags: string): RegExp {
  try {
    return new RegExp(pattern, flags);
  } catch {
    return /[\s\S]*/;
  }
}
lenientRegExp.code = 'lenientRegExp';

function createAjv(): Ajv2020 {
  const ajv = new Ajv2020({
    allErrors: true,
    strict: false,
    unicodeRegExp: false,
    logger: false,
    code: { regExp: lenientRegExp as never },
  });
  addFormats(ajv);
  for (const format of OAS_FORMATS) ajv.addFormat(format, true);
  return ajv;
}

/** OAS 3.0 boolean `exclusiveMinimum`/`exclusiveMaximum` → 2020-12 numbers. */
export function normaliseSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(normaliseSchema);
  if (typeof schema !== 'object' || schema === null) return schema;
  const source = schema as Record<string, unknown>;
  const entries = Object.entries(source)
    .filter(([key, value]) => {
      if (key === '$schema' || key === '$id') return false;
      if (
        (key === 'exclusiveMinimum' || key === 'exclusiveMaximum') &&
        typeof value === 'boolean'
      ) {
        return false;
      }
      return true;
    })
    .map(([key, value]) => {
      if (key === 'minimum' && source.exclusiveMinimum === true)
        return ['exclusiveMinimum', value];
      if (key === 'maximum' && source.exclusiveMaximum === true)
        return ['exclusiveMaximum', value];
      return [key, normaliseSchema(value)];
    });
  return Object.fromEntries(entries);
}

function toIssue(error: ErrorObject): ArgIssue {
  const missing = (error.params as { missingProperty?: string }).missingProperty;
  const extra = (error.params as { additionalProperty?: string }).additionalProperty;
  const base = error.instancePath || '';
  if (missing) return { path: `${base}/${missing}`, message: 'is required' };
  if (extra) return { path: `${base}/${extra}`, message: 'is not allowed' };
  return { path: base || '/', message: error.message ?? 'is invalid' };
}

/**
 * Validates tool arguments against `mcpInputSchema` (JSON Schema 2020-12, as
 * the engine emits). Compiled validators are cached per `toolId:version`
 * (every definition change bumps the version); a schema that can't compile
 * is cached as broken.
 */
export class SchemaValidator {
  private readonly ajv = createAjv();
  private readonly cache = new Map<string, ValidateFunction | 'broken'>();

  validate(cacheKey: string, schema: unknown, args: unknown): ValidationOutcome {
    const validate = this.compiled(cacheKey, schema);
    if (validate === 'broken') return { ok: false, reason: 'schema' };
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
      return {
        ok: false,
        reason: 'invalid',
        issues: [{ path: '/', message: 'must be an object' }],
      };
    }
    if (validate(args)) return { ok: true };
    return {
      ok: false,
      reason: 'invalid',
      issues: (validate.errors ?? []).slice(0, MAX_ISSUES).map(toIssue),
    };
  }

  private compiled(cacheKey: string, schema: unknown): ValidateFunction | 'broken' {
    const hit = this.cache.get(cacheKey);
    if (hit) {
      // Refresh recency (Map keeps insertion order).
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, hit);
      return hit;
    }
    let compiled: ValidateFunction | 'broken';
    try {
      compiled = this.ajv.compile(normaliseSchema(schema ?? {}) as object);
    } catch {
      compiled = 'broken';
    }
    this.cache.set(cacheKey, compiled);
    if (this.cache.size > MAX_CACHED) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    return compiled;
  }
}
