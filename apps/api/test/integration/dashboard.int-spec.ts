import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { dashboardSchema } from '@specagentify/shared';
import { PrismaService } from '../../src/prisma/prisma.service';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { createTestApp } from './test-app';

const DAY_MS = 86_400_000;

describe('Dashboard (S16)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let owner: TestClient;
  let viewer: TestClient;
  let ws: string;

  const dashboard = async (client: TestClient = owner) =>
    dashboardSchema.parse((await client.get('/dashboard').expect(200)).body);
  const doneSteps = async () =>
    (await dashboard()).onboarding.steps.filter((s) => s.done).map((s) => s.id);
  const invocation = (projectId: string, caller: 'MCP' | 'CONSOLE', ok: boolean) =>
    prisma.toolInvocation.create({
      data: {
        id: randomUUID(),
        workspaceId: ws,
        projectId,
        toolNameSnapshot: 'demo_tool',
        caller,
        ok,
        durationMs: 10,
      },
    });

  beforeAll(async () => {
    useHs256Auth();
    app = await createTestApp();
    prisma = app.get(PrismaService);
    owner = await clientFor(app, newUser('dash-owner'));
    ws = await owner.signIn();
    owner = await clientFor(app, owner.user, ws);
    const viewerUser = newUser('dash-viewer');
    viewer = await clientFor(app, viewerUser, ws);
    await viewer.signIn();
    await prisma.workspaceMember.create({
      data: { workspaceId: ws, userId: viewerUser.id, role: 'VIEWER' },
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('shows a brand-new workspace every step undone, step 1 first', async () => {
    const body = await dashboard();
    expect(body.onboarding.steps.map((s) => s.id)).toEqual([
      'project',
      'environment',
      'tools',
      'auth',
      'apiKey',
      'mcpCall',
    ]);
    expect(body.onboarding.steps.every((s) => !s.done)).toBe(true);
    expect(body.onboarding).toMatchObject({ complete: false, project: null });
    expect(body.attention).toEqual({
      failedOperations: 0,
      reviewRequiredTools: 0,
      expiringKeys: 0,
    });
  });

  it('ticks steps off as the workspace is set up, until complete', async () => {
    const project = await owner
      .post('/projects')
      .send({ name: 'Dash', slug: 'dash' })
      .expect(201);
    expect(await doneSteps()).toEqual(['project']);
    expect((await dashboard()).onboarding.project).toEqual({
      slug: 'dash',
      name: 'Dash',
    });

    await owner
      .post('/projects/dash/environments')
      .send({ name: 'prod', baseUrl: 'https://dash.example.com' })
      .expect(201);
    await owner
      .post('/projects/dash/tools/manual')
      .send({ method: 'GET', path: '/things', summary: 'List things' })
      .expect(201);
    expect(await doneSteps()).toEqual(['project', 'environment', 'tools']);

    // A failed call proves nothing about auth; a successful one does.
    await invocation(project.body.id, 'CONSOLE', false);
    expect(await doneSteps()).not.toContain('auth');
    await invocation(project.body.id, 'CONSOLE', true);
    expect(await doneSteps()).toContain('auth');

    await owner
      .post('/api-keys')
      .send({
        name: 'Agent',
        projects: [{ projectId: project.body.id }],
        capabilities: ['mcp:tools:list'],
      })
      .expect(201);
    expect(await doneSteps()).toContain('apiKey');
    await prisma.apiKey.updateMany({
      where: { workspaceId: ws },
      data: { revokedAt: new Date() },
    });
    expect(await doneSteps()).not.toContain('apiKey');
    await prisma.apiKey.updateMany({
      where: { workspaceId: ws },
      data: { revokedAt: null },
    });

    await invocation(project.body.id, 'MCP', false);
    expect(await doneSteps()).not.toContain('mcpCall');
    await invocation(project.body.id, 'MCP', true);
    expect((await dashboard()).onboarding.complete).toBe(true);

    // Retention deletes the calls that proved it; the checklist stays done.
    await prisma.toolInvocation.deleteMany({ where: { workspaceId: ws } });
    const after = await dashboard();
    expect(after.onboarding.complete).toBe(true);
    expect(after.onboarding.steps.every((s) => s.done)).toBe(true);
  });

  it('points step links at the newest live project', async () => {
    const other = await owner
      .post('/projects')
      .send({ name: 'Later', slug: 'later' })
      .expect(201);
    expect((await dashboard()).onboarding.project?.slug).toBe('later');
    await owner.delete('/projects/later').expect(200);
    expect((await dashboard()).onboarding.project?.slug).toBe('dash');
    expect(other.body.id).toBeTruthy();
  });

  it('counts what needs attention, keys only for those who manage them', async () => {
    const project = await prisma.project.findFirstOrThrow({
      where: { workspaceId: ws, slug: 'dash' },
    });
    await prisma.operation.createMany({
      data: [
        {
          workspaceId: ws,
          projectId: project.id,
          type: 'OPENAPI_IMPORT',
          jobType: 'import.commit.v1',
          status: 'FAILED',
          finishedAt: new Date(),
        },
        {
          workspaceId: ws,
          projectId: project.id,
          type: 'OPENAPI_IMPORT',
          jobType: 'import.commit.v1',
          status: 'FAILED',
          finishedAt: new Date(Date.now() - 30 * DAY_MS),
        },
      ],
    });
    await prisma.tool.updateMany({
      where: { workspaceId: ws, projectId: project.id },
      data: { reviewRequired: true },
    });
    await prisma.apiKey.updateMany({
      where: { workspaceId: ws },
      data: { expiresAt: new Date(Date.now() + 3 * DAY_MS) },
    });

    expect((await dashboard()).attention).toEqual({
      failedOperations: 1,
      reviewRequiredTools: 1,
      expiringKeys: 1,
    });
    expect((await dashboard(viewer)).attention.expiringKeys).toBeNull();
  });

  it('never counts another workspace’s data', async () => {
    let other = await clientFor(app, newUser('dash-other'));
    const otherWs = await other.signIn();
    other = await clientFor(app, other.user, otherWs);
    const body = await dashboard(other);
    expect(body.onboarding).toMatchObject({ complete: false, project: null });
    expect(body.onboarding.steps.some((s) => s.done)).toBe(false);
    expect(body.attention).toEqual({
      failedOperations: 0,
      reviewRequiredTools: 0,
      expiringKeys: 0,
    });
  });
});
