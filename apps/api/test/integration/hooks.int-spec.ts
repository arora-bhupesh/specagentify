import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  createdApiKeySchema,
  type ExecutionResult,
  executionResultSchema,
  hookDryRunResultSchema,
  hookSchema,
  MAX_HOOKS_PER_PHASE,
} from '@specagentify/shared';
import request from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { createTestApp } from './test-app';

type Seen = {
  method: string;
  path: string;
  query: string;
  headers: IncomingMessage['headers'];
  body: string;
};

const BEARER = 'hook-test-bearer-value-0123456789';

function startUpstream(seen: Seen[]): Promise<Server> {
  let flaky = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://upstream');
      const record: Seen = {
        method: req.method ?? '',
        path: url.pathname,
        query: url.search,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      seen.push(record);
      const json = (status: number, value: unknown) =>
        res
          .writeHead(status, { 'content-type': 'application/json' })
          .end(JSON.stringify(value));
      switch (url.pathname) {
        case '/orders':
          // Slower than the hook budget: only time in hooks may count.
          setTimeout(
            () =>
              json(200, {
                data: [
                  { id: 1, total: 10, customer: { email: 'a@example.com', name: 'A' } },
                  { id: 2, total: 20, customer: { email: 'b@example.com', name: 'B' } },
                ],
                next: null,
              }),
            80,
          );
          return;
        case '/invalid':
          json(422, {
            error: { message: 'name is taken' },
            token: 'sk_live_abcdefghijklmnop',
          });
          return;
        case '/flaky':
          flaky += 1;
          if (flaky % 3 !== 0) {
            res.writeHead(500).end();
            return;
          }
          json(200, { attempts: flaky });
          return;
        default:
          json(200, record);
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const portOf = (server: Server) => (server.address() as AddressInfo).port;

describe('Hooks (S14)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let owner: TestClient;
  let viewer: TestClient;
  let ws: string;
  let projectId: string;
  let upstream: Server;
  const seen: Seen[] = [];
  const slug = 'hooked';
  const tools = new Map<string, string>();

  const manual = async (name: string, definition: object) => {
    const res = await owner
      .post(`/projects/${slug}/tools/manual`)
      .send(definition)
      .expect(201);
    tools.set(name, res.body.id);
    return res.body.id as string;
  };

  const run = async (tool: string, args: object = {}): Promise<ExecutionResult> => {
    const res = await owner
      .post(`/projects/${slug}/tools/${tools.get(tool)}/execute`)
      .send({ args, confirmed: true })
      .expect(200);
    return executionResultSchema.parse(res.body);
  };

  const create = (body: object, client = owner) => client.post('/hooks').send(body);
  const createOk = async (body: object) =>
    hookSchema.parse((await create(body).expect(201)).body);
  const remove = (id: string) => owner.delete(`/hooks/${id}`).expect(204);

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    upstream = await startUpstream(seen);
    useHs256Auth();
    process.env.OUTBOUND_ALLOW_PRIVATE = 'true';
    app = await createTestApp();
    prisma = app.get(PrismaService);
    owner = await clientFor(app, newUser('hooks-owner'));
    ws = await owner.signIn();
    owner = await clientFor(app, owner.user, ws);
    const viewerUser = newUser('hooks-viewer');
    viewer = await clientFor(app, viewerUser, ws);
    await viewer.signIn();
    await prisma.workspaceMember.create({
      data: { workspaceId: ws, userId: viewerUser.id, role: 'VIEWER' },
    });
    const project = await owner
      .post('/projects')
      .send({
        name: 'Hooked',
        slug,
        environment: { name: 'prod', baseUrl: `http://127.0.0.1:${portOf(upstream)}` },
      })
      .expect(201);
    projectId = project.body.id;
    await manual('echo', {
      method: 'GET',
      path: '/echo',
      summary: 'Echo the request',
      parameters: [
        { name: 'q', in: 'query', type: 'string' },
        { name: 'limit', in: 'query', type: 'integer' },
        { name: 'internal', in: 'query', type: 'string' },
      ],
    });
    await manual('orders', { method: 'GET', path: '/orders', summary: 'List orders' });
    await manual('invalid', {
      method: 'POST',
      path: '/invalid',
      summary: 'Rename a pet',
    });
    await manual('flaky', {
      method: 'PUT',
      path: '/flaky',
      summary: 'Replace a flaky thing',
    });
    await owner
      .post(`/projects/${slug}/auth-profiles`)
      .send({ name: 'Bearer', type: 'BEARER', config: {}, secret: BEARER })
      .expect(201);
    await owner
      .post(`/projects/${slug}/auth-profiles`)
      .send({
        name: 'Key',
        type: 'API_KEY',
        config: { in: 'header', name: 'X-Api-Key' },
        secret: 'hook-test-header-key-0123456789',
        toolId: tools.get('orders'),
      })
      .expect(201);
  });

  afterAll(async () => {
    await app.close();
    await new Promise((resolve) => upstream.close(resolve));
  });

  describe('CRUD and validation', () => {
    it('creates, lists, updates and deletes; audits; bumps the agent-config version', async () => {
      const before = await prisma.project.findFirstOrThrow({
        where: { id: projectId, workspaceId: ws },
      });
      const hook = await createOk({
        scope: 'PROJECT',
        projectId,
        phase: 'PRE',
        name: 'Tenant header',
        steps: [{ type: 'set_header', name: 'X-Tenant', value: 'acme' }],
      });
      expect(hook).toMatchObject({
        projectSlug: slug,
        priority: 100,
        version: 1,
        enabled: true,
      });
      const after = await prisma.project.findFirstOrThrow({
        where: { id: projectId, workspaceId: ws },
      });
      expect(after.policyVersion).toBeGreaterThan(before.policyVersion);

      await create(
        {
          scope: 'ACCOUNT',
          phase: 'PRE',
          name: 'x',
          steps: [{ type: 'remove_arg', arg: 'a' }],
        },
        viewer,
      ).expect(403);
      const list = await viewer.get(`/hooks?toolId=${tools.get('echo')}`).expect(200);
      expect(list.body.map((h: { id: string }) => h.id)).toContain(hook.id);

      await owner
        .patch(`/hooks/${hook.id}`)
        .send({ version: 9, name: 'Stale' })
        .expect(409);
      const updated = await owner
        .patch(`/hooks/${hook.id}`)
        .send({ version: 1, priority: 300, enabled: false })
        .expect(200);
      expect(updated.body).toMatchObject({ version: 2, priority: 300, enabled: false });
      await owner
        .patch(`/hooks/${hook.id}`)
        .send({ version: 2, phase: 'POST' })
        .expect(400);
      await remove(hook.id);
      await owner.delete(`/hooks/${hook.id}`).expect(404);
      await owner.delete('/hooks/not-a-uuid').expect(404);

      const audit = await prisma.auditEvent.findMany({
        where: { workspaceId: ws, targetId: hook.id },
        select: { action: true },
      });
      expect(audit.map((a) => a.action).sort()).toEqual([
        'hook.created',
        'hook.deleted',
        'hook.updated',
      ]);
    });

    it('refuses credentials, secrets, bad paths and unknown targets', async () => {
      const pre = (steps: object[], extra: object = {}) =>
        create({
          scope: 'PROJECT',
          projectId,
          phase: 'PRE',
          name: 'x',
          steps,
          ...extra,
        });
      for (const steps of [
        [{ type: 'set_header', name: 'Authorization', value: 'x' }],
        [{ type: 'set_header', name: 'Cookie', value: 'x' }],
        [{ type: 'set_header', name: 'X-Bad', value: 'line\nbreak' }],
        [{ type: 'set_header', name: 'X-Api-Key', value: 'x' }],
        [{ type: 'set_header', name: 'X-Thing', value: 'sk_live_abcdefghijklmnop' }],
        [{ type: 'set_query', name: 'access_token', value: 'x' }],
        [{ type: 'set_header', name: 'X-Ok', value: 'x', extra: true }],
      ]) {
        const res = await pre(steps).expect(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
      }
      await create({
        scope: 'ACCOUNT',
        phase: 'POST',
        name: 'proto',
        steps: [{ type: 'omit', paths: ['__proto__.x'] }],
      }).expect(400);
      await pre([{ type: 'remove_arg', arg: 'x' }], {
        projectId: crypto.randomUUID(),
      }).expect(404);
      // Tool hooks name real arguments, and only retry idempotent tools.
      await create({
        scope: 'TOOL',
        projectId,
        toolId: tools.get('echo'),
        phase: 'PRE',
        name: 'ghost',
        steps: [{ type: 'remove_arg', arg: 'nope' }],
      }).expect(400);
      await create({
        scope: 'TOOL',
        projectId,
        toolId: tools.get('invalid'),
        phase: 'ERROR',
        name: 'retry post',
        steps: [{ type: 'retry', maxRetries: 2 }],
      }).expect(400);
    });

    it('caps enabled hooks per phase for one tool', async () => {
      const ids: string[] = [];
      for (let i = 0; i < MAX_HOOKS_PER_PHASE; i++) {
        ids.push(
          (
            await createOk({
              scope: i % 2 ? 'ACCOUNT' : 'PROJECT',
              projectId: i % 2 ? undefined : projectId,
              phase: 'POST',
              name: `cap ${i}`,
              steps: [{ type: 'limit_array', path: 'data', max: 100 }],
            })
          ).id,
        );
      }
      const over = await create({
        scope: 'TOOL',
        projectId,
        toolId: tools.get('orders'),
        phase: 'POST',
        name: 'one too many',
        steps: [{ type: 'pick', path: 'data' }],
      }).expect(409);
      expect(over.body.code).toBe('HOOK_LIMIT');
      // Disabled hooks don't count.
      const disabled = await createOk({
        scope: 'ACCOUNT',
        phase: 'POST',
        name: 'parked',
        enabled: false,
        steps: [{ type: 'pick', path: 'data' }],
      });
      for (const id of [...ids, disabled.id]) await remove(id);
    });
  });

  describe('in calls', () => {
    it('shapes the request; credentials still win; records the hooks that ran', async () => {
      const header = await createOk({
        scope: 'PROJECT',
        projectId,
        phase: 'PRE',
        name: 'Tenant',
        steps: [
          { type: 'set_header', name: 'X-Tenant', value: 'acme' },
          { type: 'set_query', name: 'region', value: 'eu' },
        ],
      });
      const args = await createOk({
        scope: 'TOOL',
        projectId,
        toolId: tools.get('echo'),
        phase: 'PRE',
        name: 'Args',
        steps: [
          { type: 'set_arg_default', arg: 'limit', value: 5 },
          { type: 'remove_arg', arg: 'internal' },
        ],
      });
      seen.length = 0;
      const result = await run('echo', { q: 'shoes', internal: 'yes' });
      expect(result.ok).toBe(true);
      expect(result.appliedHooks).toEqual(['Tenant', 'Args']);
      const sent = seen.at(-1)!;
      expect(sent.headers['x-tenant']).toBe('acme');
      expect(sent.headers.authorization).toBe(`Bearer ${BEARER}`);
      const query = new URLSearchParams(sent.query);
      expect(Object.fromEntries(query)).toEqual({
        q: 'shoes',
        limit: '5',
        region: 'eu',
      });

      const row = await prisma.toolInvocation.findFirstOrThrow({
        where: { workspaceId: ws, id: result.invocationId },
      });
      expect(row.appliedHooks).toEqual(['Tenant', 'Args']);
      const activity = await owner.get(`/activity/${result.invocationId}`).expect(200);
      expect(activity.body.appliedHooks).toEqual(['Tenant', 'Args']);
      await remove(header.id);
      await remove(args.id);
    });

    it('reshapes the response, keeping arrays; publishes the derived output schema', async () => {
      const hook = await createOk({
        scope: 'TOOL',
        projectId,
        toolId: tools.get('orders'),
        phase: 'POST',
        name: 'Slim orders',
        steps: [
          { type: 'pick', path: 'data' },
          { type: 'omit', paths: ['[*].customer.email'] },
        ],
      });
      const result = await run('orders');
      expect(result.output).toEqual([
        { id: 1, total: 10, customer: { name: 'A' } },
        { id: 2, total: 20, customer: { name: 'B' } },
      ]);
      expect(result.structuredContent).toEqual({ items: result.output });

      const id = tools.get('orders')!;
      const bad = await owner.patch(`/projects/${slug}/tools/${id}`).send({
        version: 1,
        overrides: {
          hookedOutputSchema: { type: 'object', properties: { x: { type: 'nope' } } },
        },
      });
      expect(bad.status).toBe(400);
      const schema = {
        type: 'object',
        properties: { items: { type: 'array', items: { type: 'object' } } },
        required: ['items'],
      };
      const detail = await owner.get(`/projects/${slug}/tools/${id}`).expect(200);
      await owner
        .patch(`/projects/${slug}/tools/${id}`)
        .send({
          version: detail.body.version,
          overrides: { hookedOutputSchema: schema },
        })
        .expect(200);
      const hooked = await owner.get(`/projects/${slug}/tools/${id}`).expect(200);
      expect(hooked.body.wirePreview.outputSchema).toEqual(schema);

      // Over MCP the hooked output validates against the published schema.
      const key = createdApiKeySchema.parse(
        (
          await owner
            .post('/api-keys')
            .send({
              name: 'hooks',
              projects: [{ projectId }],
              capabilities: ['mcp:tools:list', 'mcp:tools:call:read'],
            })
            .expect(201)
        ).body,
      );
      const rpc = (method: string, params: object = {}) =>
        request(app.getHttpServer())
          .post(`/mcp/${slug}`)
          .set('authorization', `Bearer ${key.key}`)
          .set('accept', 'application/json, text/event-stream')
          .set('mcp-protocol-version', '2025-11-25')
          .send({ jsonrpc: '2.0', id: 1, method, params })
          .expect(200);
      const listed = await rpc('tools/list');
      const wire = listed.body.result.tools.find(
        (t: { name: string }) => t.name === hooked.body.wirePreview.name,
      );
      expect(wire.outputSchema).toEqual(schema);
      const called = await rpc('tools/call', { name: wire.name, arguments: {} });
      expect(called.body.result.isError).toBeFalsy();
      expect(called.body.result.structuredContent.items).toHaveLength(2);

      await remove(hook.id);
      const plain = await owner.get(`/projects/${slug}/tools/${id}`).expect(200);
      expect(plain.body.wirePreview.outputSchema).toBeUndefined();
      await owner.delete(`/api-keys/${key.apiKey.id}`).expect(204);
    });

    it('rewrites errors without storing upstream body values', async () => {
      const hook = await createOk({
        scope: 'PROJECT',
        projectId,
        phase: 'ERROR',
        name: 'Friendly',
        steps: [
          {
            type: 'map_error',
            match: { kind: 'status', min: 400, max: 499 },
            message: 'Rejected ({status}): {body.error.message} {body.token}',
          },
        ],
      });
      const result = await run('invalid');
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('UPSTREAM_HTTP_ERROR');
      expect(result.error?.message).toContain('Rejected (422): name is taken');
      expect(result.error?.message).not.toContain('sk_live_');
      const row = await prisma.toolInvocation.findFirstOrThrow({
        where: { workspaceId: ws, id: result.invocationId },
      });
      expect(row.errorMessage).toBe(
        'Rejected (422): {body.error.message} {body.token}',
      );
      await remove(hook.id);
    });

    it('retries idempotent tools that a retry hook covers', async () => {
      seen.length = 0;
      const without = await run('flaky');
      expect(without.ok).toBe(false);
      expect(seen.filter((s) => s.path === '/flaky')).toHaveLength(1);

      const hook = await createOk({
        scope: 'TOOL',
        projectId,
        toolId: tools.get('flaky'),
        phase: 'ERROR',
        name: 'Retry',
        steps: [{ type: 'retry', maxRetries: 1, statuses: [500] }],
      });
      seen.length = 0;
      const withRetry = await run('flaky');
      expect(withRetry.ok).toBe(true);
      expect(seen.filter((s) => s.path === '/flaky')).toHaveLength(2);
      await remove(hook.id);
    });

    it('fails closed on an unreadable stored hook; nothing is sent', async () => {
      const row = await prisma.hook.create({
        data: {
          workspaceId: ws,
          scope: 'PROJECT',
          projectId,
          phase: 'PRE',
          name: 'Corrupt',
          steps: [{ type: 'teleport' }],
        },
      });
      seen.length = 0;
      const result = await run('echo');
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('HOOK_INVALID');
      expect(seen).toHaveLength(0);
      const list = await owner.get(`/hooks?projectId=${projectId}`).expect(200);
      expect(list.body.find((h: { id: string }) => h.id === row.id).steps).toBeNull();
      await remove(row.id);
    });
  });

  describe('dry-run', () => {
    const dry = (body: object, client = owner) =>
      client.post('/hooks/dry-run').send(body);

    it('applies steps to a sample, for every phase; saves and sends nothing', async () => {
      const count = await prisma.hook.count({ where: { workspaceId: ws } });
      const sent = seen.length;
      const post = hookDryRunResultSchema.parse(
        (
          await dry(
            {
              phase: 'POST',
              steps: [
                { type: 'pick', path: 'data' },
                { type: 'pick', path: 'nope' },
              ],
              sample: { data: [1, 2] },
            },
            viewer,
          ).expect(200)
        ).body,
      );
      expect(post.result).toEqual([1, 2]);
      expect(post.trace.map((t) => t.outcome)).toEqual(['applied', 'noop']);

      const pre = await dry({
        phase: 'PRE',
        steps: [
          { type: 'rename_arg', from: 'q', to: 'query' },
          { type: 'set_query', name: 'region', value: 'eu' },
        ],
        sample: { args: { q: 'x' }, query: { region: 'us' } },
      }).expect(200);
      expect(pre.body.result).toEqual({
        args: { query: 'x' },
        headers: {},
        query: { region: 'eu' },
      });

      const error = await dry({
        phase: 'ERROR',
        steps: [
          {
            type: 'map_error',
            match: { kind: 'status', min: 500, max: 599 },
            message: 'Down: {body.password}',
          },
        ],
        sample: { status: 503, body: { password: 'hunter2' } },
      }).expect(200);
      expect(error.body.result.message).not.toContain('hunter2');

      await dry({ phase: 'POST', steps: [], sample: {} }).expect(400);
      expect(await prisma.hook.count({ where: { workspaceId: ws } })).toBe(count);
      expect(seen.length).toBe(sent);
    });
  });
});
