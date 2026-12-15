import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JWK,
  type JWTPayload,
  SignJWT,
} from 'jose';
import { AppException } from '../common/errors/app-exception';
import { buildJwtVerificationConfig } from './auth.module';
import {
  classifyJoseError,
  type JwtVerificationConfig,
  JwtVerifierService,
} from './jwt-verifier.service';

const SUPABASE_URL = 'https://project-a.supabase.co';
const ISSUER = `${SUPABASE_URL}/auth/v1`;
const USER_ID = '6f1c1a52-6d3b-4f5e-9a51-1f8f2f0c9b11';

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;

let es256: KeyPair;
let otherEs256: KeyPair;
let jwks: JwtVerificationConfig;

async function sign(
  claims: JWTPayload & Record<string, unknown>,
  options: {
    key?: KeyPair['privateKey'] | Uint8Array;
    alg?: string;
    kid?: string;
    expiresIn?: string | number | null;
  } = {},
): Promise<string> {
  const jwt = new SignJWT({
    email: 'ada@example.com',
    aal: 'aal2',
    amr: [
      { method: 'password', timestamp: 1 },
      { method: 'totp', timestamp: 2 },
    ],
    session_id: 'sess-1',
    ...claims,
  })
    .setProtectedHeader({ alg: options.alg ?? 'ES256', kid: options.kid ?? 'key-1' })
    .setIssuedAt();
  if (options.expiresIn !== null) {
    jwt.setExpirationTime(options.expiresIn ?? '1h');
  }
  return jwt.sign(options.key ?? es256.privateKey);
}

const validClaims = { sub: USER_ID, iss: ISSUER, aud: 'authenticated' };

async function expectUnauthenticated(service: JwtVerifierService, token: string) {
  const error = await service.verifyBearerToken(token).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AppException);
  expect((error as AppException).code).toBe('UNAUTHENTICATED');
  // Same generic message whatever the reason.
  expect((error as AppException).message).toBe('Invalid or expired token');
}

beforeAll(async () => {
  es256 = await generateKeyPair('ES256');
  otherEs256 = await generateKeyPair('ES256');
  const publicJwk: JWK = {
    ...(await exportJWK(es256.publicKey)),
    kid: 'key-1',
    alg: 'ES256',
  };
  jwks = {
    mode: 'jwks',
    issuer: ISSUER,
    audience: 'authenticated',
    keys: createLocalJWKSet({ keys: [publicJwk] }),
  };
});

describe('JwtVerifierService (JWKS mode)', () => {
  it('accepts a valid token and maps claims onto the principal', async () => {
    const service = new JwtVerifierService(jwks);
    const session = await service.verifyBearerToken(await sign(validClaims));
    expect(session.user).toMatchObject({ id: USER_ID, email: 'ada@example.com' });
    expect(session.principal).toEqual({
      kind: 'user',
      userId: USER_ID,
      email: 'ada@example.com',
      aal: 'aal2',
      amr: ['password', 'totp'],
      sessionId: 'sess-1',
      isDevBypass: false,
    });
  });

  it('rejects a token from another Supabase project (wrong iss)', async () => {
    const service = new JwtVerifierService(jwks);
    await expectUnauthenticated(
      service,
      await sign({ ...validClaims, iss: 'https://project-b.supabase.co/auth/v1' }),
    );
  });

  it('rejects aud other than authenticated', async () => {
    const service = new JwtVerifierService(jwks);
    await expectUnauthenticated(service, await sign({ ...validClaims, aud: 'anon' }));
  });

  it('rejects an expired token beyond the 30s skew', async () => {
    const service = new JwtVerifierService(jwks);
    const expiredAt = Math.floor(Date.now() / 1000) - 120;
    await expectUnauthenticated(
      service,
      await sign(validClaims, { expiresIn: expiredAt }),
    );
  });

  it('tolerates a token that expired within the 30s skew', async () => {
    const service = new JwtVerifierService(jwks);
    const justExpired = Math.floor(Date.now() / 1000) - 10;
    await expect(
      service.verifyBearerToken(await sign(validClaims, { expiresIn: justExpired })),
    ).resolves.toBeDefined();
  });

  it('rejects a token without exp', async () => {
    const service = new JwtVerifierService(jwks);
    await expectUnauthenticated(service, await sign(validClaims, { expiresIn: null }));
  });

  it('rejects a token signed by an unknown key', async () => {
    const service = new JwtVerifierService(jwks);
    await expectUnauthenticated(
      service,
      await sign(validClaims, { key: otherEs256.privateKey }),
    );
  });

  it('rejects HS256 tokens in JWKS mode (algorithm confusion)', async () => {
    const service = new JwtVerifierService(jwks);
    const secret = new TextEncoder().encode('x'.repeat(32));
    await expectUnauthenticated(
      service,
      await sign(validClaims, { key: secret, alg: 'HS256' }),
    );
  });

  it('rejects unsigned (alg=none) tokens', async () => {
    const service = new JwtVerifierService(jwks);
    const encode = (value: object): string =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const token = `${encode({ alg: 'none' })}.${encode({ ...validClaims, email: 'a@b.co', exp: now + 60 })}.`;
    await expectUnauthenticated(service, token);
  });

  it('rejects tokens without an email claim', async () => {
    const service = new JwtVerifierService(jwks);
    await expectUnauthenticated(
      service,
      await sign({ ...validClaims, email: undefined }),
    );
  });

  it('rejects oversized tokens before parsing', async () => {
    const service = new JwtVerifierService(jwks);
    await expectUnauthenticated(service, 'a'.repeat(9000));
  });

  it('drops an invalid avatar URL instead of failing auth', async () => {
    const service = new JwtVerifierService(jwks);
    const session = await service.verifyBearerToken(
      await sign({
        ...validClaims,
        user_metadata: { avatar_url: 'javascript:alert(1)x y' },
      }),
    );
    expect(session.user.avatarUrl).toBeNull();
  });
});

describe('JwtVerifierService: MCP client tokens (S19)', () => {
  const clientClaims = { ...validClaims, client_id: 'client-123' };

  it('refuses a client token on the user API', async () => {
    const service = new JwtVerifierService(jwks);
    await expectUnauthenticated(service, await sign(clientClaims));
  });

  it('maps a client token to the user and client', async () => {
    const service = new JwtVerifierService(jwks);
    const verified = await service.verifyAgentToken(await sign(clientClaims));
    expect(verified).toMatchObject({
      userId: USER_ID,
      clientId: 'client-123',
      aal: 'aal2',
    });
    expect(verified.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("refuses a person's session where a client token is required", async () => {
    const service = new JwtVerifierService(jwks);
    await expect(
      service.verifyAgentToken(await sign(validClaims)),
    ).rejects.toMatchObject({
      name: 'AgentTokenRejected',
      reason: 'TOKEN_CLIENT_REQUIRED',
    });
  });

  it.each([
    ['another issuer', { iss: 'https://project-b.supabase.co/auth/v1' }, {}],
    ['another audience', { aud: 'https://elsewhere.example/mcp' }, {}],
    ['a non-uuid subject', { sub: 'not-a-uuid' }, {}],
    ['an oversized client id', { client_id: 'x'.repeat(256) }, {}],
    ['an unknown key', {}, { kid: 'other' }],
    ['an expired token', {}, { expiresIn: Math.floor(Date.now() / 1000) - 120 }],
  ])('refuses a client token with %s', async (_label, claims, options) => {
    const service = new JwtVerifierService(jwks);
    const key = (options as { kid?: string }).kid ? otherEs256.privateKey : undefined;
    const token = await sign({ ...clientClaims, ...claims }, { ...options, key });
    await expect(service.verifyAgentToken(token)).rejects.toMatchObject({
      name: 'AgentTokenRejected',
    });
  });
});

describe('JwtVerifierService (HS256 local mode)', () => {
  const secret = 'local-dev-secret-local-dev-secret';
  const config = buildJwtVerificationConfig({
    DISABLE_AUTH: false,
    SUPABASE_JWT_SECRET: secret,
    SUPABASE_JWT_AUDIENCE: 'authenticated',
  });

  it('accepts HS256 tokens signed with the shared secret', async () => {
    const service = new JwtVerifierService(config);
    const token = await sign(validClaims, {
      key: new TextEncoder().encode(secret),
      alg: 'HS256',
    });
    await expect(service.verifyBearerToken(token)).resolves.toBeDefined();
  });

  it('still enforces the audience', async () => {
    const service = new JwtVerifierService(config);
    const token = await sign(
      { ...validClaims, aud: 'anon' },
      { key: new TextEncoder().encode(secret), alg: 'HS256' },
    );
    await expectUnauthenticated(service, token);
  });
});

describe('buildJwtVerificationConfig', () => {
  it('prefers JWKS with the Supabase issuer when SUPABASE_URL is set', () => {
    const config = buildJwtVerificationConfig({
      DISABLE_AUTH: false,
      SUPABASE_URL,
      SUPABASE_JWT_SECRET: 'ignored',
      SUPABASE_JWT_AUDIENCE: 'authenticated',
    });
    expect(config.mode).toBe('jwks');
    expect(config.mode === 'jwks' && config.issuer).toBe(ISSUER);
  });

  it('is disabled when nothing is configured', () => {
    expect(
      buildJwtVerificationConfig({
        DISABLE_AUTH: true,
        SUPABASE_JWT_AUDIENCE: 'authenticated',
      }).mode,
    ).toBe('disabled');
  });
});

describe('classifyJoseError', () => {
  it('distinguishes issuer, audience and expiry failures for logs', async () => {
    const { jwtVerify } = await import('jose');
    const reasonFor = async (
      claims: JWTPayload & Record<string, unknown>,
      expiresIn?: number,
    ) =>
      jwtVerify(await sign(claims, { expiresIn }), es256.publicKey, {
        issuer: ISSUER,
        audience: 'authenticated',
      }).then(
        () => 'ok',
        (e: unknown) => classifyJoseError(e),
      );

    expect(await reasonFor({ ...validClaims, iss: 'https://evil' })).toBe(
      'TOKEN_INVALID_ISSUER',
    );
    expect(await reasonFor({ ...validClaims, aud: 'anon' })).toBe(
      'TOKEN_INVALID_AUDIENCE',
    );
    expect(await reasonFor(validClaims, Math.floor(Date.now() / 1000) - 600)).toBe(
      'TOKEN_EXPIRED',
    );
  });
});
