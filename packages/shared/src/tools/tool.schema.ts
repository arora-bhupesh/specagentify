import { z } from 'zod';
import { paginationQuerySchema } from '../common/pagination';

/** Matches tool-engine's MCP limits. */
export const TOOL_NAME_MAX_LENGTH = 64;
export const TOOL_DESCRIPTION_MAX_LENGTH = 1024;
export const MAX_BULK_TOOLS = 500;
export const MAX_TOOL_TAGS = 20;
export const MAX_TOOL_EXAMPLES = 5;
export const MAX_MANUAL_PARAMS = 50;
/** Serialised size caps (bytes) for user-supplied JSON. */
export const MAX_OVERRIDES_BYTES = 32 * 1024;
export const MAX_EXAMPLE_BYTES = 4 * 1024;
export const MAX_BODY_SCHEMA_BYTES = 64 * 1024;

export const toolSources = ['OPENAPI', 'MANUAL'] as const;
export type ToolSource = (typeof toolSources)[number];

export const httpMethods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type HttpMethod = (typeof httpMethods)[number];

/** Read = safe methods (derived from the method column). */
export const READ_METHODS: readonly string[] = ['GET', 'HEAD', 'OPTIONS'];

/** `<project>.<resource>.<action>[.<qualifier>]` — lowercase dot segments (spec §6). */
export const canonicalNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(TOOL_NAME_MAX_LENGTH, `Use at most ${TOOL_NAME_MAX_LENGTH} characters`)
  .regex(
    /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/,
    'Use lowercase letters, numbers, "-" or "_", separated by dots',
  );

const queryBoolean = z.enum(['true', 'false']).transform((value) => value === 'true');

export const toolListQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().max(80).optional(),
  enabled: queryBoolean.optional(),
  status: z.enum(['active', 'removed']).optional(),
  kind: z.enum(['read', 'write']).optional(),
  reviewRequired: queryBoolean.optional(),
  source: z.enum(toolSources).optional(),
  sort: z.enum(['name', 'quality']).default('name'),
});

export type ToolListQuery = z.input<typeof toolListQuerySchema>;

export const toolSummarySchema = z.object({
  id: z.uuid(),
  canonicalName: z.string(),
  wireName: z.string(),
  method: z.string(),
  path: z.string(),
  source: z.enum(toolSources),
  /** First line of the effective description. */
  summary: z.string(),
  enabled: z.boolean(),
  /** The operation is no longer in the spec (kept, disabled). */
  removedFromSpecAt: z.iso.datetime().nullable(),
  deprecated: z.boolean(),
  readOnly: z.boolean(),
  reviewRequired: z.boolean(),
  qualityScore: z.number().int().nullable(),
  /** AI suggestions waiting for a decision (S15). */
  pendingSuggestions: z.number().int().default(0),
  version: z.number().int().positive(),
  updatedAt: z.iso.datetime(),
});

export type ToolSummary = z.infer<typeof toolSummarySchema>;

export const layerSources = ['generated', 'enrichment', 'override'] as const;
export type LayerSource = (typeof layerSources)[number];

export const lintFindingSchema = z.object({
  code: z.string(),
  severity: z.enum(['critical', 'error', 'warning', 'info']),
  path: z.string(),
  message: z.string(),
  fix: z.string().optional(),
});

export type LintFinding = z.infer<typeof lintFindingSchema>;

// --- Edits -------------------------------------------------------------------

const tagSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[\w .:/-]+$/, 'Letters, numbers, spaces and . : / - _ only');

/**
 * The user-edit layer (D9), as a JSON merge patch: a key sets the override,
 * `null` resets it to the layer below. Safety can only get stricter.
 */
export const toolOverridesSchema = z
  .object({
    description: z.string().trim().min(1).max(TOOL_DESCRIPTION_MAX_LENGTH).nullable(),
    intent: z
      .string()
      .regex(/^[a-z0-9_.-]{1,120}$/, 'Lowercase letters, numbers, "_", "." or "-"')
      .nullable(),
    tags: z.array(tagSchema).max(MAX_TOOL_TAGS).nullable(),
    deprecated: z.boolean().nullable(),
    safety: z
      .object({
        requiresConfirmation: z.literal(true).nullable(),
        maxResults: z.number().int().min(1).max(10_000).nullable(),
      })
      .partial()
      .strict()
      .nullable(),
    examples: z
      .array(z.record(z.string(), z.unknown()))
      .max(MAX_TOOL_EXAMPLES)
      .nullable(),
    /**
     * Output schema of the tool's output after its response hooks (S14);
     * only published while response hooks apply. Root must be an object.
     */
    hookedOutputSchema: z
      .record(z.string(), z.unknown())
      .refine((s) => s.type === 'object', 'The schema’s root must be an object')
      .refine((s) => JSON.stringify(s).length <= 32_768, 'Keep the schema under 32 KB')
      .nullable(),
    /** MCP argument name → description; `null` resets one argument. */
    argDescriptions: z
      .record(z.string().min(1).max(64), z.string().trim().max(1024).nullable())
      .nullable(),
  })
  .partial()
  .strict();

export type ToolOverridesPatch = z.input<typeof toolOverridesSchema>;

/** Stored overrides (no nulls). */
export type ToolOverrides = {
  description?: string;
  intent?: string;
  tags?: string[];
  deprecated?: boolean;
  safety?: { requiresConfirmation?: true; maxResults?: number };
  examples?: Array<Record<string, unknown>>;
  argDescriptions?: Record<string, string>;
  hookedOutputSchema?: Record<string, unknown>;
};

export const updateToolSchema = z
  .object({
    version: z.number().int().positive(),
    overrides: toolOverridesSchema.optional(),
    enabled: z.boolean().optional(),
    canonicalName: canonicalNameSchema.optional(),
    /** A person checked a tool flagged by the poisoning linter. */
    reviewed: z.literal(true).optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.overrides !== undefined ||
      body.enabled !== undefined ||
      body.canonicalName !== undefined ||
      body.reviewed !== undefined,
    { message: 'Nothing to change' },
  );

export type UpdateToolInput = z.input<typeof updateToolSchema>;

export const bulkToolActionSchema = z
  .object({
    toolIds: z.array(z.uuid()).min(1).max(MAX_BULK_TOOLS),
    action: z.enum(['enable', 'disable', 'delete']),
  })
  .strict();

export type BulkToolActionInput = z.input<typeof bulkToolActionSchema>;

export const bulkToolResultSchema = z.object({
  changed: z.number().int().nonnegative(),
  /** Not changed, with the reason (e.g. review required, not deletable). */
  skipped: z.array(z.object({ id: z.string(), reason: z.string() })),
});

export type BulkToolResult = z.infer<typeof bulkToolResultSchema>;

// --- Manual tools --------------------------------------------------------------

/** Headers a manual tool may never set (auth comes from credentials, S07). */
const FORBIDDEN_HEADERS = new Set([
  'host',
  'cookie',
  'authorization',
  'content-length',
  'content-type',
  'transfer-encoding',
  'connection',
  'upgrade',
  'te',
  'trailer',
  'expect',
]);
const FORBIDDEN_HEADER_PREFIXES = ['proxy-', 'x-forwarded-', 'sec-'];

export const manualParamSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z_][A-Za-z0-9_.-]*$/, 'Letters, numbers, "_", "." or "-"'),
    in: z.enum(['path', 'query', 'header']),
    required: z.boolean().default(false),
    type: z.enum(['string', 'integer', 'number', 'boolean']),
    enum: z
      .array(z.union([z.string().max(200), z.number()]))
      .max(50)
      .optional(),
    description: z.string().trim().max(500).optional(),
  })
  .strict()
  .superRefine((param, ctx) => {
    if (param.in !== 'header') return;
    const lower = param.name.toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(param.name)) {
      ctx.addIssue({
        code: 'custom',
        path: ['name'],
        message: 'Not a valid header name',
      });
    } else if (
      FORBIDDEN_HEADERS.has(lower) ||
      FORBIDDEN_HEADER_PREFIXES.some((prefix) => lower.startsWith(prefix))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['name'],
        message: 'This header is set by SpecAgentify and cannot be a parameter',
      });
    }
  });

export type ManualParam = z.input<typeof manualParamSchema>;

const PLACEHOLDER = /\{([^{}/]+)\}/g;

export const manualToolDefinitionSchema = z
  .object({
    /** Defaults to a generated `<project>.<resource>.<action>` name. */
    name: canonicalNameSchema.optional(),
    method: z.enum(httpMethods),
    path: z.string().trim().min(1).max(300),
    summary: z.string().trim().min(1).max(200),
    description: z.string().trim().max(TOOL_DESCRIPTION_MAX_LENGTH).optional(),
    parameters: z.array(manualParamSchema).max(MAX_MANUAL_PARAMS).default([]),
    requestBody: z
      .object({
        required: z.boolean().default(true),
        /** JSON Schema of the JSON body; object root. */
        schema: z.record(z.string(), z.unknown()),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((def, ctx) => {
    const path = def.path;
    const issue = (message: string) =>
      ctx.addIssue({ code: 'custom', path: ['path'], message });
    if (!path.startsWith('/')) issue('Start with "/"');
    if (/[?#\s\\]/.test(path))
      issue('No query, fragment, spaces or backslashes in the path');
    if (path.includes('//')) issue('No empty path segments');
    if (path.split('/').some((segment) => segment === '..' || segment === '.')) {
      issue('No "." or ".." segments');
    }
    const placeholders = [...path.matchAll(PLACEHOLDER)].map((m) => m[1]!);
    const pathParams = def.parameters.filter((p) => p.in === 'path').map((p) => p.name);
    const missing = placeholders.filter((name) => !pathParams.includes(name));
    const extra = pathParams.filter((name) => !placeholders.includes(name));
    if (missing.length > 0) issue(`Add a path parameter for {${missing.join('}, {')}}`);
    if (extra.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['parameters'],
        message: `Not in the path: ${extra.join(', ')}`,
      });
    }
    const seen = new Set<string>();
    for (const param of def.parameters) {
      const key = `${param.in}:${param.in === 'header' ? param.name.toLowerCase() : param.name}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['parameters'],
          message: `Duplicate parameter "${param.name}"`,
        });
      }
      seen.add(key);
    }
    if (def.requestBody && (def.method === 'GET' || def.method === 'DELETE')) {
      ctx.addIssue({
        code: 'custom',
        path: ['requestBody'],
        message: `${def.method} requests have no body`,
      });
    }
  });

export type ManualToolDefinition = z.output<typeof manualToolDefinitionSchema>;
export type ManualToolDefinitionInput = z.input<typeof manualToolDefinitionSchema>;

export const updateManualToolSchema = z
  .object({
    version: z.number().int().positive(),
    definition: manualToolDefinitionSchema,
  })
  .strict();

export type UpdateManualToolInput = z.input<typeof updateManualToolSchema>;

// --- Detail --------------------------------------------------------------------

export const toolDetailSchema = toolSummarySchema.extend({
  effective: z.object({
    description: z.string(),
    intent: z.string(),
    tags: z.array(z.string()),
    deprecated: z.boolean(),
    safety: z.record(z.string(), z.unknown()),
    examples: z.array(z.unknown()),
    mcpInputSchema: z.unknown(),
    mcpOutputSchema: z.unknown().nullable(),
  }),
  /** Which layer produced each editable field. */
  sources: z.record(z.string(), z.enum(layerSources)),
  /** The stored user-edit layer. */
  overrides: z.record(z.string(), z.unknown()),
  /** Exactly what MCP `tools/list` will return for this tool. */
  wirePreview: z.unknown(),
  quality: z.object({ score: z.number().int(), findings: z.array(lintFindingSchema) }),
  /** Argument descriptions whose argument no longer exists. */
  orphanedArgDescriptions: z.array(z.string()),
  lastImport: z
    .object({
      id: z.uuid(),
      title: z.string().nullable(),
      version: z.string().nullable(),
      createdAt: z.iso.datetime(),
    })
    .nullable(),
  manualDefinition: z.unknown().nullable(),
  /** Credentials calls will use (default environment), or null. */
  credential: z
    .object({
      id: z.uuid(),
      name: z.string(),
      type: z.string(),
      scope: z.string(),
    })
    .nullable(),
});

export type ToolDetail = z.infer<typeof toolDetailSchema>;
