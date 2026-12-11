import { z } from 'zod';
import { oauthConfigSchema, oauthStateViewSchema } from './oauth.schema';

export const upstreamAuthTypes = [
  'HEADER',
  'API_KEY',
  'BEARER',
  'BASIC',
  'OAUTH2',
] as const;
export type UpstreamAuthType = (typeof upstreamAuthTypes)[number];

/** Types that can be created. */
export const creatableAuthTypes = [
  'HEADER',
  'API_KEY',
  'BEARER',
  'BASIC',
  'OAUTH2',
] as const;

export const MAX_SECRET_LENGTH = 8 * 1024;

/** Headers the platform owns; a credential may never set them. */
const FORBIDDEN_HEADERS = new Set([
  'host',
  'content-length',
  'content-type',
  'transfer-encoding',
  'connection',
  'upgrade',
  'te',
  'trailer',
  'expect',
  'cookie',
  'forwarded',
  'traceparent',
  'tracestate',
  'x-request-id',
  'user-agent',
]);
const FORBIDDEN_PREFIXES = ['proxy-', 'x-forwarded-', 'sec-'];

/** RFC 9110 token. */
export const HEADER_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const TOKEN = HEADER_TOKEN;

/** Headers the platform sets itself (also refused for hooks, S14). */
export function isPlatformHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    FORBIDDEN_HEADERS.has(lower) || FORBIDDEN_PREFIXES.some((p) => lower.startsWith(p))
  );
}

export const credentialHeaderNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((name) => TOKEN.test(name), 'Use letters, numbers and - only')
  .refine(
    (name) => !isPlatformHeader(name),
    'This header is set by SpecAgentify and can’t carry a credential',
  );

const queryParamNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_.~-]+$/, 'Use letters, numbers, ".", "_", "~" or "-"');

/** Printable ASCII (+ tab), no surrounding spaces: safe in an HTTP header. */
const headerSafe = (label: string) =>
  z
    .string()
    .min(1, `Enter the ${label}`)
    .max(MAX_SECRET_LENGTH)
    .refine(
      (value) => /^[\t\x20-\x7e]+$/.test(value),
      `The ${label} can only contain printable ASCII characters`,
    )
    .refine(
      (value) => value === value.trim(),
      `The ${label} can’t start or end with a space`,
    );

const anySecret = z.string().min(1, 'Enter the secret').max(MAX_SECRET_LENGTH);

export const headerConfigSchema = z
  .object({ headerName: credentialHeaderNameSchema })
  .strict();
export const apiKeyConfigSchema = z
  .object({ in: z.enum(['header', 'query']), name: z.string().trim().min(1).max(100) })
  .strict()
  .superRefine((config, ctx) => {
    const result = (
      config.in === 'header' ? credentialHeaderNameSchema : queryParamNameSchema
    ).safeParse(config.name);
    if (!result.success) {
      ctx.addIssue({
        code: 'custom',
        path: ['name'],
        message: result.error.issues[0]?.message ?? 'Invalid name',
      });
    }
  });
export const bearerConfigSchema = z
  .object({
    prefix: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[\x21-\x7e]+$/, 'No spaces')
      .default('Bearer'),
  })
  .strict();
export const basicConfigSchema = z
  .object({
    username: z
      .string()
      .min(1)
      .max(200)
      .refine((u) => !u.includes(':'), 'The username can’t contain ":"')
      .refine(
        (u) => ![...u].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f),
        'The username can’t contain control characters',
      ),
  })
  .strict();

export const authConfigSchemas = {
  HEADER: headerConfigSchema,
  API_KEY: apiKeyConfigSchema,
  BEARER: bearerConfigSchema,
  BASIC: basicConfigSchema,
  OAUTH2: oauthConfigSchema,
} as const;

/** The secret's rules depend on where it travels. */
export function secretSchemaFor(type: UpstreamAuthType, config?: { in?: string }) {
  if (type === 'BASIC' || type === 'OAUTH2') return anySecret;
  if (type === 'API_KEY' && config?.in === 'query') return anySecret;
  return headerSafe(type === 'BEARER' ? 'token' : 'value');
}

const scopeFields = {
  name: z.string().trim().min(1).max(80),
  toolId: z.uuid().nullable().optional(),
  environmentId: z.uuid().nullable().optional(),
  notes: z.string().trim().max(500).optional(),
  isActive: z.boolean().default(true),
};

export const createAuthProfileSchema = z
  .discriminatedUnion('type', [
    z
      .object({
        type: z.literal('HEADER'),
        config: headerConfigSchema,
        secret: z.string(),
        ...scopeFields,
      })
      .strict(),
    z
      .object({
        type: z.literal('API_KEY'),
        config: apiKeyConfigSchema,
        secret: z.string(),
        ...scopeFields,
      })
      .strict(),
    z
      .object({
        type: z.literal('BEARER'),
        config: bearerConfigSchema,
        secret: z.string(),
        ...scopeFields,
      })
      .strict(),
    z
      .object({
        type: z.literal('BASIC'),
        config: basicConfigSchema,
        secret: z.string(),
        ...scopeFields,
      })
      .strict(),
    z
      .object({
        type: z.literal('OAUTH2'),
        config: oauthConfigSchema,
        /** The client secret: required for client credentials, optional
         *  for a public (PKCE-only) authorization-code client. */
        secret: z.string().optional(),
        ...scopeFields,
      })
      .strict(),
  ])
  .superRefine((body, ctx) => {
    if (body.type === 'OAUTH2') {
      if (body.secret === undefined || body.secret === '') {
        if (body.config.grant === 'client_credentials') {
          ctx.addIssue({
            code: 'custom',
            path: ['secret'],
            message: 'Enter the client secret',
          });
        }
        return;
      }
    }
    const result = secretSchemaFor(body.type, body.config as { in?: string }).safeParse(
      body.secret,
    );
    if (!result.success) {
      ctx.addIssue({
        code: 'custom',
        path: ['secret'],
        message: result.error.issues[0]?.message ?? 'Invalid secret',
      });
    }
  });

export type CreateAuthProfileInput = z.input<typeof createAuthProfileSchema>;

/**
 * `secret`: omitted = keep the stored one, `null` = clear it, a string =
 * replace it. `config` replaces the whole config (validated against the
 * profile's type by the API). `type` can't change.
 */
export const updateAuthProfileSchema = z
  .object({
    version: z.number().int().positive(),
    name: scopeFields.name.optional(),
    config: z.record(z.string(), z.unknown()).optional(),
    secret: z.string().max(MAX_SECRET_LENGTH).nullable().optional(),
    toolId: z.uuid().nullable().optional(),
    environmentId: z.uuid().nullable().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export type UpdateAuthProfileInput = z.input<typeof updateAuthProfileSchema>;

/** Never contains the secret. */
export const authProfileSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  type: z.enum(upstreamAuthTypes),
  config: z.record(z.string(), z.unknown()),
  hasSecret: z.boolean(),
  secretHint: z.string().nullable(),
  toolId: z.uuid().nullable(),
  /** Wire name of `toolId`, for display. */
  toolName: z.string().nullable(),
  environmentId: z.uuid().nullable(),
  environmentName: z.string().nullable(),
  isActive: z.boolean(),
  notes: z.string().nullable(),
  /** OAuth2 connection state; null for other types. */
  oauth: oauthStateViewSchema.nullable(),
  version: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export type AuthProfile = z.infer<typeof authProfileSchema>;

/** Which credential a tool call uses (no secret). */
export const credentialRefSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  type: z.enum(upstreamAuthTypes),
  scope: z.enum(['tool+environment', 'tool', 'project+environment', 'project']),
});

export type CredentialRef = z.infer<typeof credentialRefSchema>;
