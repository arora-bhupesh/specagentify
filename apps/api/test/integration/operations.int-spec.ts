import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Prisma } from '@specagentify/database';
import {
  operationDetailSchema,
  operationSchema,
  pageSchema,
} from '@specagentify/shared';
import { PrismaService } from '../../src/prisma/prisma.service';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { createTestApp } from './test-app';

describe('Operations API', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let owner: TestClient;
  let editor: TestClient;
  let viewer: TestClient;
  let ws: string;

  beforeAll(async () => {
    useHs256Auth();
    app = await createTestApp();
    prisma = app.get(PrismaService);
    owner = await clientFor(app, newUser('ops-owner'));
    ws = await owner.signIn();
    owner = await clientFor(app, owner.user, ws);
    for (const [label, role] of [
      ['ops-editor', 'EDITOR'],
      ['ops-viewer', 'VIEWER'],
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
  });

  afterAll(async () => {
    await app.close();
  });

  const seed = (data: Partial<Prisma.OperationUncheckedCreateInput> = {}) =>
    prisma.operation.create({
      data: {
        workspaceId: ws,
        type: 'OPENAPI_IMPORT',
        jobType: 'import.openapi.v1',
        ...data,
      },
    });

  const outboxFor = (operationId: string) =>
    prisma.outboxMessage.findMany({
      where: { operationId },
      orderBy: { createdAt: 'asc' },
    });

  it('lists newest first with filters and keyset pagination', async () => {
    const project = await owner
      .post('/projects')
      .send({ name: 'Ops project', slug: 'ops-project' })
      .expect(201);
    const old = await seed({
      status: 'SUCCEEDED',
      queuedAt: new Date(Date.now() - 60_000),
    });
    const mid = await seed({ status: 'FAILED', projectId: project.body.id });
    const fresh = await seed({ status: 'RUNNING', summary: 'Petstore import' });

    const first = pageSchema(operationSchema).parse(
      (await viewer.get('/operations?limit=2').expect(200)).body,
    );
    expect(first.items.map((o) => o.id)).toEqual([fresh.id, mid.id]);
    expect(first.nextCursor).not.toBeNull();
    const second = pageSchema(operationSchema).parse(
      (await viewer.get(`/operations?limit=2&cursor=${first.nextCursor}`).expect(200))
        .body,
    );
    expect(second.items.map((o) => o.id)).toContain(old.id);

    const failed = (await viewer.get('/operations?status=FAILED').expect(200)).body;
    expect(failed.items.map((o: { id: string }) => o.id)).toEqual([mid.id]);
    const byProject = (
      await viewer.get('/operations?projectSlug=ops-project').expect(200)
    ).body;
    expect(byProject.items).toEqual([
      expect.objectContaining({ id: mid.id, projectSlug: 'ops-project' }),
    ]);
    await viewer.get('/operations?projectSlug=no-such-project').expect(404);
    await viewer.get('/operations?status=WEIRD').expect(400);
  });

  it('shows detail with children and hides malformed ids behind 404', async () => {
    const parent = await seed({ status: 'RUNNING', progress: { done: 1, total: 4 } });
    const child = await seed({ parentId: parent.id, status: 'QUEUED' });
    const detail = operationDetailSchema.parse(
      (await viewer.get(`/operations/${parent.id}`).expect(200)).body,
    );
    expect(detail.progress).toEqual({ done: 1, total: 4 });
    expect(detail.children.map((c) => c.id)).toEqual([child.id]);
    expect(detail).not.toHaveProperty('jobType');
    await viewer.get('/operations/not-a-uuid').expect(404);
    await viewer.get('/operations/00000000-0000-4000-8000-000000000000').expect(404);
  });

  describe('retry', () => {
    it('starts a fresh attempt with a new outbox message, audited', async () => {
      const op = await seed({
        status: 'FAILED',
        errorCode: 'UPSTREAM_DOWN',
        errorMessage: 'Upstream unavailable',
        finishedAt: new Date(),
        output: { partial: true },
      });
      const res = await editor.post(`/operations/${op.id}/retry`).expect(200);
      expect(res.body).toMatchObject({
        status: 'QUEUED',
        attempt: 2,
        errorCode: null,
        errorMessage: null,
        finishedAt: null,
        output: null,
      });
      const messages = await outboxFor(op.id);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({
        routingKey: 'import',
        type: 'import.openapi.v1',
        payload: { operationId: op.id, workspaceId: ws, attempt: 2 },
      });
      const audit = await prisma.auditEvent.findFirst({
        where: { action: 'operation.retried', targetId: op.id },
      });
      expect(audit).toMatchObject({ workspaceId: ws, actorId: editor.user.id });
    });

    it('refuses anything but FAILED, and a second click', async () => {
      const op = await seed({ status: 'FAILED', finishedAt: new Date() });
      await editor.post(`/operations/${op.id}/retry`).expect(200);
      const again = await editor.post(`/operations/${op.id}/retry`).expect(409);
      expect(again.body.code).toBe('OPERATION_NOT_RETRYABLE');
      expect(await outboxFor(op.id)).toHaveLength(1);
    });

    it('leaves dead-lettered operations to admins (requeue)', async () => {
      const op = await seed({
        status: 'FAILED',
        attempt: 3,
        deadLetteredAt: new Date(),
        finishedAt: new Date(),
      });
      const res = await editor.post(`/operations/${op.id}/retry`).expect(409);
      expect(res.body.hint).toContain('owner or admin');
      await editor.post(`/operations/${op.id}/requeue`).expect(403);
      const requeued = await owner.post(`/operations/${op.id}/requeue`).expect(200);
      expect(requeued.body).toMatchObject({
        status: 'QUEUED',
        attempt: 4,
        deadLetteredAt: null,
      });
      expect(await outboxFor(op.id)).toHaveLength(1);
    });

    it('is forbidden for viewers', async () => {
      const op = await seed({ status: 'FAILED' });
      await viewer.post(`/operations/${op.id}/retry`).expect(403);
      await viewer.post(`/operations/${op.id}/cancel`).expect(403);
    });
  });

  describe('cancel', () => {
    it('cancels a queued operation immediately', async () => {
      const op = await seed();
      const res = await editor.post(`/operations/${op.id}/cancel`).expect(200);
      expect(res.body).toMatchObject({ status: 'CANCELLED', cancelRequested: true });
      expect(res.body.finishedAt).not.toBeNull();
    });

    it('asks a live run to stop at its next checkpoint', async () => {
      const op = await seed({
        status: 'RUNNING',
        startedAt: new Date(),
        heartbeatAt: new Date(),
      });
      const res = await editor.post(`/operations/${op.id}/cancel`).expect(200);
      expect(res.body).toMatchObject({ status: 'RUNNING', cancelRequested: true });
    });

    it('cancels a run whose worker is gone', async () => {
      const stale = new Date(Date.now() - 10 * 60_000);
      const op = await seed({
        status: 'RUNNING',
        startedAt: stale,
        heartbeatAt: stale,
      });
      const res = await editor.post(`/operations/${op.id}/cancel`).expect(200);
      expect(res.body.status).toBe('CANCELLED');
    });

    it('refuses finished operations', async () => {
      const op = await seed({ status: 'SUCCEEDED', finishedAt: new Date() });
      const res = await editor.post(`/operations/${op.id}/cancel`).expect(409);
      expect(res.body.code).toBe('OPERATION_NOT_CANCELLABLE');
      expect(
        await prisma.auditEvent.count({
          where: { action: 'operation.cancelled', targetId: op.id },
        }),
      ).toBe(0);
    });
  });
});
