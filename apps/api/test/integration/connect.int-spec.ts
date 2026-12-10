import { createServer } from 'node:net';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  createdApiKeySchema,
  demoProjectSchema,
  mcpConnectionTestResultSchema,
} from '@specagentify/shared';
import request from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service';
import { StorageService } from '../../src/storage/storage.service';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { MemoryStorage } from './memory-storage';
import { createTestApp } from './test-app';

/** A free localhost port, so PUBLIC_API_URL can be set before the app boots. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

describe('Connect: MCP connection test and demo API (S16)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let owner: TestClient;
  let viewer: TestClient;
  let stranger: TestClient;
  let ws: string;
  let base: string;
  let projectId: string;
  const saved = new Map<string, string | undefined>();

  const setEnv = (values: Record<string, string>) => {
    for (const [name, value] of Object.entries(values)) {
      if (!saved.has(name)) saved.set(name, process.env[name]);
      process.env[name] = value;
    }
  };

  const createKey = async (
    projects: Array<{ projectId: string; toolsetIds?: string[] }>,
    capabilities = ['mcp:tools:list', 'mcp:tools:call:read'],
    client = owner,
  ) => {
    const res = await client
      .post('/api-keys')
      .send({ name: `key-${Math.random()}`, projects, capabilities })
      .expect(201);
    return createdApiKeySchema.parse(res.body);
  };

  const test = async (apiKey: string, slug = 'pets', client: TestClient = owner) => {
    const res = await client
      .post(`/projects/${slug}/mcp/test`)
      .send({ apiKey })
      .expect(200);
    expect(JSON.stringify(res.body)).not.toContain(apiKey);
    return mcpConnectionTestResultSchema.parse(res.body);
  };

  beforeAll(async () => {
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    setEnv({ PUBLIC_API_URL: base, OUTBOUND_ALLOW_PRIVATE: 'true' });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    useHs256Auth();
    app = await createTestApp([], (b) =>
      b.overrideProvider(StorageService).useValue(new MemoryStorage()),
    );
    await app.listen(port, '127.0.0.1');
    prisma = app.get(PrismaService);

    owner = await clientFor(app, newUser('connect-owner'));
    ws = await owner.signIn();
    owner = await clientFor(app, owner.user, ws);
    const viewerUser = newUser('connect-viewer');
    viewer = await clientFor(app, viewerUser, ws);
    await viewer.signIn();
    await prisma.workspaceMember.create({
      data: { workspaceId: ws, userId: viewerUser.id, role: 'VIEWER' },
    });
    stranger = await clientFor(app, newUser('connect-stranger'));
    const strangerWs = await stranger.signIn();
    stranger = await clientFor(app, stranger.user, strangerWs);

    const project = await owner
      .post('/projects')
      .send({ name: 'Pets', slug: 'pets' })
      .expect(201);
    projectId = project.body.id;
    for (const path of ['/pets', '/owners']) {
      await owner
        .post('/projects/pets/tools/manual')
        .send({ method: 'GET', path, summary: `List ${path.slice(1)}` })
        .expect(201);
    }
    await owner.post('/projects').send({ name: 'Other', slug: 'other' }).expect(201);
  });

  afterAll(async () => {
    await app.close();
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  describe('POST /projects/:slug/mcp/test', () => {
    it('connects with a valid key and counts the tools', async () => {
      const { key } = await createKey([{ projectId }]);
      const result = await test(key);
      expect(result).toMatchObject({
        ok: true,
        toolCount: 2,
        protocolVersion: '2025-11-25',
      });
    });

    it('lets a viewer test a key they hold', async () => {
      const { key } = await createKey([{ projectId }]);
      expect((await test(key, 'pets', viewer)).ok).toBe(true);
    });

    it('explains keys that cannot connect', async () => {
      const other = await prisma.project.findFirstOrThrow({
        where: { workspaceId: ws, slug: 'other' },
      });
      const wrongProject = await createKey([{ projectId: other.id }]);
      expect(await test(wrongProject.key)).toMatchObject({
        ok: false,
        code: 'KEY_NOT_FOR_PROJECT',
      });

      const noList = await createKey([{ projectId }], ['mcp:tools:call:read']);
      expect(await test(noList.key)).toMatchObject({ code: 'MISSING_CAPABILITY' });

      const revoked = await createKey([{ projectId }]);
      await owner.post(`/api-keys/${revoked.apiKey.id}/revoke`).expect(200);
      expect(await test(revoked.key)).toMatchObject({ code: 'KEY_REVOKED' });

      const expired = await createKey([{ projectId }]);
      await prisma.apiKey.updateMany({
        where: { id: expired.apiKey.id, workspaceId: ws },
        data: { expiresAt: new Date(Date.now() - 1_000) },
      });
      expect(await test(expired.key)).toMatchObject({ code: 'KEY_EXPIRED' });

      expect(await test('sa_live_garbage')).toMatchObject({ code: 'KEY_INVALID' });
      const valid = await createKey([{ projectId }]);
      expect(await test(`${valid.key}x`)).toMatchObject({ code: 'KEY_INVALID' });
    });

    it('gives another workspace’s key the same answer as a wrong project', async () => {
      const strangerProject = await stranger
        .post('/projects')
        .send({ name: 'Pets', slug: 'pets' })
        .expect(201);
      const foreign = await createKey(
        [{ projectId: strangerProject.body.id }],
        undefined,
        stranger,
      );
      expect(await test(foreign.key)).toMatchObject({ code: 'KEY_NOT_FOR_PROJECT' });
    });

    it('tests a toolset endpoint, and explains a key limited to other toolsets', async () => {
      const listOnly = await owner
        .post('/projects/pets/toolsets')
        .send({
          name: 'Owners',
          slug: 'owners',
          rules: [{ type: 'nameGlob', pattern: '*owners*' }],
        })
        .expect(201);
      const wide = await createKey([{ projectId }]);
      const scoped = await createKey([{ projectId, toolsetIds: [listOnly.body.id] }]);
      const send = (apiKey: string, toolsetSlug?: string) =>
        owner
          .post('/projects/pets/mcp/test')
          .send({ apiKey, ...(toolsetSlug ? { toolsetSlug } : {}) })
          .expect(200)
          .then((res) => mcpConnectionTestResultSchema.parse(res.body));

      expect(await send(wide.key, 'owners')).toMatchObject({ ok: true, toolCount: 1 });
      expect(await send(scoped.key, 'owners')).toMatchObject({
        ok: true,
        toolCount: 1,
      });
      expect(await send(scoped.key)).toMatchObject({
        ok: false,
        code: 'KEY_NOT_FOR_TOOLSET',
      });
      await owner
        .post('/projects/pets/mcp/test')
        .send({ apiKey: wide.key, toolsetSlug: 'missing' })
        .expect(404);
    });

    it('validates the body and 404s unknown projects', async () => {
      await owner.post('/projects/pets/mcp/test').send({}).expect(400);
      await owner
        .post('/projects/pets/mcp/test')
        .send({ apiKey: 'x', extra: 1 })
        .expect(400);
      await owner.post('/projects/nope/mcp/test').send({ apiKey: 'x' }).expect(404);
    });
  });

  describe('demo upstream', () => {
    const demo = (path: string) =>
      request(app.getHttpServer()).get(`/api/demo-upstream${path}`);

    it('serves the bundled spec and the catalogue without auth', async () => {
      const spec = await demo('/openapi.json').expect(200);
      expect(spec.body.servers[0].url).toBe(`${base}/api/demo-upstream`);
      const books = await demo('/books?q=austen').expect(200);
      expect(books.body.items.map((b: { id: string }) => b.id)).toEqual([
        'pride-and-prejudice',
      ]);
      await demo('/books/moby-dick').expect(200);
      expect((await demo('/books/nope').expect(404)).body).toEqual({
        error: 'No book with that id',
      });
      await demo('/books?limit=500').expect(400);
    });

    it('takes orders and validates them', async () => {
      const post = (body: object) =>
        request(app.getHttpServer()).post('/api/demo-upstream/orders').send(body);
      const order = await post({ bookId: 'moby-dick', quantity: 1 }).expect(201);
      await demo(`/orders/${order.body.id}`).expect(200);
      await post({ bookId: 'dracula', quantity: 1 }).expect(409);
      await post({ bookId: 'moby-dick', quantity: 99 }).expect(400);
      await post({ bookId: 'moby-dick', quantity: 1, admin: true }).expect(400);
    });
  });

  describe('POST /onboarding/demo-project', () => {
    it('creates the demo project with its environment and queues the import', async () => {
      const res = await owner.post('/onboarding/demo-project').expect(200);
      const body = demoProjectSchema.parse(res.body);
      expect(body).toMatchObject({
        created: true,
        project: { slug: 'demo-bookshop', name: 'Demo bookshop' },
      });
      const project = await prisma.project.findFirstOrThrow({
        where: { workspaceId: ws, slug: 'demo-bookshop' },
        include: { environments: true },
      });
      expect(project.environments.map((e) => e.baseUrl)).toEqual([
        `${base}/api/demo-upstream`,
      ]);
      const operation = await prisma.operation.findFirstOrThrow({
        where: { id: body.operationId!, workspaceId: ws },
      });
      expect(operation).toMatchObject({ type: 'OPENAPI_IMPORT', status: 'QUEUED' });
    });

    it('reuses the demo project instead of creating another', async () => {
      const res = await owner.post('/onboarding/demo-project').expect(200);
      expect(demoProjectSchema.parse(res.body)).toEqual({
        created: false,
        operationId: null,
        project: { slug: 'demo-bookshop', name: 'Demo bookshop' },
      });
    });

    it('needs edit rights', async () => {
      await viewer.post('/onboarding/demo-project').expect(403);
    });
  });
});
