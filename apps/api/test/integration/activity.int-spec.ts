import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  activityDetailSchema,
  activityItemSchema,
  activityStatsSchema,
  pageSchema,
} from '@specagentify/shared';
import { IdempotencyService } from '../../src/common/idempotency/idempotency.service';
import { MASK } from '../../src/common/redaction';
import { RetentionService } from '../../src/jobs/retention.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { createTestApp } from './test-app';

const PARTNER_SECRET = 'partner-secret-PPPPPPPPPPPP';
const activityPage = pageSchema(activityItemSchema);

/** Echoes method, headers and body back, like httpbin. */
function startUpstream(): Promise<Server> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const status = req.url?.startsWith('/fail') ? 422 : 200;
      res.writeHead(status, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
          customer: { email: 'ann@example.com', city: 'Pune' },
        }),
      );
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

describe('Activity log', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let owner: TestClient;
  let viewer: TestClient;
  let ws: string;
  let upstream: Server;
  let projectId: string;
  let otherProjectId: string;
  const tools = new Map<string, string>();
  const slug = 'activity';

  const execute = async (tool: string, args: object) => {
    const res = await owner
      .post(`/projects/${slug}/tools/${tools.get(tool)}/execute`)
      .send({ args, confirmed: true })
      .expect(200);
    return res.body.invocationId as string;
  };
  const setSettings = async (settings: object, projectSlug = slug) => {
    const current = await owner.get(`/projects/${projectSlug}`).expect(200);
    return owner
      .patch(`/projects/${projectSlug}`)
      .send({ version: current.body.version, settings });
  };
  const detail = async (id: string, client = owner) =>
    activityDetailSchema.parse((await client.get(`/activity/${id}`).expect(200)).body);
  const seedRows = (rows: Array<Record<string, unknown>>) =>
    prisma.toolInvocation.createMany({
      data: rows.map((row) => ({
        id: randomUUID(),
        workspaceId: ws,
        projectId,
        toolNameSnapshot: 'seeded_tool',
        caller: 'MCP' as const,
        ok: true,
        durationMs: 10,
        ...row,
      })),
    });

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    upstream = await startUpstream();
    useHs256Auth();
    process.env.OUTBOUND_ALLOW_PRIVATE = 'true';
    app = await createTestApp();
    prisma = app.get(PrismaService);
    owner = await clientFor(app, newUser('activity-owner'));
    ws = await owner.signIn();
    owner = await clientFor(app, owner.user, ws);
    const viewerUser = newUser('activity-viewer');
    viewer = await clientFor(app, viewerUser, ws);
    await viewer.signIn();
    await prisma.workspaceMember.create({
      data: { workspaceId: ws, userId: viewerUser.id, role: 'VIEWER' },
    });

    const baseUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    const project = await owner
      .post('/projects')
      .send({ name: 'Activity', slug, environment: { name: 'prod', baseUrl } })
      .expect(201);
    projectId = project.body.id;
    const other = await owner
      .post('/projects')
      .send({
        name: 'Other',
        slug: 'activity-other',
        environment: { name: 'prod', baseUrl },
      })
      .expect(201);
    otherProjectId = other.body.id;

    for (const [name, definition] of [
      [
        'login',
        {
          method: 'POST',
          path: '/login',
          summary: 'Log in',
          requestBody: {
            schema: {
              type: 'object',
              properties: {
                username: { type: 'string' },
                password: { type: 'string' },
                Authorization: { type: 'string' },
                customer: { type: 'object' },
              },
            },
          },
        },
      ],
      ['fail', { method: 'GET', path: '/fail', summary: 'Always fails' }],
    ] as const) {
      const res = await owner
        .post(`/projects/${slug}/tools/manual`)
        .send(definition)
        .expect(201);
      tools.set(name, res.body.id);
    }
    await owner
      .post(`/projects/${slug}/auth-profiles`)
      .send({
        name: 'Partner',
        type: 'HEADER',
        config: { headerName: 'X-Partner-Key' },
        secret: PARTNER_SECRET,
      })
      .expect(201);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await app.close();
    upstream.close();
  });

  describe('recording', () => {
    it('stores no payloads while payload logging is off', async () => {
      const id = await execute('login', { username: 'ann', password: 'hunter22' });
      expect(await detail(id)).toMatchObject({ payloads: 'not-logged', ok: true });
    });

    it('stores redacted payloads: credential keys, headers, paths, echoes (acceptance)', async () => {
      await setSettings({ logPayloads: true, redactPaths: ['customer.email'] }).then(
        (r) => expect(r.status).toBe(200),
      );
      const id = await execute('login', {
        username: 'ann',
        password: 'hunter22',
        Authorization: 'Basic YW5uOmh1bnRlcjIy',
        customer: { email: 'ann@example.com', city: 'Pune' },
      });
      const row = await prisma.toolInvocation.findFirstOrThrow({
        where: { id, workspaceId: ws },
      });
      const stored = JSON.stringify([row.input, row.output]);
      for (const secret of [
        'hunter22',
        'YW5uOmh1bnRlcjIy',
        'ann@example.com',
        PARTNER_SECRET,
      ]) {
        expect(stored).not.toContain(secret);
      }
      expect(row.input).toEqual({
        username: 'ann',
        password: MASK,
        Authorization: MASK,
        customer: { email: MASK, city: 'Pune' },
      });
      const output = row.output as {
        headers: Record<string, string>;
        customer: object;
      };
      expect(output.headers['x-partner-key']).toBe(MASK);
      expect(output.customer).toEqual({ email: MASK, city: 'Pune' });

      const shown = await detail(id);
      expect(shown.payloads).toBe('shown');
      expect(shown.input).toEqual(row.input);
    });

    it('hides payloads from viewers', async () => {
      const id = await execute('login', { username: 'bob' });
      const forViewer = await detail(id, viewer);
      expect(forViewer.payloads).toBe('hidden');
      expect(forViewer.input).toBeUndefined();
      expect(forViewer.output).toBeUndefined();
    });

    it('encrypts payloads at rest and decrypts them for payload readers', async () => {
      expect((await setSettings({ encryptPayloads: true })).status).toBe(200);
      const id = await execute('login', { username: 'cy', password: 'pw-secret-1' });
      const row = await prisma.toolInvocation.findFirstOrThrow({
        where: { id, workspaceId: ws },
      });
      expect(row.input).toEqual({ $sealed: expect.stringMatching(/^v1\./) });
      expect(JSON.stringify(row.output)).not.toContain('pw-secret-1');
      const shown = await detail(id);
      expect(shown.payloads).toBe('shown');
      expect(shown.input).toEqual({ username: 'cy', password: MASK });

      // A ciphertext moved to another row can't be opened (AAD is per row).
      const other = await execute('login', { username: 'dee' });
      await prisma.toolInvocation.updateMany({
        where: { id: other, workspaceId: ws },
        data: { input: row.input as object },
      });
      expect((await detail(other)).payloads).toBe('unavailable');
      await setSettings({ encryptPayloads: false });
    });
  });

  describe('list and detail', () => {
    it('filters by status, error code, caller, tool, project and time', async () => {
      await execute('fail', {});
      const list = async (query: string) =>
        activityPage.parse((await owner.get(`/activity?${query}`).expect(200)).body)
          .items;

      const errors = await list(`projectSlug=${slug}&status=error`);
      expect(errors.length).toBeGreaterThan(0);
      expect(
        errors.every((row) => !row.ok && row.errorCode === 'UPSTREAM_HTTP_ERROR'),
      ).toBe(true);
      expect(await list('errorCode=UPSTREAM_HTTP_ERROR')).toHaveLength(errors.length);
      expect(
        (await list(`toolId=${tools.get('fail')}`)).every(
          (r) => r.toolId === tools.get('fail'),
        ),
      ).toBe(true);
      expect((await list('caller=CONSOLE')).every((r) => r.caller === 'CONSOLE')).toBe(
        true,
      );
      expect(await list('projectSlug=activity-other')).toEqual([]);
      const future = new Date(Date.now() + 60_000).toISOString();
      expect(await list(`from=${encodeURIComponent(future)}`)).toEqual([]);
      expect(
        (await list(`projectSlug=${slug}`)).every((r) => r.project.slug === slug),
      ).toBe(true);

      await owner.get('/activity?projectSlug=nope').expect(404);
      await owner.get('/activity?status=maybe').expect(400);
      await owner.get('/activity/not-a-uuid').expect(404);
      await owner.get(`/activity/${randomUUID()}`).expect(404);
    });

    it('pages stably through rows with identical timestamps', async () => {
      const at = new Date('2026-01-01T00:00:00.000Z');
      await seedRows(
        Array.from({ length: 5 }, () => ({
          createdAt: at,
          toolNameSnapshot: 'same_time',
        })),
      );
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const query = `to=${encodeURIComponent('2026-01-02T00:00:00Z')}&limit=2${
          cursor ? `&cursor=${cursor}` : ''
        }`;
        const page = activityPage.parse(
          (await owner.get(`/activity?${query}`).expect(200)).body,
        );
        seen.push(...page.items.map((item) => item.id));
        cursor = page.nextCursor;
      } while (cursor);
      expect(seen).toHaveLength(5);
      expect(new Set(seen).size).toBe(5);
    });

    it('lets viewers list metadata', async () => {
      const items = activityPage.parse(
        (await viewer.get('/activity').expect(200)).body,
      ).items;
      expect(items.length).toBeGreaterThan(0);
    });
  });

  describe('export', () => {
    it('streams CSV of the filtered metadata and audits it', async () => {
      const res = await owner
        .get(`/activity/export?format=csv&projectSlug=${slug}&status=error`)
        .buffer(true)
        .parse((response, done) => {
          let text = '';
          response.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
          response.on('end', () => done(null, text));
        })
        .expect(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['content-disposition']).toBe(
        'attachment; filename="activity.csv"',
      );
      const lines = (res.body as string).trim().split('\r\n');
      expect(lines[0]).toMatch(/^time,project,tool,caller/);
      expect(lines.length).toBeGreaterThan(1);
      expect(res.body as string).not.toContain('hunter22');
      const event = await prisma.auditEvent.findFirstOrThrow({
        where: { workspaceId: ws, action: 'activity.exported' },
        orderBy: { createdAt: 'desc' },
      });
      expect(event.metadata).toMatchObject({
        format: 'csv',
        rows: lines.length - 1,
        filter: { projectSlug: slug, status: 'error' },
      });
    });

    it('exports JSON and 404s an unknown project before streaming', async () => {
      const res = await owner
        .get(`/activity/export?format=json&projectSlug=${slug}`)
        .expect(200);
      const rows = JSON.parse(
        typeof res.body === 'string'
          ? res.body
          : (res.text ?? JSON.stringify(res.body)),
      ) as unknown[];
      expect(rows.length).toBeGreaterThan(0);
      expect(activityItemSchema.safeParse(rows[0]).success).toBe(true);
      await owner.get('/activity/export?projectSlug=nope').expect(404);
    });
  });

  it('reports stats for a project', async () => {
    const stats = activityStatsSchema.parse(
      (await owner.get(`/activity/stats?projectSlug=${slug}&range=7d`).expect(200))
        .body,
    );
    const recent = await prisma.toolInvocation.count({
      where: {
        workspaceId: ws,
        projectId,
        createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) },
      },
    });
    expect(stats.totals.calls).toBe(recent);
    expect(stats.totals.errors).toBeGreaterThan(0);
    expect(stats.totals.p95Ms).not.toBeNull();
    expect(stats.perDay.reduce((sum, day) => sum + day.calls, 0)).toBe(recent);
    expect(stats.topTools[0]!.calls).toBeGreaterThanOrEqual(
      stats.topTools.at(-1)!.calls,
    );
  });

  it('retention deletes only rows past each project’s window', async () => {
    expect((await setSettings({ activityRetentionDays: 2 })).status).toBe(200);
    const old = new Date(Date.now() - 3 * 86_400_000);
    const ids = { expired: randomUUID(), fresh: randomUUID(), otherOld: randomUUID() };
    await seedRows([
      { id: ids.expired, createdAt: old },
      { id: ids.fresh, createdAt: new Date() },
      { id: ids.otherOld, createdAt: old, projectId: otherProjectId },
    ]);
    const retention = new RetentionService(
      prisma,
      app.get(IdempotencyService),
      app.get(ConfigService),
    );
    const result = await retention.sweep();
    expect(result.toolInvocations).toBeGreaterThanOrEqual(1);
    const left = await prisma.toolInvocation.findMany({
      where: { workspaceId: ws, id: { in: Object.values(ids) } },
      select: { id: true },
    });
    expect(left.map((row) => row.id).sort()).toEqual([ids.fresh, ids.otherOld].sort());
  });
});
