import type { NestExpressApplication } from '@nestjs/platform-express';
import { projectDetailSchema, projectSchema } from '@specagentify/shared';
import { OutboundRequestError } from '../../src/common/net/outbound-error';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ProjectEgressPolicy } from '../../src/projects/project-egress.policy';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { createTestApp } from './test-app';

describe('Projects and environments', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let owner: TestClient;
  let viewer: TestClient;
  let ws: string;

  beforeAll(async () => {
    useHs256Auth();
    app = await createTestApp();
    prisma = app.get(PrismaService);
    owner = await clientFor(app, newUser('owner'));
    ws = await owner.signIn();
    owner = await clientFor(app, owner.user, ws);
    const viewerUser = newUser('viewer');
    viewer = await clientFor(app, viewerUser, ws);
    await viewer.signIn();
    await prisma.workspaceMember.create({
      data: { workspaceId: ws, userId: viewerUser.id, role: 'VIEWER' },
    });
  });

  afterAll(async () => {
    await app.close();
  });

  const createProject = async (body: object) =>
    projectDetailSchema.parse(
      (await owner.post('/projects').send(body).expect(201)).body,
    );

  it('creates a project with a derived slug and an optional default environment', async () => {
    const project = await createProject({
      name: 'Petstore API',
      description: 'Pets',
      environment: { name: 'production', baseUrl: 'https://petstore.example.com/v1/' },
    });
    expect(project).toMatchObject({
      slug: 'petstore-api',
      name: 'Petstore API',
      version: 1,
      deletedAt: null,
      environmentCount: 1,
      settings: { requestTimeoutMs: 30_000, logPayloads: false },
    });
    expect(project.environments).toEqual([
      expect.objectContaining({
        name: 'production',
        baseUrl: 'https://petstore.example.com/v1',
        isDefault: true,
      }),
    ]);
    expect(project.defaultEnvironment?.id).toBe(project.environments[0]?.id);

    const audit = await prisma.auditEvent.findFirstOrThrow({
      where: { action: 'project.created', targetId: project.id },
    });
    expect(audit).toMatchObject({ workspaceId: ws, actorId: owner.user.id });
  });

  it('suffixes a derived slug that is taken, but rejects a taken explicit slug', async () => {
    await createProject({ name: 'Billing' });
    const second = await createProject({ name: 'Billing' });
    expect(second.slug).toBe('billing-2');

    const clash = await owner
      .post('/projects')
      .send({ name: 'Other', slug: 'billing' });
    expect(clash.status).toBe(409);
    expect(clash.body.details.fieldErrors.slug).toEqual([
      'Already used by another project',
    ]);
  });

  it('validates input strictly', async () => {
    const res = await owner.post('/projects').send({
      name: '',
      slug: 'Bad Slug',
      workspaceId: 'x',
      environment: { name: 'p', baseUrl: 'ftp://x' },
    });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.details.fieldErrors).sort()).toEqual([
      'environment.baseUrl',
      'name',
      'slug',
    ]);
    expect(res.body.details.formErrors).toHaveLength(1); // unknown key workspaceId
  });

  it('lists with search and keyset pagination', async () => {
    for (const name of ['Alpha', 'Bravo', 'Charlie']) await createProject({ name });
    const first = await owner.get('/projects?limit=2').expect(200);
    expect(first.body.items).toHaveLength(2);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    // Walk every page: no duplicates, no gaps (ties on name break by id).
    const ids: string[] = first.body.items.map((p: { id: string }) => p.id);
    let cursor = first.body.nextCursor as string | null;
    while (cursor) {
      const page = await owner.get(`/projects?limit=2&cursor=${cursor}`).expect(200);
      ids.push(...page.body.items.map((p: { id: string }) => p.id));
      cursor = page.body.nextCursor;
    }
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(
      await prisma.project.count({ where: { workspaceId: ws, deletedAt: null } }),
    );

    const search = await owner.get('/projects?q=brav').expect(200);
    expect(search.body.items.map((p: { slug: string }) => p.slug)).toEqual(['bravo']);
  });

  it('renaming never changes the slug; change-slug is explicit and audited', async () => {
    const project = await createProject({ name: 'Orders' });
    const renamed = await owner
      .patch('/projects/orders')
      .send({ version: 1, name: 'Orders v2', settings: { logPayloads: true } })
      .expect(200);
    expect(renamed.body).toMatchObject({
      slug: 'orders',
      name: 'Orders v2',
      version: 2,
      settings: { logPayloads: true, requestTimeoutMs: 30_000 },
    });

    const moved = await owner
      .post('/projects/orders/change-slug')
      .send({ version: 2, slug: 'orders-api' })
      .expect(201);
    expect(moved.body).toMatchObject({ slug: 'orders-api', version: 3 });
    await owner.get('/projects/orders').expect(404);
    await owner.get('/projects/orders-api').expect(200);

    const audit = await prisma.auditEvent.findFirstOrThrow({
      where: { action: 'project.slug_changed', targetId: project.id },
    });
    expect(audit.metadata).toEqual({ from: 'orders', to: 'orders-api' });
  });

  it('rejects a stale version with 409 and the current state for a merge prompt', async () => {
    await createProject({ name: 'Concurrent' });
    await owner
      .patch('/projects/concurrent')
      .send({ version: 1, name: 'Mine' })
      .expect(200);
    const stale = await owner
      .patch('/projects/concurrent')
      .send({ version: 1, description: 'Theirs' });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');
    expect(projectDetailSchema.parse(stale.body.details.current)).toMatchObject({
      name: 'Mine',
      version: 2,
    });
  });

  it('soft-deletes, lists in the trash and restores within the window', async () => {
    const project = await createProject({ name: 'Disposable' });
    const deleted = projectSchema.parse(
      (await owner.delete('/projects/disposable').expect(200)).body,
    );
    expect(deleted.deletedAt).not.toBeNull();
    expect(
      new Date(deleted.restorableUntil!).getTime() -
        new Date(deleted.deletedAt!).getTime(),
    ).toBe(7 * 24 * 60 * 60 * 1000);

    await owner.get('/projects/disposable').expect(404);
    const trash = await owner.get('/projects/trash').expect(200);
    expect(trash.body.items.map((p: { id: string }) => p.id)).toContain(project.id);

    // Slug stays reserved while in the trash.
    const clash = await owner.post('/projects').send({ name: 'x', slug: 'disposable' });
    expect(clash.status).toBe(409);

    await owner.post('/projects/disposable/restore').expect(201);
    await owner.get('/projects/disposable').expect(200);
    expect(
      (await prisma.auditEvent.findMany({ where: { targetId: project.id } })).map(
        (a) => a.action,
      ),
    ).toEqual(expect.arrayContaining(['project.deleted', 'project.restored']));
  });

  it('refuses restores after 7 days and frees the slug for reuse', async () => {
    const project = await createProject({ name: 'Expired' });
    await owner.delete('/projects/expired').expect(200);
    await prisma.project.updateMany({
      where: { id: project.id, workspaceId: ws },
      data: { deletedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000) },
    });
    const late = await owner.post('/projects/expired/restore');
    expect(late.status).toBe(404);
    expect(
      (await owner.get('/projects/trash').expect(200)).body.items,
    ).not.toContainEqual(expect.objectContaining({ id: project.id }));

    const reused = await createProject({ name: 'Expired again', slug: 'expired' });
    expect(reused.id).not.toBe(project.id);
  });

  it('manages environments with exactly one default', async () => {
    await createProject({ name: 'Envs' });
    const prod = await owner
      .post('/projects/envs/environments')
      .send({ name: 'production', baseUrl: 'https://api.envs.com' })
      .expect(201);
    expect(prod.body.isDefault).toBe(true);
    const staging = await owner
      .post('/projects/envs/environments')
      .send({
        name: 'staging',
        baseUrl: 'https://staging.envs.com',
        extraAllowedHosts: ['*.cdn.envs.com', '*.CDN.envs.com'],
      })
      .expect(201);
    expect(staging.body).toMatchObject({
      isDefault: false,
      extraAllowedHosts: ['*.cdn.envs.com'],
    });

    const dup = await owner
      .post('/projects/envs/environments')
      .send({ name: 'staging', baseUrl: 'https://x.com' });
    expect(dup.status).toBe(409);
    expect(dup.body.details.fieldErrors.name).toBeDefined();

    // Can't delete the default while others exist.
    const refused = await owner.delete(`/projects/envs/environments/${prod.body.id}`);
    expect(refused.status).toBe(409);

    await owner
      .patch(`/projects/envs/environments/${staging.body.id}`)
      .send({ version: 1, isDefault: true })
      .expect(200);
    const list = await owner.get('/projects/envs/environments').expect(200);
    expect(
      list.body.items.map((e: { name: string; isDefault: boolean }) => [
        e.name,
        e.isDefault,
      ]),
    ).toEqual([
      ['staging', true],
      ['production', false],
    ]);

    await owner.delete(`/projects/envs/environments/${prod.body.id}`).expect(204);
    const stale = await owner
      .patch(`/projects/envs/environments/${staging.body.id}`)
      .send({ version: 1, name: 'renamed' });
    expect(stale.status).toBe(409);
    expect(stale.body.details.current.version).toBe(2);

    const actions = await prisma.auditEvent.findMany({
      where: { workspaceId: ws, action: { startsWith: 'environment.' } },
    });
    expect(actions.length).toBeGreaterThanOrEqual(4);
    for (const event of actions) {
      expect(JSON.stringify(event.metadata)).not.toContain('https://');
    }
  });

  it('feeds the egress allowlist and invalidates it on change', async () => {
    const project = await createProject({
      name: 'Egress',
      environment: { name: 'prod', baseUrl: 'https://api.egress.com' },
    });
    const policy = app.get(ProjectEgressPolicy);
    const context = { purpose: 'tool.call', workspaceId: ws, projectId: project.id };

    await expect(
      policy.assertAllowed(new URL('https://api.egress.com/x'), context),
    ).resolves.toBeUndefined();
    await expect(
      policy.assertAllowed(new URL('https://files.cdn.com/x'), context),
    ).rejects.toBeInstanceOf(OutboundRequestError);

    const envId = project.environments[0]!.id;
    await owner
      .patch(`/projects/egress/environments/${envId}`)
      .send({ version: 1, extraAllowedHosts: ['*.cdn.com'] })
      .expect(200);
    await expect(
      policy.assertAllowed(new URL('https://files.cdn.com/x'), context),
    ).resolves.toBeUndefined();

    // Another workspace's id never unlocks this project's hosts.
    await expect(
      policy.assertAllowed(new URL('https://api.egress.com/x'), {
        ...context,
        workspaceId: '00000000-0000-4000-8000-000000000000',
      }),
    ).rejects.toBeInstanceOf(OutboundRequestError);
  });

  it('lets viewers read but not write (403 with an explanation)', async () => {
    await createProject({ name: 'Read only' });
    await viewer.get('/projects/read-only').expect(200);
    await viewer.get('/projects/read-only/environments').expect(200);

    for (const res of [
      await viewer.post('/projects').send({ name: 'Nope' }),
      await viewer.patch('/projects/read-only').send({ version: 1, name: 'Nope' }),
      await viewer.delete('/projects/read-only'),
      await viewer
        .post('/projects/read-only/change-slug')
        .send({ version: 1, slug: 'nope' }),
      await viewer
        .post('/projects/read-only/environments')
        .send({ name: 'p', baseUrl: 'https://x.com' }),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.message).toBe(
        'Only owners, admins and editors can create or change projects.',
      );
    }
  });

  it('enforces tenant scoping inside the data layer too', async () => {
    await expect(prisma.project.findMany({})).rejects.toThrow(/Tenant guard/);
    await expect(
      prisma.projectEnvironment.findFirst({ where: { name: 'production' } }),
    ).rejects.toThrow(/Tenant guard/);
  });
});
