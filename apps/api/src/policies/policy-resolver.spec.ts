import { MAX_POLICY_TOOL_BLOCK } from '@specagentify/shared';
import { MAX_POLICY_BLOCK_PER_TOOL } from '@specagentify/tool-engine';
import {
  evaluateGuardrails,
  instructionsPolicies,
  type PolicyRecord,
  type ToolFacts,
  toolPolicyBlock,
} from './policy-resolver';

const PROJECT = 'p1';
let seq = 0;
function policy(overrides: Partial<PolicyRecord>): PolicyRecord {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    scope: 'ACCOUNT',
    kind: 'GUIDANCE',
    projectId: null,
    toolId: null,
    name: `Policy ${seq}`,
    content: 'Be careful.',
    appliesTo: null,
    guardrail: null,
    priority: 100,
    enabled: true,
    createdAt: new Date(2026, 0, 1, 0, 0, seq),
    ...overrides,
  };
}

const read: ToolFacts = {
  id: 't-read',
  canonicalName: 'list_orders',
  tags: ['Orders'],
  readOnly: true,
};
const write: ToolFacts = {
  id: 't-write',
  canonicalName: 'refund_order',
  tags: ['orders', 'refunds'],
  readOnly: false,
};
const K1 = '10000000-0000-4000-8000-000000000001';
const K2 = '10000000-0000-4000-8000-000000000002';
const S1 = '20000000-0000-4000-8000-000000000001';
const call = (tool: ToolFacts, extra: object = {}) => ({
  projectId: PROJECT,
  tool,
  ...extra,
});

describe('policy resolver', () => {
  it('mirrors the tool-engine cap', () => {
    expect(MAX_POLICY_TOOL_BLOCK).toBe(MAX_POLICY_BLOCK_PER_TOOL);
  });

  describe('guidance', () => {
    it('orders by priority then age, skips disabled, and keeps filtered guidance out of instructions', () => {
      const result = instructionsPolicies([
        policy({ name: 'Low', priority: 10 }),
        policy({ name: 'High', priority: 900 }),
        policy({ name: 'Off', enabled: false }),
        policy({ name: 'Writes', appliesTo: { safety: 'write' } }),
        policy({
          name: 'Rule',
          kind: 'GUARDRAIL',
          content: null,
          guardrail: { type: 'require_readonly' },
        }),
      ]);
      expect(result.text).toBe('• High: Be careful.\n• Low: Be careful.');
      expect(result.dropped).toEqual([]);
    });

    it('drops whole policies from the lowest priority up when over the cap', () => {
      const big = 'x'.repeat(1490);
      const result = instructionsPolicies([
        policy({ name: 'A', priority: 3, content: big }),
        policy({ name: 'B', priority: 2, content: big }),
        policy({ name: 'C', priority: 1, content: 'short' }),
      ]);
      expect(result.text.split('\n').map((l) => l.slice(0, 4))).toEqual([
        '• A:',
        '• B:',
      ]);
      expect(result.dropped).toEqual(['C']);
      const over = instructionsPolicies([
        policy({ name: 'A', priority: 3, content: big }),
        policy({ name: 'B', priority: 2, content: big }),
        policy({ name: 'D', priority: 1, content: big }),
        policy({ name: 'E', priority: 0, content: 'tiny' }),
      ]);
      expect(over.dropped).toEqual(['D', 'E']);
    });

    it('puts tool guidance and matching filtered guidance in the tool block', () => {
      const policies = [
        policy({
          name: 'Mine',
          scope: 'TOOL',
          projectId: PROJECT,
          toolId: 't-write',
          priority: 50,
        }),
        policy({
          name: 'Other tool',
          scope: 'TOOL',
          projectId: PROJECT,
          toolId: 't-read',
        }),
        policy({
          name: 'Refunds',
          scope: 'PROJECT',
          projectId: PROJECT,
          appliesTo: { tags: ['REFUNDS'], safety: 'write' },
        }),
        policy({ name: 'Reads', appliesTo: { safety: 'read' } }),
        policy({ name: 'Global' }),
      ];
      expect(toolPolicyBlock(policies, write).text).toBe(
        '• Refunds: Be careful.\n• Mine: Be careful.',
      );
      expect(toolPolicyBlock(policies, read).text).toBe(
        '• Other tool: Be careful.\n• Reads: Be careful.',
      );
    });
  });

  describe('guardrails', () => {
    const readonly = (extra: Partial<PolicyRecord> = {}) =>
      policy({
        kind: 'GUARDRAIL',
        content: 'Agents only read.',
        guardrail: { type: 'require_readonly' },
        ...extra,
      });

    it('require_readonly blocks writes only', () => {
      const rules = [readonly()];
      expect(evaluateGuardrails(rules, call(read)).decision).toBe('allowed');
      const blocked = evaluateGuardrails(rules, call(write));
      expect(blocked.decision).toBe('blocked');
      expect(blocked.blockedBy?.rule).toBe('require_readonly');
    });

    it('deny_tools matches tags and name pattern together; at tool scope it denies the tool', () => {
      const deny = policy({
        kind: 'GUARDRAIL',
        guardrail: { type: 'deny_tools', tags: ['refunds'], nameGlob: 'refund_*' },
      });
      expect(evaluateGuardrails([deny], call(write)).decision).toBe('blocked');
      const nameOnly = policy({
        kind: 'GUARDRAIL',
        guardrail: { type: 'deny_tools', tags: ['refunds'], nameGlob: 'list_*' },
      });
      expect(evaluateGuardrails([nameOnly], call(write)).decision).toBe('allowed');
      const tool = policy({
        kind: 'GUARDRAIL',
        scope: 'TOOL',
        projectId: PROJECT,
        toolId: 't-read',
        guardrail: { type: 'deny_tools' },
      });
      expect(evaluateGuardrails([tool], call(read)).decision).toBe('blocked');
      // Scope is matched by id: another tool, or another project, is untouched.
      expect(evaluateGuardrails([tool], call(write)).trace).toEqual([]);
      expect(
        evaluateGuardrails([tool], { ...call(read), projectId: 'p2' }).trace,
      ).toEqual([]);
    });

    it('targets keys and toolsets, both required when both are set', () => {
      const rule = readonly({
        guardrail: { type: 'require_readonly', apiKeyIds: [K1], toolsetIds: [S1] },
      });
      expect(
        evaluateGuardrails([rule], call(write, { apiKeyId: K1, toolsetId: S1 }))
          .decision,
      ).toBe('blocked');
      expect(evaluateGuardrails([rule], call(write, { apiKeyId: K1 })).decision).toBe(
        'allowed',
      );
      expect(
        evaluateGuardrails([rule], call(write, { apiKeyId: K2, toolsetId: S1 }))
          .decision,
      ).toBe('allowed');
    });

    it('returns limits, but none when a rule blocks (deny wins)', () => {
      const limit = policy({
        kind: 'GUARDRAIL',
        priority: 900,
        guardrail: { type: 'max_calls_per_minute', limit: 5 },
      });
      const allowed = evaluateGuardrails([limit], call(write));
      expect(allowed).toMatchObject({ decision: 'allowed', limits: [{ limit: 5 }] });
      const blocked = evaluateGuardrails(
        [limit, readonly({ priority: 1 })],
        call(write),
      );
      expect(blocked.decision).toBe('blocked');
      expect(blocked.limits).toEqual([]);
      expect(blocked.trace.map((t) => t.effect)).toEqual(['limit', 'block']);
    });

    it('a rule that can’t be read blocks every call in its scope', () => {
      const broken = policy({ kind: 'GUARDRAIL', guardrail: { type: 'teleport' } });
      const result = evaluateGuardrails([broken], call(read, { apiKeyId: 'k9' }));
      expect(result.decision).toBe('blocked');
      expect(result.blockedBy?.rule).toBe('unreadable');
    });

    it('ignores disabled guardrails', () => {
      expect(
        evaluateGuardrails([readonly({ enabled: false })], call(write)).decision,
      ).toBe('allowed');
    });
  });
});
