import type { EffectiveTool } from '../effective/resolve-effective-tool';
import { isPlainObject } from '../util/json';
import type { LintFinding } from './types';

export const MAX_ENABLED_TOOLS = 40;

function argSignature(tool: EffectiveTool): string {
  const props = isPlainObject(tool.mcpInputSchema.properties)
    ? tool.mcpInputSchema.properties
    : {};
  return Object.keys(props).sort().join(',');
}

/** Cross-tool rules for a whole project. */
export function lintProject(tools: EffectiveTool[]): LintFinding[] {
  const findings: LintFinding[] = [];
  const enabled = tools.filter((t) => t.enabled);

  if (enabled.length > MAX_ENABLED_TOOLS) {
    findings.push({
      code: 'too_many_tools',
      severity: 'warning',
      path: 'tools',
      message: `${enabled.length} tools are enabled (more than ${MAX_ENABLED_TOOLS} degrades tool selection)`,
      fix: 'Disable unused tools or group them into toolsets.',
    });
  }

  const byIntent = new Map<string, EffectiveTool[]>();
  for (const t of enabled) {
    byIntent.set(t.intent, [...(byIntent.get(t.intent) ?? []), t]);
  }
  for (const [intent, group] of byIntent) {
    if (group.length > 1) {
      findings.push({
        code: 'duplicate_intent',
        severity: 'warning',
        path: `tools.${group[0]?.canonicalName ?? intent}`,
        message: `Tools share the intent "${intent}": ${group.map((t) => t.canonicalName).join(', ')}`,
        fix: 'Disable one or give each a distinct description.',
      });
    }
  }

  const byResource = new Map<string, EffectiveTool[]>();
  for (const t of enabled) {
    const prefix = t.canonicalName.split('.').slice(0, -1).join('.');
    byResource.set(prefix, [...(byResource.get(prefix) ?? []), t]);
  }
  for (const [prefix, group] of byResource) {
    const gets = group.filter((t) => t.safety.operation === 'get');
    const searches = group.filter((t) => t.safety.operation === 'search');
    for (const g of gets) {
      const twin = searches.find((s) => argSignature(s) === argSignature(g));
      if (twin) {
        findings.push({
          code: 'ambiguous_tools',
          severity: 'warning',
          path: `tools.${g.canonicalName}`,
          message: `"${g.canonicalName}" and "${twin.canonicalName}" take the same arguments under ${prefix}`,
          fix: 'Clarify in the descriptions when to use each.',
        });
      }
    }
  }
  return findings;
}
