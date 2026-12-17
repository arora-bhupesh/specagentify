import type { GeneratedToolLike } from '../effective/resolve-effective-tool';
import { qualityFindings } from './quality';
import { securityFindings } from './security';
import type { LintContext, LintFinding, LintResult, LintSeverity } from './types';

export { lintProject, MAX_ENABLED_TOOLS } from './project';
export { textSecurityFindings } from './security';
export type { LintContext, LintFinding, LintResult, LintSeverity } from './types';

/** Points each finding costs. */
export const LINT_PENALTY: Record<LintSeverity, number> = {
  critical: 50,
  error: 20,
  warning: 8,
  info: 2,
};

/** Quality + security lint for one effective tool (D18). */
export function lintTool(tool: GeneratedToolLike, ctx: LintContext = {}): LintResult {
  const findings: LintFinding[] = [
    ...securityFindings(tool, ctx),
    ...qualityFindings(tool),
  ];
  const penalty = findings.reduce((sum, f) => sum + LINT_PENALTY[f.severity], 0);
  return {
    score: Math.max(0, 100 - penalty),
    findings,
    recommendDisabled: findings.some((f) => f.severity === 'critical'),
  };
}
