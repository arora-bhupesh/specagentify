import { z } from 'zod';

/** Treat blank env values (`FOO=`) as unset. */
const blankToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const optionalString = () => z.preprocess(blankToUndefined, z.string().optional());

const optionalUrl = () => z.preprocess(blankToUndefined, z.url().optional());

const flag = (defaultValue = false) =>
  z
    .preprocess(blankToUndefined, z.enum(['true', 'false', '1', '0']).optional())
    .transform((value) =>
      value === undefined ? defaultValue : value === 'true' || value === '1',
    );

const positiveInt = (defaultValue: number) =>
  z.preprocess(
    blankToUndefined,
    z.coerce.number().int().positive().default(defaultValue),
  );

const KID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * `SECRETS_ENCRYPTION_KEYS`: JSON object of key id → base64 32-byte key, e.g.
 * `{"k2026a":"<openssl rand -base64 32>"}`.
 */
const encryptionKeysSchema = z
  .preprocess(blankToUndefined, z.string().optional())
  .transform((raw, ctx): Record<string, string> | undefined => {
    if (raw === undefined) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'must be a JSON object' });
      return z.NEVER;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      ctx.addIssue({ code: 'custom', message: 'must be a JSON object' });
      return z.NEVER;
    }
    const entries = Object.entries(parsed as Record<string, unknown>);
    if (entries.length === 0) {
      ctx.addIssue({ code: 'custom', message: 'must contain at least one key' });
      return z.NEVER;
    }
    const keys: Record<string, string> = {};
    for (const [kid, value] of entries) {
      if (!KID_PATTERN.test(kid)) {
        ctx.addIssue({
          code: 'custom',
          message: `key id "${kid}" must match ${KID_PATTERN.source}`,
        });
        continue;
      }
      if (typeof value !== 'string' || Buffer.from(value, 'base64').length !== 32) {
        ctx.addIssue({
          code: 'custom',
          message: `key "${kid}" must be base64 of exactly 32 bytes`,
        });
        continue;
      }
      keys[kid] = value;
    }
    return keys;
  });

/** Comma-separated list of allowed browser origins. */
const corsOriginsSchema = z
  .string()
  .min(1)
  .transform((raw) =>
    raw
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
  );

/** Express `trust proxy`: unset/false, true, hop count, or subnet list. */
const trustProxySchema = z
  .preprocess(blankToUndefined, z.string().optional())
  .transform((raw): boolean | number | string => {
    if (raw === undefined || raw === 'false') return false;
    if (raw === 'true') return true;
    if (/^\d+$/.test(raw)) return Number(raw);
    return raw;
  });

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: positiveInt(3000),
    APP_VERSION: optionalString().transform((v) => v ?? 'dev'),
    LOG_LEVEL: z
      .preprocess(
        blankToUndefined,
        z
          .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
          .optional(),
      )
      .transform((v) => v ?? 'info'),
    DATABASE_URL: z.string().min(1),
    DIRECT_URL: z.string().min(1),
    CORS_ORIGIN: corsOriginsSchema,
    TRUST_PROXY: trustProxySchema,

    // Auth
    DISABLE_AUTH: flag(false),
    SUPABASE_URL: optionalUrl().transform((v) => v?.replace(/\/+$/, '')),
    SUPABASE_JWT_AUDIENCE: optionalString().transform((v) => v ?? 'authenticated'),
    /** Legacy HS256 shared secret. Local development only. */
    SUPABASE_JWT_SECRET: optionalString(),

    // Secrets at rest (SecretBox)
    SECRETS_ENCRYPTION_KEYS: encryptionKeysSchema,
    SECRETS_ACTIVE_KID: optionalString(),

    // Outbound HTTP (SafeHttpClient)
    OUTBOUND_ALLOW_PRIVATE: flag(false),
    OUTBOUND_TIMEOUT_MS: positiveInt(10_000),
    OUTBOUND_MAX_RESPONSE_BYTES: positiveInt(10 * 1024 * 1024),
    OUTBOUND_MAX_REDIRECTS: z.preprocess(
      blankToUndefined,
      z.coerce.number().int().min(0).max(10).default(3),
    ),

    // Idempotency
    IDEMPOTENCY_TTL_HOURS: positiveInt(24),

    // Agent API keys (S10): HMAC pepper (base64, ≥ 32 bytes) and its version.
    API_KEY_PEPPER: optionalString(),
    API_KEY_PEPPER_VERSION: positiveInt(1),

    // MCP server (S11)
    /** Longest text a tool result may return before it is truncated. */
    MCP_MAX_RESULT_CHARS: z.preprocess(
      blankToUndefined,
      z.coerce.number().int().min(1_000).max(1_000_000).default(50_000),
    ),
    /** HTTP requests per API key per minute on `/mcp`. */
    MCP_RATE_LIMIT_PER_MINUTE: positiveInt(600),
    /** Calls of one tool per API key per minute. */
    MCP_TOOL_RATE_LIMIT_PER_MINUTE: positiveInt(120),
    /**
     * OAuth 2.1 sign-in for MCP clients (S19), with Supabase's OAuth server
     * as the authorization server. Off by default while that server is beta.
     */
    MCP_OAUTH_ENABLED: flag(false),
    /** Browser origins allowed to call `/mcp` (DNS-rebinding defence). Default none. */
    MCP_ALLOWED_ORIGINS: z
      .preprocess(blankToUndefined, z.string().optional())
      .transform((raw) =>
        (raw ?? '')
          .split(',')
          .map((origin) => origin.trim())
          .filter((origin) => origin.length > 0),
      ),

    /**
     * Where clients reach this API (origin, optionally with a path), e.g.
     * `https://api.example.com`. The MCP self-test and the demo project's
     * base URL use it. Defaults to `http://localhost:<PORT>` outside production.
     */
    PUBLIC_API_URL: optionalUrl().transform((v) => v?.replace(/\/+$/, '')),
    /**
     * Where people open the web app, e.g. `https://app.example.com`. Invite
     * links point here. Defaults to the first CORS origin outside production.
     */
    PUBLIC_WEB_URL: optionalUrl().transform((v) => v?.replace(/\/+$/, '')),

    // Email (S18 invites). Default: `console` outside production, `none` in it.
    EMAIL_PROVIDER: z.preprocess(
      blankToUndefined,
      z.enum(['console', 'resend', 'none']).optional(),
    ),
    /** Resend API key. A secret: never log it. */
    RESEND_API_KEY: optionalString(),
    /** Sender, e.g. `SpecAgentify <no-reply@example.com>`. */
    EMAIL_FROM: optionalString(),

    // Jobs (RabbitMQ). Only the worker connects; the API writes outbox rows.
    /** Defaults to the docker-compose broker outside production. Contains credentials: never log it. */
    RABBITMQ_URL: optionalString(),
    /** `quorum` where the broker supports it. Changing it on existing queues needs them deleted first. */
    RABBITMQ_QUEUE_TYPE: z
      .preprocess(blankToUndefined, z.enum(['classic', 'quorum']).optional())
      .transform((v) => v ?? 'classic'),
    OPERATIONS_RETENTION_DAYS: positiveInt(90),
    /** Worker health endpoint (`/api/health/live|ready`). */
    WORKER_PORT: positiveInt(3002),

    // AI suggestions (S15). Off unless LLM_API_KEY is set.
    LLM_PROVIDER: z
      .preprocess(
        blankToUndefined,
        z.enum(['anthropic', 'openai', 'openai-compatible']).optional(),
      )
      .transform((v) => v ?? 'anthropic'),
    /** A secret: never log it. */
    LLM_API_KEY: optionalString(),
    LLM_MODEL: optionalString(),
    LLM_MODEL_QUALITY: optionalString(),
    LLM_BASE_URL: optionalUrl(),
    /** Parallel model calls inside one job. */
    LLM_MAX_CONCURRENCY: positiveInt(4),
    /** Tokens per workspace per UTC month. */
    LLM_MONTHLY_TOKEN_BUDGET: positiveInt(2_000_000),

    // Observability (all optional; disabled when unset)
    OTEL_EXPORTER_OTLP_ENDPOINT: optionalUrl(),
    OTEL_SERVICE_NAME: optionalString().transform((v) => v ?? 'specagentify-api'),

    // Storage
    AWS_REGION: z.string().min(1),
    S3_BUCKET: z.string().min(1),
    S3_ENDPOINT: optionalUrl(),
    S3_FORCE_PATH_STYLE: flag(false),
    AWS_ACCESS_KEY_ID: optionalString(),
    AWS_SECRET_ACCESS_KEY: optionalString(),
  })
  .superRefine((env, ctx) => {
    const isProduction = env.NODE_ENV === 'production';
    const fail = (path: string, message: string): void => {
      ctx.addIssue({ code: 'custom', path: [path], message });
    };

    // --- Auth -------------------------------------------------------------
    if (isProduction && env.DISABLE_AUTH) {
      fail('DISABLE_AUTH', 'cannot be enabled when NODE_ENV=production');
    }
    if (!env.DISABLE_AUTH) {
      if (isProduction && !env.SUPABASE_URL) {
        fail('SUPABASE_URL', 'is required in production (JWKS verification)');
      }
      if (!isProduction && !env.SUPABASE_URL && !env.SUPABASE_JWT_SECRET) {
        fail(
          'SUPABASE_URL',
          'is required when DISABLE_AUTH is false (or SUPABASE_JWT_SECRET for local HS256)',
        );
      }
    }
    if (isProduction && env.SUPABASE_JWT_SECRET) {
      fail(
        'SUPABASE_JWT_SECRET',
        'HS256 shared-secret verification is not allowed in production; use Supabase asymmetric signing keys (JWKS)',
      );
    }

    if (env.MCP_OAUTH_ENABLED) {
      if (env.DISABLE_AUTH) {
        fail('MCP_OAUTH_ENABLED', 'needs real authentication (DISABLE_AUTH=false)');
      }
      if (!env.SUPABASE_URL) {
        fail(
          'MCP_OAUTH_ENABLED',
          'needs SUPABASE_URL: Supabase Auth is the authorization server',
        );
      }
    }

    // --- Secrets at rest ---------------------------------------------------
    const keys = env.SECRETS_ENCRYPTION_KEYS;
    if (isProduction && !keys) {
      fail('SECRETS_ENCRYPTION_KEYS', 'is required in production');
    }
    if (keys) {
      const kids = Object.keys(keys);
      const activeKid =
        env.SECRETS_ACTIVE_KID ?? (kids.length === 1 ? kids[0] : undefined);
      if (!activeKid) {
        fail('SECRETS_ACTIVE_KID', 'is required when more than one key is configured');
      } else if (!(activeKid in keys)) {
        fail('SECRETS_ACTIVE_KID', `"${activeKid}" is not in SECRETS_ENCRYPTION_KEYS`);
      }
    } else if (env.SECRETS_ACTIVE_KID) {
      fail('SECRETS_ACTIVE_KID', 'is set but SECRETS_ENCRYPTION_KEYS is empty');
    }

    // --- API keys --------------------------------------------------------------
    if (env.API_KEY_PEPPER !== undefined) {
      if (Buffer.from(env.API_KEY_PEPPER, 'base64').length < 32) {
        fail('API_KEY_PEPPER', 'must be base64 of at least 32 bytes');
      }
    } else if (isProduction) {
      fail('API_KEY_PEPPER', 'is required in production');
    }

    // --- Jobs ----------------------------------------------------------------
    if (env.RABBITMQ_URL !== undefined) {
      let protocol: string | undefined;
      try {
        protocol = new URL(env.RABBITMQ_URL).protocol;
      } catch {
        // Never echo the value: it carries broker credentials.
        fail('RABBITMQ_URL', 'is not a valid URL');
      }
      if (protocol !== undefined && protocol !== 'amqp:' && protocol !== 'amqps:') {
        fail('RABBITMQ_URL', 'must use amqp:// or amqps://');
      } else if (isProduction && protocol === 'amqp:') {
        fail('RABBITMQ_URL', 'must use amqps:// (TLS) when NODE_ENV=production');
      }
    }

    // --- Network ------------------------------------------------------------
    for (const name of ['PUBLIC_API_URL', 'PUBLIC_WEB_URL'] as const) {
      const value = env[name];
      if (value === undefined) {
        if (isProduction) fail(name, 'is required in production');
        continue;
      }
      const url = new URL(value);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        fail(name, 'must use http:// or https://');
      } else if (isProduction && url.protocol !== 'https:') {
        fail(name, 'must use https:// when NODE_ENV=production');
      }
      if (url.search || url.hash || url.username || url.password) {
        fail(name, 'must not contain credentials, a query or a fragment');
      }
    }

    // --- Email ---------------------------------------------------------------
    if (env.EMAIL_PROVIDER === 'resend') {
      if (!env.RESEND_API_KEY)
        fail('RESEND_API_KEY', 'is required when EMAIL_PROVIDER=resend');
      if (!env.EMAIL_FROM) fail('EMAIL_FROM', 'is required when EMAIL_PROVIDER=resend');
      if (!keys) {
        fail('SECRETS_ENCRYPTION_KEYS', 'is required when EMAIL_PROVIDER=resend');
      }
    }

    // --- AI --------------------------------------------------------------------
    if (env.LLM_API_KEY) {
      if (env.LLM_PROVIDER !== 'anthropic' && !env.LLM_MODEL) {
        fail('LLM_MODEL', `is required when LLM_PROVIDER=${env.LLM_PROVIDER}`);
      }
      if (env.LLM_PROVIDER === 'openai-compatible' && !env.LLM_BASE_URL) {
        fail('LLM_BASE_URL', 'is required when LLM_PROVIDER=openai-compatible');
      }
      if (
        isProduction &&
        env.LLM_BASE_URL &&
        !env.LLM_BASE_URL.startsWith('https://')
      ) {
        fail('LLM_BASE_URL', 'must use https:// when NODE_ENV=production');
      }
      // The monthly budget is a sum over operations.
      if (env.OPERATIONS_RETENTION_DAYS < 31) {
        fail(
          'OPERATIONS_RETENTION_DAYS',
          'must be at least 31 when LLM_API_KEY is set',
        );
      }
    }
    if (isProduction && env.OUTBOUND_ALLOW_PRIVATE) {
      fail('OUTBOUND_ALLOW_PRIVATE', 'cannot be enabled when NODE_ENV=production');
    }
    if (env.CORS_ORIGIN.length === 0) {
      fail('CORS_ORIGIN', 'must list at least one origin');
    }
    for (const name of ['CORS_ORIGIN', 'MCP_ALLOWED_ORIGINS'] as const) {
      for (const origin of env[name]) {
        if (origin === '*') {
          fail(name, 'wildcard "*" is not allowed');
          continue;
        }
        let parsed: URL;
        try {
          parsed = new URL(origin);
        } catch {
          fail(name, `"${origin}" is not a valid origin`);
          continue;
        }
        if (parsed.origin !== origin) {
          fail(name, `"${origin}" must be a bare origin like ${parsed.origin}`);
        }
      }
    }
  });

export type AppEnv = z.output<typeof envSchema>;

export class EnvValidationError extends Error {
  constructor(readonly problems: string[]) {
    super(
      `Invalid environment configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`,
    );
    this.name = 'EnvValidationError';
  }
}

export function parseEnv(config: Record<string, unknown>): AppEnv {
  const result = envSchema.safeParse(config);
  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map((issue) => {
        const path = issue.path.map(String).join('.');
        return path ? `${path}: ${issue.message}` : issue.message;
      }),
    );
  }
  return result.data;
}

/** docker-compose broker; used when `RABBITMQ_URL` is unset outside production. */
export const LOCAL_RABBITMQ_URL = 'amqp://specagentify:specagentify@localhost:55672';

/** Broker URL for the worker, or undefined when production has none configured. */
export function resolveRabbitUrl(
  env: Pick<AppEnv, 'RABBITMQ_URL' | 'NODE_ENV'>,
): string | undefined {
  if (env.RABBITMQ_URL) return env.RABBITMQ_URL;
  return env.NODE_ENV === 'production' ? undefined : LOCAL_RABBITMQ_URL;
}

/** Public base URL of this API (no trailing slash). */
export function resolvePublicApiUrl(
  env: Pick<AppEnv, 'PUBLIC_API_URL' | 'PORT'>,
): string {
  return env.PUBLIC_API_URL ?? `http://localhost:${env.PORT}`;
}

/** Active SecretBox key id (explicit, or the only configured key). */
export function resolveActiveKid(
  env: Pick<AppEnv, 'SECRETS_ENCRYPTION_KEYS' | 'SECRETS_ACTIVE_KID'>,
): string | undefined {
  const keys = env.SECRETS_ENCRYPTION_KEYS;
  if (!keys) return undefined;
  const kids = Object.keys(keys);
  return env.SECRETS_ACTIVE_KID ?? (kids.length === 1 ? kids[0] : undefined);
}
