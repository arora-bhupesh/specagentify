import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  auditEventSchema,
  createdApiKeySchema,
  memberListSchema,
  pageSchema,
  workspaceSchema,
} from '@specagentify/shared';
import request from 'supertest';
import { ApiKeyAuthService } from '../../src/api-keys/api-key-auth.service';
import { SENSITIVE_VALUE } from '../../src/common/redaction';
import { WorkspacePurgeService } from '../../src/jobs/workspace-purge.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import type { StorageService } from '../../src/storage/storage.service';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { MemoryStorage } from './memory-storage';
import { createTestApp } from './test-app';

const DAY = 86_400_000;
const SECRET = 'members-export-secret-ZZZZZZZZZZ';

describe('Team workspaces, members, MFA and lifecycle (S18)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let keyAuth: ApiKeyAuthService;

  beforeAll(async () => {
    useHs256Auth();
    app = await createTestApp();
    prisma = app.get(PrismaService);
    keyAuth = app.get(ApiKeyAuthService);
  });

  afterAll(async () => {
    await keyAuth.flushPending();
    await app.close();
  });

  /** A signed-in owner of a fresh team workspace (client bound to it). */
  async function team(label: string, claims: Record<string, unknown> = {}) {
    const user = newUser(label);
    const plain = await clientFor(app, user, null, claims);
    await plain.signIn();
    const res = await plain
      .post('/workspaces')
      .send({ name: `${label} team` })
      .expect(201);
    const workspace = workspaceSchema.parse(res.body);
    expect(workspace).toMatchObject({ role: 'OWNER', personal: false });
    return {
      ws: workspace.id,
      owner: await clientFor(app, user, workspace.id, claims),
    };
  }

  async function join(
    ws: string,
    label: string,
    role: 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER',
  ) {
    const user = newUser(label);
    const client = await clientFor(app, user, ws);
    await client.signIn();
    await prisma.workspaceMember.create({
      data: { workspaceId: ws, userId: user.id, role },
    });
    return client;
  }

  async function auditActions(
    owner: TestClient,
    ws: string,
    query = '',
  ): Promise<string[]> {
    const res = await owner
      .get(`/workspaces/${ws}/audit?limit=100${query}`)
      .expect(200);
    return pageSchema(auditEventSchema)
      .parse(res.body)
      .items.map((e) => e.action);
  }

  const whoami = (key: string) =>
    request(app.getHttpServer())
      .get('/api/agent/whoami')
      .set('Authorization', `Bearer ${key}`);

  async function projectAndKey(owner: TestClient, member: TestClient, slug: string) {
    const project = await owner
      .post('/projects')
      .send({
        name: slug,
        slug,
        environment: { name: 'prod', baseUrl: 'https://api.example.com' },
      })
      .expect(201);
    const res = await member
      .post('/api-keys')
      .send({
        name: `${slug} key`,
        projects: [{ projectId: project.body.id as string }],
      })
      .expect(201);
    return createdApiKeySchema.parse(res.body);
  }

  it('creates a team workspace, audited in that workspace', async () => {
    const { ws, owner } = await team('creator');
    const list = await owner.get('/workspaces', null).expect(200);
    expect(list.body.items.map((w: { id: string }) => w.id)).toContain(ws);
    expect(await auditActions(owner, ws)).toContain('workspace.created');
  });

  it('keeps personal workspaces personal', async () => {
    const client = await clientFor(app, newUser('solo'));
    const personal = await client.signIn();
    await client
      .post(`/workspaces/${personal}/invites`)
      .send({ email: 'x@example.com', role: 'EDITOR' })
      .expect(409)
      .expect((res) => expect(res.body.code).toBe('PERSONAL_WORKSPACE'));
    await client
      .delete(`/workspaces/${personal}`)
      .send({ confirmName: 'anything' })
      .expect(409);
  });

  it('enforces who may change whom, and never leaves zero owners', async () => {
    const { ws, owner } = await team('rules');
    const admin = await join(ws, 'rules-admin', 'ADMIN');
    const editor = await join(ws, 'rules-editor', 'EDITOR');
    const viewer = await join(ws, 'rules-viewer', 'VIEWER');

    const members = memberListSchema.parse(
      (await viewer.get(`/workspaces/${ws}/members`).expect(200)).body,
    );
    expect(members.items).toHaveLength(4);
    expect(members.items.find((m) => m.you)?.userId).toBe(viewer.user.id);

    await viewer
      .patch(`/workspaces/${ws}/members/${editor.user.id}`)
      .send({ role: 'ADMIN' })
      .expect(403);
    await admin
      .patch(`/workspaces/${ws}/members/${editor.user.id}`)
      .send({ role: 'OWNER' })
      .expect(403);
    await admin
      .patch(`/workspaces/${ws}/members/${owner.user.id}`)
      .send({ role: 'ADMIN' })
      .expect(403);
    await admin.delete(`/workspaces/${ws}/members/${owner.user.id}`).expect(403);
    await admin
      .patch(`/workspaces/${ws}/members/${editor.user.id}`)
      .send({ role: 'VIEWER' })
      .expect(200);
    await viewer.delete(`/workspaces/${ws}/members/${editor.user.id}`).expect(403);

    await owner
      .patch(`/workspaces/${ws}/members/${owner.user.id}`)
      .send({ role: 'ADMIN' })
      .expect(409)
      .expect((res) => expect(res.body.code).toBe('LAST_OWNER'));
    await owner.delete(`/workspaces/${ws}/members/${owner.user.id}`).expect(409);
    await owner
      .patch(`/workspaces/${ws}/members/not-a-uuid`)
      .send({ role: 'ADMIN' })
      .expect(404);

    // Transfer: promote, then step down.
    await owner
      .patch(`/workspaces/${ws}/members/${admin.user.id}`)
      .send({ role: 'OWNER' })
      .expect(200);
    await owner
      .patch(`/workspaces/${ws}/members/${owner.user.id}`)
      .send({ role: 'ADMIN' })
      .expect(200);

    // Anyone may leave.
    await viewer.delete(`/workspaces/${ws}/members/${viewer.user.id}`).expect(204);
    await viewer.get('/projects').expect(404);

    const actions = await auditActions(admin, ws);
    expect(actions).toEqual(
      expect.arrayContaining(['member.role_changed', 'member.left']),
    );
  });

  it('two owners demoting each other at once leaves exactly one owner', async () => {
    const { ws, owner } = await team('race');
    const second = await join(ws, 'race-second', 'OWNER');
    const results = await Promise.all([
      owner
        .patch(`/workspaces/${ws}/members/${second.user.id}`)
        .send({ role: 'ADMIN' }),
      second
        .patch(`/workspaces/${ws}/members/${owner.user.id}`)
        .send({ role: 'ADMIN' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
    expect(
      await prisma.workspaceMember.count({ where: { workspaceId: ws, role: 'OWNER' } }),
    ).toBe(1);
  });

  it('removal revokes the member’s keys and access on the next request', async () => {
    const { ws, owner } = await team('removal');
    const editor = await join(ws, 'removal-editor', 'EDITOR');
    const created = await projectAndKey(owner, editor, 'removal-api');
    await whoami(created.key).expect(200);

    await owner.delete(`/workspaces/${ws}/members/${editor.user.id}`).expect(204);
    await whoami(created.key).expect(401);
    await editor.get('/projects').expect(404);
    const key = await prisma.apiKey.findFirstOrThrow({
      where: { id: created.apiKey.id },
    });
    expect(key.revokedAt).not.toBeNull();
    expect(await auditActions(owner, ws)).toEqual(
      expect.arrayContaining(['member.removed', 'apikey.revoked']),
    );
  });

  it('demotion to viewer revokes keys for good', async () => {
    const { ws, owner } = await team('demote');
    const editor = await join(ws, 'demote-editor', 'EDITOR');
    const created = await projectAndKey(owner, editor, 'demote-api');
    await owner
      .patch(`/workspaces/${ws}/members/${editor.user.id}`)
      .send({ role: 'VIEWER' })
      .expect(200);
    await owner
      .patch(`/workspaces/${ws}/members/${editor.user.id}`)
      .send({ role: 'EDITOR' })
      .expect(200);
    await whoami(created.key).expect(401);
  });

  it('revokes invites the inviter can no longer send', async () => {
    const { ws, owner } = await team('inviter');
    const admin = await join(ws, 'inviter-admin', 'ADMIN');
    const second = await join(ws, 'inviter-owner2', 'OWNER');
    const byAdmin = await admin
      .post(`/workspaces/${ws}/invites`)
      .send({ email: 'alt@example.com', role: 'ADMIN' })
      .expect(201);
    const ownerInvite = await second
      .post(`/workspaces/${ws}/invites`)
      .send({ email: 'boss@example.com', role: 'OWNER' })
      .expect(201);
    const editorInvite = await second
      .post(`/workspaces/${ws}/invites`)
      .send({ email: 'dev@example.com', role: 'EDITOR' })
      .expect(201);

    await owner.delete(`/workspaces/${ws}/members/${admin.user.id}`).expect(204);
    await owner
      .patch(`/workspaces/${ws}/members/${second.user.id}`)
      .send({ role: 'ADMIN' })
      .expect(200);

    const revoked = async (id: string) =>
      (
        await prisma.workspaceInvite.findFirstOrThrow({
          where: { id, workspaceId: ws },
        })
      ).revokedAt;
    expect(await revoked(byAdmin.body.invite.id)).not.toBeNull();
    expect(await revoked(ownerInvite.body.invite.id)).not.toBeNull();
    expect(await revoked(editorInvite.body.invite.id)).toBeNull();
    expect(await auditActions(owner, ws, '&action=invite.revoked')).toHaveLength(2);
  });

  describe('MFA policy', () => {
    it('can only be turned on from an aal2 session, then blocks aal1 sessions', async () => {
      const { ws, owner } = await team('mfa', { aal: 'aal1' });
      const version = (
        await owner.get('/workspaces', null).expect(200)
      ).body.items.find((w: { id: string }) => w.id === ws).version as number;
      await owner
        .patch(`/workspaces/${ws}`)
        .send({ version, settings: { requireMfa: true } })
        .expect(403)
        .expect((res) => expect(res.body.code).toBe('MFA_REQUIRED'));

      const strong = await clientFor(app, owner.user, ws, { aal: 'aal2' });
      const updated = await strong
        .patch(`/workspaces/${ws}`)
        .send({ version, settings: { requireMfa: true } })
        .expect(200);
      expect(updated.body.settings.requireMfa).toBe(true);

      await owner
        .get('/projects')
        .expect(403)
        .expect((res) => expect(res.body.code).toBe('MFA_REQUIRED'));
      // Header-less: the remembered workspace is checked too.
      await strong.post(`/workspaces/${ws}/activate`).expect(204);
      await owner.get('/projects', null).expect(403);
      // Still able to sign in, switch and enrol.
      const me = await owner.get('/auth/me', null).expect(200);
      expect(me.body.aal).toBe('aal1');
      await strong.get('/projects').expect(200);
    });
  });

  describe('lifecycle', () => {
    it('exports configuration without secrets', async () => {
      const { ws, owner } = await team('export');
      await owner
        .post('/projects')
        .send({
          name: 'Shop',
          slug: 'shop',
          environment: { name: 'prod', baseUrl: 'https://shop.example.com' },
        })
        .expect(201);
      await owner
        .post('/projects/shop/auth-profiles')
        .send({ name: 'Shop token', type: 'BEARER', config: {}, secret: SECRET })
        .expect(201);

      const res = await owner
        .post(`/workspaces/${ws}/export`)
        .buffer(true)
        .parse((response, done) => {
          let body = '';
          response.on('data', (chunk: Buffer) => (body += chunk.toString()));
          response.on('end', () => done(null, body));
        })
        .expect(200);
      const text = res.body as string;
      const parsed = JSON.parse(text);
      expect(parsed.projects[0]).toMatchObject({ slug: 'shop' });
      expect(parsed.projects[0].authProfiles[0]).toMatchObject({
        name: 'Shop token',
        type: 'BEARER',
      });
      expect(text).not.toContain(SECRET);
      expect(text).not.toMatch(/secretSealed|secretHint|secretHash|tokenHash/);
      for (const pattern of SENSITIVE_VALUE) expect(text).not.toMatch(pattern);
      expect(await auditActions(owner, ws)).toContain('workspace.exported');
    });

    it('delete needs the name, then revokes everything at once; purge removes it later', async () => {
      const { ws, owner } = await team('doomed');
      const editor = await join(ws, 'doomed-editor', 'EDITOR');
      const created = await projectAndKey(owner, editor, 'doomed-api');
      await owner
        .post('/projects/doomed-api/auth-profiles')
        .send({ name: 'Token', type: 'BEARER', config: {}, secret: SECRET })
        .expect(201);
      // A connected OAuth credential with an open sign-in (S08).
      const oauth = await owner
        .post('/projects/doomed-api/auth-profiles')
        .send({
          name: 'OAuth',
          type: 'OAUTH2',
          isActive: false,
          config: {
            grant: 'authorization_code',
            tokenUrl: 'https://auth.example.com/token',
            authorizationUrl: 'https://auth.example.com/authorize',
            clientId: 'doomed',
          },
        })
        .expect(201);
      await prisma.upstreamOAuthState.updateMany({
        where: { workspaceId: ws, profileId: oauth.body.id },
        data: {
          status: 'CONNECTED',
          accessTokenSealed: 'sealed-a',
          refreshTokenSealed: 'sealed-r',
        },
      });
      await prisma.oAuthAuthorizationRequest.create({
        data: {
          id: randomUUID(),
          stateHash: `doomed-${randomUUID()}`,
          workspaceId: ws,
          profileId: oauth.body.id,
          userId: owner.user.id,
          codeVerifierSealed: 'sealed-v',
          configBinding: 'x',
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      const invite = await owner
        .post(`/workspaces/${ws}/invites`)
        .send({ email: 'late@example.com', role: 'EDITOR' })
        .expect(201);
      const queued = await prisma.operation.findFirstOrThrow({
        where: { workspaceId: ws, status: 'QUEUED' },
      });

      await owner
        .delete(`/workspaces/${ws}`)
        .send({ confirmName: 'wrong' })
        .expect(400);
      await editor
        .delete(`/workspaces/${ws}`)
        .send({ confirmName: 'doomed team' })
        .expect(403);
      await owner
        .delete(`/workspaces/${ws}`)
        .send({ confirmName: 'doomed team' })
        .expect(204);

      await whoami(created.key).expect(401);
      await owner.get('/projects').expect(404);
      const list = await owner.get('/workspaces', null).expect(200);
      expect(list.body.items.map((w: { id: string }) => w.id)).not.toContain(ws);
      const profile = await prisma.upstreamAuthProfile.findFirstOrThrow({
        where: { workspaceId: ws, type: 'BEARER' },
      });
      expect(
        await prisma.upstreamOAuthState.findFirstOrThrow({
          where: { workspaceId: ws, profileId: oauth.body.id },
        }),
      ).toMatchObject({
        status: 'DISCONNECTED',
        accessTokenSealed: null,
        refreshTokenSealed: null,
      });
      expect(
        await prisma.oAuthAuthorizationRequest.count({ where: { workspaceId: ws } }),
      ).toBe(0);
      expect(profile).toMatchObject({
        secretSealed: null,
        secretHint: null,
        isActive: false,
      });
      expect(
        (
          await prisma.workspaceInvite.findFirstOrThrow({
            where: { id: invite.body.invite.id, workspaceId: ws },
          })
        ).revokedAt,
      ).not.toBeNull();
      expect(
        (
          await prisma.operation.findFirstOrThrow({
            where: { id: queued.id, workspaceId: ws },
          })
        ).status,
      ).toBe('CANCELLED');

      // Purge after 30 days: S3 objects and rows go, audit rows stay.
      const storage = new MemoryStorage();
      await storage.putObject(`workspaces/${ws}/uploads/spec.json`, Buffer.from('{}'));
      await storage.putObject('workspaces/someone-else/keep.json', Buffer.from('{}'));
      const purge = new WorkspacePurgeService(
        prisma,
        storage as unknown as StorageService,
      );
      await purge.purge();
      expect(await prisma.workspace.findUnique({ where: { id: ws } })).not.toBeNull();
      await prisma.workspace.update({
        where: { id: ws },
        data: { deletedAt: new Date(Date.now() - 31 * DAY) },
      });
      const result = await purge.purge();
      expect(result.failed).toBe(0);
      expect(await prisma.workspace.findUnique({ where: { id: ws } })).toBeNull();
      expect([...storage.objects.keys()]).toEqual([
        'workspaces/someone-else/keep.json',
      ]);
      const audit = await prisma.auditEvent.findMany({ where: { workspaceId: ws } });
      expect(audit.map((a) => a.action)).toEqual(
        expect.arrayContaining([
          'workspace.deleted',
          'workspace.purged',
          'workspace.created',
        ]),
      );
    });
  });

  describe('audit log', () => {
    it('is for owners and admins, filters, pages and exports CSV', async () => {
      const { ws, owner } = await team('auditor');
      const editor = await join(ws, 'auditor-editor', 'EDITOR');
      await editor.get(`/workspaces/${ws}/audit`).expect(403);
      for (const email of ['a@example.com', 'b@example.com', 'c@example.com']) {
        await owner
          .post(`/workspaces/${ws}/invites`)
          .send({ email, role: 'VIEWER' })
          .expect(201);
      }

      const first = await owner
        .get(`/workspaces/${ws}/audit?action=invite.created&limit=2`)
        .expect(200);
      const page = pageSchema(auditEventSchema).parse(first.body);
      expect(page.items).toHaveLength(2);
      expect(page.items[0]!.actor).toEqual({
        type: 'user',
        id: owner.user.id,
        label: owner.user.email,
      });
      const second = await owner
        .get(
          `/workspaces/${ws}/audit?action=invite.created&limit=2&cursor=${page.nextCursor}`,
        )
        .expect(200);
      expect(second.body.items).toHaveLength(1);
      expect(second.body.nextCursor).toBeNull();

      const csv = await owner
        .get(`/workspaces/${ws}/audit/export?action=invite.created`)
        .expect(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      const lines = csv.text.trim().split('\r\n');
      expect(lines[0]).toMatch(/^time,action,actor_type/);
      expect(lines).toHaveLength(4);
      expect(await auditActions(owner, ws, '&action=audit.exported')).toHaveLength(1);

      const events = await owner.get('/auth/security-events', null).expect(200);
      expect(events.body.items.map((e: { action: string }) => e.action)).toContain(
        'invite.created',
      );
    });
  });
});
