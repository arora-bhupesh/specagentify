import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  apiKeySchema,
  apiKeyWhoamiSchema,
  createdApiKeySchema,
} from '@specagentify/shared';
import request, { type Response } from 'supertest';
import { ApiKeyAuthService } from '../../src/api-keys/api-key-auth.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { createTestApp } from './test-app';

const DAY = 86_400_000;

describe('Agent API keys', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let auth: ApiKeyAuthService;
  let owner: TestClient;
  let editor: TestClient;
  let viewer: TestClient;
  let ws: string;
  let projectId: string;
  let otherProjectId: string;
  let environmentId: string;
  let otherEnvironmentId: string;
  /** Every response except create/rotate, scanned for key material at the end. */
  const responses: Response[] = [];
  const keys: string[] = [];

  const track = async (req: Promise<Response>): Promise<Response> => {
    const res = await req;
    responses.push(res);
    return res;
  };
  const whoami = (key: string | undefined) => {
    const req = request(app.getHttpServer()).get('/api/agent/whoami');
    return track(key === undefined ? req : req.set('Authorization', `Bearer ${key}`));
  };
  const createKey = async (
    client: TestClient,
    body: object = { name: 'Agent', projects: [{ projectId }] },
  ) => {
    const res = await client.post('/api-keys').send(body).expect(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const created = createdApiKeySchema.parse(res.body);
    keys.push(created.key);
    return created;
  };

  beforeAll(async () => {
    useHs256Auth();
    app = await createTestApp();
    prisma = app.get(PrismaService);
    auth = app.get(ApiKeyAuthService);
    owner = await clientFor(app, newUser('keys-owner'));
    ws = await owner.signIn();
    owner = await clientFor(app, owner.user, ws);
    for (const [label, role] of [
      ['keys-editor', 'EDITOR'],
      ['keys-viewer', 'VIEWER'],
    ] as const) {
      const user = newUser(label);
      const client = await clientFor(app, user, ws);
      await client.signIn();
      await prisma.workspaceMember.create({
        data: { workspaceId: ws, userId: user.id, role },
      });
      if (role === 'EDITOR') editor = client;
      else viewer = client;
    }
    const project = await owner
      .post('/projects')
      .send({
        name: 'Agents',
        slug: 'agents',
        environment: { name: 'prod', baseUrl: 'https://api.example.com' },
      })
      .expect(201);
    projectId = project.body.id;
    environmentId = project.body.environments[0].id;
    const other = await owner
      .post('/projects')
      .send({
        name: 'Other',
        slug: 'other',
        environment: { name: 'staging', baseUrl: 'https://staging.example.com' },
      })
      .expect(201);
    otherProjectId = other.body.id;
    otherEnvironmentId = other.body.environments[0].id;
  });

  afterAll(async () => {
    await auth.flushPending();
    await app.close();
  });

  describe('create', () => {
    it('returns the full key once, then only an identifier', async () => {
      const { apiKey, key } = await createKey(owner, {
        name: 'Prod agent',
        projects: [{ projectId, environmentId }],
      });
      expect(key).toMatch(/^sa_test_[0-9A-Za-z]{12}_[0-9A-Za-z]{43}_[0-9A-Za-z]{6}$/);
      expect(apiKey).toMatchObject({
        name: 'Prod agent',
        status: 'active',
        capabilities: ['mcp:tools:list', 'mcp:tools:call:read'],
        displayKey: `sa_test_${apiKey.publicId}_…`,
        projects: [
          {
            projectId,
            projectSlug: 'agents',
            projectName: 'Agents',
            environmentId,
            environmentName: 'prod',
            toolsets: null,
          },
        ],
      });
      // Default expiry: 90 days.
      const expires = new Date(apiKey.expiresAt!).getTime();
      expect(Math.abs(expires - (Date.now() + 90 * DAY))).toBeLessThan(60_000);

      const list = await track(owner.get('/api-keys').expect(200));
      const listed = list.body.items.find((k: { id: string }) => k.id === apiKey.id);
      expect(apiKeySchema.parse(listed)).toMatchObject({ publicId: apiKey.publicId });
      expect(JSON.stringify(list.body)).not.toContain(key);
    });

    it('stores only an HMAC of the secret', async () => {
      const { apiKey, key } = await createKey(owner);
      const row = await prisma.apiKey.findUniqueOrThrow({ where: { id: apiKey.id } });
      const secret = key.split('_')[3]!;
      expect(row.secretHash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(row)).not.toContain(secret);
    });

    it('rejects keys in the name and unknown fields', async () => {
      for (const body of [
        { name: 'sa_live_abc', projects: [{ projectId }] },
        { name: 'Bearer abc', projects: [{ projectId }] },
        { name: 'x', projects: [] },
        { name: 'x', projects: [{ projectId }, { projectId }] },
        { name: 'x', projects: [{ projectId }], ipAllowlist: ['10.0.0.0/8'] },
      ]) {
        await track(owner.post('/api-keys').send(body).expect(400));
      }
    });

    it('checks projects and environments', async () => {
      const notFound = [
        {
          name: 'x',
          projects: [{ projectId: '00000000-0000-4000-8000-000000000000' }],
        },
        // Environment of another project.
        { name: 'x', projects: [{ projectId, environmentId: otherEnvironmentId }] },
      ];
      for (const body of notFound) {
        const res = await track(owner.post('/api-keys').send(body));
        expect(res.status).toBe(404);
      }
    });

    it('enforces expiry rules', async () => {
      const inYears = new Date(Date.now() + 400 * DAY).toISOString();
      const past = new Date(Date.now() - DAY).toISOString();
      for (const expiresAt of [inYears, past]) {
        const res = await track(
          owner
            .post('/api-keys')
            .send({ name: 'x', projects: [{ projectId }], expiresAt }),
        );
        expect(res.status).toBe(400);
      }
      const never = await track(
        editor
          .post('/api-keys')
          .send({ name: 'x', projects: [{ projectId }], expiresAt: null }),
      );
      expect(never.status).toBe(403);
      const ownerNever = await createKey(owner, {
        name: 'Forever',
        projects: [{ projectId }],
        expiresAt: null,
      });
      expect(ownerNever.apiKey.expiresAt).toBeNull();
    });
  });

  describe('whoami', () => {
    it('accepts a valid key and reports its scope', async () => {
      const { apiKey, key } = await createKey(owner, {
        name: 'Scoped',
        projects: [{ projectId, environmentId }, { projectId: otherProjectId }],
        capabilities: ['mcp:tools:list'],
      });
      const res = await whoami(key);
      expect(res.status).toBe(200);
      expect(apiKeyWhoamiSchema.parse(res.body)).toEqual({
        keyId: apiKey.id,
        name: 'Scoped',
        workspaceId: ws,
        projects: expect.arrayContaining([
          { projectId, environmentId, toolsetIds: null },
          { projectId: otherProjectId, environmentId: null, toolsetIds: null },
        ]),
        capabilities: ['mcp:tools:list'],
        expiresAt: apiKey.expiresAt,
      });
    });

    it('refuses missing, malformed and wrong keys with one generic 401', async () => {
      const { apiKey, key } = await createKey(owner);
      const [, , publicId] = key.split('_');
      const typo = key.slice(0, -1) + (key.endsWith('a') ? 'b' : 'a');
      const fakeSecret = `sa_test_${publicId}_${'A'.repeat(43)}_AAAAAA`;
      const session = `Bearer ${owner.user.id}`;
      for (const candidate of [undefined, 'nope', typo, fakeSecret, session]) {
        const res = await whoami(candidate);
        expect(res.status).toBe(401);
        expect(res.body.code).toBe('API_KEY_INVALID');
        expect(res.headers['www-authenticate']).toContain('Bearer');
      }
      // A user session can't call agent routes either.
      const asUser = await track(owner.get('/agent/whoami'));
      expect(asUser.status).toBe(401);

      // A well-formed key whose stored hash doesn't match.
      await prisma.apiKey.updateMany({
        where: { id: apiKey.id, workspaceId: ws },
        data: { secretHash: '0'.repeat(64) },
      });
      expect((await whoami(key)).status).toBe(401);
    });

    it('stops working as soon as the key is revoked', async () => {
      const { apiKey, key } = await createKey(owner);
      expect((await whoami(key)).status).toBe(200);
      const revoked = await track(
        owner.post(`/api-keys/${apiKey.id}/revoke`).expect(200),
      );
      expect(revoked.body.status).toBe('revoked');
      expect((await whoami(key)).status).toBe(401);
      // Revoking twice is harmless.
      await track(owner.post(`/api-keys/${apiKey.id}/revoke`).expect(200));
    });

    it('refuses expired keys', async () => {
      const { apiKey, key } = await createKey(owner);
      await prisma.apiKey.updateMany({
        where: { id: apiKey.id, workspaceId: ws },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      expect((await whoami(key)).status).toBe(401);
      const list = await track(owner.get('/api-keys').expect(200));
      expect(
        list.body.items.find((k: { id: string }) => k.id === apiKey.id).status,
      ).toBe('expired');
    });

    it('cannot be used on user routes', async () => {
      const { key } = await createKey(owner);
      const res = await track(
        request(app.getHttpServer())
          .get('/api/projects')
          .set('Authorization', `Bearer ${key}`)
          .set('X-Workspace-Id', ws),
      );
      expect(res.status).toBe(401);
    });

    it('records last use at most once a minute', async () => {
      const { apiKey, key } = await createKey(owner);
      await whoami(key);
      await auth.flushPending();
      const first = await prisma.apiKey.findUniqueOrThrow({ where: { id: apiKey.id } });
      expect(first.lastUsedAt).not.toBeNull();
      await whoami(key);
      await auth.flushPending();
      const second = await prisma.apiKey.findUniqueOrThrow({
        where: { id: apiKey.id },
      });
      expect(second.lastUsedAt).toEqual(first.lastUsedAt);
    });

    it('drops deleted projects and refuses when none are left', async () => {
      const temp = await owner
        .post('/projects')
        .send({ name: 'Temp', slug: 'temp' })
        .expect(201);
      const both = await createKey(owner, {
        name: 'Both',
        projects: [{ projectId }, { projectId: temp.body.id }],
      });
      const only = await createKey(owner, {
        name: 'Only temp',
        projects: [{ projectId: temp.body.id }],
      });
      await owner.delete('/projects/temp').expect(200);
      const res = await whoami(both.key);
      expect(res.status).toBe(200);
      expect(res.body.projects).toEqual([
        { projectId, environmentId: null, toolsetIds: null },
      ]);
      expect((await whoami(only.key)).status).toBe(401);
    });

    it("stops working when the creator can't hold keys any more", async () => {
      const user = newUser('keys-demoted');
      const client = await clientFor(app, user, ws);
      await client.signIn();
      await prisma.workspaceMember.create({
        data: { workspaceId: ws, userId: user.id, role: 'EDITOR' },
      });
      const { key } = await createKey(client);
      expect((await whoami(key)).status).toBe(200);
      await prisma.workspaceMember.updateMany({
        where: { workspaceId: ws, userId: user.id },
        data: { role: 'VIEWER' },
      });
      expect((await whoami(key)).status).toBe(401);
    });
  });

  describe('rotate', () => {
    it('issues a successor and keeps the old key for 24 hours', async () => {
      const original = await createKey(owner, {
        name: 'Rotating',
        projects: [{ projectId, environmentId }],
        capabilities: ['mcp:tools:list', 'mcp:tools:call:write'],
      });
      const res = await owner
        .post(`/api-keys/${original.apiKey.id}/rotate`)
        .expect(201);
      expect(res.headers['cache-control']).toBe('no-store');
      const successor = createdApiKeySchema.parse(res.body);
      keys.push(successor.key);
      expect(successor.key).not.toBe(original.key);
      expect(successor.apiKey).toMatchObject({
        name: 'Rotating',
        status: 'active',
        capabilities: ['mcp:tools:list', 'mcp:tools:call:write'],
        projects: [expect.objectContaining({ projectId, environmentId })],
      });

      expect((await whoami(original.key)).status).toBe(200);
      expect((await whoami(successor.key)).status).toBe(200);
      const old = await prisma.apiKey.findUniqueOrThrow({
        where: { id: original.apiKey.id },
      });
      expect(old.rotatedToId).toBe(successor.apiKey.id);
      expect(old.expiresAt!.getTime()).toBeLessThanOrEqual(Date.now() + DAY + 1000);

      // Only once.
      const again = await track(owner.post(`/api-keys/${original.apiKey.id}/rotate`));
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('API_KEY_NOT_ROTATABLE');
    });

    it('refuses revoked keys', async () => {
      const { apiKey } = await createKey(owner);
      await owner.post(`/api-keys/${apiKey.id}/revoke`).expect(200);
      const res = await track(owner.post(`/api-keys/${apiKey.id}/rotate`));
      expect(res.status).toBe(409);
    });
  });

  describe('update and delete', () => {
    it('updates with optimistic concurrency and re-checks scope', async () => {
      const { apiKey } = await createKey(owner);
      const renamed = await track(
        owner.patch(`/api-keys/${apiKey.id}`).send({ version: 1, name: 'Renamed' }),
      );
      expect(renamed.status).toBe(200);
      expect(renamed.body).toMatchObject({
        name: 'Renamed',
        version: 2,
        expiresAt: apiKey.expiresAt,
      });

      const stale = await track(
        owner.patch(`/api-keys/${apiKey.id}`).send({ version: 1, name: 'Again' }),
      );
      expect(stale.status).toBe(409);
      expect(stale.body.details.current.name).toBe('Renamed');

      const badEnv = await track(
        owner.patch(`/api-keys/${apiKey.id}`).send({
          version: 2,
          projects: [{ projectId, environmentId: otherEnvironmentId }],
        }),
      );
      expect(badEnv.status).toBe(404);

      const moved = await track(
        owner.patch(`/api-keys/${apiKey.id}`).send({
          version: 2,
          projects: [{ projectId: otherProjectId, environmentId: otherEnvironmentId }],
        }),
      );
      expect(moved.status).toBe(200);
      expect(moved.body.projects).toEqual([
        expect.objectContaining({
          projectId: otherProjectId,
          environmentId: otherEnvironmentId,
          environmentName: 'staging',
        }),
      ]);
    });

    it('lets only owners remove the expiry', async () => {
      const { apiKey } = await createKey(editor);
      const res = await track(
        editor.patch(`/api-keys/${apiKey.id}`).send({ version: 1, expiresAt: null }),
      );
      expect(res.status).toBe(403);
      const byOwner = await track(
        owner.patch(`/api-keys/${apiKey.id}`).send({ version: 1, expiresAt: null }),
      );
      expect(byOwner.status).toBe(200);
      expect(byOwner.body.expiresAt).toBeNull();
    });

    it('deletes a key for good', async () => {
      const { apiKey, key } = await createKey(owner);
      await track(owner.delete(`/api-keys/${apiKey.id}`).expect(204));
      expect((await whoami(key)).status).toBe(401);
      expect(await prisma.apiKey.count({ where: { id: apiKey.id } })).toBe(0);
      await track(owner.delete(`/api-keys/${apiKey.id}`).expect(404));
    });
  });

  describe('who can manage keys', () => {
    it('shows editors only their own keys', async () => {
      const mine = await createKey(editor);
      const ownersKey = await createKey(owner);
      const list = await track(editor.get('/api-keys').expect(200));
      const ids = list.body.items.map((k: { id: string }) => k.id);
      expect(ids).toContain(mine.apiKey.id);
      expect(ids).not.toContain(ownersKey.apiKey.id);
      for (const res of [
        await track(editor.post(`/api-keys/${ownersKey.apiKey.id}/revoke`)),
        await track(editor.delete(`/api-keys/${ownersKey.apiKey.id}`)),
        await track(
          editor
            .patch(`/api-keys/${ownersKey.apiKey.id}`)
            .send({ version: 1, name: 'x' }),
        ),
      ]) {
        expect(res.status).toBe(404);
      }
      // Owners see everyone's.
      const all = await track(owner.get('/api-keys').expect(200));
      expect(all.body.items.map((k: { id: string }) => k.id)).toContain(mine.apiKey.id);
    });

    it('refuses viewers', async () => {
      await track(viewer.get('/api-keys').expect(403));
      await track(
        viewer
          .post('/api-keys')
          .send({ name: 'x', projects: [{ projectId }] })
          .expect(403),
      );
    });
  });

  it('never leaks a key outside create and rotate', async () => {
    expect(keys.length).toBeGreaterThan(5);
    const secrets = keys.map((key) => key.split('_')[3]!);
    const leaked = responses.filter((res) => {
      const text = JSON.stringify({ body: res.body, headers: res.headers });
      return secrets.some((secret) => text.includes(secret));
    });
    expect(leaked).toEqual([]);

    const audit = await prisma.auditEvent.findMany({ where: { workspaceId: ws } });
    expect(audit.filter((e) => e.action.startsWith('apikey.')).length).toBeGreaterThan(
      5,
    );
    expect(JSON.stringify(audit)).not.toMatch(
      /sa_(live|test)_[0-9A-Za-z]{12}_[0-9A-Za-z]{43}/,
    );
    // Create and rotate aren't idempotent: no stored replay may hold a key.
    const idempotency = await prisma.idempotencyRecord.findMany();
    const stored = JSON.stringify(idempotency);
    expect(secrets.filter((secret) => stored.includes(secret))).toEqual([]);
  });
});
