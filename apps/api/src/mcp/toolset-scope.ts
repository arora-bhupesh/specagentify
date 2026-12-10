import {
  resolveMembers,
  type ToolsetRule,
  toolsetRulesSchema,
} from '@specagentify/shared';
import type { RegisteredTool, ToolRegistry } from './tool-registry.cache';

/** The toolset an MCP request addresses (S20), resolved by `McpGuard`. */
export interface McpToolset {
  id: string;
  slug: string;
  name: string;
  instructions: string | null;
  version: number;
  rules: ToolsetRule[];
  pickIds: string[];
}

/**
 * Stored rules, re-validated. A row that doesn't parse (hand-edited, or an
 * older shape) matches by rules nothing: fail closed, picks still apply.
 */
export function parseStoredRules(raw: unknown): {
  rules: ToolsetRule[];
  valid: boolean;
} {
  const parsed = toolsetRulesSchema.safeParse(raw);
  return parsed.success
    ? { rules: parsed.data, valid: true }
    : { rules: [], valid: false };
}

/** The tools an endpoint serves: the whole registry, or the toolset's members. */
export function servedTools(
  registry: ToolRegistry,
  toolset: Pick<McpToolset, 'rules' | 'pickIds'> | undefined,
): readonly RegisteredTool[] {
  if (!toolset) return registry.tools;
  return resolveMembers(registry.tools, toolset.rules, toolset.pickIds).map(
    (m) => m.tool,
  );
}
