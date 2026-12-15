import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { type CallToolResult, McpError } from '@modelcontextprotocol/sdk/types.js';
import { createdApiKeySchema } from '@specagentify/shared';
import { analyzeSpec, generateOptionsFor } from '../../src/imports/import-plan';
import { normalizedBytes } from '../../src/imports/spec-parse';
import { ToolRegistryCache } from '../../src/mcp/tool-registry.cache';
import { PrismaService } from '../../src/prisma/prisma.service';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { createTestApp } from './test-app';

const MAX_CHARS = 2_000;
const TOOL_LIMIT = 6;
const KEY_LIMIT = 150;
const ALLOWED_ORIGIN = 'https://allowed.example';
const ENV = {
  MCP_MAX_RESULT_CHARS: String(MAX_CHARS),
  MCP_TOOL_RATE_LIMIT_PER_MINUTE: String(TOOL_LIMIT),
  MCP_RATE_LIMIT_PER_MINUTE: String(KEY_LIMIT),
  MCP_ALLOWED_ORIGINS: ALLOWED_ORIGIN,
  OUTBOUND_ALLOW_PRIVATE: 'true',
};

type Seen = { server: 'a' | 'b'; method: string; path: string; body: string };

/** Fake upstream: fixed answers for a few paths, otherwise an echo. */
function startUpstream(name: 'a' | 'b', seen: Seen[]): Promise<Server> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://upstream');
      const record: Seen = {
        server: name,
        method: req.method ?? '',
        path: url.pathname,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      seen.push(record);
      const json = (value: unknown) =>
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify(value));
      if (url.pathname.startsWith('/pets/')) {
        json({ id: url.pathname.slice(6), name: `pet from ${name}` });
      } else if (url.pathname === '/mismatch') {
        json({ count: 'many' });
      } else if (url.pathname === '/big') {
        res.writeHead(200, { 'content-type': 'text/plain' }).end('x'.repeat(10_000));
      } else {
        json(record);
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const portOf = (server: Server | ReturnType<NestExpressApplication['getHttpServer']>) =>
  (server.address() as AddressInfo).port;

const ok200 = { description: 'ok' };
const json = (schema: object) => ({
  description: 'ok',
  content: { 'application/json': { schema } },
});

const SPEC = {
  openapi: '3.0.3',
  info: { title: 'Pets', version: '1' },
  paths: {
    '/pets/{petId}': {
      get: {
        operationId: 'getPet',
        summary: 'Get a pet',
        parameters: [
          { name: 'petId', in: 'path', required: true, schema: { type: 'string' } },
          {
            name: 'limit',
            in: 'query',
            description: 'How many related pets to include',
            schema: { type: 'integer', minimum: 1, maximum: 100 },
          },
          {
            name: 'status',
            in: 'query',
            description: 'Only pets with this status',
            schema: { type: 'string', enum: ['available', 'sold'] },
          },
          {
            name: 'since',
            in: 'query',
            description: 'Changed after this time',
            schema: { type: 'string', format: 'date-time' },
          },
        ],
        responses: {
          200: json({
            type: 'object',
            properties: { id: { type: 'string' }, name: { type: 'string' } },
            required: ['id'],
          }),
        },
      },
    },
    '/pets': {
      post: {
        operationId: 'createPet',
        summary: 'Create a pet',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { name: { type: 'string' } },
                required: ['name'],
              },
            },
          },
        },
        responses: { 201: { description: 'created' } },
      },
    },
    '/mismatch': {
      get: {
        operationId: 'countPets',
        summary: 'Count pets',
        responses: {
          200: json({
            type: 'object',
            properties: { count: { type: 'integer' } },
            required: ['count'],
          }),
        },
      },
    },
    '/big': {
      get: { operationId: 'dumpPets', summary: 'Dump pets', responses: { 200: ok200 } },
    },
    '/limited': {
      get: { operationId: 'pingPets', summary: 'Ping pets', responses: { 200: ok200 } },
    },
  },
};

/** N read-only operations, for pagination and timing. */
function bulkSpec(count: number) {
  const paths: Record<string, unknown> = {};
  for (let i = 0; i < count; i++) {
    paths[`/things${i}`] = {
      get: {
        operationId: `getThing${i}`,
        summary: `Get thing ${i}`,
        parameters: [
          {
            name: 'q',
            in: 'query',
            description: 'Search text',
            schema: { type: 'string', maxLength: 50 },
          },
        ],
        responses: {
          200: json({ type: 'object', properties: { id: { type: 'integer' } } }),
        },
      },
    };
  }
  return { openapi: '3.0.3', info: { title: 'Bulk', version: '1' }, paths };
}

describe('MCP server', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let owner: TestClient;
  let ws: string;
  let base: string;
  let upstreamA: Server;
  let upstreamB: Server;
  const seen: Seen[] = [];
  const saved = new Map<string, string | undefined>();
  const tools = new Map<string, string>();
  const keys = new Map<string, { id: string; key: string }>();
  const clients: Client[] = [];
  let projectId: string;
  let stagingId: string;
  let otherProjectId: string;
  let bulkProjectId: string;

  async function seedTools(
    project: { id: string; slug: string },
    spec: Record<string, unknown>,
  ) {
    const candidates = analyzeSpec(
      normalizedBytes(spec),
      generateOptionsFor({ slug: project.slug, toolNamePrefix: true }),
    ).candidates;
    await prisma.tool.createMany({
      data: candidates.map(({ tool }) => ({
        workspaceId: ws,
        projectId: project.id,
        source: 'OPENAPI' as const,
        sourceOperationRef: tool.sourceOperationRef,
        contentHash: tool.contentHash,
        canonicalName: tool.canonicalName,
        wireName: tool.wireName,
        method: tool.method,
        canonicalPath: tool.canonicalPath,
        base: tool as unknown as object,
      })),
    });
    await prisma.project.updateMany({
      where: { id: project.id, workspaceId: ws },
      data: { toolsVersion: { increment: 1 } },
    });
    const rows = await prisma.tool.findMany({
      where: { workspaceId: ws, projectId: project.id },
      select: { id: true, sourceOperationRef: true },
    });
    for (const row of rows) tools.set(row.sourceOperationRef ?? '', row.id);
  }

  async function createKey(
    label: string,
    projects: Array<{ projectId: string; environmentId?: string }>,
    capabilities: string[],
  ) {
    const res = await owner
      .post('/api-keys')
      .send({ name: label, projects, capabilities })
      .expect(201);
    const created = createdApiKeySchema.parse(res.body);
    keys.set(label, { id: created.apiKey.id, key: created.key });
    return created.key;
  }

  async function connect(label: string, slug = 'pets'): Promise<Client> {
    const client = new Client({ name: 'mcp-int-test', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`${base}/mcp/${slug}`),
      {
        requestInit: { headers: { Authorization: `Bearer ${keys.get(label)!.key}` } },
      },
    );
    await client.connect(transport);
    clients.push(client);
    return client;
  }

  /** One raw JSON-RPC POST, as a client without the SDK would send it. */
  function rpc(
    label: string | null,
    method: string,
    params: object = {},
    headers: Record<string, string> = {},
    slug = 'pets',
  ) {
    return fetch(`${base}/mcp/${slug}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
        ...(label ? { authorization: `Bearer ${keys.get(label)!.key}` } : {}),
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  }

  const textOf = (result: CallToolResult) =>
    (result.content[0] as { type: 'text'; text: string }).text;
  const call = (client: Client, name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args }) as Promise<CallToolResult>;
  const wire = (ref: string) => `pets_${ref}`;

  beforeAll(async () => {
    for (const [name, value] of Object.entries(ENV)) {
      saved.set(name, process.env[name]);
      process.env[name] = value;
    }
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    upstreamA = await startUpstream('a', seen);
    upstreamB = await startUpstream('b', seen);
    useHs256Auth();
    app = await createTestApp();
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${portOf(app.getHttpServer())}`;
    prisma = app.get(PrismaService);
    owner = await clientFor(app, newUser('mcp-owner'));
    ws = await owner.signIn();
    owner = await clientFor(app, owner.user, ws);

    const project = await owner
      .post('/projects')
      .send({
        name: 'MCP pets',
        slug: 'pets',
        description: 'The pet store, for agents.',
        environment: { name: 'prod', baseUrl: `http://127.0.0.1:${portOf(upstreamA)}` },
      })
      .expect(201);
    projectId = project.body.id;
    const staging = await owner
      .post('/projects/pets/environments')
      .send({ name: 'staging', baseUrl: `http://127.0.0.1:${portOf(upstreamB)}` })
      .expect(201);
    stagingId = staging.body.id;
    await seedTools({ id: projectId, slug: 'pets' }, SPEC);

    const other = await owner
      .post('/projects')
      .send({
        name: 'Other',
        slug: 'pets-other',
        environment: { name: 'prod', baseUrl: `http://127.0.0.1:${portOf(upstreamA)}` },
      })
      .expect(201);
    otherProjectId = other.body.id;
    const bulk = await owner
      .post('/projects')
      .send({
        name: 'Bulk',
        slug: 'things',
        environment: { name: 'prod', baseUrl: `http://127.0.0.1:${portOf(upstreamA)}` },
      })
      .expect(201);
    bulkProjectId = bulk.body.id;
    await seedTools({ id: bulkProjectId, slug: 'things' }, bulkSpec(300));

    const all = ['mcp:tools:list', 'mcp:tools:call:read', 'mcp:tools:call:write'];
    const read = ['mcp:tools:list', 'mcp:tools:call:read'];
    await createKey('full', [{ projectId }], all);
    await createKey('read', [{ projectId }], read);
    await createKey('no-list', [{ projectId }], ['mcp:tools:call:read']);
    await createKey('pinned', [{ projectId, environmentId: stagingId }], read);
    await createKey('other', [{ projectId: otherProjectId }], all);
    await createKey('bulk', [{ projectId: bulkProjectId }], read);
    await createKey('flood', [{ projectId: bulkProjectId }], read);
    await createKey('revoked', [{ projectId }], read);
  });

  afterAll(async () => {
    await Promise.allSettled(clients.map((client) => client.close()));
    jest.restoreAllMocks();
    await app.close();
    upstreamA.close();
    upstreamB.close();
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  describe('initialize and tools/list', () => {
    it('sends instructions about the project and the key (W19)', async () => {
      const client = await connect('read');
      const instructions = client.getInstructions() ?? '';
      expect(instructions).toContain('Tools for the "MCP pets" API.');
      expect(instructions).toContain('The pet store, for agents.');
      expect(instructions).toContain('can only call read-only tools');
      expect(instructions.toLowerCase()).not.toContain('stub');
      expect(client.getServerCapabilities()?.tools).toEqual({ listChanged: false });
    });

    it('keeps descriptions, formats, enums and bounds (W6) and equals the S06 preview', async () => {
      const client = await connect('full');
      const { tools: listed } = await client.listTools();
      const getPet = listed.find((t) => t.name === wire('pets_get'));
      expect(getPet).toBeDefined();
      const props = getPet!.inputSchema.properties as Record<
        string,
        Record<string, unknown>
      >;
      expect(props.limit).toMatchObject({
        type: 'integer',
        minimum: 1,
        maximum: 100,
        description: expect.stringContaining('How many related pets'),
      });
      expect(props.status).toMatchObject({ enum: ['available', 'sold'] });
      expect(props.since).toMatchObject({ format: 'date-time' });
      expect(getPet!.outputSchema).toBeDefined();
      expect(getPet!.annotations?.readOnlyHint).toBe(true);
      expect(
        (getPet!._meta as { specagentify: { definitionHash: string } }).specagentify
          .definitionHash,
      ).toMatch(/^[0-9a-f]{64}$/);

      const detail = await owner
        .get(`/projects/pets/tools/${tools.get('GET /pets/{petId}')}`)
        .expect(200);
      expect(getPet).toEqual(JSON.parse(JSON.stringify(detail.body.wirePreview)));
    });

    it('lists only the tools a key may call', async () => {
      const full = (await (await connect('full')).listTools()).tools.map((t) => t.name);
      const read = (await (await connect('read')).listTools()).tools.map((t) => t.name);
      expect(full).toContain(wire('pets_create'));
      expect(read).not.toContain(wire('pets_create'));
      expect(read).toContain(wire('pets_get'));
    });

    it('refuses tools/list without the list capability', async () => {
      const client = await connect('no-list');
      await expect(client.listTools()).rejects.toThrow(/mcp:tools:list/);
    });

    it('pages large lists and rejects stale cursors', async () => {
      const client = await connect('bulk', 'things');
      const first = await client.listTools();
      expect(first.tools).toHaveLength(200);
      expect(first.nextCursor).toBeDefined();
      const second = await client.listTools({ cursor: first.nextCursor! });
      expect(second.tools).toHaveLength(100);
      expect(second.nextCursor).toBeUndefined();
      const names = new Set([...first.tools, ...second.tools].map((t) => t.name));
      expect(names.size).toBe(300);

      await expect(client.listTools({ cursor: 'garbage' })).rejects.toThrow(/cursor/);
      await prisma.project.updateMany({
        where: { id: bulkProjectId, workspaceId: ws },
        data: { toolsVersion: { increment: 1 } },
      });
      await expect(client.listTools({ cursor: first.nextCursor! })).rejects.toThrow(
        /tool list changed/,
      );
    });

    it('serves a warm list without reading tools, fast (W8)', async () => {
      const cache = app.get(ToolRegistryCache);
      const build = jest.spyOn(cache as unknown as { build: () => unknown }, 'build');
      const findProject = jest.spyOn(prisma.project, 'findFirst');
      expect((await rpc('bulk', 'tools/list', {}, {}, 'things')).status).toBe(200);
      build.mockClear();
      findProject.mockClear();

      const timings: number[] = [];
      for (let i = 0; i < 40; i++) {
        const started = performance.now();
        const res = await rpc('bulk', 'tools/list', {}, {}, 'things');
        const body = (await res.json()) as { result: { tools: unknown[] } };
        timings.push(performance.now() - started);
        expect(body.result.tools).toHaveLength(200);
      }
      expect(build).not.toHaveBeenCalled();
      // The guard's project lookup is the only MCP query per request.
      expect(findProject).toHaveBeenCalledTimes(40);
      build.mockRestore();
      findProject.mockRestore();
      timings.sort((a, b) => a - b);
      const p95 = timings[Math.floor(timings.length * 0.95) - 1]!;
      expect(p95).toBeLessThan(process.env.CI ? 250 : 50);
    });
  });

  describe('tools/call', () => {
    it('calls a GET tool and returns valid structured content', async () => {
      const client = await connect('full');
      const result = await call(client, wire('pets_get'), { petId: 'rex', limit: 5 });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({ id: 'rex', name: 'pet from a' });
      expect(JSON.parse(textOf(result))).toEqual({ id: 'rex', name: 'pet from a' });
      expect(result._meta).toMatchObject({
        specagentify: { invocationId: expect.any(String) },
      });
      const row = await prisma.toolInvocation.findFirst({
        where: {
          workspaceId: ws,
          id: (result._meta as { specagentify: { invocationId: string } }).specagentify
            .invocationId,
        },
      });
      expect(row).toMatchObject({
        caller: 'MCP',
        ok: true,
        apiKeyId: keys.get('full')!.id,
      });
    });

    it('sends a POST tool’s body as JSON (W1)', async () => {
      const client = await connect('full');
      const result = await call(client, wire('pets_create'), { name: 'Rex' });
      expect(result.isError).toBeFalsy();
      const echoed = JSON.parse(textOf(result)) as Seen;
      expect(echoed.method).toBe('POST');
      expect(JSON.parse(echoed.body)).toEqual({ name: 'Rex' });
    });

    it('returns field messages for invalid arguments', async () => {
      const client = await connect('full');
      const result = await call(client, wire('pets_get'), {
        petId: 'rex',
        limit: 1000,
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toMatch(/^ARGS_INVALID: /);
      expect(textOf(result)).toContain('- /limit:');
    });

    it('truncates large results with a notice (W7)', async () => {
      const client = await connect('full');
      const result = await call(client, wire('bigs_list'), {});
      expect(result.isError).toBeFalsy();
      expect(textOf(result)).toContain(
        `[Truncated: showing the first ${MAX_CHARS} of 10000 characters.`,
      );
    });

    it('turns an output that breaks the schema into an error that keeps the data', async () => {
      const client = await connect('full');
      const result = await call(client, wire('mismatches_list'), {});
      expect(result.isError).toBe(true);
      expect(textOf(result)).toMatch(/^OUTPUT_SCHEMA_MISMATCH: The call succeeded/);
      expect(textOf(result)).toContain('"count": "many"');
    });

    it('hides mutating tools from read-only keys', async () => {
      const client = await connect('read');
      await expect(call(client, wire('pets_create'), { name: 'Rex' })).rejects.toThrow(
        McpError,
      );
      expect(seen.filter((s) => s.method === 'POST')).toHaveLength(1);
    });

    it('uses the environment the key is pinned to', async () => {
      const client = await connect('pinned');
      const result = await call(client, wire('pets_get'), { petId: 'p1' });
      expect(result.structuredContent).toEqual({ id: 'p1', name: 'pet from b' });
    });

    it('drops disabled tools from the list and refuses calls until re-enabled', async () => {
      const client = await connect('full');
      const id = tools.get('GET /mismatch')!;
      await owner
        .post('/projects/pets/tools/bulk')
        .send({ toolIds: [id], action: 'disable' })
        .expect(200);
      expect((await client.listTools()).tools.map((t) => t.name)).not.toContain(
        wire('mismatches_list'),
      );
      await expect(call(client, wire('mismatches_list'), {})).rejects.toThrow(
        /Unknown tool/,
      );
      await owner
        .post('/projects/pets/tools/bulk')
        .send({ toolIds: [id], action: 'enable' })
        .expect(200);
      expect((await client.listTools()).tools.map((t) => t.name)).toContain(
        wire('mismatches_list'),
      );
    });

    it('limits calls per key and tool with an MCP-friendly result', async () => {
      const client = await connect('read');
      for (let i = 0; i < TOOL_LIMIT; i++) {
        expect((await call(client, wire('limiteds_list'), {})).isError).toBeFalsy();
      }
      const limited = await call(client, wire('limiteds_list'), {});
      expect(limited.isError).toBe(true);
      expect(textOf(limited)).toMatch(/^RATE_LIMITED: /);
      expect(textOf(limited)).toMatch(/Retry after \d+ s\./);
      // Another key has its own budget.
      expect(
        (await call(await connect('full'), wire('limiteds_list'), {})).isError,
      ).toBeFalsy();
    });
  });

  describe('HTTP access', () => {
    it('404s for a project outside the key’s scope or unknown', async () => {
      expect((await rpc('other', 'tools/list')).status).toBe(404);
      expect((await rpc('full', 'tools/list', {}, {}, 'nope')).status).toBe(404);
      expect((await rpc('other', 'tools/list', {}, {}, 'pets-other')).status).toBe(200);
    });

    it('401s without a valid key (OAuth off: no resource metadata to point at)', async () => {
      await owner.post(`/api-keys/${keys.get('revoked')!.id}/revoke`).expect(200);
      for (const res of [
        await rpc(null, 'tools/list'),
        await rpc('revoked', 'tools/list'),
      ]) {
        expect(res.status).toBe(401);
        expect(res.headers.get('www-authenticate')).toBe('Bearer realm="specagentify"');
      }
      // No OAuth (S19) while it's off: no metadata document either.
      const prm = await fetch(`${base}/.well-known/oauth-protected-resource/mcp/pets`);
      expect(prm.status).toBe(404);
    });

    it('rejects browser origins that are not allowlisted', async () => {
      expect(
        (await rpc('read', 'tools/list', {}, { origin: 'https://evil.example' }))
          .status,
      ).toBe(403);
      expect(
        (await rpc('read', 'tools/list', {}, { origin: ALLOWED_ORIGIN })).status,
      ).toBe(200);
    });

    it('answers GET and DELETE with 405', async () => {
      for (const method of ['GET', 'DELETE']) {
        const res = await fetch(`${base}/mcp/pets`, {
          method,
          headers: { authorization: `Bearer ${keys.get('read')!.key}` },
        });
        expect(res.status).toBe(405);
        expect(res.headers.get('allow')).toBe('POST');
      }
    });

    it('rejects an unsupported protocol version', async () => {
      const res = await rpc(
        'read',
        'tools/list',
        {},
        { 'mcp-protocol-version': '1999-01-01' },
      );
      expect(res.status).toBe(400);
      expect(await res.text()).toContain('Unsupported protocol version');
    });

    it('does not leak internal errors to agents', async () => {
      const cache = app.get(ToolRegistryCache);
      const spy = jest
        .spyOn(cache, 'get')
        .mockRejectedValueOnce(new Error('db exploded'));
      const res = await rpc('read', 'tools/list');
      const body = (await res.json()) as { error: { code: number; message: string } };
      spy.mockRestore();
      expect(body.error.code).toBe(-32603);
      expect(body.error.message).toMatch(/Internal error \(request [0-9a-f-]+\)$/);
      expect(body.error.message).not.toContain('exploded');
    });

    it('throttles each key over its per-minute budget', async () => {
      let limited: Response | undefined;
      for (let i = 0; i <= KEY_LIMIT && !limited; i++) {
        const res = await rpc('flood', 'tools/list', {}, {}, 'things');
        if (res.status === 429) limited = res;
        else await res.arrayBuffer();
      }
      expect(limited?.status).toBe(429);
      // Other keys are unaffected.
      expect((await rpc('bulk', 'tools/list', {}, {}, 'things')).status).toBe(200);
    });
  });
});
