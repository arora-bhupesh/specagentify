import { buildArgs } from './args/arg-map';
import { HTTP_METHODS, LIMITS, METHOD_ORDER } from './constants';
import { buildStructuredDescription } from './description/structured';
import { renderToolDescription } from './description/render';
import { deriveAction } from './naming/action';
import { buildCanonicalBase, uniqueCanonicalName } from './naming/canonical-name';
import { analyzePath } from './naming/resource';
import { toWireName } from './naming/wire-name';
import { detectPagination } from './pagination/detect';
import { transformSchema, plainCopy } from './schema/clone';
import { collectParams } from './schema/collect-params';
import { DiagnosticSink } from './schema/diagnostics';
import { inferDateTimeFormats } from './schema/optimize-input';
import { selectOutputSchema, wrapOutputRoot } from './schema/output';
import { pickRequestBody } from './schema/request-body';
import { deriveToolSafety } from './safety/safety';
import type {
  GenerateToolsOptions,
  GenerateToolsResult,
  GeneratedTool,
  HttpMethod,
  JsonSchemaObject,
  ToolMetadata,
  ToolOperation,
} from './types';
import { isDangerousKey, isPlainObject, sha256Hex, stableStringify } from './util/json';
import { INVISIBLE_CHARS, clean } from './util/text';

interface RawOperation {
  canonicalPath: string;
  method: HttpMethod;
  operation: Record<string, unknown>;
  pathItemParams: unknown;
}

function enumerateOperations(
  doc: Record<string, unknown>,
  sink: DiagnosticSink,
): RawOperation[] {
  const paths = doc.paths;
  if (!isPlainObject(paths)) {
    sink.add({
      code: 'no_paths',
      severity: 'warning',
      message: 'Document has no `paths` object',
    });
    return [];
  }

  const ops: RawOperation[] = [];
  for (const [rawPath, pathItem] of Object.entries(paths)) {
    if (isDangerousKey(rawPath) || !isPlainObject(pathItem)) continue;
    const canonicalPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    for (const lower of HTTP_METHODS) {
      const operation = pathItem[lower];
      if (operation === undefined) continue;
      if (!isPlainObject(operation)) {
        sink.add({
          code: 'invalid_operation',
          severity: 'warning',
          message: `${lower.toUpperCase()} ${canonicalPath}: operation is not an object`,
        });
        continue;
      }
      ops.push({
        canonicalPath,
        method: lower.toUpperCase() as HttpMethod,
        operation,
        pathItemParams: pathItem.parameters,
      });
    }
  }

  ops.sort(
    (a, b) =>
      (a.canonicalPath < b.canonicalPath
        ? -1
        : a.canonicalPath > b.canonicalPath
          ? 1
          : 0) || (METHOD_ORDER[a.method] ?? 99) - (METHOD_ORDER[b.method] ?? 99),
  );

  if (ops.length > LIMITS.maxOperations) {
    sink.add({
      code: 'too_many_operations',
      severity: 'error',
      message: `Document has ${ops.length} operations; only the first ${LIMITS.maxOperations} were processed`,
    });
    ops.length = LIMITS.maxOperations;
  }
  return ops;
}

function collectVendorExtensions(
  operation: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(operation)) {
    if (!k.startsWith('x-') || isDangerousKey(k)) continue;
    const copied = plainCopy(v, new Set(), 0);
    if (copied !== undefined) out[k] = copied;
  }
  return out;
}

function stringList(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((x): x is string => typeof x === 'string')
    .map((s) => clean(s, maxLen))
    .filter((s) => s.length > 0)
    .slice(0, maxItems);
}

/**
 * Makes the content hash independent of property declaration order: argument
 * bindings and `required` lists are sorted (display order is untouched).
 */
function normalizeForHash(value: unknown, key?: string): unknown {
  if (Array.isArray(value)) {
    const items = value.map((v) => normalizeForHash(v));
    if (key === 'required' && items.every((i) => typeof i === 'string')) {
      return [...(items as string[])].sort();
    }
    if (key === 'argMap') {
      return [...items].sort((a, b) =>
        String((a as { arg?: string }).arg).localeCompare(
          String((b as { arg?: string }).arg),
        ),
      );
    }
    return items;
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, normalizeForHash(v, k)]),
    );
  }
  return value;
}

/** Intent key: `<verb|action>_<resource>`, snake_case, ≤ 120 chars. */
export function deriveIntentKey(resource: string, verbOrAction: string): string {
  return `${verbOrAction}_${resource.replace(/\./g, '_')}`
    .replace(/_+/g, '_')
    .slice(0, 120);
}

function generateOne(
  raw: RawOperation,
  doc: Record<string, unknown>,
  opts: GenerateToolsOptions,
  sink: DiagnosticSink,
  takenNames: Set<string>,
  takenWire: Set<string>,
): GeneratedTool {
  const { canonicalPath, method, operation } = raw;
  const ref = `${method} ${canonicalPath}`;

  for (const field of ['summary', 'description', 'operationId'] as const) {
    const v = operation[field];
    if (typeof v === 'string' && new RegExp(INVISIBLE_CHARS.source).test(v)) {
      sink.add({
        code: 'stripped_invisible_chars',
        severity: 'warning',
        message: `Invisible characters removed from ${field}`,
        sourceOperationRef: ref,
      });
    }
  }

  const { resource, rpcVerb } = analyzePath(canonicalPath, method);
  const action: ToolOperation = rpcVerb
    ? 'invoke'
    : deriveAction(method, canonicalPath, clean(operation.operationId, 200));

  const collected = collectParams(raw.pathItemParams, operation.parameters, sink, ref);
  const body = pickRequestBody(operation, collected, doc.consumes, sink, ref);
  const built = buildArgs({
    params: collected.params,
    ...(body ? { body } : {}),
    operation: action,
    sink,
    sourceOperationRef: ref,
    ...(opts.simplifyUnions ? { simplifyUnions: true } : {}),
  });

  // ---- output ----
  const rawOutput = selectOutputSchema(operation);
  let outputSchema: JsonSchemaObject | undefined;
  let mcpOutputSchema: JsonSchemaObject | undefined;
  let outputWrap: GeneratedTool['outputWrap'];
  if (rawOutput !== undefined) {
    const walkOpts = {
      direction: 'output' as const,
      diagnostics: sink,
      sourceOperationRef: ref,
    };
    outputSchema = transformSchema(rawOutput, { ...walkOpts, mode: 'faithful' });
    const simplified = inferDateTimeFormats(
      transformSchema(rawOutput, {
        ...walkOpts,
        mode: 'mcp',
        ...(opts.simplifyUnions ? { simplifyUnions: true } : {}),
      }),
    );
    const wrapped = wrapOutputRoot(simplified);
    mcpOutputSchema = wrapped.schema;
    outputWrap = wrapped.wrap;
  }

  // ---- naming ----
  const base = buildCanonicalBase({
    projectSlug: opts.projectSlug,
    includeProjectPrefix: opts.includeProjectPrefix,
    resource,
    action: rpcVerb ?? action,
  });
  const canonicalName = uniqueCanonicalName(base, ref, takenNames);
  const wireName = toWireName(canonicalName, takenWire, ref);

  // ---- metadata, safety, description ----
  const pagination = detectPagination({
    argMap: built.argMap,
    mcpInputSchema: built.mcpInputSchema,
    ...(mcpOutputSchema ? { mcpOutputSchema } : {}),
  });
  const metadata: ToolMetadata = {
    ...collectVendorExtensions(operation),
    examples: [],
    ...(pagination ? { pagination } : {}),
  };

  const safety = deriveToolSafety(method, action, {
    ...(rpcVerb ? { rpcVerb } : {}),
    ...(pagination?.maxLimit !== undefined &&
    pagination.maxLimit > 0 &&
    pagination.maxLimit < 100
      ? { maxResults: pagination.maxLimit }
      : {}),
  });

  const structuredDescription = buildStructuredDescription({
    operation,
    method,
    canonicalPath,
    resource,
    action,
    ...(rpcVerb ? { rpcVerb } : {}),
    queryParamNames: collected.params
      .filter((p) => p.in === 'query')
      .map((p) => p.name),
    hasBody: built.argMap.some((b) => b.in === 'body'),
  });

  // ---- executability ----
  let suggestEnabled = true;
  if (body?.kind === 'supported' && body.contentType === 'multipart/form-data') {
    suggestEnabled = false;
    sink.add({
      code: 'unsupported_multipart',
      severity: 'warning',
      message:
        'multipart/form-data bodies cannot be executed; tool generated but disabling is suggested',
      sourceOperationRef: ref,
    });
  }
  if (body?.kind === 'unsupported' && body.required) suggestEnabled = false;

  const operationId = clean(operation.operationId, 200) || undefined;
  const description = renderToolDescription(structuredDescription);
  const intent = deriveIntentKey(resource, rpcVerb ?? action);
  const tags = stringList(operation.tags, 20, 100);
  const deprecated = operation.deprecated === true;

  const tool: Omit<GeneratedTool, 'contentHash'> = {
    sourceOperationRef: ref,
    ...(operationId ? { operationId } : {}),
    canonicalName,
    wireName,
    method,
    canonicalPath,
    inputSchema: built.inputSchema,
    mcpInputSchema: built.mcpInputSchema,
    ...(outputSchema ? { outputSchema } : {}),
    ...(mcpOutputSchema ? { mcpOutputSchema } : {}),
    ...(outputWrap ? { outputWrap } : {}),
    argMap: built.argMap,
    structuredDescription,
    description,
    safety,
    intent,
    tags,
    deprecated,
    metadata,
    suggestEnabled,
  };

  // Hash the operation, not the name (names may shift on collisions).
  const { canonicalName: _n, wireName: _w, ...hashable } = tool;
  const contentHash = sha256Hex(stableStringify(normalizeForHash(hashable)));
  return { ...tool, contentHash };
}

/**
 * Converts an already-dereferenced OpenAPI 3.x / Swagger 2 document into MCP
 * tool definitions. Pure and deterministic; never throws on malformed input —
 * problems are reported as diagnostics.
 */
export function generateTools(
  doc: unknown,
  opts: GenerateToolsOptions,
): GenerateToolsResult {
  const sink = new DiagnosticSink();
  if (!isPlainObject(doc)) {
    sink.add({
      code: 'invalid_document',
      severity: 'error',
      message: 'Document is not an object',
    });
    return { tools: [], diagnostics: sink.items };
  }

  const takenNames = new Set<string>();
  const takenWire = new Set<string>();
  const tools: GeneratedTool[] = [];

  for (const raw of enumerateOperations(doc, sink)) {
    try {
      tools.push(generateOne(raw, doc, opts, sink, takenNames, takenWire));
    } catch (e) {
      sink.add({
        code: 'invalid_operation',
        severity: 'error',
        message: `Operation skipped: ${(e as Error).message}`,
        sourceOperationRef: `${raw.method} ${raw.canonicalPath}`,
      });
    }
  }
  return { tools, diagnostics: sink.items };
}
