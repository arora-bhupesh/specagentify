import type { NestExpressApplication } from '@nestjs/platform-express';
import { inviteCreatedSchema, inviteLookupSchema } from '@specagentify/shared';
import { PrismaService } from '../../src/prisma/prisma.service';
import {
  clientFor,
  newUser,
  type TestClient,
  type TestUser,
  useHs256Auth,
} from './auth-helpers';
import { createTestApp } from './test-app';

/**
 * Invite links (S18). Accept is throttled to 10 per minute per client, so
 * this file stays under that many accept calls.
 */
describe('Workspace invites', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let owner: TestClient;
  let ws: string;

  beforeAll(async () => {
    useHs256Auth();
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const user = newUser('inv-owner');
    const plain = await clientFor(app, user);
    await plain.signIn();
    ws = (await plain.post('/workspaces').send({ name: 'Acme' }).expect(201)).body.id;
    owner = await clientFor(app, user, ws);
  });

  afterAll(async () => {
    await app.close();
  });

  async function invite(email: string, role = 'EDITOR') {
    const res = await owner
      .post(`/workspaces/${ws}/invites`)
      .send({ email, role })
      .expect(201);
    const created = inviteCreatedSchema.parse(res.body);
    const token = new URL(created.inviteUrl).hash.replace('#token=', '');
    return { ...created, token };
  }

  async function signedIn(user: TestUser) {
    const client = await clientFor(app, user);
    await client.signIn();
    return client;
  }

  const accept = (client: TestClient, token: string) =>
    client.post('/invites/accept', null).send({ token });

  it('creates a single-use link whose token is stored only as a hash', async () => {
    const invitee = newUser('jane');
    const created = await invite(invitee.email.toUpperCase());
    expect(created.inviteUrl).toMatch(
      /^http:\/\/localhost:5173\/invite#token=[A-Za-z0-9_-]{43}$/,
    );
    expect(created.emailed).toBe(false);

    const row = await prisma.workspaceInvite.findFirstOrThrow({
      where: { id: created.invite.id, workspaceId: ws },
    });
    expect(row.emailNormalized).toBe(invitee.email.toLowerCase());
    expect(JSON.stringify(row)).not.toContain(created.token);
    expect(row.tokenSealed).toBeNull(); // console provider: nothing to unseal later
    const operation = await prisma.operation.findFirstOrThrow({
      where: { workspaceId: ws, type: 'EMAIL_DELIVERY' },
      orderBy: { queuedAt: 'desc' },
    });
    expect(operation.input).toEqual({ inviteId: created.invite.id });
    expect(operation.summary).toBe('Invite email');

    const stranger = await signedIn(newUser('stranger'));
    const lookup = inviteLookupSchema.parse(
      (
        await stranger
          .post('/invites/lookup', null)
          .send({ token: created.token })
          .expect(200)
      ).body,
    );
    expect(lookup).toMatchObject({
      workspaceName: 'Acme',
      role: 'EDITOR',
      emailMatches: false,
    });
    expect(lookup.emailMasked).toMatch(/^J•••@EXAMPLE\.COM$/);

    // Wrong address: refused, and the invite still works for the right one.
    await accept(stranger, created.token)
      .expect(403)
      .expect((res) => expect(res.body.code).toBe('INVITE_EMAIL_MISMATCH'));
    const jane = await signedIn(invitee);
    const accepted = await accept(jane, created.token).expect(200);
    expect(accepted.body.workspaceId).toBe(ws);
    const membership = await prisma.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: ws, userId: invitee.id } },
    });
    expect(membership.role).toBe('EDITOR');

    // Single use, and guesses look the same.
    await accept(jane, created.token)
      .expect(404)
      .expect((res) => expect(res.body.code).toBe('INVITE_INVALID'));
    await accept(jane, 'A'.repeat(43)).expect(404);

    const audit = await prisma.auditEvent.findMany({
      where: { workspaceId: ws, actorId: invitee.id },
      select: { action: true },
    });
    expect(audit.map((a) => a.action).sort()).toEqual([
      'invite.accepted',
      'member.added',
    ]);
  });

  it('refuses expired, revoked and replaced invites', async () => {
    const late = newUser('late');
    const expired = await invite(late.email);
    await prisma.workspaceInvite.updateMany({
      where: { id: expired.invite.id, workspaceId: ws },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const lateClient = await signedIn(late);
    await accept(lateClient, expired.token).expect(404);

    // Re-inviting replaces the old (expired) invite.
    const again = await invite(late.email);
    const old = await prisma.workspaceInvite.findFirstOrThrow({
      where: { id: expired.invite.id, workspaceId: ws },
    });
    expect(old.revokedAt).not.toBeNull();

    await owner.delete(`/workspaces/${ws}/invites/${again.invite.id}`).expect(204);
    await owner.delete(`/workspaces/${ws}/invites/${again.invite.id}`).expect(404);
    await accept(lateClient, again.token).expect(404);
    const pending = await owner.get(`/workspaces/${ws}/invites`).expect(200);
    expect(pending.body.items.map((i: { id: string }) => i.id)).not.toContain(
      again.invite.id,
    );
  });

  it('lets exactly one of two concurrent accepts through', async () => {
    const racer = newUser('racer');
    const created = await invite(racer.email, 'VIEWER');
    const client = await signedIn(racer);
    const results = await Promise.all([
      accept(client, created.token),
      accept(client, created.token),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(
      await prisma.auditEvent.count({
        where: { workspaceId: ws, actorId: racer.id, action: 'member.added' },
      }),
    ).toBe(1);
  });

  it('checks who may invite whom', async () => {
    const admin = newUser('inv-admin');
    const adminClient = await clientFor(app, admin, ws);
    await adminClient.signIn();
    await prisma.workspaceMember.create({
      data: { workspaceId: ws, userId: admin.id, role: 'ADMIN' },
    });
    await adminClient
      .post(`/workspaces/${ws}/invites`)
      .send({ email: 'boss@example.com', role: 'OWNER' })
      .expect(403);
    await adminClient
      .post(`/workspaces/${ws}/invites`)
      .send({ email: owner.user.email, role: 'VIEWER' })
      .expect(409)
      .expect((res) => expect(res.body.code).toBe('ALREADY_MEMBER'));

    const viewer = newUser('inv-viewer');
    const viewerClient = await clientFor(app, viewer, ws);
    await viewerClient.signIn();
    await prisma.workspaceMember.create({
      data: { workspaceId: ws, userId: viewer.id, role: 'VIEWER' },
    });
    await viewerClient.get(`/workspaces/${ws}/invites`).expect(403);
    await viewerClient
      .post(`/workspaces/${ws}/invites`)
      .send({ email: 'x@example.com', role: 'VIEWER' })
      .expect(403);
  });

  it('refuses invites to a deleted workspace', async () => {
    const user = newUser('gone-owner');
    const plain = await clientFor(app, user);
    await plain.signIn();
    const gone = (await plain.post('/workspaces').send({ name: 'Gone' }).expect(201))
      .body.id;
    const goneOwner = await clientFor(app, user, gone);
    const invitee = newUser('gone-invitee');
    const res = await goneOwner
      .post(`/workspaces/${gone}/invites`)
      .send({ email: invitee.email, role: 'EDITOR' })
      .expect(201);
    const token = new URL(res.body.inviteUrl).hash.replace('#token=', '');
    await goneOwner
      .delete(`/workspaces/${gone}`)
      .send({ confirmName: 'Gone' })
      .expect(204);
    await accept(await signedIn(invitee), token).expect(404);
  });
});
