import { z } from 'zod';
import { MAX_API_KEY_TOOLSETS } from '../toolsets/toolset.schema';

export const apiKeyCapabilities = [
  'mcp:tools:list',
  'mcp:tools:call:read',
  'mcp:tools:call:write',
] as const;
export type ApiKeyCapability = (typeof apiKeyCapabilities)[number];

/** New keys can read but not change anything upstream. */
export const DEFAULT_API_KEY_CAPABILITIES: ApiKeyCapability[] = [
  'mcp:tools:list',
  'mcp:tools:call:read',
];
export const DEFAULT_API_KEY_TTL_DAYS = 90;
export const MAX_API_KEY_TTL_DAYS = 365;
export const MAX_API_KEY_PROJECTS = 50;

export const apiKeyCapabilityLabels: Record<ApiKeyCapability, string> = {
  'mcp:tools:list': 'See the tools',
  'mcp:tools:call:read': 'Call read-only tools',
  'mcp:tools:call:write': 'Call tools that change data',
};

const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine(
    (name) => !/\bsa_(live|test)_|\bbearer\s/i.test(name),
    'Don’t put a key in the name',
  );

const projectsSchema = z
  .array(
    z
      .object({
        projectId: z.uuid(),
        environmentId: z.uuid().nullable().optional(),
        /**
         * Limit the key to these toolsets of the project (S20). Omitted = every
         * tool of the project. Updates replace `projects` whole, so resend it.
         */
        toolsetIds: z
          .array(z.uuid())
          .min(1, 'Choose at least one toolset')
          .max(MAX_API_KEY_TOOLSETS)
          .refine((ids) => new Set(ids).size === ids.length, 'Each toolset once')
          .optional(),
      })
      .strict(),
  )
  .min(1, 'Choose at least one project')
  .max(MAX_API_KEY_PROJECTS)
  .refine(
    (items) => new Set(items.map((i) => i.projectId)).size === items.length,
    'Each project once',
  );

const capabilitiesSchema = z
  .array(z.enum(apiKeyCapabilities))
  .min(1)
  .refine((caps) => new Set(caps).size === caps.length, 'Each capability once');

export const createApiKeySchema = z
  .object({
    name: nameSchema,
    projects: projectsSchema,
    capabilities: capabilitiesSchema.default(DEFAULT_API_KEY_CAPABILITIES),
    /** `null` = never expires (Owners only). Default: 90 days. */
    expiresAt: z.iso.datetime().nullable().optional(),
  })
  .strict();

export type CreateApiKeyInput = z.input<typeof createApiKeySchema>;

export const updateApiKeySchema = z
  .object({
    version: z.number().int().positive(),
    name: nameSchema.optional(),
    projects: projectsSchema.optional(),
    capabilities: capabilitiesSchema.optional(),
    expiresAt: z.iso.datetime().nullable().optional(),
  })
  .strict();

export type UpdateApiKeyInput = z.input<typeof updateApiKeySchema>;

export const apiKeyStatuses = ['active', 'expired', 'revoked', 'rotated'] as const;

export const apiKeySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** `sa_live_<publicId>_…`: identifies the key, never usable. */
  displayKey: z.string(),
  publicId: z.string(),
  projects: z.array(
    z.object({
      projectId: z.uuid(),
      projectSlug: z.string(),
      projectName: z.string(),
      environmentId: z.uuid().nullable(),
      environmentName: z.string().nullable(),
      /** `null` = every tool of the project; else only these toolsets. */
      toolsets: z
        .array(z.object({ id: z.uuid(), slug: z.string(), name: z.string() }))
        .nullable(),
    }),
  ),
  capabilities: z.array(z.enum(apiKeyCapabilities)),
  status: z.enum(apiKeyStatuses),
  expiresAt: z.iso.datetime().nullable(),
  revokedAt: z.iso.datetime().nullable(),
  rotatedToId: z.uuid().nullable(),
  lastUsedAt: z.iso.datetime().nullable(),
  createdById: z.uuid(),
  createdAt: z.iso.datetime(),
  version: z.number().int().positive(),
});

export type ApiKeyView = z.infer<typeof apiKeySchema>;

/** Create and rotate: the only responses that contain the full key. */
export const createdApiKeySchema = z.object({ apiKey: apiKeySchema, key: z.string() });

export type CreatedApiKey = z.infer<typeof createdApiKeySchema>;

export const apiKeyWhoamiSchema = z.object({
  keyId: z.uuid(),
  name: z.string(),
  workspaceId: z.uuid(),
  projects: z.array(
    z.object({
      projectId: z.uuid(),
      environmentId: z.uuid().nullable(),
      toolsetIds: z.array(z.uuid()).nullable(),
    }),
  ),
  capabilities: z.array(z.enum(apiKeyCapabilities)),
  expiresAt: z.iso.datetime().nullable(),
});

export type ApiKeyWhoami = z.infer<typeof apiKeyWhoamiSchema>;
