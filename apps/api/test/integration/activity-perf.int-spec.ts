import type { NestExpressApplication } from '@nestjs/platform-express';
import { z } from 'zod';
import { PrismaService } from '../../src/prisma/prisma.service';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { createTestApp } from './test-app';

/**
 * Acceptance (S12): the first activity page over 100k rows is served from the
 * keyset index. Timing is logged, not asserted (CI machines vary); the plan
 * is asserted.
 */
describe('Activity list at 100k rows', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let owner: TestClient;
  const workspaces: string[] = [];

  async function seed(client: TestClient, ws: string, rows: number): Promise<void> {
    const project = await client
      .post('/projects')
      .send({ name: 'Perf', slug: 'perf' })
      .expect(201);
    await prisma.$executeRaw`
      INSERT INTO "ToolInvocation"
        ("id", "workspaceId", "projectId", "toolNameSnapshot", "caller", "ok", "durationMs", "createdAt")
      SELECT gen_random_uuid(), ${ws}::uuid, ${project.body.id}::uuid, 'perf_tool',
             'MCP'::"InvocationCaller", (g % 10) <> 0, g % 500,
             timezone('UTC', now()) - g * interval '1 second'
      FROM generate_series(1, ${rows}::int) AS g`;
  }

  beforeAll(async () => {
    useHs256Auth();
    app = await createTestApp();
    prisma = app.get(PrismaService);
    for (const [label, rows] of [
      ['perf-a', 60_000],
      ['perf-b', 40_000],
    ] as const) {
      let client = await clientFor(app, newUser(label));
      const ws = await client.signIn();
      client = await clientFor(app, client.user, ws);
      await seed(client, ws, rows);
      workspaces.push(ws);
      if (label === 'perf-a') owner = client;
    }
    await prisma.$executeRawUnsafe('ANALYZE "ToolInvocation"');
  }, 120_000);

  afterAll(async () => {
    for (const ws of workspaces) {
      await prisma.$executeRaw`DELETE FROM "ToolInvocation" WHERE "workspaceId" = ${ws}::uuid`;
    }
    await app.close();
  });

  it('plans the first page as an index scan on (workspaceId, createdAt, id)', async () => {
    const ws = z.uuid().parse(workspaces[0]);
    const plan = await prisma.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
      `EXPLAIN SELECT "id", "createdAt" FROM "ToolInvocation"
       WHERE "workspaceId" = '${ws}'
       ORDER BY "createdAt" DESC, "id" DESC LIMIT 51`,
    );
    const text = plan.map((row) => row['QUERY PLAN']).join('\n');
    expect(text).toContain('ToolInvocation_workspaceId_createdAt_id_idx');
    expect(text).not.toMatch(/Seq Scan|Sort Key/);
  });

  it('serves the first page quickly', async () => {
    await owner.get('/activity?limit=50').expect(200);
    const timings: number[] = [];
    for (let i = 0; i < 10; i++) {
      const started = performance.now();
      const res = await owner.get('/activity?limit=50').expect(200);
      timings.push(performance.now() - started);
      expect(res.body.items).toHaveLength(50);
    }
    timings.sort((a, b) => a - b);
    // Logged for the PR; the plan above is what's asserted.
    process.stdout.write(
      `activity first page over 100k rows: median ${timings[5]!.toFixed(1)} ms\n`,
    );
  });
});
