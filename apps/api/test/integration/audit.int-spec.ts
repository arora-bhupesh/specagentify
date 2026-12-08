import type { NestExpressApplication } from '@nestjs/platform-express';
import { DEV_AUTH_USER } from '@specagentify/shared';
import request from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service';
import { createTestApp } from './test-app';

describe('Audit trail', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('records user.provisioned once, with request context, on first sign-in', async () => {
    const first = await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('User-Agent', 'integration-test/1.0')
      .expect(200);
    expect(first.body.user.email).toBe(DEV_AUTH_USER.email);

    await request(app.getHttpServer()).get('/api/auth/me').expect(200);

    const events = await prisma.auditEvent.findMany({
      where: { action: 'user.provisioned', actorId: DEV_AUTH_USER.id },
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorType: 'user',
      actorId: DEV_AUTH_USER.id,
      targetType: 'User',
      targetId: DEV_AUTH_USER.id,
      userAgent: 'integration-test/1.0',
      requestId: first.headers['x-request-id'],
      workspaceId: null,
    });
    expect(events[0]?.ip).toBeTruthy();
  });

  it('is append-only at the database level', async () => {
    const event = await prisma.auditEvent.findFirstOrThrow();
    await expect(
      prisma.auditEvent.update({
        where: { id: event.id },
        data: { action: 'tampered' },
      }),
    ).rejects.toThrow(/append-only/);
  });
});
