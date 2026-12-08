import type { NestExpressApplication } from '@nestjs/platform-express';
import { SignJWT } from 'jose';
import request from 'supertest';
import { createTestApp } from './test-app';

// Throwaway HS256 key used only by this test's in-process app.
const SECRET = 'integration-hs256-secret-integration-hs256'; // gitleaks:allow
const USER_ID = '7d0f5f9e-3c2a-4b1d-8e6f-1a2b3c4d5e6f';

async function token(
  claims: Record<string, unknown> = {},
  expiresAt: number | string = '5m',
): Promise<string> {
  return new SignJWT({ email: 'grace@example.com', aud: 'authenticated', ...claims })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(USER_ID)
    .setIssuedAt()
    .setExpirationTime(expiresAt)
    .sign(new TextEncoder().encode(SECRET));
}

describe('Authentication guard (real verification, HS256 dev mode)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    process.env.DISABLE_AUTH = 'false';
    process.env.SUPABASE_JWT_SECRET = SECRET;
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  it('keeps public routes public', async () => {
    await http().get('/api/health/live').expect(200);
  });

  it('challenges requests without a token', async () => {
    const res = await http().get('/api/auth/me').expect(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
    expect(res.headers['www-authenticate']).toBe('Bearer');
  });

  it.each([
    ['garbage', async () => 'not-a-jwt'],
    ['wrong audience', () => token({ aud: 'anon' })],
    ['expired', () => token({}, Math.floor(Date.now() / 1000) - 600)],
  ])('rejects %s tokens with the same generic 401', async (_label, make) => {
    const res = await http()
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${await make()}`)
      .expect(401);
    expect(res.body).toMatchObject({
      code: 'UNAUTHENTICATED',
      message: 'Invalid or expired token',
    });
    expect(res.headers['www-authenticate']).toContain('invalid_token');
  });

  it('accepts a valid token', async () => {
    const res = await http()
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${await token()}`)
      .expect(200);
    expect(res.body.user).toMatchObject({ id: USER_ID, email: 'grace@example.com' });
  });
});
