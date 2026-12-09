/**
 * OpenAPI import end to end (S05): HTTP preview/commit on the real API, the
 * commit job processed by a real worker over RabbitMQ, specs kept in an
 * in-memory object store shared by both apps.
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Operation as OperationRow } from '@specagentify/database';
import { importPreviewSchema, type ImportPreview } from '@specagentify/shared';
import amqplib from 'amqplib';
import { randomBytes, randomUUID } from 'node:crypto';
import { ImportJobsModule } from '../../src/imports/import-jobs.module';
import { WorkerLifecycle } from '../../src/jobs/worker-lifecycle.service';
import { describeTopology, topologyNames } from '../../src/messaging/topology';
import { PrismaService } from '../../src/prisma/prisma.service';
import { StorageService } from '../../src/storage/storage.service';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { MemoryStorage } from './memory-storage';
import { createTestApp } from './test-app';

const PREFIX = `sa-imp-${randomBytes(3).toString('hex')}`;

function petstoreYaml(extra = '', listSummary = 'List pets'): string {
  return `openapi: 3.0.3
info:
  title: Petstore
  version: "1.0.0"
servers:
  - url: https://{env}.petstore.example.com/v1
    variables:
      env:
        default: api
paths:
  /pets:
    get:
      operationId: listPets
      summary: ${listSummary}
      responses:
        "200":
          description: ok
  /pets/{petId}:
    get:
      operationId: getPet
      summary: Get a pet
      parameters:
        - name: petId
          in: path
          required: true
          schema: { type: string }
      responses:
        "200":
          description: ok
${extra}`;
}

const deletePet = `    delete:
      operationId: deletePet
      summary: Delete a pet
      parameters:
        - name: petId
          in: path
          required: true
          schema: { type: string }
      responses:
        "204":
          description: gone
`;

describe('OpenAPI import', () => {
  let api: NestExpressApplication;
  let worker: NestExpressApplication;
  let prisma: PrismaService;
  const storage = new MemoryStorage();
  let owner: TestClient;
  let viewer: TestClient;
  let ws: string;
  let projectId: string;
  const slug = 'petstore';

  const preview = async (text: string): Promise<ImportPreview> =>
    importPreviewSchema.parse(
      (
        await owner
          .post(`/projects/${slug}/imports/preview`)
          .send({ source: { kind: 'paste', text } })
          .expect(200)
      ).body,
    );

  const commit = (previewId: string, body: object = {}, key = randomUUID()) =>
    owner
      .post(`/projects/${slug}/imports/${previewId}/commit`)
      .set('Idempotency-Key', key)
      .send(body);

  const settled = async (operationId: string): Promise<OperationRow> => {
    const deadline = Date.now() + 20_000;
    for (;;) {
      const op = await prisma.operation.findFirstOrThrow({
        where: { id: operationId, workspaceId: ws },
      });
      if (['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(op.status)) return op;
      if (Date.now() > deadline) throw new Error(`operation stuck in ${op.status}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  const importAndWait = async (text: string, body: object = {}) => {
    const p = await preview(text);
    const res = await commit(p.previewId, body).expect(202);
    return { preview: p, operation: await settled(res.body.id) };
  };

  const tools = () =>
    prisma.tool.findMany({
      where: { workspaceId: ws, projectId },
      orderBy: { sourceOperationRef: 'asc' },
    });

  beforeAll(async () => {
    useHs256Auth();
    api = await createTestApp([], (b) =>
      b.overrideProvider(StorageService).useValue(storage),
    );
    prisma = api.get(PrismaService);
    const { WorkerModule } = await import('../../src/worker.module');
    const moduleRef = await Test.createTestingModule({
      imports: [
        WorkerModule.forRoot({
          messaging: { topologyPrefix: PREFIX },
          timings: { relayPollMs: 50 },
          handlers: [ImportJobsModule],
        }),
      ],
    })
      .overrideProvider(StorageService)
      .useValue(storage)
      .compile();
    worker = moduleRef.createNestApplication<NestExpressApplication>({
      bufferLogs: true,
    });
    await worker.init();

    owner = await clientFor(api, newUser('importer'));
    ws = await owner.signIn();
    owner = await clientFor(api, owner.user, ws);
    const viewerUser = newUser('import-viewer');
    viewer = await clientFor(api, viewerUser, ws);
    await viewer.signIn();
    await prisma.workspaceMember.create({
      data: { workspaceId: ws, userId: viewerUser.id, role: 'VIEWER' },
    });
    const project = await owner
      .post('/projects')
      .send({ name: 'Petstore', slug })
      .expect(201);
    projectId = project.body.id;
  });

  afterAll(async () => {
    await worker.get(WorkerLifecycle).drain();
    await worker.close();
    await api.close();
    const connection = await amqplib.connect(process.env.RABBITMQ_URL!);
    const channel = await connection.createChannel();
    const spec = describeTopology(topologyNames(PREFIX), 'classic');
    for (const queue of spec.queues) await channel.deleteQueue(queue.name);
    for (const exchange of spec.exchanges) await channel.deleteExchange(exchange.name);
    await connection.close();
  });

  it('previews a YAML paste without changing anything', async () => {
    const p = await preview(petstoreYaml());
    expect(p).toMatchObject({
      title: 'Petstore',
      specVersion: '1.0.0',
      counts: { added: 2, changed: 0, removed: 0, reappeared: 0, unchanged: 0 },
      servers: [{ url: 'https://api.petstore.example.com/v1', description: null }],
      hasEnvironment: false,
    });
    expect(p.added.map((t) => t.ref)).toEqual(['GET /pets', 'GET /pets/{petId}']);
    expect(await tools()).toEqual([]);
    // The spec is stored in object storage, never in Postgres.
    const row = await prisma.importPreview.findFirstOrThrow({
      where: { id: p.previewId, workspaceId: ws },
    });
    expect(row.objectKey).toMatch(
      new RegExp(`^workspaces/${ws}/specs/${projectId}/[0-9a-f]{64}\\.json$`),
    );
    expect(storage.objects.has(row.objectKey)).toBe(true);
    expect(JSON.stringify(row.diff)).not.toContain('openapi');
  });

  it('commits through the worker: tools created, history and audit written', async () => {
    const { operation } = await importAndWait(petstoreYaml());
    expect(operation).toMatchObject({ status: 'SUCCEEDED', type: 'OPENAPI_IMPORT' });
    expect(operation.output).toMatchObject({ added: 2, unchanged: 0 });
    const created = await tools();
    expect(created.map((t) => [t.sourceOperationRef, t.source, t.wireName])).toEqual([
      ['GET /pets', 'OPENAPI', expect.stringMatching(/^petstore_/)],
      ['GET /pets/{petId}', 'OPENAPI', expect.stringMatching(/^petstore_/)],
    ]);
    expect(
      (
        await prisma.project.findFirstOrThrow({
          where: { id: projectId, workspaceId: ws },
        })
      ).toolsVersion,
    ).toBe(1);
    const history = await owner.get(`/projects/${slug}/imports`).expect(200);
    expect(history.body.items[0]).toMatchObject({
      title: 'Petstore',
      sourceKind: 'paste',
      stats: { added: 2 },
    });
    expect(
      await prisma.auditEvent.count({
        where: { action: 'import.committed', workspaceId: ws },
      }),
    ).toBe(1);
  });

  it('re-importing an identical spec writes nothing', async () => {
    const before = await tools();
    const { preview: p, operation } = await importAndWait(petstoreYaml());
    expect(p.counts).toEqual({
      added: 0,
      changed: 0,
      removed: 0,
      reappeared: 0,
      unchanged: 2,
    });
    expect(operation.status).toBe('SUCCEEDED');
    const after = await tools();
    expect(after.map((t) => [t.version, t.updatedAt.getTime()])).toEqual(
      before.map((t) => [t.version, t.updatedAt.getTime()]),
    );
    expect(
      (
        await prisma.project.findFirstOrThrow({
          where: { id: projectId, workspaceId: ws },
        })
      ).toolsVersion,
    ).toBe(1);
  });

  it('keeps user overrides when an operation changes', async () => {
    const listTool = (await tools())[0]!;
    await prisma.tool.updateMany({
      where: { id: listTool.id, workspaceId: ws },
      data: { overrides: { description: 'My own words' } },
    });
    const { preview: p } = await importAndWait(
      petstoreYaml('', 'List every pet in the store'),
    );
    expect(p.changed.map((t) => t.ref)).toEqual(['GET /pets']);
    expect(p.changed[0]!.changedFields).toContain('description');
    const updated = (await tools())[0]!;
    expect(updated.overrides).toEqual({ description: 'My own words' });
    expect(updated.wireName).toBe(listTool.wireName);
    expect(updated.version).toBe(listTool.version + 1);
    expect(JSON.stringify(updated.base)).toContain('every pet');
  });

  it('deprecates and disables a removed operation, and restores it when it comes back', async () => {
    const onlyList = petstoreYaml('', 'List every pet in the store').replace(
      / {2}\/pets\/\{petId\}:[\s\S]*$/,
      '',
    );
    const { preview: removedPreview } = await importAndWait(onlyList);
    expect(removedPreview.removed.map((t) => t.ref)).toEqual(['GET /pets/{petId}']);
    const removed = (await tools()).find(
      (t) => t.sourceOperationRef === 'GET /pets/{petId}',
    )!;
    expect(removed).toMatchObject({ enabled: false, enabledBeforeRemoval: true });
    expect(removed.removedFromSpecAt).not.toBeNull();

    const { preview: backPreview } = await importAndWait(
      petstoreYaml('', 'List every pet in the store'),
    );
    expect(backPreview.reappeared.map((t) => t.ref)).toEqual(['GET /pets/{petId}']);
    const back = (await tools()).find(
      (t) => t.sourceOperationRef === 'GET /pets/{petId}',
    )!;
    expect(back).toMatchObject({
      enabled: true,
      removedFromSpecAt: null,
      enabledBeforeRemoval: null,
    });
  });

  it('leaves excluded operations out and rejects unknown refs', async () => {
    const p = await preview(petstoreYaml(deletePet, 'List every pet in the store'));
    expect(p.added.map((t) => t.ref)).toEqual(['DELETE /pets/{petId}']);
    const bad = await commit(p.previewId, { excludeRefs: ['GET /nope'] }).expect(400);
    expect(bad.body.code).toBe('VALIDATION_FAILED');
    const res = await commit(p.previewId, {
      excludeRefs: ['DELETE /pets/{petId}'],
    }).expect(202);
    const op = await settled(res.body.id);
    expect(op.output).toMatchObject({ added: 0, excluded: 1 });
    expect((await tools()).map((t) => t.sourceOperationRef)).not.toContain(
      'DELETE /pets/{petId}',
    );
  });

  it('replays an idempotent commit and refuses a second commit of the same preview', async () => {
    const p = await preview(petstoreYaml(deletePet, 'List every pet in the store'));
    const key = randomUUID();
    const first = await commit(p.previewId, {}, key).expect(202);
    const replay = await commit(p.previewId, {}, key).expect(202);
    expect(replay.body.id).toBe(first.body.id);
    await settled(first.body.id);
    const again = await commit(p.previewId).expect(409);
    expect(again.body.code).toBe('CONFLICT');
  });

  it('refuses stale, expired and concurrent commits', async () => {
    const stale = await preview(petstoreYaml(deletePet, 'Stale'));
    await prisma.project.updateMany({
      where: { id: projectId, workspaceId: ws },
      data: { toolsVersion: { increment: 1 } },
    });
    expect((await commit(stale.previewId).expect(409)).body.code).toBe(
      'PREVIEW_EXPIRED',
    );

    const expired = await preview(petstoreYaml(deletePet, 'Expired'));
    await prisma.importPreview.updateMany({
      where: { id: expired.previewId, workspaceId: ws },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await commit(expired.previewId).expect(409)).body.code).toBe(
      'PREVIEW_EXPIRED',
    );

    const busy = await preview(petstoreYaml(deletePet, 'Busy'));
    const blocker = await prisma.operation.create({
      data: {
        workspaceId: ws,
        projectId,
        type: 'OPENAPI_IMPORT',
        jobType: 'import.openapi-commit.v1',
      },
    });
    expect((await commit(busy.previewId).expect(409)).body.code).toBe(
      'IMPORT_IN_PROGRESS',
    );
    await prisma.operation.updateMany({
      where: { id: blocker.id, workspaceId: ws },
      data: { status: 'CANCELLED' },
    });
  });

  describe('sources', () => {
    it('imports a 5 MB uploaded spec', async () => {
      const paths: Record<string, unknown> = {};
      const filler = 'x'.repeat(16_000);
      for (let i = 0; i < 330; i++) {
        paths[`/big/r${i}`] = {
          get: {
            operationId: `bigOp${i}`,
            summary: `Big ${i}`,
            description: filler,
            responses: { 200: { description: 'ok' } },
          },
        };
      }
      const body = Buffer.from(
        JSON.stringify({
          openapi: '3.0.3',
          info: { title: 'Big', version: '1' },
          paths,
        }),
      );
      expect(body.length).toBeGreaterThan(5 * 1024 * 1024);
      const presign = await owner
        .post('/storage/presign-upload')
        .send({ filename: 'big.json', contentType: 'application/json' })
        .expect(201);
      await storage.putObject(presign.body.key, body);
      const p = importPreviewSchema.parse(
        (
          await owner
            .post(`/projects/${slug}/imports/preview`)
            .send({ source: { kind: 'upload', objectKey: presign.body.key } })
            .expect(200)
        ).body,
      );
      expect(p.counts.added).toBe(330);
    });

    it('refuses upload keys from another workspace and oversized files', async () => {
      const foreign = `workspaces/${randomUUID()}/uploads/${randomUUID()}-spec.json`;
      storage.objects.set(foreign, Buffer.from(petstoreYaml()));
      const res = await owner
        .post(`/projects/${slug}/imports/preview`)
        .send({ source: { kind: 'upload', objectKey: foreign } })
        .expect(404);
      expect(res.body.code).toBe('NOT_FOUND');
      await owner
        .post(`/projects/${slug}/imports/preview`)
        .send({
          source: { kind: 'upload', objectKey: `workspaces/${ws}/uploads/../../x` },
        })
        .expect(404);

      const huge = `workspaces/${ws}/uploads/${randomUUID()}-huge.json`;
      storage.objects.set(huge, Buffer.alloc(10 * 1024 * 1024 + 1, 0x20));
      const tooBig = await owner
        .post(`/projects/${slug}/imports/preview`)
        .send({ source: { kind: 'upload', objectKey: huge } })
        .expect(413);
      expect(tooBig.body.code).toBe('SPEC_TOO_LARGE');
    });

    it('refuses URLs on private networks', async () => {
      const res = await owner
        .post(`/projects/${slug}/imports/preview`)
        .send({ source: { kind: 'url', url: 'http://127.0.0.1:1/openapi.yaml' } })
        .expect(422);
      expect(res.body).toMatchObject({ code: 'SPEC_FETCH_FAILED' });
      expect(res.body.message).toContain('not allowed');
    });

    it('explains invalid specs without echoing them', async () => {
      const res = await owner
        .post(`/projects/${slug}/imports/preview`)
        .send({ source: { kind: 'paste', text: 'hello: sk_live_secret123' } })
        .expect(400);
      expect(res.body.code).toBe('SPEC_INVALID');
      expect(JSON.stringify(res.body)).not.toContain('sk_live_secret123');
    });
  });

  it('is limited to import:run', async () => {
    await viewer
      .post(`/projects/${slug}/imports/preview`)
      .send({ source: { kind: 'paste', text: petstoreYaml() } })
      .expect(403);
    await viewer.get(`/projects/${slug}/imports`).expect(200);
  });
});
