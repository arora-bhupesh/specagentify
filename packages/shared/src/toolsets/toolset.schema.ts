import { z } from 'zod';
import { projectSlugSchema } from '../projects/project.schema';

export const MAX_TOOLSETS_PER_PROJECT = 50;
export const MAX_TOOLSET_RULES = 20;
export const MAX_TOOLSET_RULE_TAGS = 20;
export const MAX_TOOLSET_PICKS = 500;
export const MAX_TOOLSET_GLOB = 100;
export const MAX_TOOLSET_INSTRUCTIONS = 2_000;
/** Toolsets one API key may be limited to, per project. */
export const MAX_API_KEY_TOOLSETS = 20;

/** `preview` is the builder's API route; `new` (reserved for projects too) its page. */
export const reservedToolsetSlugs = ['preview'] as const;

export const toolsetSlugSchema = projectSlugSchema.refine(
  (slug) => !(reservedToolsetSlugs as readonly string[]).includes(slug),
  { message: 'This slug is reserved' },
);

const tagSchema = z.string().trim().min(1).max(100);

/**
 * One membership condition. A toolset's rules are AND-combined: each one
 * narrows the set. Explicit picks are added on top, whatever the rules say.
 */
export const toolsetRuleSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('tag'),
      /** Matches tools with any of these tags (case-insensitive). */
      anyOf: z.array(tagSchema).min(1).max(MAX_TOOLSET_RULE_TAGS),
    })
    .strict(),
  z
    .object({
      type: z.literal('safety'),
      /** GET/HEAD/OPTIONS tools: the rule tool execution enforces. */
      value: z.literal('readOnly'),
    })
    .strict(),
  z
    .object({
      type: z.literal('nameGlob'),
      /** Whole canonical name, case-insensitive; `*` and `?` only. */
      pattern: z.string().trim().min(1).max(MAX_TOOLSET_GLOB),
    })
    .strict(),
]);

export type ToolsetRule = z.infer<typeof toolsetRuleSchema>;

export const toolsetRulesSchema = z.array(toolsetRuleSchema).max(MAX_TOOLSET_RULES);

const nameSchema = z.string().trim().min(1, 'Give the toolset a name').max(80);
const descriptionSchema = z.string().trim().max(500).nullable();
const instructionsSchema = z.string().trim().max(MAX_TOOLSET_INSTRUCTIONS).nullable();

const toolIdsSchema = z
  .array(z.uuid())
  .max(MAX_TOOLSET_PICKS)
  .refine((ids) => new Set(ids).size === ids.length, 'Each tool once');

export const createToolsetSchema = z
  .object({
    name: nameSchema,
    slug: toolsetSlugSchema,
    description: descriptionSchema.optional(),
    instructions: instructionsSchema.optional(),
    rules: toolsetRulesSchema.default([]),
    toolIds: toolIdsSchema.default([]),
  })
  .strict();

export type CreateToolsetInput = z.input<typeof createToolsetSchema>;

/** The slug is immutable: clients have the endpoint URL configured. */
export const updateToolsetSchema = z
  .object({
    version: z.number().int().positive(),
    name: nameSchema.optional(),
    description: descriptionSchema.optional(),
    instructions: instructionsSchema.optional(),
    rules: toolsetRulesSchema.optional(),
    /** Present = replaces the picks; omitted = unchanged. */
    toolIds: toolIdsSchema.optional(),
  })
  .strict();

export type UpdateToolsetInput = z.input<typeof updateToolsetSchema>;

export const toolsetSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  instructions: z.string().nullable(),
  rules: toolsetRulesSchema,
  toolIds: z.array(z.uuid()),
  /** Enabled tools currently in the set (what `tools/list` can return). */
  memberCount: z.number().int().nonnegative(),
  /** `/mcp/<project>/<toolset>`, relative to the public API URL. */
  endpointPath: z.string(),
  version: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export type Toolset = z.infer<typeof toolsetSchema>;

export const toolsetPreviewSchema = z
  .object({ rules: toolsetRulesSchema.default([]), toolIds: toolIdsSchema.default([]) })
  .strict();

export type ToolsetPreviewInput = z.input<typeof toolsetPreviewSchema>;

export const toolsetMemberVia = ['pick', 'rule', 'both'] as const;

export const toolsetPreviewResultSchema = z.object({
  count: z.number().int().nonnegative(),
  readOnlyCount: z.number().int().nonnegative(),
  /** Mean lint score of the members that have one, rounded; null if none. */
  averageQuality: z.number().int().min(0).max(100).nullable(),
  /** Distinct tags of the project's enabled tools (for the rule builder). */
  availableTags: z.array(z.string()),
  /** What the agent sees, in `tools/list` order. */
  tools: z.array(
    z.object({
      id: z.uuid(),
      wireName: z.string(),
      title: z.string().nullable(),
      description: z.string(),
      readOnly: z.boolean(),
      qualityScore: z.number().int().nullable(),
      via: z.enum(toolsetMemberVia),
    }),
  ),
});

export type ToolsetPreviewResult = z.infer<typeof toolsetPreviewResultSchema>;
