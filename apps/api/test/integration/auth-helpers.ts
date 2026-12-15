import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { JwtVerificationConfig } from '../../src/auth/jwt-verifier.service';
import request from 'supertest';

// Throwaway HS256 key used only by in-process test apps.
const SECRET = 'integration-hs256-secret-integration-hs256'; // gitleaks:allow

type PrivateKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

type Signing = {
  key: PrivateKey | Uint8Array;
  alg: string;
  kid?: string;
  issuer?: string;
};

let signing: Signing = { key: new TextEncoder().encode(SECRET), alg: 'HS256' };

/** Switch the next `createTestApp()` to real JWT verification (HS256 dev mode). */
export function useHs256Auth(): void {
  process.env.DISABLE_AUTH = 'false';
  process.env.SUPABASE_JWT_SECRET = SECRET;
}

export const TEST_SUPABASE_URL = 'https://test-project.supabase.co';
export const TEST_ISSUER = `${TEST_SUPABASE_URL}/auth/v1`;

/**
 * Production-shaped verification: ES256 with a pinned issuer, from a JWKS
 * held in memory. Override `JWT_VERIFICATION_CONFIG` with the returned config
 * (Supabase's JWKS URL is never fetched); tokens from `tokenFor` are signed to
 * match. `otherKey` signs tokens the server must not trust.
 */
export async function useLocalJwksAuth(): Promise<{
  config: JwtVerificationConfig;
  otherKey: PrivateKey;
}> {
  process.env.DISABLE_AUTH = 'false';
  process.env.SUPABASE_URL = TEST_SUPABASE_URL;
  process.env.SUPABASE_JWT_SECRET = '';
  const pair = await generateKeyPair('ES256');
  const other = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'test-key', alg: 'ES256' };
  signing = {
    key: pair.privateKey,
    alg: 'ES256',
    kid: 'test-key',
    issuer: TEST_ISSUER,
  };
  return {
    config: {
      mode: 'jwks',
      issuer: TEST_ISSUER,
      audience: 'authenticated',
      keys: createLocalJWKSet({ keys: [jwk] }),
    },
    otherKey: other.privateKey,
  };
}

export type TestUser = { id: string; email: string; name: string };

/** A fresh user that has never signed in (unique per call). */
export function newUser(label: string): TestUser {
  const suffix = randomBytes(3).toString('hex');
  return { id: randomUUID(), email: `${label}-${suffix}@example.com`, name: label };
}

export async function tokenFor(
  user: TestUser,
  claims: Record<string, unknown> = {},
  expiresAt: number | string = '10m',
  key: Signing['key'] = signing.key,
): Promise<string> {
  const jwt = new SignJWT({
    email: user.email,
    aud: 'authenticated',
    user_metadata: { display_name: user.name },
    ...(signing.issuer ? { iss: signing.issuer } : {}),
    ...claims,
  })
    .setProtectedHeader({
      alg: signing.alg,
      ...(signing.kid ? { kid: signing.kid } : {}),
    })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(expiresAt);
  return jwt.sign(key);
}

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';

/**
 * Supertest bound to one signed-in user. `workspace` sets X-Workspace-Id on
 * every request (pass `null` to send none).
 */
export async function clientFor(
  app: INestApplication,
  user: TestUser,
  workspace: string | null = null,
  /** Extra JWT claims, e.g. `{ aal: 'aal2' }`. */
  claims: Record<string, unknown> = {},
) {
  const authorization = `Bearer ${await tokenFor(user, claims)}`;
  const call = (method: Method, path: string, ws: string | null = workspace) => {
    const req = request(app.getHttpServer())
      [method](`/api${path}`)
      .set('Authorization', authorization);
    return ws ? req.set('X-Workspace-Id', ws) : req;
  };
  return {
    user,
    call,
    get: (path: string, ws?: string | null) => call('get', path, ws),
    post: (path: string, ws?: string | null) => call('post', path, ws),
    patch: (path: string, ws?: string | null) => call('patch', path, ws),
    put: (path: string, ws?: string | null) => call('put', path, ws),
    delete: (path: string, ws?: string | null) => call('delete', path, ws),
    /** Signs in (provisions) and returns the personal workspace id. */
    async signIn(): Promise<string> {
      const res = await call('get', '/auth/me', null).expect(200);
      return res.body.defaultWorkspaceId as string;
    },
  };
}

export type TestClient = Awaited<ReturnType<typeof clientFor>>;
