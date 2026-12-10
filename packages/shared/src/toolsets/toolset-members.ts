import type { ToolsetRule } from './toolset.schema';

/** The facts membership rules look at. */
export interface ToolsetCandidate {
  id: string;
  canonicalName: string;
  tags: readonly string[];
  readOnly: boolean;
}

/**
 * Whole-string wildcard match, case-insensitive: `*` = any run, `?` = one
 * character, everything else literal. Linear-time two-pointer matcher with
 * single-star backtracking — never a RegExp, so a hostile pattern such as
 * `*a*a*a*…b` can't blow up (it runs on every MCP request).
 */
export function globMatch(pattern: string, name: string): boolean {
  const p = pattern.toLowerCase();
  const s = name.toLowerCase();
  let pi = 0;
  let si = 0;
  let star = -1;
  let mark = 0;
  while (si < s.length) {
    if (pi < p.length && (p[pi] === '?' || p[pi] === s[si])) {
      pi += 1;
      si += 1;
    } else if (pi < p.length && p[pi] === '*') {
      star = pi;
      mark = si;
      pi += 1;
    } else if (star !== -1) {
      pi = star + 1;
      mark += 1;
      si = mark;
    } else {
      return false;
    }
  }
  while (pi < p.length && p[pi] === '*') pi += 1;
  return pi === p.length;
}

function matchesRule(tool: ToolsetCandidate, rule: ToolsetRule): boolean {
  switch (rule.type) {
    case 'tag': {
      const tags = new Set(tool.tags.map((t) => t.toLowerCase()));
      return rule.anyOf.some((tag) => tags.has(tag.toLowerCase()));
    }
    case 'safety':
      return tool.readOnly;
    case 'nameGlob':
      return globMatch(rule.pattern, tool.canonicalName);
  }
}

/** Every rule must match. No rules match nothing (the set is picks only). */
export function matchesRules(
  tool: ToolsetCandidate,
  rules: readonly ToolsetRule[],
): boolean {
  return rules.length > 0 && rules.every((rule) => matchesRule(tool, rule));
}

export type ToolsetMembership = 'pick' | 'rule' | 'both';

/**
 * Members among `tools` (normally the project's enabled tools), in their
 * order, with how each got in. Pick ids not among `tools` are ignored.
 */
export function resolveMembers<T extends ToolsetCandidate>(
  tools: readonly T[],
  rules: readonly ToolsetRule[],
  pickIds: Iterable<string>,
): Array<{ tool: T; via: ToolsetMembership }> {
  const picks = new Set(pickIds);
  const members: Array<{ tool: T; via: ToolsetMembership }> = [];
  for (const tool of tools) {
    const picked = picks.has(tool.id);
    const ruled = matchesRules(tool, rules);
    if (picked || ruled) {
      members.push({ tool, via: picked && ruled ? 'both' : picked ? 'pick' : 'rule' });
    }
  }
  return members;
}
