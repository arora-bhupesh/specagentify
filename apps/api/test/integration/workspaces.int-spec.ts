import type { NestExpressApplication } from '@nestjs/platform-express';
import { sessionSchema, workspaceListSchema } from '@specagentify/shared';
import { PrismaService } from '../../src/prisma/prisma.service';
import { clientFor, newUser, useHs256Auth } from './auth-helpers';
import { createTestApp } from './test-app';

describe('Workspaces and session', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    useHs256Auth();
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('first sign-in provisions exactly one personal workspace, even concurrently', async () => {
    const client = await clientFor(app, newUser('ada'));
    const responses = await Promise.all(
      Array.from({ length: 6 }, () => client.get('/auth/me')),
    );
    for (const res of responses) expect(res.status).toBe(200);

    const sessions = responses.map((res) => sessionSchema.parse(res.body));
    const ids = new Set(sessions.map((s) => s.defaultWorkspaceId));
    expect(ids.size).toBe(1);

    const workspaces = await prisma.workspace.findMany({
      where: { personalOwnerId: client.user.id },
    });
    expect(workspaces).toHaveLength(1);
    const members = await prisma.workspaceMember.findMany({
      where: { userId: client.user.id },
    });
    expect(members).toEqual([
      expect.objectContaining({ workspaceId: workspaces[0]?.id, role: 'OWNER' }),
    ]);
    const audits = await prisma.auditEvent.findMany({
      where: {
        actorId: client.user.id,
        action: { in: ['user.provisioned', 'workspace.created'] },
      },
    });
    expect(audits.map((a) => a.action).sort()).toEqual([
      'user.provisioned',
      'workspace.created',
    ]);

    const session = sessions[0]!;
    expect(session.user.email).toBe(client.user.email);
    expect(session.workspaces).toEqual([
      expect.objectContaining({
        id: session.defaultWorkspaceId,
        personal: true,
        role: 'OWNER',
        name: "ada's workspace",
      }),
    ]);
    expect(session.workspaces[0]?.permissions).toContain('workspace:manage');
  });

  it('provisions on demand when a workspace-scoped route is called first', async () => {
    const client = await clientFor(app, newUser('first-call'));
    const res = await client.get('/projects').expect(200);
    expect(res.body).toEqual({ items: [], nextCursor: null });
    expect(
      await prisma.workspace.count({ where: { personalOwnerId: client.user.id } }),
    ).toBe(1);
  });

  it('lists my workspaces with my role, personal first', async () => {
    const owner = await clientFor(app, newUser('owner'));
    const guest = await clientFor(app, newUser('guest'));
    const ownerWs = await owner.signIn();
    await guest.signIn();
    await prisma.workspaceMember.create({
      data: { workspaceId: ownerWs, userId: guest.user.id, role: 'VIEWER' },
    });

    const list = workspaceListSchema.parse(
      (await guest.get('/workspaces').expect(200)).body,
    );
    expect(list.items.map((w) => [w.personal, w.role])).toEqual([
      [true, 'OWNER'],
      [false, 'VIEWER'],
    ]);
    expect(list.items[1]?.permissions).toEqual(['workspace:read', 'activity:read']);
  });

  it('remembers the activated workspace as the default (no header)', async () => {
    const owner = await clientFor(app, newUser('team-owner'));
    const member = await clientFor(app, newUser('member'));
    const teamWs = await owner.signIn();
    const personalWs = await member.signIn();
    await prisma.workspaceMember.create({
      data: { workspaceId: teamWs, userId: member.user.id, role: 'EDITOR' },
    });

    await member.post(`/workspaces/${teamWs}/activate`).expect(204);
    const session = sessionSchema.parse(
      (await member.get('/auth/me').expect(200)).body,
    );
    expect(session.defaultWorkspaceId).toBe(teamWs);

    // Header-less project calls now land in the team workspace.
    const created = await member
      .post('/projects')
      .send({ name: 'Team API' })
      .expect(201);
    const project = await prisma.project.findFirstOrThrow({
      where: { id: created.body.id, workspaceId: teamWs },
    });
    expect(project.workspaceId).not.toBe(personalWs);

    // Losing membership falls back to the personal workspace.
    await prisma.workspaceMember.delete({
      where: { workspaceId_userId: { workspaceId: teamWs, userId: member.user.id } },
    });
    const after = sessionSchema.parse((await member.get('/auth/me').expect(200)).body);
    expect(after.defaultWorkspaceId).toBe(personalWs);
    await member.get('/projects').expect(200);
  });

  it('returns 404 for workspaces I am not a member of (header or path)', async () => {
    const owner = await clientFor(app, newUser('a'));
    const stranger = await clientFor(app, newUser('b'));
    const ws = await owner.signIn();
    await stranger.signIn();

    for (const res of [
      await stranger.get('/projects', ws),
      await stranger.get('/projects', 'not-a-uuid'),
      await stranger.post(`/workspaces/${ws}/activate`),
      await stranger.patch(`/workspaces/${ws}`).send({ version: 1, name: 'pwned' }),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
    }
  });

  it('lets only owners rename a workspace, with optimistic concurrency', async () => {
    const owner = await clientFor(app, newUser('boss'));
    const admin = await clientFor(app, newUser('admin'));
    const ws = await owner.signIn();
    await admin.signIn();
    await prisma.workspaceMember.create({
      data: { workspaceId: ws, userId: admin.user.id, role: 'ADMIN' },
    });

    const forbidden = await admin
      .patch(`/workspaces/${ws}`)
      .send({ version: 1, name: 'x' });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.message).toBe('Only owners can change workspace settings.');

    const renamed = await owner
      .patch(`/workspaces/${ws}`)
      .send({ version: 1, name: 'Acme' })
      .expect(200);
    expect(renamed.body).toMatchObject({ name: 'Acme', version: 2 });

    const stale = await owner
      .patch(`/workspaces/${ws}`)
      .send({ version: 1, name: 'Old' });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');
    expect(stale.body.details.current).toMatchObject({ name: 'Acme', version: 2 });
  });
});
