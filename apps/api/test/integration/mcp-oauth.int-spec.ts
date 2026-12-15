import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createdApiKeySchema } from '@specagentify/shared';
import { JWT_VERIFICATION_CONFIG } from '../../src/auth/jwt-verifier.service';
import { analyzeSpec, generateOptionsFor } from '../../src/imports/import-plan';
import { normalizedBytes } from '../../src/imports/spec-parse';
import { McpGrantsService } from '../../src/mcp-grants/mcp-grants.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import {
  clientFor,
  newUser,
  type TestClient,
  type TestUser,
  TEST_ISSUER,
  tokenFor,
  useLocalJwksAuth,
} from './auth-helpers';
import { createTestApp } from './test-app';

const PUBLIC_API_URL = 'https://api.specagentify.test';
const ENV = {
  MCP_OAUTH_ENABLED: 'true',
  PUBLIC_API_URL,
  OUTBOUND_ALLOW_PRIVATE: 'true',
};

const SPEC = {
  openapi: '3.0.3',
  info: { title: 'Zoo', version: '1' },
  paths: {
    '/animals/{id}': {
      get: {
        operationId: 'getAnimal',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { 200: { description: 'ok' } },
      },
    },
    '/animals': {
      post: {
        operationId: 'addAnimal',
        requestBody: {
          content: {
            'application/json': {
              schema: { type: 'object', properties: { name: { type: 'string' } } },
            },
          },
        },
        responses: { 201: { description: 'created' } },
      },
    },
  },
};

const portOf = (server: { address(): AddressInfo | string | null }) =>
  (server.address() as AddressInfo).port;

/**
 * OAuth 2.1 for MCP clients (S19), end to end with production-shaped tokens
 * (ES256, pinned issuer, in-memory JWKS). The Supabase token names a person
 * and client; the grant made on our consent screen decides what it reaches.
 */
describe('MCP OAuth (S19)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let grants: McpGrantsService;
  let base: string;
  let upstream: Server;
  let otherKey: Awaited<ReturnType<typeof useLocalJwksAuth>>['otherKey'];
  let owner: TestClient;
  let ws: string;
  let zooId: string;
  let toolsetId: string;
  let readName: string;
  let writeName: string;
  const saved = new Map<string, string | undefined>();
  const upstreamCalls: string[] = [];

  async function seedTools(projectId: string, slug: string, workspaceId: string) {
    const candidates = analyzeSpec(
      normalizedBytes(SPEC),
      generateOptionsFor({ slug, toolNamePrefix: true }),
    ).candidates;
    await prisma.tool.createMany({
      data: candidates.map(({ tool }) => ({
        workspaceId,
        projectId,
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
      where: { id: projectId, workspaceId },
      data: { toolsVersion: { increment: 1 } },
    });
  }

  const clientToken = (
    user: TestUser,
    claims: Record<string, unknown> = {},
    expiresAt: number | string = '10m',
  ) =>
    tokenFor(user, { client_id: 'claude-client', aal: 'aal1', ...claims }, expiresAt);

  function rpc(
    token: string | null,
    method: string,
    params: object = {},
    path = 'zoo',
  ) {
    return fetch(`${base}/mcp/${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  }

  async function toolNames(token: string, path = 'zoo'): Promise<string[]> {
    const res = await rpc(token, 'tools/list', {}, path);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { tools: Array<{ name: string }> } };
    return body.result.tools.map((t) => t.name).sort();
  }

  async function connect(
    client: TestClient,
    body: Record<string, unknown> = {},
    workspace = ws,
  ): Promise<string> {
    const res = await client
      .post('/mcp-grants', workspace)
      .send({
        clientId: 'claude-client',
        clientName: 'Claude',
        projectId: zooId,
        access: 'read',
        ...body,
      })
      .expect(201);
    return res.body.id as string;
  }

  beforeAll(async () => {
    for (const [name, value] of Object.entries(ENV)) {
      saved.set(name, process.env[name]);
      process.env[name] = value;
    }
    for (const name of ['SUPABASE_URL', 'SUPABASE_JWT_SECRET', 'DISABLE_AUTH']) {
      saved.set(name, process.env[name]);
    }
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    upstream = await new Promise<Server>((resolve) => {
      const server = createServer((req, res) => {
        upstreamCalls.push(`${req.method} ${req.url}`);
        req.resume();
        req.on('end', () =>
          res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'),
        );
      });
      server.listen(0, '127.0.0.1', () => resolve(server));
    });
    const auth = await useLocalJwksAuth();
    otherKey = auth.otherKey;
    app = await createTestApp([], (b) =>
      b.overrideProvider(JWT_VERIFICATION_CONFIG).useValue(auth.config),
    );
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${portOf(app.getHttpServer())}`;
    prisma = app.get(PrismaService);
    grants = app.get(McpGrantsService);

    owner = await clientFor(app, newUser('oauth-owner'));
    ws = await owner.signIn();
    owner = await clientFor(app, owner.user, ws);
    const environment = {
      name: 'prod',
      baseUrl: `http://127.0.0.1:${portOf(upstream)}`,
    };
    zooId = (
      await owner
        .post('/projects')
        .send({ name: 'Zoo', slug: 'zoo', environment })
        .expect(201)
    ).body.id;
    await seedTools(zooId, 'zoo', ws);
    const tools = await prisma.tool.findMany({
      where: { workspaceId: ws, projectId: zooId },
      select: { id: true, method: true, wireName: true },
    });
    const readTool = tools.find((t) => t.method.toUpperCase() === 'GET')!;
    readName = readTool.wireName;
    writeName = tools.find((t) => t.method.toUpperCase() === 'POST')!.wireName;
    toolsetId = (
      await owner
        .post('/projects/zoo/toolsets')
        .send({ name: 'Readers', slug: 'readers', toolIds: [readTool.id] })
        .expect(201)
    ).body.id;
    await owner
      .post('/projects')
      .send({ name: 'Zoo two', slug: 'zoo-two', environment })
      .expect(201);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await grants.flushPending();
    await app.close();
    await new Promise((resolve) => upstream.close(resolve));
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  describe('protected resource metadata (RFC 9728)', () => {
    it('names this resource and Supabase as its authorization server', async () => {
      const res = await fetch(`${base}/.well-known/oauth-protected-resource/mcp/zoo`);
      expect(res.status).toBe(200);
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
      expect(await res.json()).toEqual({
        resource: `${PUBLIC_API_URL}/mcp/zoo`,
        authorization_servers: [TEST_ISSUER],
        bearer_methods_supported: ['header'],
        resource_name: 'SpecAgentify',
      });
      const toolset = await fetch(
        `${base}/.well-known/oauth-protected-resource/mcp/zoo/readers`,
      );
      expect(((await toolset.json()) as { resource: string }).resource).toBe(
        `${PUBLIC_API_URL}/mcp/zoo/readers`,
      );
    });

    it('answers any well-formed slug the same way and 404s malformed ones', async () => {
      const unknown = await fetch(
        `${base}/.well-known/oauth-protected-resource/mcp/nope-x`,
      );
      expect(unknown.status).toBe(200);
      const bad = await fetch(
        `${base}/.well-known/oauth-protected-resource/mcp/Bad_Slug`,
      );
      expect(bad.status).toBe(404);
    });
  });

  describe('authentication', () => {
    const metadata = `resource_metadata="${PUBLIC_API_URL}/.well-known/oauth-protected-resource/mcp/zoo"`;

    it('challenges a request with no token', async () => {
      const res = await rpc(null, 'tools/list');
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe(
        `Bearer realm="specagentify", ${metadata}`,
      );
    });

    it('challenges tokens it must not trust', async () => {
      const tokens = [
        // A person's own session (no client): never usable as an agent.
        await tokenFor(owner.user),
        await clientToken(owner.user, { iss: 'https://other.supabase.co/auth/v1' }),
        await clientToken(owner.user, { aud: `${PUBLIC_API_URL}/mcp/zoo-two` }),
        await clientToken(owner.user, {}, Math.floor(Date.now() / 1000) - 120),
        await tokenFor(owner.user, { client_id: 'claude-client' }, '10m', otherKey),
      ];
      for (const token of tokens) {
        const res = await rpc(token, 'tools/list');
        expect(res.status).toBe(401);
        expect(res.headers.get('www-authenticate')).toBe(
          `Bearer realm="specagentify", error="invalid_token", ${metadata}`,
        );
      }
    });

    it('refuses a client token on the user API', async () => {
      const res = await fetch(`${base}/api/auth/me`, {
        headers: { authorization: `Bearer ${await clientToken(owner.user)}` },
      });
      expect(res.status).toBe(401);
    });

    it('answers 403 without a step-up challenge when no grant exists', async () => {
      const res = await rpc(
        await clientToken(owner.user, { client_id: 'never-seen' }),
        'tools/list',
      );
      expect(res.status).toBe(403);
      expect(res.headers.get('www-authenticate')).toBeNull();
      const body = (await res.json()) as { code: string; hint: string };
      expect(body.code).toBe('FORBIDDEN');
      expect(body.hint).toMatch(/Account → Security/);
    });
  });

  describe('grants', () => {
    it('a read-only grant never lists or calls tools that change data', async () => {
      const grantId = await connect(owner);
      const token = await clientToken(owner.user);
      expect(await toolNames(token)).toEqual([readName]);

      const write = await rpc(token, 'tools/call', {
        name: writeName,
        arguments: { body: { name: 'Leo' } },
      });
      const writeBody = (await write.json()) as { error?: { message: string } };
      expect(writeBody.error?.message).toContain(writeName);

      const read = await rpc(token, 'tools/call', {
        name: readName,
        arguments: { id: 'leo' },
      });
      expect(read.status).toBe(200);
      expect(upstreamCalls).toEqual(['GET /animals/leo']);

      const invocation = await prisma.toolInvocation.findFirstOrThrow({
        where: { workspaceId: ws, projectId: zooId },
        orderBy: { createdAt: 'desc' },
      });
      expect(invocation).toMatchObject({
        caller: 'MCP',
        apiKeyId: null,
        userId: owner.user.id,
        mcpGrantId: grantId,
      });
      await grants.flushPending();
      const row = await prisma.mcpGrant.findFirstOrThrow({
        where: { id: grantId, workspaceId: ws },
      });
      expect(row.lastUsedAt).not.toBeNull();
    });

    it('reaches only the granted project (403 with a hint elsewhere)', async () => {
      const token = await clientToken(owner.user);
      const res = await rpc(token, 'tools/list', {}, 'zoo-two');
      expect(res.status).toBe(403);
      // An all-tools grant may also use the project's toolset endpoints.
      expect(await toolNames(token, 'zoo/readers')).toEqual([readName]);
    });

    it('connecting again replaces the grant and its scope', async () => {
      const before = await prisma.mcpGrant.findFirstOrThrow({
        where: { workspaceId: ws, clientId: 'claude-client', revokedAt: null },
      });
      await connect(owner, { access: 'write', toolsetId });
      const token = await clientToken(owner.user);
      expect((await rpc(token, 'tools/list')).status).toBe(403);
      expect(await toolNames(token, 'zoo/readers')).toEqual([readName]);

      const revoked = await prisma.mcpGrant.findFirstOrThrow({
        where: { id: before.id, workspaceId: ws },
      });
      expect(revoked.revokedAt).not.toBeNull();
      const audit = await prisma.auditEvent.findMany({
        where: { workspaceId: ws, action: { startsWith: 'mcp_grant.' } },
        orderBy: { createdAt: 'asc' },
        select: { action: true, metadata: true },
      });
      expect(audit.map((a) => a.action)).toEqual([
        'mcp_grant.created',
        'mcp_grant.revoked',
        'mcp_grant.created',
      ]);
      expect(audit[1]!.metadata).toMatchObject({
        reason: 'replaced',
        client: 'Claude',
      });
    });

    it('lists active grants and revoking stops the next request', async () => {
      const list = await owner.get('/mcp-grants').expect(200);
      expect(list.body.items).toEqual([
        expect.objectContaining({
          clientName: 'Claude',
          access: 'write',
          project: expect.objectContaining({ slug: 'zoo' }),
          toolset: expect.objectContaining({ slug: 'readers' }),
          user: { id: owner.user.id, email: owner.user.email },
        }),
      ]);
      const token = await clientToken(owner.user);
      expect((await rpc(token, 'tools/list', {}, 'zoo/readers')).status).toBe(200);
      await owner.delete(`/mcp-grants/${list.body.items[0].id}`).expect(204);
      expect((await rpc(token, 'tools/list', {}, 'zoo/readers')).status).toBe(403);
      expect((await owner.get('/mcp-grants').expect(200)).body.items).toEqual([]);
      await owner.delete(`/mcp-grants/${list.body.items[0].id}`).expect(404);
    });

    it('applies the workspace MFA policy to the token', async () => {
      await connect(owner);
      await prisma.workspace.update({
        where: { id: ws },
        data: { settings: { requireMfa: true } },
      });
      try {
        expect((await rpc(await clientToken(owner.user), 'tools/list')).status).toBe(
          403,
        );
        expect(
          (await rpc(await clientToken(owner.user, { aal: 'aal2' }), 'tools/list'))
            .status,
        ).toBe(200);
      } finally {
        await prisma.workspace.update({ where: { id: ws }, data: { settings: {} } });
      }
    });

    it('refuses a toolset from another project and unknown clients ids', async () => {
      await owner
        .post('/mcp-grants')
        .send({
          clientId: 'x',
          clientName: 'X',
          projectId: zooId,
          toolsetId: '00000000-0000-4000-8000-000000000000',
          access: 'read',
        })
        .expect(404);
      await owner
        .post('/mcp-grants')
        .send({
          clientId: 'has space',
          clientName: 'X',
          projectId: zooId,
          access: 'read',
        })
        .expect(400);
    });

    it('revokes the grants of a member who loses access', async () => {
      const team = await owner
        .post('/workspaces', null)
        .send({ name: 'Zoo team' })
        .expect(201);
      const teamId = team.body.id as string;
      const teamOwner = await clientFor(app, owner.user, teamId);
      const teamProject = await teamOwner
        .post('/projects')
        .send({ name: 'Team zoo', slug: 'team-zoo' })
        .expect(201);
      const member = await clientFor(app, newUser('oauth-member'));
      await member.signIn();
      await prisma.workspaceMember.create({
        data: { workspaceId: teamId, userId: member.user.id, role: 'EDITOR' },
      });
      const grantId = await connect(
        member,
        { clientId: 'member-client', projectId: teamProject.body.id },
        teamId,
      );
      const token = await clientToken(member.user, { client_id: 'member-client' });
      expect((await rpc(token, 'tools/list', {}, 'team-zoo')).status).toBe(200);

      await teamOwner
        .patch(`/workspaces/${teamId}/members/${member.user.id}`)
        .send({ role: 'VIEWER' })
        .expect(200);
      expect((await rpc(token, 'tools/list', {}, 'team-zoo')).status).toBe(403);
      const row = await prisma.mcpGrant.findFirstOrThrow({
        where: { id: grantId, workspaceId: teamId },
      });
      expect(row.revokedAt).not.toBeNull();
    });
  });

  it('API keys keep working with OAuth on', async () => {
    const res = await owner
      .post('/api-keys')
      .send({ name: 'Classic', projects: [{ projectId: zooId }] })
      .expect(201);
    const { key } = createdApiKeySchema.parse(res.body);
    expect(await toolNames(key)).toEqual([readName]);
    const bad = await rpc('sa_test_nope', 'tools/list');
    expect(bad.status).toBe(401);
    expect(bad.headers.get('www-authenticate')).toContain('resource_metadata=');
  });
});
