import { z } from 'zod';
import { policyAppliesToSchema, policyScopes } from '../policies/policy.schema';
import { HEADER_TOKEN, isPlatformHeader } from '../upstream-auth/upstream-auth.schema';
import { pathError } from './path';

/**
 * Hooks (S14): declarative request/response transforms. Steps are a typed
 * union per phase; no user code runs.
 *
 * - PRE: argument defaults/renames, then headers and query parameters
 *   (before credentials, which always win).
 * - POST: on 2xx JSON responses (arrays stay arrays).
 * - ERROR: rewrite upstream error messages; retry idempotent tools.
 *
 * Order: workspace → project → tool, then priority (high first), then age.
 */

export const hookPhases = ['PRE', 'POST', 'ERROR'] as const;
export type HookPhase = (typeof hookPhases)[number];

export const MAX_HOOKS_PER_WORKSPACE = 200;
/** Enabled hooks of one phase that can apply to one tool. */
export const MAX_HOOKS_PER_PHASE = 10;
export const MAX_HOOK_STEPS = 20;
export const MAX_HOOK_NAME = 100;
export const MAX_HOOK_VALUE = 1_024;
export const MAX_HOOK_ARG_DEFAULT_BYTES = 4_096;
export const MAX_HOOK_ERROR_TEMPLATE = 500;
export const MAX_HOOK_OMIT_PATHS = 20;
export const MAX_HOOK_MAP_FIELDS = 50;
export const MAX_HOOK_LIMIT = 10_000;
/** Dry-run sample, serialized. */
export const MAX_HOOK_SAMPLE_BYTES = 256 * 1024;
/** All hooks of one call together. */
export const HOOK_BUDGET_MS = 50;

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
/** Never settable by a hook, beyond the platform list (credentials). */
const HOOK_FORBIDDEN_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'accept-encoding',
]);

/** Printable ASCII and tab: what Node accepts in a header value. */
const HEADER_VALUE = /^[\t\x20-\x7e]*$/;
const QUERY_NAME = /^[A-Za-z0-9_.~-]{1,100}$/;
const ARG_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/** True when a hook may set this header (static rules; credentials are checked too). */
export function hookHeaderAllowed(name: string): boolean {
  const lower = name.toLowerCase();
  return !HOOK_FORBIDDEN_HEADERS.has(lower) && !isPlatformHeader(lower);
}

/** The parser caps paths itself (length, parts, forbidden keys). */
const pathSchema = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    const error = pathError(value);
    if (error) ctx.addIssue({ code: 'custom', message: error });
  });
const keyPathSchema = pathSchema.refine((p) => p.length > 0, 'Choose a field');

const argName = z
  .string()
  .trim()
  .regex(ARG_NAME, 'Use the argument’s name: letters, numbers, "_", "." or "-"')
  .refine((name) => !FORBIDDEN_KEYS.has(name), 'This name can’t be used');

const headerName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((name) => HEADER_TOKEN.test(name), 'Use letters, numbers and - only')
  .refine(
    hookHeaderAllowed,
    'This header carries credentials or is set by SpecAgentify; use a credential instead',
  );

const textValue = (capped: boolean) => {
  const base = z.string();
  return capped ? base.max(MAX_HOOK_VALUE) : base;
};

/** `capped`: input (UI/API) vs stored rows (read leniently, S13 pattern). */
function stepUnions(capped: boolean) {
  const list = <T extends z.ZodType>(item: T, n: number) =>
    capped ? z.array(item).min(1).max(n) : z.array(item).min(1);

  const pre = z.discriminatedUnion('type', [
    z
      .object({
        type: z.literal('set_header'),
        name: headerName,
        value: textValue(capped).regex(HEADER_VALUE, 'Use printable characters only'),
      })
      .strict(),
    z
      .object({
        type: z.literal('set_query'),
        name: z
          .string()
          .trim()
          .regex(QUERY_NAME, 'Use letters, numbers, ".", "_", "~" or "-"'),
        value: textValue(capped),
      })
      .strict(),
    z
      .object({
        type: z.literal('set_arg_default'),
        arg: argName,
        value: z
          .json()
          .refine(
            (v) => !capped || JSON.stringify(v).length <= MAX_HOOK_ARG_DEFAULT_BYTES,
            `Keep the default under ${MAX_HOOK_ARG_DEFAULT_BYTES} characters of JSON`,
          ),
      })
      .strict(),
    z.object({ type: z.literal('remove_arg'), arg: argName }).strict(),
    z.object({ type: z.literal('rename_arg'), from: argName, to: argName }).strict(),
  ]);

  const post = z.discriminatedUnion('type', [
    z.object({ type: z.literal('pick'), path: keyPathSchema }).strict(),
    z
      .object({
        type: z.literal('omit'),
        paths: list(keyPathSchema, MAX_HOOK_OMIT_PATHS),
      })
      .strict(),
    z
      .object({
        type: z.literal('rename'),
        path: keyPathSchema.refine(
          (p) => !p.endsWith(']'),
          'Rename a field, not an array item',
        ),
        to: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .refine((k) => !/[.[\]]/.test(k), 'Use a plain name')
          .refine((k) => !FORBIDDEN_KEYS.has(k), 'This name can’t be used'),
      })
      .strict(),
    z
      .object({
        type: z.literal('limit_array'),
        path: pathSchema.optional(),
        max: z.number().int().min(1).max(MAX_HOOK_LIMIT),
      })
      .strict(),
    z
      .object({
        type: z.literal('map_array'),
        path: pathSchema.optional(),
        fields: list(
          keyPathSchema.refine(
            (p) => !p.includes('['),
            'Use field names, like a or a.b',
          ),
          MAX_HOOK_MAP_FIELDS,
        ),
      })
      .strict(),
  ]);

  const error = z.discriminatedUnion('type', [
    z
      .object({
        type: z.literal('map_error'),
        match: z.discriminatedUnion('kind', [
          z
            .object({
              kind: z.literal('status'),
              min: z.number().int().min(400).max(599),
              max: z.number().int().min(400).max(599),
            })
            .strict()
            .refine(
              (m) => m.min <= m.max,
              'The range’s start must not be after its end',
            ),
          z.object({ kind: z.literal('timeout') }).strict(),
          z.object({ kind: z.literal('unreachable') }).strict(),
        ]),
        message: z
          .string()
          .trim()
          .min(1, 'Write the message agents should see')
          .max(capped ? MAX_HOOK_ERROR_TEMPLATE : 10_000),
      })
      .strict(),
    z
      .object({
        type: z.literal('retry'),
        maxRetries: z.union([z.literal(1), z.literal(2)]),
        statuses: z
          .array(
            z.union([
              z.literal(408),
              z.literal(425),
              z.literal(429),
              z.literal(500),
              z.literal(502),
              z.literal(503),
              z.literal(504),
            ]),
          )
          .min(1)
          .optional(),
      })
      .strict(),
  ]);
  return { pre, post, error };
}

const capped = stepUnions(true);
const stored = stepUnions(false);

export const preHookStepSchema = capped.pre;
export const postHookStepSchema = capped.post;
export const errorHookStepSchema = capped.error;
export type PreHookStep = z.infer<typeof preHookStepSchema>;
export type PostHookStep = z.infer<typeof postHookStepSchema>;
export type ErrorHookStep = z.infer<typeof errorHookStepSchema>;
export type HookStep = PreHookStep | PostHookStep | ErrorHookStep;
export type HookStepType = HookStep['type'];

/** Steps for a phase (input caps). */
export function hookStepsSchema(phase: HookPhase) {
  const step =
    phase === 'PRE' ? capped.pre : phase === 'POST' ? capped.post : capped.error;
  return z
    .array(step as z.ZodType<HookStep>)
    .min(1, 'Add at least one step')
    .max(MAX_HOOK_STEPS, `At most ${MAX_HOOK_STEPS} steps`);
}

/** Reading stored rows: the same shapes without length caps. */
export function storedHookStepsSchema(phase: HookPhase) {
  const step =
    phase === 'PRE' ? stored.pre : phase === 'POST' ? stored.post : stored.error;
  return z.array(step as z.ZodType<HookStep>).min(1);
}

export const hookStepLabels: Record<HookStepType, string> = {
  set_header: 'Set a header',
  set_query: 'Set a query parameter',
  set_arg_default: 'Default an argument',
  remove_arg: 'Remove an argument',
  rename_arg: 'Rename an argument',
  pick: 'Keep only one part',
  omit: 'Remove fields',
  rename: 'Rename a field',
  limit_array: 'Limit a list',
  map_array: 'Keep fields of each item',
  map_error: 'Rewrite an error message',
  retry: 'Retry (idempotent tools)',
};

export const hookStepTypesByPhase: Record<HookPhase, readonly HookStepType[]> = {
  PRE: ['set_header', 'set_query', 'set_arg_default', 'remove_arg', 'rename_arg'],
  POST: ['pick', 'omit', 'rename', 'limit_array', 'map_array'],
  ERROR: ['map_error', 'retry'],
};

export const hookPhaseLabels: Record<HookPhase, string> = {
  PRE: 'Before the request',
  POST: 'On the response',
  ERROR: 'On errors',
};

const nameSchema = z.string().trim().min(1, 'Give the hook a name').max(MAX_HOOK_NAME);
const prioritySchema = z.number().int().min(0).max(1000);

export type HookShape = {
  scope: (typeof policyScopes)[number];
  phase: HookPhase;
  projectId?: string | null;
  toolId?: string | null;
  steps: unknown;
  appliesTo?: unknown;
};

/** Cross-field rules (mirrored by the CHECK constraints). */
export function hookShapeIssues(
  h: HookShape,
): Array<{ path: string; message: string }> {
  const issues: Array<{ path: string; message: string }> = [];
  const add = (path: string, message: string) => issues.push({ path, message });
  if (h.scope === 'ACCOUNT' && (h.projectId || h.toolId))
    add('projectId', 'Workspace hooks have no project or tool');
  if (h.scope !== 'ACCOUNT' && !h.projectId) add('projectId', 'Choose a project');
  if (h.scope === 'PROJECT' && h.toolId) add('toolId', 'Project hooks have no tool');
  if (h.scope === 'TOOL' && !h.toolId) add('toolId', 'Choose a tool');
  if (h.scope === 'TOOL' && h.appliesTo)
    add('appliesTo', 'Tool hooks always apply to their tool');
  const steps = hookStepsSchema(h.phase).safeParse(h.steps);
  if (!steps.success) {
    for (const issue of steps.error.issues) {
      add(['steps', ...issue.path.map(String)].join('.'), issue.message);
    }
  }
  return issues;
}

export const createHookSchema = z
  .object({
    scope: z.enum(policyScopes),
    phase: z.enum(hookPhases),
    projectId: z.uuid().nullable().optional(),
    toolId: z.uuid().nullable().optional(),
    name: nameSchema,
    steps: z.array(z.unknown()),
    appliesTo: policyAppliesToSchema.nullable().optional(),
    priority: prioritySchema.default(100),
    enabled: z.boolean().default(true),
  })
  .strict()
  .superRefine((value, ctx) => {
    for (const issue of hookShapeIssues(value)) {
      ctx.addIssue({
        code: 'custom',
        path: issue.path.split('.'),
        message: issue.message,
      });
    }
  })
  .transform((value) => ({ ...value, steps: value.steps as HookStep[] }));
export type CreateHookInput = z.input<typeof createHookSchema>;

/** Scope, target and phase are fixed; the merged hook is re-checked. */
export const updateHookSchema = z
  .object({
    version: z.number().int().positive(),
    name: nameSchema.optional(),
    steps: z.array(z.unknown()).optional(),
    appliesTo: policyAppliesToSchema.nullable().optional(),
    priority: prioritySchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict();
export type UpdateHookInput = z.input<typeof updateHookSchema>;

export const hookListQuerySchema = z.object({
  scope: z.enum(policyScopes).optional(),
  phase: z.enum(hookPhases).optional(),
  projectId: z.uuid().optional(),
  toolId: z.uuid().optional(),
});

export const hookSchema = z.object({
  id: z.uuid(),
  scope: z.enum(policyScopes),
  phase: z.enum(hookPhases),
  projectId: z.uuid().nullable(),
  projectSlug: z.string().nullable(),
  projectName: z.string().nullable(),
  toolId: z.uuid().nullable(),
  toolName: z.string().nullable(),
  name: z.string(),
  /** Null when the stored steps can't be read (calls then fail, closed). */
  steps: z.array(z.record(z.string(), z.unknown())).nullable(),
  appliesTo: policyAppliesToSchema.nullable(),
  priority: z.number().int(),
  enabled: z.boolean(),
  version: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Hook = z.infer<typeof hookSchema>;

/** Dry-run samples, per phase. */
export const preHookSampleSchema = z
  .object({
    args: z.record(z.string(), z.unknown()).default({}),
    headers: z.record(z.string(), z.string()).optional(),
    query: z.record(z.string(), z.string()).optional(),
  })
  .strict();
export type PreHookSample = z.infer<typeof preHookSampleSchema>;
export const errorHookSampleSchema = z
  .object({
    status: z.number().int().min(400).max(599).optional(),
    timeout: z.literal(true).optional(),
    unreachable: z.literal(true).optional(),
    body: z.unknown().optional(),
  })
  .strict()
  .refine(
    (s) =>
      [s.status !== undefined, s.timeout, s.unreachable].filter(Boolean).length === 1,
    'Choose a status, a timeout or an unreachable API',
  );
export type ErrorHookSample = z.infer<typeof errorHookSampleSchema>;

export const hookDryRunSchema = z
  .object({
    phase: z.enum(hookPhases),
    steps: z.array(z.unknown()),
    sample: z.unknown(),
  })
  .strict()
  .refine((v) => JSON.stringify(v.sample ?? null).length <= MAX_HOOK_SAMPLE_BYTES, {
    message: 'Use a sample under 256 KB',
    path: ['sample'],
  });
export type HookDryRunInput = z.input<typeof hookDryRunSchema>;

export const hookTraceRowSchema = z.object({
  step: z.number().int(),
  type: z.string(),
  /** `applied`: changed something; `noop`: nothing matched; `skipped`: not run. */
  outcome: z.enum(['applied', 'noop', 'skipped']),
  note: z.string(),
});
export type HookTraceRow = z.infer<typeof hookTraceRowSchema>;

export const hookDryRunResultSchema = z.object({
  result: z.unknown(),
  trace: z.array(hookTraceRowSchema),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
});
export type HookDryRunResult = z.infer<typeof hookDryRunResultSchema>;
