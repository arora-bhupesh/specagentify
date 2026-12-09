/**
 * Manual tools (S06): a builder definition becomes a one-operation OpenAPI
 * document, and tool-engine generates the tool exactly as an import would
 * (same naming, argMap, safety, lint). Pure; no I/O.
 */
import { type ManualToolDefinition, MAX_BODY_SCHEMA_BYTES } from '@specagentify/shared';
import { type GeneratedTool, generateTools } from '@specagentify/tool-engine';
import { harden, SpecInvalidError } from '../imports/spec-parse';

export class ManualToolError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
    this.name = 'ManualToolError';
  }
}

function hasRef(value: unknown): boolean {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== 'object') continue;
    if (!Array.isArray(node) && '$ref' in node) return true;
    stack.push(...Object.values(node));
  }
  return false;
}

/** Validates the JSON body schema the user typed (untrusted input). */
function checkBodySchema(schema: Record<string, unknown>): Record<string, unknown> {
  if (Buffer.byteLength(JSON.stringify(schema)) > MAX_BODY_SCHEMA_BYTES) {
    throw new ManualToolError(
      'requestBody.schema',
      'The body schema is larger than 64 KB.',
    );
  }
  try {
    harden(schema);
  } catch (error) {
    if (error instanceof SpecInvalidError) {
      throw new ManualToolError('requestBody.schema', error.message);
    }
    throw error;
  }
  if (schema.type !== undefined && schema.type !== 'object') {
    throw new ManualToolError(
      'requestBody.schema',
      'The body schema must describe an object.',
    );
  }
  if (hasRef(schema)) {
    throw new ManualToolError(
      'requestBody.schema',
      '"$ref" is not supported here; inline the schema.',
    );
  }
  return { type: 'object', ...schema };
}

export function manualOpenApiDocument(
  definition: ManualToolDefinition,
): Record<string, unknown> {
  const operation: Record<string, unknown> = {
    summary: definition.summary,
    ...(definition.description ? { description: definition.description } : {}),
    parameters: definition.parameters.map((param) => ({
      name: param.name,
      in: param.in,
      required: param.in === 'path' ? true : param.required,
      ...(param.description ? { description: param.description } : {}),
      schema: { type: param.type, ...(param.enum ? { enum: param.enum } : {}) },
    })),
    responses: { 200: { description: 'OK' } },
  };
  if (definition.requestBody) {
    operation.requestBody = {
      required: definition.requestBody.required,
      content: {
        'application/json': { schema: checkBodySchema(definition.requestBody.schema) },
      },
    };
  }
  return {
    openapi: '3.0.3',
    info: { title: 'Manual tool', version: '1' },
    // Built without computed keys: the path is user input.
    paths: Object.fromEntries([
      [
        definition.path,
        Object.fromEntries([[definition.method.toLowerCase(), operation]]),
      ],
    ]),
  };
}

export function generateManualTool(
  definition: ManualToolDefinition,
  project: { slug: string; toolNamePrefix: boolean },
): GeneratedTool {
  const result = generateTools(manualOpenApiDocument(definition), {
    projectSlug: project.slug,
    includeProjectPrefix: project.toolNamePrefix,
  });
  const tool = result.tools[0];
  if (!tool) {
    const reason = result.diagnostics.find((d) => d.severity === 'error')?.message;
    throw new ManualToolError(
      'path',
      reason ?? 'This definition does not produce a tool.',
    );
  }
  return tool;
}
