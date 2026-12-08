import type { ArgStyle } from '../types';
import { isDangerousKey, isPlainObject } from '../util/json';
import { clean } from '../util/text';
import type { DiagnosticSink } from './diagnostics';

export type ParamLocation = 'path' | 'query' | 'header';

export interface ParamInfo {
  in: ParamLocation;
  /** Parameter name on the wire. */
  name: string;
  required: boolean;
  description?: string;
  /** Raw (still untrusted) schema for the parameter value. */
  schema: unknown;
  style: ArgStyle;
  explode: boolean;
}

export interface CollectedParams {
  params: ParamInfo[];
  /** Swagger 2 `in: formData` parameters (turned into a form body later). */
  formData: ParamInfo[];
  /** Swagger 2 `in: body` parameter. */
  swaggerBody?: { schema: unknown; required: boolean; description?: string };
}

/** Header params OpenAPI says must be ignored (set by the transport). */
const IGNORED_HEADERS = new Set(['authorization', 'accept', 'content-type']);

const SWAGGER_NON_SCHEMA_KEYS = new Set([
  'name',
  'in',
  'required',
  'description',
  'collectionFormat',
  'allowEmptyValue',
]);

function swaggerSchema(param: Record<string, unknown>): Record<string, unknown> {
  const schema: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(param)) {
    if (SWAGGER_NON_SCHEMA_KEYS.has(k) || k.startsWith('x-') || isDangerousKey(k))
      continue;
    schema[k] = v;
  }
  if (schema.type === undefined) schema.type = 'string';
  return schema;
}

function styleFor(
  loc: ParamLocation | 'formData',
  param: Record<string, unknown>,
): { style: ArgStyle; explode: boolean } {
  const collection = param.collectionFormat;
  if (typeof collection === 'string') {
    switch (collection) {
      case 'multi':
        return { style: 'form', explode: true };
      case 'ssv':
        return { style: 'spaceDelimited', explode: false };
      case 'pipes':
        return { style: 'pipeDelimited', explode: false };
      default: // csv, tsv
        return {
          style: loc === 'query' || loc === 'formData' ? 'form' : 'simple',
          explode: false,
        };
    }
  }
  const declared = param.style;
  const base: ArgStyle = loc === 'query' || loc === 'formData' ? 'form' : 'simple';
  const style: ArgStyle =
    declared === 'form' ||
    declared === 'simple' ||
    declared === 'spaceDelimited' ||
    declared === 'pipeDelimited' ||
    declared === 'deepObject'
      ? declared
      : base;
  const explode = typeof param.explode === 'boolean' ? param.explode : style === 'form';
  return { style, explode };
}

function paramSchema(param: Record<string, unknown>): unknown {
  if (param.schema !== undefined) return param.schema;
  if (isPlainObject(param.content)) {
    for (const entry of Object.values(param.content)) {
      if (isPlainObject(entry) && entry.schema !== undefined) return entry.schema;
    }
  }
  return swaggerSchema(param);
}

/**
 * Merges path-level and operation-level parameters (operation wins on
 * `in`+`name`) and normalises OAS 3 / Swagger 2 shapes.
 */
export function collectParams(
  pathItemParams: unknown,
  operationParams: unknown,
  sink: DiagnosticSink,
  sourceOperationRef: string,
): CollectedParams {
  const merged = new Map<string, Record<string, unknown>>();
  for (const list of [pathItemParams, operationParams]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (
        !isPlainObject(raw) ||
        typeof raw.name !== 'string' ||
        typeof raw.in !== 'string'
      ) {
        sink.add({
          code: 'invalid_parameter',
          severity: 'warning',
          message: 'Parameter ignored: expected an object with string `name` and `in`',
          sourceOperationRef,
        });
        continue;
      }
      merged.set(`${raw.in}:${raw.name}`, raw);
    }
  }

  const out: CollectedParams = { params: [], formData: [] };
  for (const raw of merged.values()) {
    const name = raw.name as string;
    const loc = raw.in as string;
    if (isDangerousKey(name) || name.length === 0 || name.length > 200) {
      sink.add({
        code: 'invalid_parameter',
        severity: 'warning',
        message: `Parameter "${name.slice(0, 40)}" ignored: unsafe or invalid name`,
        sourceOperationRef,
      });
      continue;
    }
    const description = clean(raw.description, 1000) || undefined;
    const required = raw.required === true || loc === 'path';

    if (loc === 'cookie') {
      sink.add({
        code: 'unsupported_cookie_param',
        severity: 'warning',
        message: `Cookie parameter "${name}" is not supported and was ignored`,
        sourceOperationRef,
      });
      continue;
    }
    if (loc === 'body') {
      if (out.swaggerBody) {
        sink.add({
          code: 'invalid_parameter',
          severity: 'warning',
          message: 'Multiple body parameters; only the first is used',
          sourceOperationRef,
        });
        continue;
      }
      out.swaggerBody = {
        schema: raw.schema ?? {},
        required: raw.required === true,
        ...(description ? { description } : {}),
      };
      continue;
    }
    if (loc === 'formData') {
      out.formData.push({
        in: 'query',
        name,
        required,
        ...(description ? { description } : {}),
        schema: swaggerSchema(raw),
        ...styleFor('formData', raw),
      });
      continue;
    }
    if (loc !== 'path' && loc !== 'query' && loc !== 'header') {
      sink.add({
        code: 'invalid_parameter',
        severity: 'warning',
        message: `Parameter "${name}" has unsupported location "${loc.slice(0, 20)}"`,
        sourceOperationRef,
      });
      continue;
    }
    if (loc === 'header' && IGNORED_HEADERS.has(name.toLowerCase())) {
      sink.add({
        code: 'ignored_header_param',
        severity: 'info',
        message: `Header parameter "${name}" is managed by the transport and was ignored`,
        sourceOperationRef,
      });
      continue;
    }
    out.params.push({
      in: loc,
      name,
      required,
      ...(description ? { description } : {}),
      schema: paramSchema(raw),
      ...styleFor(loc, raw),
    });
  }

  // Deterministic order: path, query, header; declaration order within each.
  const rank = { path: 0, query: 1, header: 2 } as const;
  out.params.sort((a, b) => rank[a.in] - rank[b.in]);
  return out;
}
