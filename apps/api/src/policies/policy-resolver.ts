import {
  globMatch,
  type Guardrail,
  MAX_POLICY_INSTRUCTIONS,
  MAX_POLICY_TOOL_BLOCK,
  type PolicyAppliesTo,
  policyAppliesToSchema,
  type PolicyTraceRow,
  renderPolicyLine,
  storedGuardrailSchema,
} from '@specagentify/shared';

/**
 * Pure policy resolution (S13), shared by the MCP registry, tool execution,
 * the tool detail page and the preview, so they can never disagree.
 *
 * Order: enabled only; priority high → low, then oldest first, then id.
 * Guidance caps drop whole policies from the lowest priority up, never
 * cutting text. Guardrails: deny wins — any applicable blocking rule blocks,
 * the first in order is reported; rate limits are returned, never counted
 * here. A stored rule that can't be read blocks every call in its scope.
 */

export interface PolicyRecord {
  id: string;
  scope: 'ACCOUNT' | 'PROJECT' | 'TOOL';
  kind: 'GUIDANCE' | 'GUARDRAIL';
  projectId: string | null;
  toolId: string | null;
  name: string;
  content: string | null;
  appliesTo: unknown;
  guardrail: unknown;
  priority: number;
  enabled: boolean;
  createdAt: Date;
}

/** What rules match on. */
export interface ToolFacts {
  id: string;
  canonicalName: string;
  tags: readonly string[];
  readOnly: boolean;
}

export interface Resolved {
  text: string;
  /** Names of the policies left out by the cap. */
  dropped: string[];
}

export function orderPolicies<T extends PolicyRecord>(policies: readonly T[]): T[] {
  return policies
    .filter((p) => p.enabled)
    .sort(
      (a, b) =>
        b.priority - a.priority ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
}

function appliesToOf(policy: PolicyRecord): PolicyAppliesTo | null | undefined {
  if (policy.appliesTo === null || policy.appliesTo === undefined) return null;
  const parsed = policyAppliesToSchema.safeParse(policy.appliesTo);
  // Unreadable filter on advisory text: leave the guidance out (undefined).
  return parsed.success ? parsed.data : undefined;
}

const hasTag = (tool: ToolFacts, tags: readonly string[]) => {
  const own = new Set(tool.tags.map((t) => t.toLowerCase()));
  return tags.some((t) => own.has(t.toLowerCase()));
};

function fill(lines: Array<{ name: string; line: string }>, cap: number): Resolved {
  const kept: string[] = [];
  const dropped: string[] = [];
  let length = 0;
  for (const { name, line } of lines) {
    const next = length + (kept.length ? 1 : 0) + line.length;
    if (dropped.length || next > cap) {
      dropped.push(name);
      continue;
    }
    kept.push(line);
    length = next;
  }
  return { text: kept.join('\n'), dropped };
}

const lineOf = (p: PolicyRecord) => ({
  name: p.name,
  line: renderPolicyLine(p.name, p.content ?? ''),
});

/** Workspace and project guidance without `appliesTo` → MCP `instructions`. */
export function instructionsPolicies(policies: readonly PolicyRecord[]): Resolved {
  return fill(
    orderPolicies(policies)
      .filter(
        (p) =>
          p.kind === 'GUIDANCE' &&
          p.scope !== 'TOOL' &&
          p.content?.trim() &&
          appliesToOf(p) === null,
      )
      .map(lineOf),
    MAX_POLICY_INSTRUCTIONS,
  );
}

function guidanceForTool(policy: PolicyRecord, tool: ToolFacts): boolean {
  if (policy.kind !== 'GUIDANCE' || !policy.content?.trim()) return false;
  if (policy.scope === 'TOOL') return policy.toolId === tool.id;
  const filter = appliesToOf(policy);
  if (!filter) return false;
  if (filter.tags && !hasTag(tool, filter.tags)) return false;
  if (filter.safety === 'read' && !tool.readOnly) return false;
  if (filter.safety === 'write' && tool.readOnly) return false;
  return true;
}

/** Guidance in one tool's description (`--- Policy ---` block). */
export function toolPolicyBlock(
  policies: readonly PolicyRecord[],
  tool: ToolFacts,
): Resolved {
  return fill(
    orderPolicies(policies)
      .filter((p) => guidanceForTool(p, tool))
      .map(lineOf),
    MAX_POLICY_TOOL_BLOCK,
  );
}

export interface GuardrailCall {
  projectId: string;
  tool: ToolFacts;
  apiKeyId?: string | undefined;
  toolsetId?: string | undefined;
}

export interface Evaluation {
  decision: 'allowed' | 'blocked';
  /** The first blocking policy, in order. */
  blockedBy?: { policy: PolicyRecord; rule: string };
  trace: PolicyTraceRow[];
  limits: Array<{ policyId: string; name: string; limit: number }>;
}

function inScope(policy: PolicyRecord, call: GuardrailCall): boolean {
  if (policy.scope === 'ACCOUNT') return true;
  if (policy.scope === 'PROJECT') return policy.projectId === call.projectId;
  return policy.projectId === call.projectId && policy.toolId === call.tool.id;
}

function targets(rule: Guardrail, call: GuardrailCall): string | null {
  if (rule.apiKeyIds && !(call.apiKeyId && rule.apiKeyIds.includes(call.apiKeyId)))
    return 'Not one of the API keys it targets';
  if (rule.toolsetIds && !(call.toolsetId && rule.toolsetIds.includes(call.toolsetId)))
    return 'The call doesn’t come through a toolset it targets';
  return null;
}

function matchRule(
  rule: Guardrail,
  policy: PolicyRecord,
  tool: ToolFacts,
): { applies: boolean; reason: string } {
  switch (rule.type) {
    case 'require_readonly':
      return tool.readOnly
        ? { applies: false, reason: 'The tool is read-only' }
        : { applies: true, reason: 'The tool changes data' };
    case 'deny_tools': {
      if (rule.tags && !hasTag(tool, rule.tags))
        return { applies: false, reason: 'The tool has none of its tags' };
      if (rule.nameGlob && !globMatch(rule.nameGlob, tool.canonicalName))
        return { applies: false, reason: 'The tool’s name doesn’t match its pattern' };
      return {
        applies: true,
        reason:
          !rule.tags && !rule.nameGlob && policy.scope === 'TOOL'
            ? 'It blocks this tool'
            : 'The tool matches it',
      };
    }
    case 'max_calls_per_minute':
      return { applies: true, reason: `Limited to ${rule.limit} calls per minute` };
  }
}

/** Would this agent call be allowed? (Also the preview's simulator.) */
export function evaluateGuardrails(
  policies: readonly PolicyRecord[],
  call: GuardrailCall,
): Evaluation {
  const trace: PolicyTraceRow[] = [];
  const limits: Evaluation['limits'] = [];
  let blockedBy: Evaluation['blockedBy'];
  for (const policy of orderPolicies(policies)) {
    if (policy.kind !== 'GUARDRAIL' || !inScope(policy, call)) continue;
    const parsed = storedGuardrailSchema.safeParse(policy.guardrail);
    const row = { policyId: policy.id, name: policy.name };
    if (!parsed.success) {
      trace.push({
        ...row,
        type: 'unreadable',
        applies: true,
        effect: 'block',
        reason: 'This policy can’t be read; ask a workspace member to fix it',
      });
      blockedBy ??= { policy, rule: 'unreadable' };
      continue;
    }
    const rule = parsed.data;
    const missed = targets(rule, call);
    const match = missed
      ? { applies: false, reason: missed }
      : matchRule(rule, policy, call.tool);
    const effect = !match.applies
      ? 'none'
      : rule.type === 'max_calls_per_minute'
        ? 'limit'
        : 'block';
    trace.push({
      ...row,
      type: rule.type,
      applies: match.applies,
      effect,
      reason: match.reason,
    });
    if (effect === 'block') blockedBy ??= { policy, rule: rule.type };
    if (effect === 'limit' && rule.type === 'max_calls_per_minute') {
      limits.push({ policyId: policy.id, name: policy.name, limit: rule.limit });
    }
  }
  return {
    decision: blockedBy ? 'blocked' : 'allowed',
    ...(blockedBy ? { blockedBy } : {}),
    trace,
    limits: blockedBy ? [] : limits,
  };
}

/** The message an agent gets for a blocked call. */
export function blockedMessage(
  policy: Pick<PolicyRecord, 'name' | 'content' | 'kind'>,
): string {
  const reason = policy.content?.trim();
  return `Blocked by policy "${policy.name}"${reason ? `: ${reason}` : ''}`;
}
