import { randomBytes } from 'node:crypto';
import {
  EnvValidationError,
  LOCAL_RABBITMQ_URL,
  parseEnv,
  resolveActiveKid,
  resolvePublicApiUrl,
  resolveRabbitUrl,
} from './env';

const key = (): string => randomBytes(32).toString('base64');

const devBase = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  DIRECT_URL: 'postgresql://u:p@localhost:5432/db',
  CORS_ORIGIN: 'http://localhost:5173',
  DISABLE_AUTH: 'true',
  AWS_REGION: 'us-east-1',
  S3_BUCKET: 'bucket',
};

const prodBase = {
  ...devBase,
  NODE_ENV: 'production',
  DISABLE_AUTH: 'false',
  CORS_ORIGIN: 'https://app.example.com',
  SUPABASE_URL: 'https://abc.supabase.co',
  SECRETS_ENCRYPTION_KEYS: JSON.stringify({ k1: key() }),
  API_KEY_PEPPER: key(),
  PUBLIC_API_URL: 'https://api.example.com',
  PUBLIC_WEB_URL: 'https://app.example.com',
};

function problemsOf(config: Record<string, unknown>): string[] {
  try {
    parseEnv(config);
    return [];
  } catch (error) {
    if (error instanceof EnvValidationError) return error.problems;
    throw error;
  }
}

describe('parseEnv', () => {
  it('accepts a minimal dev config and applies defaults', () => {
    const env = parseEnv(devBase);
    expect(env.PORT).toBe(3000);
    expect(env.SUPABASE_JWT_AUDIENCE).toBe('authenticated');
    expect(env.OUTBOUND_ALLOW_PRIVATE).toBe(false);
    expect(env.CORS_ORIGIN).toEqual(['http://localhost:5173']);
    expect(env.TRUST_PROXY).toBe(false);
  });

  it('treats blank values as unset', () => {
    const env = parseEnv({
      ...devBase,
      SUPABASE_URL: '',
      OTEL_EXPORTER_OTLP_ENDPOINT: '  ',
    });
    expect(env.SUPABASE_URL).toBeUndefined();
    expect(env.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
  });

  it('strips a trailing slash from SUPABASE_URL', () => {
    const env = parseEnv({ ...devBase, SUPABASE_URL: 'https://abc.supabase.co/' });
    expect(env.SUPABASE_URL).toBe('https://abc.supabase.co');
  });

  it('accepts a valid production config', () => {
    expect(problemsOf(prodBase)).toEqual([]);
  });

  describe('refuses to boot in production with unsafe settings', () => {
    it.each([
      ['DISABLE_AUTH=true', { DISABLE_AUTH: 'true' }, 'DISABLE_AUTH'],
      [
        'missing encryption keys',
        { SECRETS_ENCRYPTION_KEYS: '' },
        'SECRETS_ENCRYPTION_KEYS',
      ],
      [
        'OUTBOUND_ALLOW_PRIVATE=true',
        { OUTBOUND_ALLOW_PRIVATE: 'true' },
        'OUTBOUND_ALLOW_PRIVATE',
      ],
      [
        'HS256-only auth',
        { SUPABASE_URL: '', SUPABASE_JWT_SECRET: 'x'.repeat(40) },
        'SUPABASE_URL',
      ],
      [
        'any HS256 secret',
        { SUPABASE_JWT_SECRET: 'x'.repeat(40) },
        'SUPABASE_JWT_SECRET',
      ],
      ['wildcard CORS', { CORS_ORIGIN: '*' }, 'CORS_ORIGIN'],
      ['wildcard MCP origin', { MCP_ALLOWED_ORIGINS: '*' }, 'MCP_ALLOWED_ORIGINS'],
      [
        'MCP origin with a path',
        { MCP_ALLOWED_ORIGINS: 'https://a.example/x' },
        'MCP_ALLOWED_ORIGINS',
      ],
      ['tiny MCP result cap', { MCP_MAX_RESULT_CHARS: '10' }, 'MCP_MAX_RESULT_CHARS'],
    ])('%s', (_label, override, expectedPath) => {
      const problems = problemsOf({ ...prodBase, ...override });
      expect(problems.some((p) => p.startsWith(`${expectedPath}:`))).toBe(true);
    });
  });

  it('allows HS256 secret without SUPABASE_URL in development', () => {
    expect(
      problemsOf({
        ...devBase,
        DISABLE_AUTH: 'false',
        SUPABASE_JWT_SECRET: 's'.repeat(40),
      }),
    ).toEqual([]);
  });

  it('requires some auth config in development when auth is enabled', () => {
    expect(problemsOf({ ...devBase, DISABLE_AUTH: 'false' })).toEqual([
      expect.stringContaining('SUPABASE_URL'),
    ]);
  });

  describe('SECRETS_ENCRYPTION_KEYS', () => {
    it('rejects keys that are not 32 bytes', () => {
      const problems = problemsOf({
        ...devBase,
        SECRETS_ENCRYPTION_KEYS: JSON.stringify({
          k1: Buffer.alloc(16).toString('base64'),
        }),
      });
      expect(problems[0]).toContain('exactly 32 bytes');
    });

    it('rejects invalid JSON without echoing the value', () => {
      const problems = problemsOf({
        ...devBase,
        SECRETS_ENCRYPTION_KEYS: 'not-json-secret',
      });
      expect(problems.join()).not.toContain('not-json-secret');
    });

    it('defaults the active kid to the only key', () => {
      const env = parseEnv({
        ...devBase,
        SECRETS_ENCRYPTION_KEYS: JSON.stringify({ k1: key() }),
      });
      expect(resolveActiveKid(env)).toBe('k1');
    });

    it('requires SECRETS_ACTIVE_KID when several keys exist', () => {
      const problems = problemsOf({
        ...devBase,
        SECRETS_ENCRYPTION_KEYS: JSON.stringify({ k1: key(), k2: key() }),
      });
      expect(problems[0]).toContain('SECRETS_ACTIVE_KID');
    });

    it('rejects an active kid that is not configured', () => {
      const problems = problemsOf({
        ...devBase,
        SECRETS_ENCRYPTION_KEYS: JSON.stringify({ k1: key() }),
        SECRETS_ACTIVE_KID: 'k9',
      });
      expect(problems[0]).toContain('"k9"');
    });
  });

  it('parses CORS origin lists and rejects paths', () => {
    expect(
      parseEnv({ ...devBase, CORS_ORIGIN: 'http://a.test, https://b.test' })
        .CORS_ORIGIN,
    ).toEqual(['http://a.test', 'https://b.test']);
    expect(problemsOf({ ...devBase, CORS_ORIGIN: 'https://a.test/app' })[0]).toContain(
      'bare origin',
    );
  });

  it('parses TRUST_PROXY variants', () => {
    expect(parseEnv({ ...devBase, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(parseEnv({ ...devBase, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);
    expect(parseEnv({ ...devBase, TRUST_PROXY: 'loopback' }).TRUST_PROXY).toBe(
      'loopback',
    );
  });

  describe('RABBITMQ_URL', () => {
    it('defaults to the local broker outside production only', () => {
      expect(resolveRabbitUrl(parseEnv(devBase))).toBe(LOCAL_RABBITMQ_URL);
      expect(resolveRabbitUrl(parseEnv(prodBase))).toBeUndefined();
    });

    it('defaults the queue type to classic', () => {
      expect(parseEnv(devBase).RABBITMQ_QUEUE_TYPE).toBe('classic');
      expect(problemsOf({ ...devBase, RABBITMQ_QUEUE_TYPE: 'stream' })).toHaveLength(1);
    });

    it('requires amqps:// in production', () => {
      expect(
        problemsOf({ ...prodBase, RABBITMQ_URL: 'amqp://u:p@broker.example.com' })[0],
      ).toContain('amqps://');
      expect(
        problemsOf({ ...prodBase, RABBITMQ_URL: 'amqps://u:p@broker.example.com/vh' }),
      ).toEqual([]);
    });

    it('rejects other schemes without echoing the value', () => {
      const problems = problemsOf({ ...devBase, RABBITMQ_URL: 'http://u:s3cret@x' });
      expect(problems[0]).toContain('amqp://');
      expect(problems.join()).not.toContain('s3cret');
      const invalid = problemsOf({ ...devBase, RABBITMQ_URL: 'not a url s3cret' });
      expect(invalid.join()).not.toContain('s3cret');
    });
  });
});

describe('PUBLIC_API_URL', () => {
  it('defaults to localhost outside production and strips a trailing slash', () => {
    expect(resolvePublicApiUrl(parseEnv({ ...devBase, PORT: '4000' }))).toBe(
      'http://localhost:4000',
    );
    expect(
      resolvePublicApiUrl(
        parseEnv({ ...devBase, PUBLIC_API_URL: 'https://a.example/x/' }),
      ),
    ).toBe('https://a.example/x');
  });

  it('is required and https in production', () => {
    const { PUBLIC_API_URL: _omit, ...without } = prodBase;
    expect(problemsOf(without)).toEqual([expect.stringContaining('PUBLIC_API_URL')]);
    expect(
      problemsOf({ ...prodBase, PUBLIC_API_URL: 'http://api.example.com' })[0],
    ).toContain('https://');
  });

  it('rejects credentials, queries and other schemes', () => {
    for (const value of [
      'https://u:p@a.example',
      'https://a.example?x=1',
      'ftp://a.example',
    ]) {
      expect(problemsOf({ ...devBase, PUBLIC_API_URL: value })).toHaveLength(1);
    }
  });
});

describe('API key pepper', () => {
  it('is required in production', () => {
    const { API_KEY_PEPPER: _omit, ...withoutPepper } = prodBase;
    expect(problemsOf(withoutPepper)).toEqual([
      expect.stringContaining('API_KEY_PEPPER'),
    ]);
  });

  it('must be at least 32 bytes', () => {
    expect(problemsOf({ ...devBase, API_KEY_PEPPER: 'c2hvcnQ=' })[0]).toContain(
      'API_KEY_PEPPER',
    );
  });

  it('is optional outside production', () => {
    expect(parseEnv(devBase).API_KEY_PEPPER).toBeUndefined();
    expect(parseEnv(devBase).API_KEY_PEPPER_VERSION).toBe(1);
  });
});

describe('S18 email and web URL', () => {
  it('requires PUBLIC_WEB_URL in production', () => {
    const { PUBLIC_WEB_URL: _omit, ...rest } = prodBase;
    expect(() => parseEnv(rest)).toThrow(/PUBLIC_WEB_URL/);
  });

  it('needs a key, sender and encryption keys for resend', () => {
    expect(() => parseEnv({ ...devBase, EMAIL_PROVIDER: 'resend' })).toThrow(
      /RESEND_API_KEY[\s\S]*EMAIL_FROM|EMAIL_FROM[\s\S]*RESEND_API_KEY/,
    );
  });

  it('accepts console without encryption keys', () => {
    expect(parseEnv({ ...devBase, EMAIL_PROVIDER: 'console' }).EMAIL_PROVIDER).toBe(
      'console',
    );
  });
});

describe('AI suggestions (S15)', () => {
  const ai = { ...prodBase, LLM_API_KEY: 'k' };

  it('is optional, and Anthropic needs only a key', () => {
    expect(problemsOf(prodBase)).toEqual([]);
    expect(problemsOf({ ...prodBase, LLM_PROVIDER: 'openai-compatible' })).toEqual([]);
    expect(problemsOf(ai)).toEqual([]);
  });

  it.each([
    [{ LLM_PROVIDER: 'openai' }, /LLM_MODEL/],
    [{ LLM_PROVIDER: 'openai-compatible', LLM_MODEL: 'm' }, /LLM_BASE_URL/],
    [{ LLM_BASE_URL: 'http://llm.internal' }, /https/],
    [{ OPERATIONS_RETENTION_DAYS: '30' }, /OPERATIONS_RETENTION_DAYS/],
    [{ LLM_PROVIDER: 'other' }, /LLM_PROVIDER/],
  ])('rejects %j', (extra, problem) => {
    expect(problemsOf({ ...ai, ...extra }).join()).toMatch(problem);
  });
});
