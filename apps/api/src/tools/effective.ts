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
  const { examples, ...rest } = overrides;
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

export function wirePreview(tool: EffectiveTool): WireTool {
  return renderWireTool(tool);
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
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * JSON merge patch (RFC 7386) of the override doc: a key sets, `null`
 * removes; `argDescriptions` and `safety` merge per key the same way.
 */
export function applyOverridesPatch(
  current: ToolOverrides | null,
  patch: ToolOverridesPatch,
): ToolOverrides {
  const next: Record<string, unknown> = { ...(current ?? {}) };
  for (const [key, value] of Object.entries(patch) as Array<
    [keyof ToolOverrides, unknown]
  >) {
    if (value === undefined) continue;
    if (value === null) {
      delete next[key];
      continue;
    }
    if (key === 'argDescriptions' || key === 'safety') {
      const merged: Record<string, unknown> = {
        ...((next[key] as Record<string, unknown>) ?? {}),
      };
      for (const [inner, innerValue] of Object.entries(
        value as Record<string, unknown>,
      )) {
        if (innerValue === null) delete merged[inner];
        else merged[inner] = innerValue;
      }
      if (Object.keys(merged).length === 0) delete next[key];
      else next[key] = merged;
      continue;
    }
    next[key] = value;
  }
  return next as ToolOverrides;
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
