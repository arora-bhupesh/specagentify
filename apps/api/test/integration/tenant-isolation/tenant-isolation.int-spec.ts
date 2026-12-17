import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomBytes, randomUUID } from 'node:crypto';
import { listRoutes } from '../../../src/authz/route-inventory';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { clientFor, newUser, type TestClient, useHs256Auth } from '../auth-helpers';
import { createTestApp } from '../test-app';
import { type IsolationFixtures, isolationCases } from './registry';

const key = (method: string, route: string) => `${method} ${route}`;

describe('Tenant isolation (generated from the route inventory)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let victim: TestClient;
  let attacker: TestClient;
  let fixtures: IsolationFixtures;
  let attackerWorkspace: string;

  beforeAll(async () => {
    useHs256Auth();
    app = await createTestApp();
    prisma = app.get(PrismaService);

    victim = await clientFor(app, newUser('victim'));
    const victimWs = await victim.signIn();
    victim = await clientFor(app, victim.user, victimWs);
    attacker = await clientFor(app, newUser('attacker'));
    attackerWorkspace = await attacker.signIn();

    const suffix = randomBytes(3).toString('hex');
    const projectSlug = `victim-only-${suffix}`;
    const sharedSlug = `shared-${suffix}`;
    await victim
      .post('/projects')
      .send({ name: 'Victim', slug: projectSlug })
      .expect(201);
    const shared = await victim
      .post('/projects')
      .send({
        name: 'Shared',
        slug: sharedSlug,
        environment: { name: 'prod', baseUrl: 'https://victim.example.com' },
      })
      .expect(201);
    await attacker
      .post('/projects', attackerWorkspace)
      .send({ name: 'Mine', slug: sharedSlug })
      .expect(201);

    const operation = await prisma.operation.create({
      data: {
        workspaceId: victimWs,
        type: 'OPENAPI_IMPORT',
        jobType: 'import.openapi.v1',
        status: 'FAILED',
        errorCode: 'BAD_SPEC',
        finishedAt: new Date(),
      },
    });

    const sharedProject = await prisma.project.findFirstOrThrow({
      where: { workspaceId: victimWs, slug: sharedSlug },
    });
    const importPreview = await prisma.importPreview.create({
      data: {
        workspaceId: victimWs,
        projectId: sharedProject.id,
        specSha256: '0'.repeat(64),
        objectKey: `workspaces/${victimWs}/specs/${sharedProject.id}/${'0'.repeat(64)}.json`,
        sourceKind: 'paste',
        generateOptions: {},
        diff: { added: [], changed: [], removed: [], reappeared: [] },
        baseToolsVersion: 0,
        expiresAt: new Date(Date.now() + 30 * 60_000),
      },
    });

    const victimTool = await victim
      .post(`/projects/${sharedSlug}/tools/manual`)
      .send({ method: 'GET', path: '/secret', summary: 'Victim tool' })
      .expect(201);

    const victimProfile = await victim
      .post(`/projects/${sharedSlug}/auth-profiles`)
      .send({
        name: 'Victim key',
        type: 'BEARER',
        config: {},
        secret: 'victim-secret-value-1234',
      })
      .expect(201);

    const victimKey = await victim
      .post('/api-keys')
      .send({ name: 'Victim agent', projects: [{ projectId: sharedProject.id }] })
      .expect(201);

    const invocation = await prisma.toolInvocation.create({
      data: {
        id: randomUUID(),
        workspaceId: victimWs,
        projectId: sharedProject.id,
        toolId: victimTool.body.id,
        toolNameSnapshot: 'victim_tool',
        caller: 'CONSOLE',
        ok: true,
        durationMs: 1,
        input: { note: 'victim payload' },
      },
    });

    await victim
      .post(`/projects/${sharedSlug}/toolsets`)
      .send({ name: 'Victim set', slug: 'victim-set', toolIds: [victimTool.body.id] })
      .expect(201);

    const victimPolicy = await victim
      .post('/policies')
      .send({
        scope: 'TOOL',
        kind: 'GUIDANCE',
        projectId: sharedProject.id,
        toolId: victimTool.body.id,
        name: 'Victim guidance',
        content: 'Only for the victim.',
      })
      .expect(201);

    const victimHook = await victim
      .post('/hooks')
      .send({
        scope: 'TOOL',
        phase: 'POST',
        projectId: sharedProject.id,
        toolId: victimTool.body.id,
        name: 'Victim hook',
        steps: [{ type: 'pick', path: 'data' }],
      })
      .expect(201);

    const victimSuite = await prisma.evalSuite.create({
      data: {
        workspaceId: victimWs,
        projectId: sharedProject.id,
        name: 'Victim suite',
        tasks: [],
      },
    });
    const victimRun = await prisma.evalRun.create({
      data: {
        workspaceId: victimWs,
        projectId: sharedProject.id,
        suiteId: victimSuite.id,
        operationId: operation.id,
        model: 'test',
        tasks: [],
        taskCount: 0,
      },
    });

    // An app the victim connected with OAuth (S19).
    const victimGrant = await victim
      .post('/mcp-grants')
      .send({
        clientId: 'victim-client',
        clientName: 'Victim app',
        projectId: sharedProject.id,
        access: 'read',
      })
      .expect(201);

    // An unread alert for the victim (S21).
    const victimNotification = await prisma.notification.create({
      data: {
        workspaceId: victimWs,
        userId: victim.user.id,
        type: 'apikey.expiring',
        targetType: 'api_key',
        targetId: randomUUID(),
        title: 'Victim alert',
        body: 'Victim alert body',
        link: '/api-keys',
        dedupeKey: 'victim-alert',
      },
    });

    // Personal workspaces refuse invites; seed one directly to attack.
    const victimInvite = await prisma.workspaceInvite.create({
      data: {
        workspaceId: victimWs,
        email: 'friend@example.com',
        emailNormalized: 'friend@example.com',
        role: 'EDITOR',
        tokenHash: randomBytes(32).toString('hex'),
        invitedById: victim.user.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });

    fixtures = {
      attackerWorkspaceId: attackerWorkspace,
      memberUserId: victim.user.id,
      inviteId: victimInvite.id,
      workspaceId: victimWs,
      projectSlug,
      sharedSlug,
      environmentId: shared.body.environments[0].id,
      operationId: operation.id,
      previewId: importPreview.id,
      toolId: victimTool.body.id,
      profileId: victimProfile.body.id,
      sharedProjectId: sharedProject.id,
      apiKeyId: victimKey.body.apiKey.id,
      invocationId: invocation.id,
      toolsetSlug: 'victim-set',
      policyId: victimPolicy.body.id,
      hookId: victimHook.body.id,
      evalSuiteId: victimSuite.id,
      evalRunId: victimRun.id,
      notificationId: victimNotification.id,
      mcpGrantId: victimGrant.body.id,
    };
  });

  afterAll(async () => {
    await app.close();
  });

  it('has a case for every workspace-scoped route', () => {
    const registered = new Set(isolationCases.map((c) => key(c.method, c.route)));
    const scoped = listRoutes(app)
      .filter(
        (r) =>
          r.access !== null && r.access !== 'public' && r.access.kind === 'permission',
      )
      .map((r) => key(r.method, r.path));
    expect(scoped.filter((route) => !registered.has(route))).toEqual([]);
    // No stale cases for routes that no longer exist.
    expect([...registered].filter((route) => !scoped.includes(route))).toEqual([]);
  });

  describe.each(isolationCases.map((c) => [key(c.method, c.route), c] as const))(
    '%s',
    (_name, testCase) => {
      const send = (workspace: string) => {
        const req = attacker.call(
          testCase.method.toLowerCase() as 'get',
          testCase.url(fixtures),
          workspace,
        );
        for (const [name, value] of Object.entries(testCase.headers ?? {})) {
          req.set(name, `${value}-${workspace}`);
        }
        return testCase.body ? req.send(testCase.body(fixtures)) : req;
      };

      it("returns 404 with the victim's workspace header", async () => {
        const res = await send(fixtures.workspaceId);
        expect(res.status).toBe(404);
        expect(res.body.code).toBe('NOT_FOUND');
      });

      if (testCase.fromOwnWorkspace) {
        it("returns 404 for the victim's ids from the attacker's own workspace", async () => {
          const res = await send(attackerWorkspace);
          expect(res.status).toBe(404);
          expect(JSON.stringify(res.body)).not.toContain('victim.example.com');
        });
      }
    },
  );

  it("left the victim's data untouched", async () => {
    const projects = await prisma.project.findMany({
      where: { workspaceId: fixtures.workspaceId },
      include: { environments: true },
      orderBy: { name: 'asc' },
    });
    expect(
      projects.map((p) => ({
        slug: p.slug,
        name: p.name,
        version: p.version,
        deletedAt: p.deletedAt,
        envs: p.environments.map((e) => [e.baseUrl, e.version]),
      })),
    ).toEqual([
      {
        slug: fixtures.sharedSlug,
        name: 'Shared',
        version: 1,
        deletedAt: null,
        envs: [['https://victim.example.com', 1]],
      },
      {
        slug: fixtures.projectSlug,
        name: 'Victim',
        version: 1,
        deletedAt: null,
        envs: [],
      },
    ]);
    expect(
      await prisma.operation.findFirstOrThrow({
        where: { id: fixtures.operationId, workspaceId: fixtures.workspaceId },
      }),
    ).toMatchObject({ status: 'FAILED', attempt: 1, cancelRequested: false });
    expect(
      await prisma.outboxMessage.count({
        where: { operationId: fixtures.operationId },
      }),
    ).toBe(0);
    expect(
      await prisma.apiKey.findMany({ where: { workspaceId: fixtures.workspaceId } }),
    ).toEqual([
      expect.objectContaining({
        id: fixtures.apiKeyId,
        name: 'Victim agent',
        version: 1,
        revokedAt: null,
        rotatedToId: null,
      }),
    ]);
    expect(
      await prisma.notification.findMany({
        where: { workspaceId: fixtures.workspaceId },
        select: { id: true, readAt: true },
      }),
    ).toEqual([{ id: fixtures.notificationId, readAt: null }]);
    expect(
      await prisma.mcpGrant.findMany({
        where: { workspaceId: fixtures.workspaceId },
        select: { id: true, clientId: true, capabilities: true, revokedAt: true },
      }),
    ).toEqual([
      {
        id: fixtures.mcpGrantId,
        clientId: 'victim-client',
        capabilities: ['mcp:tools:list', 'mcp:tools:call:read'],
        revokedAt: null,
      },
    ]);
    expect(
      await prisma.toolset.findMany({
        where: { workspaceId: fixtures.workspaceId },
        select: { slug: true, name: true, version: true },
      }),
    ).toEqual([{ slug: 'victim-set', name: 'Victim set', version: 1 }]);
    expect(
      await prisma.policy.findMany({
        where: { workspaceId: fixtures.workspaceId },
        select: { name: true, content: true, version: true },
      }),
    ).toEqual([
      { name: 'Victim guidance', content: 'Only for the victim.', version: 1 },
    ]);
    const workspace = await prisma.workspace.findUniqueOrThrow({
      where: { id: fixtures.workspaceId },
    });
    expect(workspace.version).toBe(1);
    expect(workspace.deletedAt).toBeNull();
    expect(
      await prisma.workspaceMember.findMany({
        where: { workspaceId: fixtures.workspaceId },
        select: { userId: true, role: true },
      }),
    ).toEqual([{ userId: fixtures.memberUserId, role: 'OWNER' }]);
    expect(
      await prisma.workspaceInvite.findFirstOrThrow({
        where: { id: fixtures.inviteId, workspaceId: fixtures.workspaceId },
      }),
    ).toMatchObject({ revokedAt: null, acceptedAt: null });
    expect(
      await prisma.user.findUniqueOrThrow({ where: { id: attacker.user.id } }),
    ).toMatchObject({ lastWorkspaceId: attackerWorkspace });
  });
});
