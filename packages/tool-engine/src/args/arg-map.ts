import { DANGEROUS_KEYS, LIMITS } from '../constants';
import type { ArgBinding, JsonSchemaObject, ToolOperation } from '../types';
import { isPlainObject } from '../util/json';
import { trimChar } from '../util/text';
import { transformSchema } from '../schema/clone';
import type { DiagnosticSink } from '../schema/diagnostics';
import type { ParamInfo } from '../schema/collect-params';
import {
  enforceStrictRoot,
  inferDateTimeFormats,
  isSystemGeneratedField,
} from '../schema/optimize-input';
import type { PickedBody } from '../schema/request-body';
import { escapePointerToken } from './pointer';

export interface BuiltArgs {
  /** OpenAPI-faithful input schema (params + `body`). */
  inputSchema: JsonSchemaObject;
  /** Simplified, flattened schema exposed to MCP clients. */
  mcpInputSchema: JsonSchemaObject;
  argMap: ArgBinding[];
}

export interface BuildArgsInput {
  params: ParamInfo[];
  body?: PickedBody;
  operation: ToolOperation;
  sink: DiagnosticSink;
  sourceOperationRef: string;
  simplifyUnions?: boolean;
}

/** Argument names must match `^[A-Za-z0-9_.-]{1,64}$`. */
export function sanitizeArgName(name: string): string {
  const cleaned = trimChar(name.replace(/[^A-Za-z0-9_.-]+/g, '_'), '_').slice(
    0,
    LIMITS.maxArgNameLength,
  );
  return cleaned.length > 0 && !DANGEROUS_KEYS.has(cleaned) ? cleaned : 'arg';
}

class NamePool {
  private readonly used = new Set<string>();

  /** Reserves `preferred`; on clash tries each fallback, then numeric suffixes. */
  take(preferred: string, ...fallbacks: string[]): string {
    for (const candidate of [preferred, ...fallbacks]) {
      const name = sanitizeArgName(candidate);
      if (!this.used.has(name)) {
        this.used.add(name);
        return name;
      }
    }
    const base = sanitizeArgName(preferred);
    for (let i = 2; ; i += 1) {
      const name = `${base.slice(0, LIMITS.maxArgNameLength - 4)}_${i}`;
      if (!this.used.has(name)) {
        this.used.add(name);
        return name;
      }
    }
  }
}

function withDescription(
  schema: JsonSchemaObject,
  description: string | undefined,
): JsonSchemaObject {
  return description !== undefined && description.length > 0
    ? { ...schema, description }
    : schema;
}

function objectProperties(
  schema: JsonSchemaObject,
): Record<string, unknown> | undefined {
  const looksObject =
    schema.type === 'object' ||
    (schema.type === undefined && isPlainObject(schema.properties));
  if (!looksObject || !isPlainObject(schema.properties)) return undefined;
  return Object.keys(schema.properties).length > 0 ? schema.properties : undefined;
}

/**
 * Builds the faithful input schema, the MCP input schema and the `argMap`
 * together so they cannot drift apart (D6). Body flattening is therefore
 * always reversible.
 */
export function buildArgs(input: BuildArgsInput): BuiltArgs {
  const walk = (mode: 'faithful' | 'mcp', schema: unknown): JsonSchemaObject =>
    transformSchema(schema, {
      mode,
      direction: 'input',
      diagnostics: input.sink,
      sourceOperationRef: input.sourceOperationRef,
      ...(input.simplifyUnions ? { simplifyUnions: true } : {}),
    });

  const pool = new NamePool();
  const argMap: ArgBinding[] = [];
  const mcpProps: Record<string, unknown> = {};
  const mcpRequired: string[] = [];
  const faithfulProps: Record<string, unknown> = {};
  const faithfulRequired: string[] = [];

  for (const p of input.params) {
    const arg = pool.take(p.name, `${p.in}_${p.name}`);
    const description = p.description;
    mcpProps[arg] = withDescription(walk('mcp', p.schema), description);
    faithfulProps[arg] = withDescription(walk('faithful', p.schema), description);
    if (p.required) {
      mcpRequired.push(arg);
      faithfulRequired.push(arg);
    }
    argMap.push({
      arg,
      in: p.in,
      name: p.name,
      style: p.style,
      explode: p.explode,
      required: p.required,
    });
  }

  const body = input.body;
  if (body && body.kind === 'supported') {
    const bodyMcp = walk('mcp', body.schema);
    const bodyFaithful = walk('faithful', body.schema);
    const props = objectProperties(bodyMcp);

    if (props) {
      const bodyRequired = new Set(
        body.required && Array.isArray(bodyMcp.required)
          ? (bodyMcp.required as string[])
          : [],
      );
      for (const [key, value] of Object.entries(props)) {
        if (input.operation === 'create' && isSystemGeneratedField(key)) continue;
        const arg = pool.take(key, `body_${key}`);
        mcpProps[arg] = value;
        const required = bodyRequired.has(key);
        if (required) mcpRequired.push(arg);
        argMap.push({
          arg,
          in: 'body',
          pointer: `/${escapePointerToken(key)}`,
          contentType: body.contentType,
          required,
          ...(body.required ? { bodyRequired: true as const } : {}),
        });
      }
    } else {
      const arg = pool.take('body', 'requestBody');
      mcpProps[arg] = withDescription(
        bodyMcp,
        bodyMcp.description === undefined ? 'Request body.' : undefined,
      );
      if (body.required) mcpRequired.push(arg);
      argMap.push({
        arg,
        in: 'body',
        pointer: '',
        contentType: body.contentType,
        required: body.required,
      });
    }

    const faithfulKey = bodyKey(faithfulProps);
    faithfulProps[faithfulKey] = bodyFaithful;
    if (body.required) faithfulRequired.push(faithfulKey);
  }

  const dedupe = (list: string[]): string[] => [...new Set(list)];
  const faithful: JsonSchemaObject = {
    type: 'object',
    properties: faithfulProps,
    ...(faithfulRequired.length > 0 ? { required: dedupe(faithfulRequired) } : {}),
  };
  const mcp = enforceStrictRoot(
    inferDateTimeFormats({
      type: 'object',
      properties: mcpProps,
      ...(mcpRequired.length > 0 ? { required: dedupe(mcpRequired) } : {}),
    }),
  );

  return { inputSchema: faithful, mcpInputSchema: mcp, argMap };
}

function bodyKey(existing: Record<string, unknown>): string {
  if (!('body' in existing)) return 'body';
  if (!('requestBody' in existing)) return 'requestBody';
  return 'body_1';
}
