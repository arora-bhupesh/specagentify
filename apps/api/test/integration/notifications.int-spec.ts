import { randomBytes, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  notificationPreferencesSchema,
  notificationSchema,
  pageSchema,
  workspaceSchema,
} from '@specagentify/shared';
import type { JobContext } from '../../src/jobs/job-handler.decorator';
import type { EmailMessage } from '../../src/members/email-sender';
import { NotificationEmailHandler } from '../../src/notifications/notification-email.handler';
import { NotificationScanService } from '../../src/notifications/notification-scan.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { type FakeOAuthServer, startOAuthServer } from '../fakes/oauth-server';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { createTestApp } from './test-app';

const CLIENT_SECRET = 'client-secret-NNNNNNNNNNNN';
const ALERT_JOB = 'notifications.alert-email.v1';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('Notifications (S21)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let fake: FakeOAuthServer;
  let ws: string;
  let owner: TestClient;
  let admin: TestClient;
  let editor: TestClient;
  let viewer: TestClient;
  let projectId: string;
  let profileId: string;
  const sent: EmailMessage[] = [];

  async function join(label: string, role: 'ADMIN' | 'EDITOR' | 'VIEWER') {
    const user = newUser(label);
    const client = await clientFor(app, user, ws);
    await client.signIn();
    await prisma.workspaceMember.create({
      data: { workspaceId: ws, userId: user.id, role },
    });
    return client;
  }

  const mine = (client: TestClient, type?: string) =>
    prisma.notification.findMany({
      where: { workspaceId: ws, userId: client.user.id, ...(type ? { type } : {}) },
      orderBy: { createdAt: 'asc' },
    });

  const oauthTest = () =>
    owner.post(`/projects/crm/auth-profiles/${profileId}/oauth/test`);

  /** Runs the worker's email handler for one notification, with a fake sender. */
  const sendEmail = (notificationId: string) =>
    new NotificationEmailHandler(
      prisma,
      {
        provider: 'console',
        send: async (message) => {
          sent.push(message);
        },
      },
      app.get(ConfigService),
    ).run({
      operation: { workspaceId: ws },
      input: { notificationId },
    } as unknown as JobContext<{ notificationId: string }>);

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    useHs256Auth();
    process.env.OUTBOUND_ALLOW_PRIVATE = 'true';
    fake = await startOAuthServer({
      clientId: 'notify-client',
      clientSecret: CLIENT_SECRET,
      redirectUri: 'http://localhost:5173/oauth/callback',
    });
    app = await createTestApp();
    prisma = app.get(PrismaService);

    const user = newUser('notify-owner');
    const plain = await clientFor(app, user);
    await plain.signIn();
    const created = await plain
      .post('/workspaces')
      .send({ name: 'Notify team' })
      .expect(201);
    ws = workspaceSchema.parse(created.body).id;
    owner = await clientFor(app, user, ws);
    admin = await join('notify-admin', 'ADMIN');
    editor = await join('notify-editor', 'EDITOR');
    viewer = await join('notify-viewer', 'VIEWER');

    const project = await owner
      .post('/projects')
      .send({
        name: 'CRM',
        slug: 'crm',
        environment: { name: 'prod', baseUrl: 'http://127.0.0.1:9' },
      })
      .expect(201);
    projectId = project.body.id as string;
    const profile = await owner
      .post('/projects/crm/auth-profiles')
      .send({
        name: 'Salesforce',
        type: 'OAUTH2',
        secret: CLIENT_SECRET,
        config: {
          grant: 'client_credentials',
          tokenUrl: `http://localhost:${fake.port}/token`,
          clientId: 'notify-client',
          scopes: ['read'],
        },
      })
      .expect(201);
    profileId = profile.body.id as string;
  });

  afterEach(() => fake.override(null));

  afterAll(async () => {
    await app.close();
    await fake.close();
  });

  describe('OAuth connection errors', () => {
    it('tells each admin once when a working connection breaks, never the token', async () => {
      expect((await oauthTest()).body.oauth.status).toBe('CONNECTED');
      fake.override(() => ({
        status: 401,
        body: { error: 'invalid_client', error_description: `bad ${CLIENT_SECRET}` },
      }));
      await oauthTest();

      for (const client of [owner, admin]) {
        const rows = await mine(client, 'oauth.connection_error');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          title: 'OAuth connection “Salesforce” broke',
          link: '/projects/crm/credentials',
          targetId: profileId,
        });
        expect(JSON.stringify(rows[0])).not.toContain(CLIENT_SECRET);
        expect(JSON.stringify(rows[0])).not.toContain('invalid_client');
      }
      expect(await mine(editor, 'oauth.connection_error')).toHaveLength(0);
      expect(await mine(viewer, 'oauth.connection_error')).toHaveLength(0);

      // Email is on by default for this type: one email job per admin.
      const ids = (
        await prisma.notification.findMany({
          where: { workspaceId: ws, type: 'oauth.connection_error' },
          select: { id: true },
        })
      ).map((row) => row.id);
      const jobs = await prisma.operation.findMany({
        where: { workspaceId: ws, jobType: ALERT_JOB },
      });
      expect(
        jobs
          .map((job) => (job.input as { notificationId: string }).notificationId)
          .sort(),
      ).toEqual(ids.sort());
      expect(jobs.every((job) => job.createdById === null)).toBe(true);

      // Failing again while broken (forced Test) tells nobody again.
      await oauthTest();
      expect(await mine(owner, 'oauth.connection_error')).toHaveLength(1);
    });

    it('adds nothing within the same hour, and one per admin the next hour', async () => {
      const notifications = app.get(NotificationsService);
      const event = {
        type: 'oauth.connection_error' as const,
        workspaceId: ws,
        profileId,
        profileName: 'Salesforce',
        projectSlug: 'crm',
      };
      const at = new Date('2030-01-01T10:05:00Z');
      const emit = (now: Date) =>
        prisma.$transaction((tx) => notifications.emit(tx, event, now));
      expect(await emit(at)).toBe(2);
      expect(await emit(new Date('2030-01-01T10:59:00Z'))).toBe(0);
      expect(await emit(new Date('2030-01-01T11:00:00Z'))).toBe(2);
    });
  });

  describe('alert emails', () => {
    const latest = async (client: TestClient) =>
      (await mine(client, 'oauth.connection_error'))[0]!;

    it('sends one email with a link into the right workspace', async () => {
      const notification = await latest(owner);
      await expect(sendEmail(notification.id)).resolves.toEqual({ sent: true });
      const email = sent.at(-1)!;
      expect(email.to).toBe(owner.user.email);
      expect(email.text).toContain(`/projects/crm/credentials?workspace=${ws}`);
      expect(email.text).not.toContain(CLIENT_SECRET);
      // A retry after success sends nothing.
      await expect(sendEmail(notification.id)).resolves.toEqual({ sent: false });
    });

    it('stops at once when email is turned off, and after a demotion', async () => {
      const notification = await latest(admin);
      await admin
        .put('/notification-preferences/oauth.connection_error')
        .send({ email: false })
        .expect(200);
      await expect(sendEmail(notification.id)).resolves.toEqual({ sent: false });

      await admin
        .put('/notification-preferences/oauth.connection_error')
        .send({ email: true })
        .expect(200);
      await prisma.workspaceMember.update({
        where: { workspaceId_userId: { workspaceId: ws, userId: admin.user.id } },
        data: { role: 'EDITOR' },
      });
      await expect(sendEmail(notification.id)).resolves.toEqual({ sent: false });
      await prisma.workspaceMember.update({
        where: { workspaceId_userId: { workspaceId: ws, userId: admin.user.id } },
        data: { role: 'ADMIN' },
      });
      await expect(sendEmail(notification.id)).resolves.toEqual({ sent: true });
    });
  });

  describe('API keys about to expire', () => {
    const key = (overrides: Record<string, unknown> = {}) =>
      prisma.apiKey.create({
        data: {
          workspaceId: ws,
          createdById: editor.user.id,
          name: `bot-${randomBytes(2).toString('hex')}`,
          publicId: randomBytes(8).toString('hex'),
          secretHash: randomBytes(16).toString('hex'),
          pepperVersion: 1,
          capabilities: ['mcp:tools:list'],
          ...overrides,
        },
      });
    const about = (client: TestClient, keyId: string) =>
      prisma.notification.findMany({
        where: { workspaceId: ws, userId: client.user.id, targetId: keyId },
        orderBy: { createdAt: 'asc' },
      });
    const scan = (now: Date) => app.get(NotificationScanService).scan(now);

    it('warns the creator a week out and again inside the last day, never twice', async () => {
      const now = new Date();
      const expiring = await key({ expiresAt: new Date(now.getTime() + 3 * DAY) });
      await scan(now);
      await scan(new Date(now.getTime() + HOUR));
      let rows = await about(editor, expiring.id);
      expect(rows.map((row) => row.title)).toEqual([
        `API key “${expiring.name}” expires in 3 days`,
      ]);
      expect(await about(owner, expiring.id)).toHaveLength(0);

      await scan(new Date(now.getTime() + 2.5 * DAY));
      rows = await about(editor, expiring.id);
      expect(rows.map((row) => row.dedupeKey.split(':').at(-1))).toEqual(['7d', '1d']);

      // Extending the key warns again for the new date.
      await prisma.apiKey.update({
        where: { id: expiring.id },
        data: { expiresAt: new Date(now.getTime() + 6 * DAY) },
      });
      await scan(new Date(now.getTime() + 2.5 * DAY));
      expect(await about(editor, expiring.id)).toHaveLength(3);
    });

    it('skips revoked keys and the old half of a rotation', async () => {
      const now = new Date();
      const revoked = await key({
        expiresAt: new Date(now.getTime() + 2 * DAY),
        revokedAt: now,
      });
      const rotated = await key({
        expiresAt: new Date(now.getTime() + DAY / 2),
        rotatedToId: randomUUID(),
      });
      await scan(now);
      expect(await about(editor, revoked.id)).toHaveLength(0);
      expect(await about(editor, rotated.id)).toHaveLength(0);
    });

    it('tells the admins when the creator can no longer own keys', async () => {
      const now = new Date();
      const orphan = await key({
        createdById: viewer.user.id,
        expiresAt: new Date(now.getTime() + 2 * DAY),
      });
      await scan(now);
      expect(await about(viewer, orphan.id)).toHaveLength(0);
      expect(await about(owner, orphan.id)).toHaveLength(1);
      expect(await about(admin, orphan.id)).toHaveLength(1);
    });
  });

  describe('error-rate spikes', () => {
    const seed = async (project: string, calls: number, errors: number) =>
      prisma.toolInvocation.createMany({
        data: Array.from({ length: calls }, (_, index) => ({
          id: randomUUID(),
          workspaceId: ws,
          projectId: project,
          toolNameSnapshot: 'crm_lookup',
          caller: 'MCP' as const,
          ok: index >= errors,
          errorCode: index < errors ? 'UPSTREAM_ERROR' : null,
          durationMs: 10,
        })),
      });
    const newProject = async (slug: string) =>
      (
        await owner
          .post('/projects')
          .send({
            name: slug,
            slug,
            environment: { name: 'prod', baseUrl: 'http://127.0.0.1:9' },
          })
          .expect(201)
      ).body.id as string;
    const spikesFor = (target: string) =>
      prisma.notification.findMany({
        where: { workspaceId: ws, type: 'activity.error_rate_spike', targetId: target },
      });

    it('alerts people who can fix tools, and only for real spikes in live projects', async () => {
      const quiet = await newProject('quiet');
      const trashed = await newProject('trashed');
      await seed(projectId, 24, 8);
      await seed(quiet, 40, 3);
      await seed(trashed, 30, 30);
      await prisma.project.updateMany({
        where: { id: trashed, workspaceId: ws },
        data: { deletedAt: new Date() },
      });
      await app.get(NotificationScanService).scan();

      const rows = await spikesFor(projectId);
      expect(rows.map((row) => row.userId).sort()).toEqual(
        [owner.user.id, admin.user.id, editor.user.id].sort(),
      );
      expect(rows[0]!.body).toContain('8 of 24 calls (33%)');
      expect(rows[0]!.link).toBe('/projects/crm/activity');
      expect(await spikesFor(quiet)).toHaveLength(0);
      expect(await spikesFor(trashed)).toHaveLength(0);
    });
  });

  describe('inbox and preferences', () => {
    it('lists, counts and marks only the caller’s own notifications', async () => {
      const list = pageSchema(notificationSchema).parse(
        (await owner.get('/notifications?limit=50').expect(200)).body,
      );
      expect(list.items.length).toBeGreaterThan(0);
      expect(
        (await owner.get('/notifications/unread-count').expect(200)).body.count,
      ).toBe(list.items.length);

      const first = list.items[0]!;
      await owner.post(`/notifications/${first.id}/read`).expect(204);
      await owner.post(`/notifications/${first.id}/read`).expect(204);
      await admin.post(`/notifications/${first.id}/read`).expect(404);
      await owner.post('/notifications/not-a-uuid/read').expect(404);
      expect(
        (await owner.get('/notifications/unread-count').expect(200)).body.count,
      ).toBe(list.items.length - 1);

      await owner.post('/notifications/read-all').expect(204);
      expect(
        (await owner.get('/notifications/unread-count').expect(200)).body.count,
      ).toBe(0);
      expect(
        (await admin.get('/notifications/unread-count').expect(200)).body.count,
      ).toBeGreaterThan(0);
      expect((await viewer.get('/notifications').expect(200)).body.items).toEqual([]);
    });

    it('keeps an email choice per type with defaults', async () => {
      const prefs = notificationPreferencesSchema.parse(
        (await viewer.get('/notification-preferences').expect(200)).body,
      );
      expect(prefs.emailAvailable).toBe(true);
      expect(
        Object.fromEntries(prefs.items.map((item) => [item.type, item.email])),
      ).toEqual({
        'oauth.connection_error': true,
        'apikey.expiring': true,
        'activity.error_rate_spike': false,
        'enrichment.ready': false,
      });
      const updated = await viewer
        .put('/notification-preferences/activity.error_rate_spike')
        .send({ email: true })
        .expect(200);
      expect(
        updated.body.items.find(
          (item: { type: string }) => item.type === 'activity.error_rate_spike',
        ).email,
      ).toBe(true);
      await viewer
        .put('/notification-preferences/nope')
        .send({ email: true })
        .expect(404);
      await viewer
        .put('/notification-preferences/apikey.expiring')
        .send({ email: true, inApp: false })
        .expect(400);
    });

    it('deletes a removed member’s notifications', async () => {
      expect((await mine(admin)).length).toBeGreaterThan(0);
      await owner.delete(`/workspaces/${ws}/members/${admin.user.id}`).expect(204);
      expect(await mine(admin)).toHaveLength(0);
    });
  });
});
