export type LintSeverity = 'critical' | 'error' | 'warning' | 'info';

export interface LintFinding {
  code: string;
  severity: LintSeverity;
  /** Where in the tool the problem is, e.g. `mcpInputSchema.properties.id.description`. */
  path: string;
  message: string;
  fix?: string;
}

export interface LintResult {
  /** 0–100; starts at 100 and loses points per finding. */
  score: number;
  findings: LintFinding[];
  /** True when any finding is `critical` (e.g. suspected tool poisoning). */
  recommendDisabled: boolean;
}

export interface LintContext {
  /** Hosts descriptions may link to (exact or `*.example.com`). When omitted, URLs are not checked. */
  allowedHosts?: string[];
}
