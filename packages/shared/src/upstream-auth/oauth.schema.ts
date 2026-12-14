import { z } from 'zod';

/**
 * OAuth2 upstream credentials (S08). The config is not secret: it is shown in
 * the UI and included in workspace exports. The client secret travels as the
 * profile's `secret`; tokens never leave the API.
 */

export const oauthGrants = ['client_credentials', 'authorization_code'] as const;
export type OAuthGrant = (typeof oauthGrants)[number];

/** Parameters SpecAgentify sets itself; config may never supply them. */
export const OAUTH_RESERVED_PARAMS = [
  'grant_type',
  'client_id',
  'client_secret',
  'code',
  'code_verifier',
  'code_challenge',
  'code_challenge_method',
  'redirect_uri',
  'refresh_token',
  'state',
  'scope',
  'response_type',
  'audience',
] as const;
const RESERVED = new Set<string>(OAUTH_RESERVED_PARAMS);

export const OAUTH_STATE_TTL_MINUTES = 10;

const printable = (max: number, label: string) =>
  z
    .string()
    .trim()
    .min(1, `Enter the ${label}`)
    .max(max)
    .regex(
      /^[\x20-\x7e]+$/,
      `The ${label} can only contain printable ASCII characters`,
    );

/**
 * An endpoint URL. `http:` passes here; the API refuses it in production
 * (shared code can't see the server mode).
 */
const endpointUrl = (label: string) =>
  z
    .string()
    .trim()
    .min(1, `Enter the ${label}`)
    .max(2048)
    .superRefine((value, ctx) => {
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        ctx.addIssue({ code: 'custom', message: `Enter a valid ${label}` });
        return;
      }
      if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        ctx.addIssue({ code: 'custom', message: `The ${label} must use https` });
      }
      if (url.username || url.password) {
        ctx.addIssue({
          code: 'custom',
          message: `The ${label} can’t contain credentials`,
        });
      }
      if (url.hash) {
        ctx.addIssue({
          code: 'custom',
          message: `The ${label} can’t contain a #fragment`,
        });
      }
      for (const key of url.searchParams.keys()) {
        if (RESERVED.has(key)) {
          ctx.addIssue({
            code: 'custom',
            message: `The ${label} can’t set “${key}”; SpecAgentify sets it`,
          });
          break;
        }
      }
    });

/** RFC 6749 §3.3 scope token. */
export const oauthScopeSchema = z
  .string()
  .regex(
    /^[\x21\x23-\x5b\x5d-\x7e]+$/,
    'Scopes can’t contain spaces, quotes or backslashes',
  )
  .max(200);

export const oauthConfigSchema = z
  .object({
    grant: z.enum(oauthGrants),
    tokenUrl: endpointUrl('token URL'),
    authorizationUrl: endpointUrl('authorization URL').optional(),
    clientId: printable(512, 'client ID'),
    scopes: z.array(oauthScopeSchema).max(50).default([]),
    audience: printable(512, 'audience').optional(),
    extraParams: z
      .record(
        z
          .string()
          .regex(/^[A-Za-z0-9_.-]{1,64}$/, 'Use letters, numbers, “.”, “_” or “-”')
          .refine((key) => !RESERVED.has(key), 'SpecAgentify sets this parameter'),
        z.string().max(512),
      )
      .refine((params) => Object.keys(params).length <= 10, 'At most 10 parameters')
      .default({}),
    tokenEndpointAuth: z
      .enum(['client_secret_basic', 'client_secret_post'])
      .default('client_secret_basic'),
    prefix: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[\x21-\x7e]+$/, 'No spaces')
      .default('Bearer'),
  })
  .strict()
  .superRefine((config, ctx) => {
    if (config.grant === 'authorization_code' && !config.authorizationUrl) {
      ctx.addIssue({
        code: 'custom',
        path: ['authorizationUrl'],
        message: 'Enter the authorization URL',
      });
    }
  });

export type OAuthConfig = z.output<typeof oauthConfigSchema>;

/** Settings that, when changed, void stored tokens and open sign-ins. */
export const OAUTH_CONNECTION_FIELDS = [
  'tokenUrl',
  'authorizationUrl',
  'clientId',
  'scopes',
  'audience',
  'extraParams',
] as const;

/** PENDING is derived: not connected, with an open sign-in. */
export const oauthStatuses = ['DISCONNECTED', 'PENDING', 'CONNECTED', 'ERROR'] as const;
export type OAuthStatus = (typeof oauthStatuses)[number];

/** Connection state shown with a profile. Never contains tokens. */
export const oauthStateViewSchema = z.object({
  grant: z.enum(oauthGrants),
  status: z.enum(oauthStatuses),
  /** null when connected: the token doesn't expire. */
  expiresAt: z.iso.datetime().nullable(),
  scopeGranted: z.string().nullable(),
  lastError: z.string().nullable(),
  lastRefreshedAt: z.iso.datetime().nullable(),
  connectedAt: z.iso.datetime().nullable(),
  retryAfter: z.iso.datetime().nullable(),
});

export type OAuthStateView = z.infer<typeof oauthStateViewSchema>;

export const oauthAuthorizeResponseSchema = z.object({
  authorizationUrl: z.string(),
  redirectUri: z.string(),
  expiresAt: z.iso.datetime(),
});

export type OAuthAuthorizeResponse = z.infer<typeof oauthAuthorizeResponseSchema>;

const stateField = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid state');

/** Posted by the web callback page: the provider's code, or its error. */
export const oauthCompleteSchema = z.union([
  z
    .object({
      state: stateField,
      code: z
        .string()
        .min(1)
        .max(2048)
        .regex(/^[\x21-\x7e]+$/, 'Invalid code'),
    })
    .strict(),
  z
    .object({
      state: stateField,
      error: z
        .string()
        .min(1)
        .max(64)
        .regex(/^[\x20\x21\x23-\x5b\x5d-\x7e]+$/, 'Invalid error'),
      errorDescription: z.string().max(500).optional(),
    })
    .strict(),
]);

export type OAuthCompleteInput = z.infer<typeof oauthCompleteSchema>;

export const oauthCompleteResultSchema = z.object({
  workspaceId: z.uuid(),
  projectSlug: z.string(),
  profileId: z.uuid(),
  status: z.enum(oauthStatuses),
  /** Curated provider error when the sign-in didn't connect. */
  error: z.string().nullable(),
});

export type OAuthCompleteResult = z.infer<typeof oauthCompleteResultSchema>;

export const oauthRedirectUriSchema = z.object({ redirectUri: z.string() });
