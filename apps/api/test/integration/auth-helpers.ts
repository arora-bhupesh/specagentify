import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { SignJWT } from 'jose';
import request from 'supertest';

// Throwaway HS256 key used only by in-process test apps.
const SECRET = 'integration-hs256-secret-integration-hs256'; // gitleaks:allow

/** Switch the next `createTestApp()` to real JWT verification (HS256 dev mode). */
export function useHs256Auth(): void {
  process.env.DISABLE_AUTH = 'false';
  process.env.SUPABASE_JWT_SECRET = SECRET;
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
): Promise<string> {
  return new SignJWT({
    email: user.email,
    aud: 'authenticated',
    user_metadata: { display_name: user.name },
    ...claims,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(expiresAt)
    .sign(new TextEncoder().encode(SECRET));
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
