import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { executionResultSchema, type ExecutionResult } from '@specagentify/shared';
import type { Response } from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { createTestApp } from './test-app';

/** Distinctive secrets: nothing we return, store or log may contain them. */
const BEARER = 'bearer-secret-QQQQQQQQQQQQ';
const QUERY_KEY = 'query-secret-WWWWWWWWWWWW';
const HEADER_KEY = 'header-secret-ZZZZZZZZZZZZ';
const SECRETS = [BEARER, QUERY_KEY, HEADER_KEY];

type Seen = {
  server: 'a' | 'b';
  method: string;
  path: string;
  query: string;
  headers: IncomingMessage['headers'];
  body: string;
};

/** A fake upstream API that records requests and echoes them back. */
function startUpstream(
  name: 'a' | 'b',
  seen: Seen[],
  other: () => number,
): Promise<Server> {
  let flaky = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://upstream');
      const record: Seen = {
        server: name,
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
        case '/slow':
          setTimeout(() => json(200, { late: true }), 1_500);
          return;
        case '/big':
          res
            .writeHead(200, { 'content-type': 'text/plain' })
            .end('x'.repeat(6 * 1024 * 1024));
          return;
        case '/gzip':
          res
            .writeHead(200, {
              'content-type': 'application/json',
              'content-encoding': 'gzip',
            })
            .end(gzipSync(JSON.stringify({ zipped: true })));
          return;
        case '/invalid':
          json(422, { error: 'name is taken', echo: record.headers.authorization });
          return;
        case '/flaky':
          flaky += 1;
          if (flaky <= 2) {
            res.writeHead(503, { 'retry-after': '0' }).end();
            return;
          }
          json(200, { attempts: flaky });
          return;
        case '/hop':
          res.writeHead(302, { location: `http://127.0.0.1:${other()}/echo` }).end();
          return;
        case '/leave':
          res.writeHead(302, { location: 'http://elsewhere.invalid/' }).end();
          return;
        case '/gone':
          res.writeHead(204).end();
          return;
        default:
          // Echo everything back, like httpbin: secrets must be scrubbed.
          json(200, record);
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const portOf = (server: Server) => (server.address() as AddressInfo).port;

describe('Tool execution', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let owner: TestClient;
  let editor: TestClient;
  let viewer: TestClient;
  let ws: string;
  let projectId: string;
  let prodId: string;
  let stagingId: string;
  let upstreamA: Server;
  let upstreamB: Server;
  const seen: Seen[] = [];
  const results: Response[] = [];
  const logged: string[] = [];
  const slug = 'exec';
  const tools = new Map<string, string>();

  const run = async (
    tool: string,
    body: object = {},
    client: TestClient = owner,
  ): Promise<ExecutionResult> => {
    const res = await client
      .post(`/projects/${slug}/tools/${tools.get(tool)}/execute`)
      .send(body);
    results.push(res);
    expect(res.status).toBe(200);
    return executionResultSchema.parse(res.body);
  };

  const manual = async (name: string, definition: object) => {
    const res = await owner
      .post(`/projects/${slug}/tools/manual`)
      .send(definition)
      .expect(201);
    tools.set(name, res.body.id);
    return res.body.id as string;
  };

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(JSON.stringify(args));
      });
    }
    upstreamA = await startUpstream('a', seen, () => portOf(upstreamB));
    upstreamB = await startUpstream('b', seen, () => portOf(upstreamA));
    useHs256Auth();
    process.env.OUTBOUND_ALLOW_PRIVATE = 'true';
    app = await createTestApp();
    prisma = app.get(PrismaService);
    owner = await clientFor(app, newUser('exec-owner'));
    ws = await owner.signIn();
    owner = await clientFor(app, owner.user, ws);
    for (const [label, role] of [
      ['exec-editor', 'EDITOR'],
      ['exec-viewer', 'VIEWER'],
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
        name: 'Exec',
        slug,
        environment: { name: 'prod', baseUrl: `http://127.0.0.1:${portOf(upstreamA)}` },
      })
      .expect(201);
    projectId = project.body.id;
    prodId = project.body.environments[0].id;
    const staging = await owner
      .post(`/projects/${slug}/environments`)
      .send({ name: 'staging', baseUrl: `http://127.0.0.1:${portOf(upstreamB)}/v2` })
      .expect(201);
    stagingId = staging.body.id;

    await manual('createPet', {
      method: 'POST',
      path: '/pets',
      summary: 'Create a pet',
      requestBody: {
        schema: {
          type: 'object',
          properties: { name: { type: 'string' }, password: { type: 'string' } },
          required: ['name'],
        },
      },
    });
    await manual('getPet', {
      method: 'GET',
      path: '/pets/{petId}',
      summary: 'Get a pet',
      parameters: [
        { name: 'petId', in: 'path', type: 'string', required: true },
        { name: 'verbose', in: 'query', type: 'boolean' },
        { name: 'X-Trace', in: 'header', type: 'string' },
      ],
    });
    await manual('search', {
      method: 'GET',
      path: '/search',
      summary: 'Search pets',
      parameters: [{ name: 'api_key', in: 'query', type: 'string' }],
    });
    for (const [name, path] of [
      ['slow', '/slow'],
      ['big', '/big'],
      ['gzip', '/gzip'],
      ['flaky', '/flaky'],
      ['hop', '/hop'],
      ['leave', '/leave'],
      ['gone', '/gone'],
    ]) {
      await manual(name!, { method: 'GET', path, summary: `Get ${name}` });
    }
    await manual('invalid', {
      method: 'POST',
      path: '/invalid',
      summary: 'Rename a pet',
    });

    // Project-wide bearer; the search tool uses a query key; hop a header key.
    await owner
      .post(`/projects/${slug}/auth-profiles`)
      .send({ name: 'Bearer', type: 'BEARER', config: {}, secret: BEARER })
      .expect(201);
    await owner
      .post(`/projects/${slug}/auth-profiles`)
      .send({
        name: 'Query key',
        type: 'API_KEY',
        config: { in: 'query', name: 'api_key' },
        secret: QUERY_KEY,
        toolId: tools.get('search'),
      })
      .expect(201);
    await owner
      .post(`/projects/${slug}/auth-profiles`)
      .send({
        name: 'Header key',
        type: 'HEADER',
        config: { headerName: 'X-API-Key' },
        secret: HEADER_KEY,
        toolId: tools.get('hop'),
      })
      .expect(201);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await app.close();
    upstreamA.close();
    upstreamB.close();
  });

  it('sends a body tool as a JSON body, never as query parameters (W1)', async () => {
    const result = await run('createPet', { args: { name: 'Rex' }, confirmed: true });
    expect(result).toMatchObject({ ok: true, http: { status: 200 } });
    const sent = seen.at(-1)!;
    expect(sent).toMatchObject({
      method: 'POST',
      path: '/pets',
      query: '',
      body: '{"name":"Rex"}',
    });
    expect(sent.headers['content-type']).toBe('application/json');
    expect(sent.headers.authorization).toBe(`Bearer ${BEARER}`);
    // The upstream echoed the secret back; the result must not contain it.
    expect(JSON.stringify(result)).not.toContain(BEARER);
    expect(result.request).toMatchObject({
      method: 'POST',
      headers: { authorization: '•••' },
    });
  });

  it('builds path, query and header parameters', async () => {
    const detail = await owner
      .get(`/projects/${slug}/tools/${tools.get('getPet')}`)
      .expect(200);
    const props = Object.keys(detail.body.effective.mcpInputSchema.properties);
    const traceArg = props.find((p) => /trace/i.test(p))!;
    const result = await run('getPet', {
      args: { petId: 'a b', verbose: true, [traceArg]: 't-1' },
    });
    expect(result.ok).toBe(true);
    expect(seen.at(-1)).toMatchObject({ path: '/pets/a%20b', query: '?verbose=true' });
    expect(seen.at(-1)!.headers['x-trace']).toBe('t-1');
    expect(result.environment).toEqual({ id: prodId, name: 'prod' });
  });

  it('lets the credential win over a same-named argument', async () => {
    const result = await run('search', { args: { api_key: 'attacker' } });
    expect(result.ok).toBe(true);
    expect(seen.at(-1)!.query).toBe(`?api_key=${QUERY_KEY}`);
    expect(result.request!.url).toContain('api_key=•••');
    expect(JSON.stringify(result)).not.toContain(QUERY_KEY);
  });

  it('never sends invalid arguments upstream', async () => {
    const before = seen.length;
    const result = await run('createPet', { args: { name: 42 }, confirmed: true });
    expect(result).toMatchObject({ ok: false, error: { code: 'ARGS_INVALID' } });
    expect(result.error!.details!.issues).toEqual([
      { path: '/name', message: 'must be string' },
    ]);
    const missing = await run('getPet', { args: {} });
    expect(missing.error!.code).toBe('ARGS_INVALID');
    expect(seen.length).toBe(before);
  });

  it('asks for confirmation before calls that change data', async () => {
    const before = seen.length;
    const result = await run('createPet', { args: { name: 'Rex' } });
    expect(result.error!.code).toBe('CONFIRMATION_REQUIRED');
    expect(seen.length).toBe(before);
  });

  it('maps upstream errors, timeouts, oversize bodies and blocked hops', async () => {
    const invalid = await run('invalid', { args: {}, confirmed: true });
    expect(invalid).toMatchObject({
      ok: false,
      http: { status: 422 },
      error: { code: 'UPSTREAM_HTTP_ERROR', details: { status: 422 } },
    });
    expect(String(invalid.error!.details!.bodyPreview)).toContain('name is taken');
    expect(JSON.stringify(invalid)).not.toContain(BEARER);

    expect((await run('big')).error!.code).toBe('RESPONSE_TOO_LARGE');
    expect((await run('leave')).error!.code).toBe('OUTBOUND_BLOCKED');

    await owner
      .patch(`/projects/${slug}`)
      .send({ version: 1, settings: { requestTimeoutMs: 1_000 } })
      .expect(200);
    const slow = await run('slow');
    expect(slow.error!.code).toBe('UPSTREAM_TIMEOUT');
    expect(slow.durationMs).toBeLessThan(1_500);
    await owner
      .patch(`/projects/${slug}`)
      .send({ version: 2, settings: { requestTimeoutMs: 30_000 } })
      .expect(200);
  });

  it('inflates gzip, returns empty bodies as null, and retries safe calls', async () => {
    expect(await run('gzip')).toMatchObject({ ok: true, output: { zipped: true } });
    const gone = await run('gone');
    expect(gone).toMatchObject({ ok: true, output: null, http: { status: 204 } });
    expect(gone.structuredContent).toBeUndefined();
    const flaky = await run('flaky');
    expect(flaky).toMatchObject({ ok: true, output: { attempts: 3 } });
  });

  it('drops a custom credential header when a redirect leaves the origin', async () => {
    const result = await run('hop');
    expect(result.ok).toBe(true);
    const [first, second] = seen.slice(-2);
    expect(first!.headers['x-api-key']).toBe(HEADER_KEY);
    expect(second!.server).toBe('b');
    expect(second!.headers['x-api-key']).toBeUndefined();
  });

  it('switches hosts with the environment', async () => {
    const result = await run('getPet', {
      args: { petId: '7' },
      environmentId: stagingId,
    });
    expect(result.environment).toEqual({ id: stagingId, name: 'staging' });
    expect(seen.at(-1)).toMatchObject({ server: 'b', path: '/v2/pets/7' });
    const foreign = await owner
      .post(`/projects/${slug}/tools/${tools.get('getPet')}/execute`)
      .send({
        args: { petId: '7' },
        environmentId: '00000000-0000-4000-8000-000000000000',
      });
    expect(foreign.body.error.code).toBe('NO_ENVIRONMENT');
  });

  it('refuses disabled tools', async () => {
    await prisma.tool.updateMany({
      where: { id: tools.get('gone'), workspaceId: ws },
      data: { enabled: false },
    });
    expect((await run('gone')).error!.code).toBe('TOOL_DISABLED');
  });

  it('lets editors run tools and refuses viewers', async () => {
    expect((await run('gzip', {}, editor)).ok).toBe(true);
    const res = await viewer
      .post(`/projects/${slug}/tools/${tools.get('gzip')}/execute`)
      .send({ args: {} });
    expect(res.status).toBe(403);
    const missing = await owner
      .post(`/projects/${slug}/tools/00000000-0000-4000-8000-000000000000/execute`)
      .send({ args: {} });
    expect(missing.status).toBe(404);
  });

  it('records invocations, with payloads only when the project logs them', async () => {
    const quiet = await run('createPet', { args: { name: 'Quiet' }, confirmed: true });
    const quietRow = await prisma.toolInvocation.findFirstOrThrow({
      where: { id: quiet.invocationId, workspaceId: ws },
    });
    expect(quietRow).toMatchObject({
      caller: 'CONSOLE',
      ok: true,
      httpStatus: 200,
      environmentName: 'prod',
      userId: owner.user.id,
      input: null,
      output: null,
    });

    await owner
      .patch(`/projects/${slug}`)
      .send({ version: 3, settings: { logPayloads: true } })
      .expect(200);
    const loud = await run('createPet', {
      args: { name: 'Loud', password: 'hunter2-hunter2' },
      confirmed: true,
    });
    const loudRow = await prisma.toolInvocation.findFirstOrThrow({
      where: { id: loud.invocationId, workspaceId: ws },
    });
    expect(loudRow.input).toEqual({ name: 'Loud', password: '•••' });
    expect(JSON.stringify(loudRow.output)).not.toContain('hunter2');

    const failed = await run('invalid', { args: {}, confirmed: true });
    const failedRow = await prisma.toolInvocation.findFirstOrThrow({
      where: { id: failed.invocationId, workspaceId: ws },
    });
    expect(failedRow).toMatchObject({
      ok: false,
      errorCode: 'UPSTREAM_HTTP_ERROR',
      httpStatus: 422,
    });
  });

  it('keeps environments that API keys are limited to', async () => {
    await owner
      .post('/api-keys')
      .send({
        name: 'Staging agent',
        projects: [{ projectId, environmentId: stagingId }],
      })
      .expect(201);
    const res = await owner.delete(`/projects/${slug}/environments/${stagingId}`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ENVIRONMENT_IN_USE');
  });

  it('never leaks a credential into results, stored rows or logs', async () => {
    const rows = await prisma.toolInvocation.findMany({ where: { workspaceId: ws } });
    expect(rows.length).toBeGreaterThan(10);
    const haystacks = [
      ...results.map((r) => JSON.stringify(r.body)),
      JSON.stringify(rows),
      logged.join('\n'),
    ];
    for (const secret of SECRETS) {
      for (const text of haystacks) expect(text).not.toContain(secret);
    }
  });
});
