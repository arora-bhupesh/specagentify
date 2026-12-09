import { MCP_TOOL_NAME_MAX_LEN } from '../constants';
import { sha256Hex } from '../util/json';
import { dotSlugify } from './resource';

/** Shorten a dot name, keeping project and action segments when possible. */
export function truncateDotName(name: string, maxLen: number): string {
  if (name.length <= maxLen) return name;
  const parts = name.split('.');
  if (parts.length <= 2) return name.slice(0, maxLen);
  const first = parts[0] as string;
  const lastPart = parts[parts.length - 1] as string;
  const middle = parts.slice(1, -1).join('.');
  const budget = maxLen - first.length - lastPart.length - 2;
  if (budget < 1) return name.slice(0, maxLen);
  return `${first}.${middle.slice(0, budget)}.${lastPart}`.slice(0, maxLen);
}

export function buildCanonicalBase(input: {
  projectSlug: string;
  includeProjectPrefix: boolean;
  resource: string;
  action: string;
}): string {
  const project = dotSlugify(input.projectSlug);
  const parts = input.resource.split('.');
  // `/pets/search` with a search action → `pets.search`, not `pets.search.search`.
  const resource =
    parts.length > 1 && parts[parts.length - 1] === input.action
      ? parts.slice(0, -1).join('.')
      : input.resource;
  const withProject = input.includeProjectPrefix && project.length > 0;
  const base = withProject
    ? `${project}.${resource}.${input.action}`
    : `${resource}.${input.action}`;
  return truncateDotName(base, MCP_TOOL_NAME_MAX_LEN);
}

/**
 * Collision-free canonical name. The suffix is derived from the source
 * operation ref, so it is stable across re-imports (unlike an index).
 */
export function uniqueCanonicalName(
  base: string,
  sourceOperationRef: string,
  taken: Set<string>,
): string {
  let name = base;
  let seed = sourceOperationRef;
  while (taken.has(name)) {
    seed = sha256Hex(seed);
    const suffix = seed.slice(0, 6);
    name = `${truncateDotName(base, MCP_TOOL_NAME_MAX_LEN - 7)}.${suffix}`;
  }
  taken.add(name);
  return name;
}
