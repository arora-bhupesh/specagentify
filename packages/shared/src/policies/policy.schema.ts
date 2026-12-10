import { z } from 'zod';

/**
 * Policies (S13): guidance for agents, or enforced guardrails, at workspace
 * ("account"), project or tool level.
 *
 * - Guidance without `appliesTo` (workspace/project) → MCP `instructions`.
 * - Guidance with `appliesTo`, and tool guidance → the matching tools'
 *   descriptions (`--- Policy ---` block).
 * - Guardrails are checked before every agent call; any applicable blocking
 *   rule blocks (deny wins). Order: priority (high first), then age.
 */

export const policyScopes = ['ACCOUNT', 'PROJECT', 'TOOL'] as const;
export type PolicyScope = (typeof policyScopes)[number];
export const policyKinds = ['GUIDANCE', 'GUARDRAIL'] as const;
export type PolicyKind = (typeof policyKinds)[number];

export const MAX_POLICIES_PER_WORKSPACE = 200;
export const MAX_POLICY_NAME = 100;
export const MAX_POLICY_CONTENT = 2_000;
/** A guardrail's reason is shown to the agent in the error. */
export const MAX_GUARDRAIL_REASON = 500;
/** Guidance in `instructions`, all policies together. */
export const MAX_POLICY_INSTRUCTIONS = 3_000;
/** Guidance in one tool's description; equals tool-engine's `MAX_POLICY_BLOCK_PER_TOOL`. */
export const MAX_POLICY_TOOL_BLOCK = 1_000;
export const MAX_GUARDRAIL_TARGETS = 50;
export const MAX_POLICY_TAGS = 20;
export const MAX_POLICY_GLOB = 100;
export const MAX_POLICY_RATE = 10_000;

/** How one policy reads in instructions and tool descriptions. */
export function renderPolicyLine(name: string, content: string): string {
  return `• ${name.trim()}: ${content.trim()}`;
}

/** No line may start with `---`: policy text must not forge a section header. */
const noSectionMarker = (text: string) => !/^\s*---/m.test(text);
const sectionMessage = 'Lines can’t start with “---”';

const tagSchema = z.string().trim().min(1).max(100);
const tagsSchema = z.array(tagSchema).min(1).max(MAX_POLICY_TAGS);
const globSchema = z.string().trim().min(1).max(MAX_POLICY_GLOB);

const idList = (max: number | undefined) => {
  const base = z.array(z.uuid()).min(1, 'Choose at least one, or leave it out');
  return (max === undefined ? base : base.max(max)).refine(
    (ids) => new Set(ids).size === ids.length,
    'Each one once',
  );
};

/**
 * Guardrail rules. Targeting (`apiKeyIds`, `toolsetIds`) narrows who a rule
 * applies to: omitted = every agent call; both set = both must match. A call
 * on the project's own endpoint never matches `toolsetIds`.
 */
function guardrailUnion(maxTargets: number | undefined) {
  const targets = {
    apiKeyIds: idList(maxTargets).optional(),
    toolsetIds: idList(maxTargets).optional(),
  };
  return z.discriminatedUnion('type', [
    z.object({ type: z.literal('require_readonly'), ...targets }).strict(),
    z
      .object({
        type: z.literal('deny_tools'),
        /** Any of these tags (case-insensitive). */
        tags: tagsSchema.optional(),
        /** Canonical name, `*` and `?` only, case-insensitive. */
        nameGlob: globSchema.optional(),
        ...targets,
      })
      .strict(),
    z
      .object({
        type: z.literal('max_calls_per_minute'),
        /** Per matching tool, across all callers, per API instance. */
        limit: z.number().int().min(1).max(MAX_POLICY_RATE),
        ...targets,
      })
      .strict(),
  ]);
}

export const guardrailSchema = guardrailUnion(MAX_GUARDRAIL_TARGETS);
export type Guardrail = z.infer<typeof guardrailSchema>;
export type GuardrailType = Guardrail['type'];
/** Reading stored rows: rotation may append key ids past the input cap. */
export const storedGuardrailSchema = guardrailUnion(undefined);

export const guardrailTypeLabels: Record<GuardrailType, string> = {
  require_readonly: 'Read-only: block tools that change data',
  deny_tools: 'Block matching tools',
  max_calls_per_minute: 'Limit calls per minute',
};

export const policyAppliesToSchema = z
  .object({
    tags: tagsSchema.optional(),
    safety: z.enum(['read', 'write']).optional(),
  })
  .strict()
  .refine((value) => value.tags !== undefined || value.safety !== undefined, {
    message: 'Choose tags or a safety class',
  });
export type PolicyAppliesTo = z.infer<typeof policyAppliesToSchema>;

const nameSchema = z
  .string()
  .trim()
  .min(1, 'Give the policy a name')
  .max(MAX_POLICY_NAME)
  .refine(noSectionMarker, sectionMessage);
const contentSchema = z
  .string()
  .trim()
  .max(MAX_POLICY_CONTENT)
  .refine(noSectionMarker, sectionMessage);
const prioritySchema = z.number().int().min(0).max(1000);

/** Every field a policy has, before the cross-field shape rules. */
export type PolicyShape = {
  scope: PolicyScope;
  kind: PolicyKind;
  projectId?: string | null;
  toolId?: string | null;
  name: string;
  content?: string | null;
  appliesTo?: PolicyAppliesTo | null;
  guardrail?: Guardrail | null;
};

/** Guidance that goes into tool descriptions rather than instructions. */
export function isDescriptionBound(
  p: Pick<PolicyShape, 'scope' | 'appliesTo'>,
): boolean {
  return p.scope === 'TOOL' || !!p.appliesTo;
}

/**
 * Cross-field rules (mirrored by the database CHECK constraints). Used by the
 * create schema and, on PATCH, on the merged row.
 */
export function policyShapeIssues(
  p: PolicyShape,
): Array<{ path: string; message: string }> {
  const issues: Array<{ path: string; message: string }> = [];
  const add = (path: string, message: string) => issues.push({ path, message });
  if (p.scope === 'ACCOUNT' && (p.projectId || p.toolId))
    add('projectId', 'Workspace policies have no project or tool');
  if (p.scope === 'PROJECT' && !p.projectId) add('projectId', 'Choose a project');
  if (p.scope === 'PROJECT' && p.toolId) add('toolId', 'Project policies have no tool');
  if (p.scope === 'TOOL' && !p.projectId) add('projectId', 'Choose a project');
  if (p.scope === 'TOOL' && !p.toolId) add('toolId', 'Choose a tool');

  if (p.kind === 'GUIDANCE') {
    if (!p.content?.trim()) add('content', 'Write the guidance');
    if (p.guardrail) add('guardrail', 'Guidance has no rule');
    if (p.appliesTo && p.scope === 'TOOL')
      add('appliesTo', 'Tool guidance always applies to its tool');
    if (
      p.content?.trim() &&
      isDescriptionBound(p) &&
      renderPolicyLine(p.name, p.content).length > MAX_POLICY_TOOL_BLOCK
    ) {
      add(
        'content',
        `Guidance for tool descriptions must fit in ${MAX_POLICY_TOOL_BLOCK} characters, name included`,
      );
    }
  } else {
    if (!p.guardrail) add('guardrail', 'Choose a rule');
    if (p.appliesTo) add('appliesTo', 'Rules choose tools with their own filters');
    if ((p.content?.length ?? 0) > MAX_GUARDRAIL_REASON)
      add('content', `Keep the reason under ${MAX_GUARDRAIL_REASON} characters`);
    const g = p.guardrail;
    if (g?.type === 'deny_tools' && !g.tags && !g.nameGlob && p.scope !== 'TOOL') {
      add('guardrail', 'Choose tags or a name pattern to block');
    }
  }
  return issues;
}

const createFields = {
  scope: z.enum(policyScopes),
  kind: z.enum(policyKinds),
  projectId: z.uuid().nullable().optional(),
  toolId: z.uuid().nullable().optional(),
  name: nameSchema,
  content: contentSchema.nullable().optional(),
  appliesTo: policyAppliesToSchema.nullable().optional(),
  guardrail: guardrailSchema.nullable().optional(),
  priority: prioritySchema.default(100),
  enabled: z.boolean().default(true),
};

export const createPolicySchema = z
  .object(createFields)
  .strict()
  .superRefine((value, ctx) => {
    for (const issue of policyShapeIssues(value)) {
      ctx.addIssue({ code: 'custom', path: [issue.path], message: issue.message });
    }
  });
export type CreatePolicyInput = z.input<typeof createPolicySchema>;

/** Scope, target and kind are fixed; the merged result is re-checked. */
export const updatePolicySchema = z
  .object({
    version: z.number().int().positive(),
    name: nameSchema.optional(),
    content: contentSchema.nullable().optional(),
    appliesTo: policyAppliesToSchema.nullable().optional(),
    guardrail: guardrailSchema.optional(),
    priority: prioritySchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict();
export type UpdatePolicyInput = z.input<typeof updatePolicySchema>;

export const policyListQuerySchema = z.object({
  scope: z.enum(policyScopes).optional(),
  projectId: z.uuid().optional(),
  toolId: z.uuid().optional(),
});

export const policySchema = z.object({
  id: z.uuid(),
  scope: z.enum(policyScopes),
  kind: z.enum(policyKinds),
  projectId: z.uuid().nullable(),
  projectSlug: z.string().nullable(),
  projectName: z.string().nullable(),
  toolId: z.uuid().nullable(),
  toolName: z.string().nullable(),
  name: z.string(),
  content: z.string().nullable(),
  appliesTo: policyAppliesToSchema.nullable(),
  /** Null when the stored rule can't be read (it then blocks, fail closed). */
  guardrail: storedGuardrailSchema.nullable(),
  priority: z.number().int(),
  enabled: z.boolean(),
  version: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Policy = z.infer<typeof policySchema>;

/** "What the agent sees" and "would this call be allowed?" (simulator). */
export const policyPreviewSchema = z
  .object({
    toolId: z.uuid().optional(),
    apiKeyId: z.uuid().optional(),
    toolsetSlug: z.string().min(1).max(40).optional(),
  })
  .strict();
export type PolicyPreviewInput = z.infer<typeof policyPreviewSchema>;

export const guardrailEffects = ['block', 'limit', 'none'] as const;

export const policyTraceRowSchema = z.object({
  /** Null for built-in checks (API key capabilities). */
  policyId: z.uuid().nullable(),
  name: z.string(),
  type: z.string(),
  applies: z.boolean(),
  effect: z.enum(guardrailEffects),
  reason: z.string(),
});
export type PolicyTraceRow = z.infer<typeof policyTraceRowSchema>;

export const policyPreviewResultSchema = z.object({
  instructions: z.string(),
  tool: z
    .object({ id: z.uuid(), wireName: z.string(), description: z.string() })
    .nullable(),
  decision: z.enum(['allowed', 'blocked']).nullable(),
  trace: z.array(policyTraceRowSchema),
  /** Policies left out because a cap was reached (lowest priority first). */
  overflow: z.object({
    instructions: z.array(z.string()),
    tool: z.array(z.string()),
  }),
});
export type PolicyPreviewResult = z.infer<typeof policyPreviewResultSchema>;
