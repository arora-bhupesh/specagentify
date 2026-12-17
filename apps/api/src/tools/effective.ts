/**
 * One place that turns a stored `Tool` row into what agents see (D9):
 * base ⊕ enrichment ⊕ overrides → effective tool → MCP wire definition.
 * The detail page (S06) and the MCP server (S11) both use it, so the preview
 * is exactly what `tools/list` serves.
 */
import type { Tool } from '@specagentify/database';
import {
  READ_METHODS,
  type ToolOverrides,
  type ToolOverridesPatch,
  type ToolSummary,
} from '@specagentify/shared';
import {
  type EditableLayer,
  type EffectiveTool,
  type GeneratedToolLike,
  lintTool,
  type LintResult,
  renderWireTool,
  resolveEffectiveTool,
  type WireTool,
} from '@specagentify/tool-engine';

export type ToolRow = Pick<
  Tool,
  | 'id'
  | 'canonicalName'
  | 'wireName'
  | 'method'
  | 'canonicalPath'
  | 'source'
  | 'enabled'
  | 'removedFromSpecAt'
  | 'reviewRequired'
  | 'qualityScore'
  | 'version'
  | 'updatedAt'
  | 'base'
  | 'enrichment'
  | 'overrides'
>;

/** Stored override doc → the engine's edit layer. */
export function overridesToLayer(
  overrides: ToolOverrides | null | undefined,
): EditableLayer | undefined {
  if (!overrides) return undefined;
  // `hookedOutputSchema` (S14) isn't an engine layer field.
  const { examples, hookedOutputSchema: _hooked, ...rest } = overrides;
  return {
    ...rest,
    ...(examples ? { metadata: { examples } } : {}),
  };
}

/** Effective tool for a row; names and `enabled` come from the columns. */
export function effectiveTool(
  row: Pick<
    ToolRow,
    'base' | 'enrichment' | 'overrides' | 'canonicalName' | 'wireName' | 'enabled'
  >,
  overrides: ToolOverrides | null = (row.overrides as ToolOverrides | null) ?? null,
): EffectiveTool {
  const base = {
    ...(row.base as unknown as GeneratedToolLike),
    canonicalName: row.canonicalName,
    wireName: row.wireName,
  };
  return resolveEffectiveTool(
    base,
    (row.enrichment as EditableLayer | null) ?? undefined,
    overridesToLayer(overrides),
    { enabled: row.enabled },
  );
}

/**
 * The tool as published (S14): while response hooks reshape its output, its
 * output schema is the user's derived `hookedOutputSchema`, or none, so MCP
 * clients never reject hooked output against the API's original schema.
 */
export function publishedTool(
  tool: EffectiveTool,
  overrides: ToolOverrides | null | undefined,
  responseHooked: boolean,
): EffectiveTool {
  if (!responseHooked) return tool;
  const { mcpOutputSchema: _original, ...rest } = tool;
  const derived = overrides?.hookedOutputSchema;
  return (derived ? { ...rest, mcpOutputSchema: derived } : rest) as EffectiveTool;
}

/** The `tools/list` entry, with the tool's policy block (S13) when given. */
export function wirePreview(tool: EffectiveTool, policyBlock?: string): WireTool {
  return renderWireTool(tool, policyBlock ? { policyBlock } : {});
}

export function lintEffective(tool: EffectiveTool): LintResult {
  return lintTool(tool);
}

export function qualityScoreOf(result: LintResult): number {
  return Math.max(0, Math.min(100, Math.round(result.score)));
}

export function toToolSummary(row: ToolRow): ToolSummary {
  const tool = effectiveTool(row);
  return {
    id: row.id,
    canonicalName: row.canonicalName,
    wireName: row.wireName,
    method: row.method,
    path: row.canonicalPath,
    source: row.source,
    summary: (tool.description.split('\n')[0] ?? '').slice(0, 200),
    enabled: row.enabled,
    removedFromSpecAt: row.removedFromSpecAt?.toISOString() ?? null,
    deprecated: tool.deprecated,
    readOnly: READ_METHODS.includes(row.method),
    reviewRequired: row.reviewRequired,
    qualityScore: row.qualityScore,
    // Counted by the callers that show it.
    pendingSuggestions: 0,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Top-level override keys (the strict shared schema allows only these). */
const OVERRIDE_KEYS = [
  'description',
  'intent',
  'tags',
  'deprecated',
  'safety',
  'examples',
  'argDescriptions',
  'hookedOutputSchema',
] as const satisfies ReadonlyArray<keyof ToolOverrides>;

/** Merge-patch one level of a map; user-chosen keys go through a Map. */
function mergeMap(
  current: unknown,
  patch: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const map = new Map(Object.entries((current as Record<string, unknown>) ?? {}));
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) map.delete(key);
    else map.set(key, value);
  }
  return map.size > 0 ? Object.fromEntries(map) : undefined;
}

/**
 * JSON merge patch (RFC 7386) of the override doc: a key sets, `null`
 * removes; `argDescriptions` and `safety` merge per key the same way. Built
 * with Maps: argument names are user input and never become dynamic
 * property writes.
 */
export function applyOverridesPatch(
  current: ToolOverrides | null,
  patch: ToolOverridesPatch,
): ToolOverrides {
  const next = new Map<string, unknown>(Object.entries(current ?? {}));
  for (const key of OVERRIDE_KEYS) {
    const value = patch[key];
    if (value === undefined) continue;
    if (value === null) {
      next.delete(key);
      continue;
    }
    if (key === 'argDescriptions' || key === 'safety') {
      const merged = mergeMap(next.get(key), value as Record<string, unknown>);
      if (merged) next.set(key, merged);
      else next.delete(key);
      continue;
    }
    next.set(key, value);
  }
  return Object.fromEntries(next) as ToolOverrides;
}

/** Argument names of the tool's MCP input schema. */
export function inputArgNames(tool: EffectiveTool): Set<string> {
  const properties = (tool.mcpInputSchema as { properties?: Record<string, unknown> })
    .properties;
  return new Set(Object.keys(properties ?? {}));
}

/** Override keys for arguments that no longer exist (after a re-import). */
export function orphanedArgDescriptions(
  tool: EffectiveTool,
  overrides: ToolOverrides | null,
): string[] {
  const names = inputArgNames(tool);
  return Object.keys(overrides?.argDescriptions ?? {}).filter((arg) => !names.has(arg));
}
