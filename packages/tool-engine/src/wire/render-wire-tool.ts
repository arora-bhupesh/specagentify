import { MAX_POLICY_BLOCK_PER_TOOL, SYSTEM_GENERATED_FIELDS } from '../constants';
import { compactDescription } from '../description/wire-compact';
import type { GeneratedToolLike } from '../effective/resolve-effective-tool';
import {
  formatSafetyPrefix,
  toMcpAnnotations,
  type McpToolAnnotations,
} from '../safety/annotations';
import type { JsonSchemaObject } from '../types';
import { isPlainObject } from '../util/json';
import { definitionHash } from './definition-hash';
import { wireSafeSchema } from './wire-schema';

export interface WireTool {
  name: string;
  description: string;
  inputSchema: JsonSchemaObject;
  outputSchema?: JsonSchemaObject;
  annotations: McpToolAnnotations;
  _meta: { specagentify: Record<string, unknown> };
}

export interface WireContext {
  /** Per-tool policy text appended as `--- Policy ---` (capped). */
  policyBlock?: string;
}

type Obj = Record<string, unknown>;

function compact(value: Obj): Obj | undefined {
  const out = Object.fromEntries(
    Object.entries(value).filter(([, v]) => {
      if (v === undefined) return false;
      if (Array.isArray(v) && v.length === 0) return false;
      return true;
    }),
  );
  return Object.keys(out).length > 0 ? out : undefined;
}

function strings(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((x): x is string => typeof x === 'string')
    .map((s) => s.trim().slice(0, maxLen))
    .filter((s) => s.length > 0)
    .slice(0, maxItems);
}

function text(value: unknown, maxLen: number): string | undefined {
  return typeof value === 'string' && value.trim()
    ? value.trim().slice(0, maxLen)
    : undefined;
}

/**
 * Example inputs must match `mcpInputSchema`: merge an OpenAPI-style `body`
 * wrapper when the body was flattened, and drop server-generated fields for
 * create operations.
 */
function normalizeExamples(value: unknown, t: GeneratedToolLike): Obj[] {
  if (!Array.isArray(value)) return [];
  const bodyFlattened = !t.argMap.some((b) => b.arg === 'body');
  const isCreate = t.safety.operation === 'create';
  const seen = new Set<string>();
  const out: Obj[] = [];

  for (const raw of value.slice(0, 5)) {
    if (!isPlainObject(raw)) continue;
    let input = isPlainObject(raw.input) ? { ...raw.input } : undefined;
    if (input && bodyFlattened && isPlainObject(input.body)) {
      const { body, ...rest } = input;
      const bodyObj = body as Obj;
      const clash = Object.keys(bodyObj).some((k) => k in rest);
      if (!clash && Object.keys(bodyObj).length > 0) input = { ...rest, ...bodyObj };
    }
    if (input && isCreate) {
      for (const k of SYSTEM_GENERATED_FIELDS) delete input[k];
    }
    const example = compact({
      description: text(raw.description, 200),
      input,
      output: isPlainObject(raw.output) ? raw.output : undefined,
    });
    if (!example) continue;
    const signature = input ? Object.keys(input).sort().join(',') : '';
    if (seen.has(signature)) continue;
    seen.add(signature);
    out.push(example);
  }
  return out;
}

function sanitizeList<T extends Obj>(
  value: unknown,
  max: number,
  map: (raw: Obj) => T | undefined,
): T[] {
  if (!Array.isArray(value)) return [];
  const out: T[] = [];
  for (const raw of value) {
    if (!isPlainObject(raw)) continue;
    const mapped = map(raw);
    if (mapped) out.push(mapped);
    if (out.length >= max) break;
  }
  return out;
}

function buildMeta(
  t: GeneratedToolLike,
  selectionConstraints: string[] | undefined,
  hash: string,
): Obj {
  const m: Obj = t.metadata;
  const usage = isPlainObject(m.usage) ? m.usage : undefined;

  const parameterHints = sanitizeList(m.parameterHints, 20, (r) => {
    const argument = text(r.argument ?? r.name, 120);
    const hint = text(r.hint, 400);
    return argument && hint ? { argument, hint } : undefined;
  });
  const enumValueHints = sanitizeList(m.enumValueHints, 40, (r) => {
    const property = text(r.property, 120);
    const value = text(r.value, 120);
    const label = text(r.label, 120);
    return property && value && label ? { property, value, label } : undefined;
  });
  const identifierSemantics = isPlainObject(m.identifierSemantics)
    ? Object.fromEntries(
        Object.entries(m.identifierSemantics)
          .filter(([k, v]) => k.length > 0 && typeof v === 'string' && v.trim())
          .slice(0, 20)
          .map(([k, v]) => [k.slice(0, 120), (v as string).trim().slice(0, 300)]),
      )
    : undefined;

  const system = compact({
    priority: typeof m.priority === 'number' ? m.priority : undefined,
    usage: compact({
      frequency: typeof usage?.frequency === 'string' ? usage.frequency : undefined,
    }),
    cost:
      m.cost === 'low' || m.cost === 'medium' || m.cost === 'high' ? m.cost : undefined,
    responseFormat:
      m.responseFormat === 'concise' || m.responseFormat === 'detailed'
        ? m.responseFormat
        : undefined,
    parameterHints,
    identifierSemantics:
      identifierSemantics && Object.keys(identifierSemantics).length > 0
        ? identifierSemantics
        : undefined,
    enumValueHints,
    rateLimit: isPlainObject(m.rateLimit) ? m.rateLimit : undefined,
    pagination: isPlainObject(m.pagination) ? m.pagination : undefined,
    sideEffects: isPlainObject(m.sideEffects) ? m.sideEffects : undefined,
    operationId: t.operationId,
    deprecated: t.deprecated,
    sourceOperationRef: t.sourceOperationRef,
  });

  const examples = normalizeExamples(m.examples, t);
  return (
    compact({
      canonicalName: t.canonicalName,
      intent: text(m.intent, 120) ?? t.intent,
      category: typeof m.category === 'string' ? m.category : undefined,
      confidenceHints: strings(m.confidenceHints, 5, 300),
      usage: compact({ commonFor: strings(usage?.commonFor, 10, 100) }),
      examples,
      avoidWhen: strings(m.avoidWhen, 6, 200),
      requires: strings(m.requires, 8, 200),
      relatedTools: strings(m.relatedTools, 12, 200),
      disambiguation: text(m.disambiguation, 500),
      defaultBehavior: text(m.defaultBehavior, 600),
      responseShapeHints: strings(m.responseShapeHints, 10, 300),
      selectionConstraints: selectionConstraints
        ?.map((s) => s.slice(0, 400))
        .slice(0, 12),
      tags: t.tags,
      safety: t.safety,
      definitionHash: hash,
      _system: system,
    }) ?? {}
  );
}

/**
 * Renders the MCP `tools/list` entry for an effective tool.
 * Description chain: safety prefix → `[Deprecated]` → compact base → policy.
 */
export function renderWireTool(t: GeneratedToolLike, ctx: WireContext = {}): WireTool {
  const compacted = compactDescription(t.description, t.structuredDescription);
  const policy = ctx.policyBlock?.trim().slice(0, MAX_POLICY_BLOCK_PER_TOOL);

  const description =
    formatSafetyPrefix(t.safety) +
    (t.deprecated ? '[Deprecated] ' : '') +
    compacted.text +
    (policy ? `\n\n--- Policy ---\n${policy}` : '');

  const annotations = toMcpAnnotations(t.safety);
  const inputSchema = wireSafeSchema(t.mcpInputSchema);
  const outputSchema = t.mcpOutputSchema
    ? wireSafeSchema(t.mcpOutputSchema)
    : undefined;
  const hash = definitionHash({
    name: t.wireName,
    description,
    inputSchema,
    outputSchema,
    annotations,
  });

  return {
    name: t.wireName,
    description,
    inputSchema,
    ...(outputSchema ? { outputSchema } : {}),
    annotations,
    _meta: { specagentify: buildMeta(t, compacted.selectionConstraints, hash) },
  };
}
