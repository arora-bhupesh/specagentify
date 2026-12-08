import type { BodyContentType } from '../types';
import { isPlainObject } from '../util/json';
import type { CollectedParams } from './collect-params';
import type { DiagnosticSink } from './diagnostics';

export type PickedBody =
  | {
      kind: 'supported';
      contentType: BodyContentType;
      schema: unknown;
      required: boolean;
      description?: string;
    }
  | { kind: 'unsupported'; contentType: string; required: boolean };

/** Base media type: lowercase, parameters (`; charset=…`) removed. */
export function mediaTypeBase(mediaType: string): string {
  return (mediaType.split(';')[0] ?? '').trim().toLowerCase();
}

function isJsonMedia(base: string): boolean {
  return (
    base === 'application/json' ||
    base === 'text/json' ||
    (base.startsWith('application/') && base.endsWith('+json'))
  );
}

function classify(base: string): BodyContentType | undefined {
  if (isJsonMedia(base)) return 'application/json';
  if (base === 'application/x-www-form-urlencoded')
    return 'application/x-www-form-urlencoded';
  if (base === 'multipart/form-data') return 'multipart/form-data';
  return undefined;
}

const PREFERENCE: BodyContentType[] = [
  'application/json',
  'application/x-www-form-urlencoded',
  'multipart/form-data',
];

function pickFromTypes(
  types: string[],
): { base: string; type: BodyContentType } | undefined {
  const classified = types.map((t) => ({
    base: mediaTypeBase(t),
    type: classify(mediaTypeBase(t)),
  }));
  for (const wanted of PREFERENCE) {
    // Plain application/json beats +json variants.
    const exact = classified.find(
      (c) => c.type === wanted && c.base === 'application/json',
    );
    if (exact && exact.type) return { base: exact.base, type: exact.type };
    const hit = classified.find((c) => c.type === wanted);
    if (hit && hit.type) return { base: hit.base, type: hit.type };
  }
  return undefined;
}

/**
 * Picks the request body of an operation (OAS 3 `requestBody` or Swagger 2
 * `body` / `formData` parameters). Returns `undefined` when there is none.
 */
export function pickRequestBody(
  operation: Record<string, unknown>,
  collected: CollectedParams,
  globalConsumes: unknown,
  sink: DiagnosticSink,
  sourceOperationRef: string,
): PickedBody | undefined {
  const requestBody = operation.requestBody;

  // ---- OpenAPI 3.x ----
  if (isPlainObject(requestBody)) {
    const content = isPlainObject(requestBody.content) ? requestBody.content : {};
    const types = Object.keys(content);
    const required = requestBody.required === true;
    if (types.length === 0) return undefined;
    const picked = pickFromTypes(types);
    if (!picked) {
      sink.add({
        code: 'unsupported_body_content_type',
        severity: 'warning',
        message: `Request body media types not supported: ${types.slice(0, 3).join(', ')}`,
        sourceOperationRef,
      });
      return { kind: 'unsupported', contentType: types[0] as string, required };
    }
    const key = types.find((t) => mediaTypeBase(t) === picked.base) as string;
    const entry = content[key];
    const schema =
      isPlainObject(entry) && entry.schema !== undefined ? entry.schema : {};
    return { kind: 'supported', contentType: picked.type, schema, required };
  }

  // ---- Swagger 2 ----
  const consumesRaw = Array.isArray(operation.consumes)
    ? operation.consumes
    : globalConsumes;
  const consumes = Array.isArray(consumesRaw)
    ? consumesRaw.filter((c): c is string => typeof c === 'string')
    : [];

  if (collected.swaggerBody) {
    const types = consumes.length > 0 ? consumes : ['application/json'];
    const picked = pickFromTypes(types);
    if (!picked || picked.type !== 'application/json') {
      if (!picked) {
        sink.add({
          code: 'unsupported_body_content_type',
          severity: 'warning',
          message: `Request body media types not supported: ${types.slice(0, 3).join(', ')}`,
          sourceOperationRef,
        });
        return {
          kind: 'unsupported',
          contentType: types[0] as string,
          required: collected.swaggerBody.required,
        };
      }
    }
    return {
      kind: 'supported',
      contentType: picked?.type ?? 'application/json',
      schema: collected.swaggerBody.schema,
      required: collected.swaggerBody.required,
      ...(collected.swaggerBody.description
        ? { description: collected.swaggerBody.description }
        : {}),
    };
  }

  if (collected.formData.length > 0) {
    const hasFile = collected.formData.some(
      (p) => isPlainObject(p.schema) && p.schema.type === 'file',
    );
    const wantsUrlencoded = consumes.some(
      (c) => mediaTypeBase(c) === 'application/x-www-form-urlencoded',
    );
    const contentType: BodyContentType =
      !hasFile && (wantsUrlencoded || consumes.length === 0)
        ? 'application/x-www-form-urlencoded'
        : 'multipart/form-data';
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const p of collected.formData) {
      properties[p.name] = {
        ...(isPlainObject(p.schema) ? p.schema : {}),
        ...(p.description ? { description: p.description } : {}),
      };
      if (p.required) required.push(p.name);
    }
    return {
      kind: 'supported',
      contentType,
      schema: { type: 'object', properties, ...(required.length ? { required } : {}) },
      required: required.length > 0,
    };
  }
  return undefined;
}
