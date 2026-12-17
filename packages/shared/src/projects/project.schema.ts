import { z } from 'zod';
import { autoAcceptModes } from '../enrichment/enrichment.schema';
import { paginationQuerySchema } from '../common/pagination';

export const PROJECT_SLUG_MIN = 2;
export const PROJECT_SLUG_MAX = 40;
/** Days a deleted project stays in the trash and can be restored. */
export const PROJECT_RESTORE_WINDOW_DAYS = 7;
export const MAX_PROJECTS_PER_WORKSPACE = 200;
export const MAX_ENVIRONMENTS_PER_PROJECT = 10;
export const MAX_EXTRA_ALLOWED_HOSTS = 20;

/** Slugs that would collide with fixed routes (`/projects/trash`, …). */
export const reservedProjectSlugs = [
  'new',
  'trash',
  'settings',
  'api',
  'mcp',
  'admin',
] as const;

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;

export const projectSlugSchema = z
  .string()
  .min(PROJECT_SLUG_MIN, `Use at least ${PROJECT_SLUG_MIN} characters`)
  .max(PROJECT_SLUG_MAX, `Use at most ${PROJECT_SLUG_MAX} characters`)
  .regex(
    SLUG_PATTERN,
    'Use lowercase letters, numbers and dashes; start and end with a letter or number',
  )
  .refine((slug) => !(reservedProjectSlugs as readonly string[]).includes(slug), {
    message: 'This slug is reserved',
  });

function trimDashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === '-') start += 1;
  while (end > start && value[end - 1] === '-') end -= 1;
  return value.slice(start, end);
}

/**
 * Suggested slug for a project name (live preview in the create dialog).
 * Never applied on rename: slugs change only via the explicit action.
 */
export function slugify(name: string): string {
  const normalized = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
  const slug = trimDashes(trimDashes(normalized).slice(0, PROJECT_SLUG_MAX));
  if (slug.length < PROJECT_SLUG_MIN) return 'project';
  return (reservedProjectSlugs as readonly string[]).includes(slug)
    ? `${slug}-project`
    : slug;
}

export const MAX_REDACT_PATHS = 50;

/** `customer.email`, `items.*.ssn`: segments of letters, digits, `_`, `-` or `*`. */
export const redactPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(
    /^(\*|[\w-]+)(\.(\*|[\w-]+))*$/,
    'Use dot paths like customer.email or items.*.ssn',
  );

/** Each setting's rule, without defaults (shared by the full and patch schemas). */
const settingRules = {
  /** Upstream request timeout per tool call. */
  requestTimeoutMs: z.number().int().min(1_000).max(120_000),
  /** Concurrent upstream calls for this project. */
  maxConcurrentCalls: z.number().int().min(1).max(100),
  /** How long activity rows are kept. */
  activityRetentionDays: z.number().int().min(1).max(365),
  /** Store redacted request/response bodies in activity. */
  logPayloads: z.boolean(),
  /** Largest stored payload per side, in KB (larger ones keep a preview). */
  payloadCapKb: z.number().int().min(1).max(512),
  /** Extra fields to redact: dot paths, `*` = any key or array index. */
  redactPaths: z.array(redactPathSchema).max(MAX_REDACT_PATHS),
  /** Encrypt stored payloads at rest (needs encryption keys). */
  encryptPayloads: z.boolean(),
  /** AI suggestions applied without review: missing argument descriptions, or all. */
  autoAcceptEnrichment: z.enum(autoAcceptModes),
};

/** Typed `Project.settings`. Later stories add keys with defaults. */
export const projectSettingsSchema = z.object({
  requestTimeoutMs: settingRules.requestTimeoutMs.default(30_000),
  maxConcurrentCalls: settingRules.maxConcurrentCalls.default(10),
  activityRetentionDays: settingRules.activityRetentionDays.default(30),
  logPayloads: settingRules.logPayloads.default(false),
  payloadCapKb: settingRules.payloadCapKb.default(64),
  redactPaths: settingRules.redactPaths.default([]),
  encryptPayloads: settingRules.encryptPayloads.default(false),
  autoAcceptEnrichment: settingRules.autoAcceptEnrichment.default('descriptions'),
});

/**
 * A settings update: only the keys sent. (A `.partial()` of the schema above
 * would fill in every default and reset settings the client didn't send.)
 */
export const projectSettingsPatchSchema = z.object(settingRules).partial().strict();

export type ProjectSettings = z.infer<typeof projectSettingsSchema>;

export const projectNameSchema = z
  .string()
  .trim()
  .min(1, 'Name is required')
  .max(80, 'Keep the name under 80 characters');

const descriptionSchema = z
  .string()
  .trim()
  .max(500, 'Keep the description under 500 characters')
  .nullable();

const versionSchema = z.number().int().positive();

/* ---------------------------------------------------------------- environments */

/** Hostname or `*.` wildcard (subdomains only), lowercase, no port. */
export const hostPatternSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(
    /^(\*\.)?(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/,
    'Use a host like api.example.com or *.example.com',
  );

export const environmentNameSchema = z
  .string()
  .trim()
  .min(1, 'Name is required')
  .max(40, 'Keep the name under 40 characters');

/**
 * Base URL tools call. http(s) only; no credentials, query or fragment
 * (credentials belong in auth profiles, S07). The API additionally requires
 * https in production.
 */
export const baseUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .superRefine((value, ctx) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({
        code: 'custom',
        message: 'Enter a full URL like https://api.example.com',
      });
      return;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      ctx.addIssue({ code: 'custom', message: 'Use an http or https URL' });
    } else if (!url.hostname) {
      ctx.addIssue({ code: 'custom', message: 'The URL needs a host' });
    }
    if (url.username || url.password) {
      ctx.addIssue({
        code: 'custom',
        message: 'Remove credentials from the URL; use an auth profile instead',
      });
    }
    if (url.search || url.hash) {
      ctx.addIssue({ code: 'custom', message: 'Remove the query string and fragment' });
    }
  })
  .transform((value) => value.replace(/\/+$/, ''));

export const environmentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  baseUrl: z.string(),
  extraAllowedHosts: z.array(z.string()),
  isDefault: z.boolean(),
  version: versionSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export type Environment = z.infer<typeof environmentSchema>;

export const createEnvironmentSchema = z
  .object({
    name: environmentNameSchema,
    baseUrl: baseUrlSchema,
    extraAllowedHosts: z
      .array(hostPatternSchema)
      .max(MAX_EXTRA_ALLOWED_HOSTS)
      .default([]),
    isDefault: z.boolean().optional(),
  })
  .strict();

export type CreateEnvironmentInput = z.input<typeof createEnvironmentSchema>;

export const updateEnvironmentSchema = z
  .object({
    version: versionSchema,
    name: environmentNameSchema.optional(),
    baseUrl: baseUrlSchema.optional(),
    extraAllowedHosts: z
      .array(hostPatternSchema)
      .max(MAX_EXTRA_ALLOWED_HOSTS)
      .optional(),
    /** Only `true` is meaningful: make this the default. */
    isDefault: z.literal(true).optional(),
  })
  .strict();

export type UpdateEnvironmentInput = z.input<typeof updateEnvironmentSchema>;

/* -------------------------------------------------------------------- projects */

export const projectSchema = z.object({
  id: z.uuid(),
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  toolNamePrefix: z.boolean(),
  settings: projectSettingsSchema,
  version: versionSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /** Set while in the trash. */
  deletedAt: z.iso.datetime().nullable(),
  /** Last moment the project can be restored (only while deleted). */
  restorableUntil: z.iso.datetime().nullable(),
  defaultEnvironment: environmentSchema.nullable(),
  environmentCount: z.number().int().nonnegative(),
});

export type Project = z.infer<typeof projectSchema>;

export const projectDetailSchema = projectSchema.extend({
  environments: z.array(environmentSchema),
});

export type ProjectDetail = z.infer<typeof projectDetailSchema>;

export const projectListQuerySchema = paginationQuerySchema.extend({
  /** Case-insensitive name/slug filter. */
  q: z.string().trim().max(80).optional(),
});

export type ProjectListQuery = z.infer<typeof projectListQuerySchema>;

export const createProjectSchema = z
  .object({
    name: projectNameSchema,
    /** Defaults to `slugify(name)`. */
    slug: projectSlugSchema.optional(),
    description: descriptionSchema.optional(),
    /** Optional first environment (becomes the default). */
    environment: createEnvironmentSchema.optional(),
  })
  .strict();

export type CreateProjectInput = z.input<typeof createProjectSchema>;

export const updateProjectSchema = z
  .object({
    version: versionSchema,
    name: projectNameSchema.optional(),
    description: descriptionSchema.optional(),
    toolNamePrefix: z.boolean().optional(),
    settings: projectSettingsPatchSchema.optional(),
  })
  .strict();

export type UpdateProjectInput = z.input<typeof updateProjectSchema>;

export const changeProjectSlugSchema = z
  .object({
    version: versionSchema,
    slug: projectSlugSchema,
  })
  .strict();

export type ChangeProjectSlugInput = z.infer<typeof changeProjectSlugSchema>;
