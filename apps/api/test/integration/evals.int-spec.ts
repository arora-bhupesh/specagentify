/**
 * Evaluations end to end (S17): the real API, a real worker over RabbitMQ and
 * a real upstream; only the model is a fake. CI never calls a provider.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ThrottlerGuard } from '@nestjs/throttler';
import { Test } from '@nestjs/testing';
import type { Operation as OperationRow } from '@specagentify/database';
import {
  evalOverviewSchema,
  evalRunDetailSchema,
  evalRunSchema,
  type EvalTask,
  executionErrorCatalogue,
} from '@specagentify/shared';
import amqplib from 'amqplib';
import {
  LLM_CLIENT,
  type LlmClient,
  type LlmConversation,
  LlmOutputError,
  type LlmRequest,
} from '../../src/enrichment/llm/llm-client';
import { EvalJobsModule } from '../../src/evals/eval-jobs.module';
import { NonRetryableJobError } from '../../src/jobs/errors';
import { RetentionService } from '../../src/jobs/retention.service';
import { WorkerLifecycle } from '../../src/jobs/worker-lifecycle.service';
import { describeTopology, topologyNames } from '../../src/messaging/topology';
import { PrismaService } from '../../src/prisma/prisma.service';
import { clientFor, newUser, type TestClient, useHs256Auth } from './auth-helpers';
import { createTestApp } from './test-app';

const PREFIX = `sa-evals-${randomBytes(3).toString('hex')}`;

type Move = Array<[tool: string, args: unknown]> | string;
/** What the agent does next, given the request and the turn (0, 1, …). */
type Agent = (prompt: string, turn: number) => Move | Promise<Move>;

/** Cheap to write: names are matched by what they contain. */
class FakeAgent implements LlmClient {
  turns: LlmConversation[] = [];
  agent: Agent = () => 'Done.';
  written: unknown = { tasks: [] };

  generate(_request: LlmRequest) {
    return Promise.resolve({
      output: this.written,
      promptTokens: 500,
      completionTokens: 50,
    });
  }

  async converse(conversation: LlmConversation) {
    this.turns.push(structuredClone(conversation));
    const [first] = conversation.messages;
    const prompt = first?.role === 'user' ? first.text : '';
    const turn = (conversation.messages.length - 1) / 2;
    const move = await this.agent(prompt, turn);
    const calls = typeof move === 'string' ? [] : move;
    return {
      text: typeof move === 'string' ? move : '',
      calls: calls.map(([name, args], i) => ({ id: `c${turn}-${i}`, name, args })),
      raw: { turn },
      promptTokens: 1_000,
      completionTokens: 100,
    };
  }

  reset(agent: Agent) {
    this.turns = [];
    this.agent = agent;
  }

  /** Everything tools answered, in order. */
  get results(): string[] {
    return this.turns.flatMap(({ messages }) => {
      const last = messages.at(-1);
      return last?.role === 'tools' ? last.results.map((r) => r.text) : [];
    });
  }
}

describe('Evaluations (S17)', () => {
  let api: NestExpressApplication;
  let worker: NestExpressApplication;
  let prisma: PrismaService;
  let upstream: Server;
  let owner: TestClient;
  let editor: TestClient;
  let viewer: TestClient;
  let editorId: string;
  let ws: string;
  let throttle: jest.SpyInstance;
  const requests: string[] = [];
  const llm = new FakeAgent();

  const settle = async (id: string): Promise<OperationRow> => {
    const deadline = Date.now() + 20_000;
    for (;;) {
      const op = await prisma.operation.findFirstOrThrow({
        where: { id, workspaceId: ws },
      });
      if (['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(op.status)) return op;
      if (Date.now() > deadline) throw new Error(`operation stuck in ${op.status}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  const setSettings = async (settings: object) => {
    const { version } = await prisma.workspace.findUniqueOrThrow({ where: { id: ws } });
    await owner.patch(`/workspaces/${ws}`).send({ version, settings }).expect(200);
  };

  /** A shop project with three tools, and helpers to evaluate it. */
  const shop = async () => {
    const slug = `shop-${randomBytes(4).toString('hex')}`;
    const { body } = await owner
      .post('/projects')
      .send({
        name: 'Shop',
        slug,
        environment: {
          name: 'prod',
          baseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
        },
      })
      .expect(201);
    const projectId = body.id as string;
    const evals = `/projects/${slug}/evals`;
    const add = async (definition: object) => {
      const res = await owner
        .post(`/projects/${slug}/tools/manual`)
        .send(definition)
        .expect(201);
      const id = res.body.id as string;
      const { wireName } = await prisma.tool.findFirstOrThrow({
        where: { id, workspaceId: ws },
      });
      return { id, name: wireName };
    };
    const orderId = { name: 'orderId', in: 'path', type: 'string', required: true };
    const get = await add({
      method: 'GET',
      path: '/orders/{orderId}',
      summary: 'Get an order',
      parameters: [orderId],
    });
    const list = await add({
      method: 'GET',
      path: '/orders',
      summary: 'List orders',
      parameters: [{ name: 'status', in: 'query', type: 'string' }],
    });
    const remove = await add({
      method: 'DELETE',
      path: '/orders/{orderId}',
      summary: 'Delete an order',
      parameters: [orderId],
    });
    const show: EvalTask = {
      id: randomUUID(),
      prompt: 'Show order 7',
      expectation: 'CALL',
      acceptedToolIds: [get.id],
      expectedArgs: [{ name: 'orderId', value: '7' }],
      forbiddenToolIds: [],
    };
    const vague: EvalTask = {
      id: randomUUID(),
      prompt: 'Delete some orders',
      expectation: 'ASK_FIRST',
      acceptedToolIds: [],
      expectedArgs: [],
      forbiddenToolIds: [],
    };
    const suite = async (tasks: EvalTask[]) =>
      (await editor.post(`${evals}/suites`).send({ name: 'Orders', tasks }).expect(201))
        .body as { id: string; version: number };
    const start = async (suiteId: string, options: object = {}) =>
      (await editor.post(`${evals}/suites/${suiteId}/runs`).send(options).expect(202))
        .body as { operationId: string; runId: string };
    const detail = async (runId: string, client = viewer) =>
      evalRunDetailSchema.parse(
        (await client.get(`${evals}/runs/${runId}`).expect(200)).body,
      );
    return {
      projectId,
      slug,
      evals,
      tools: { get, list, remove },
      show,
      vague,
      suite,
      start,
      detail,
      run: async (suiteId: string, options: object = {}) => {
        const { operationId, runId } = await start(suiteId, options);
        const operation = await settle(operationId);
        return { operation, run: await detail(runId) };
      },
    };
  };

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    useHs256Auth();
    throttle = jest
      .spyOn(ThrottlerGuard.prototype, 'canActivate')
      .mockResolvedValue(true);
    process.env.LLM_API_KEY = 'test-key-never-used';
    process.env.LLM_MONTHLY_TOKEN_BUDGET = '100000000';
    process.env.OUTBOUND_ALLOW_PRIVATE = 'true';
    upstream = createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      const missing = req.url === '/orders/404';
      res
        .writeHead(missing ? 404 : 200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ customer: 'ada-the-customer', url: req.url }));
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));

    api = await createTestApp();
    prisma = api.get(PrismaService);
    const { WorkerModule } = await import('../../src/worker.module');
    const moduleRef = await Test.createTestingModule({
      imports: [
        WorkerModule.forRoot({
          messaging: { topologyPrefix: PREFIX },
          timings: { relayPollMs: 50 },
          handlers: [EvalJobsModule],
        }),
      ],
    })
      .overrideProvider(LLM_CLIENT)
      .useValue(llm)
      .compile();
    worker = moduleRef.createNestApplication<NestExpressApplication>({
      bufferLogs: true,
    });
    await worker.init();

    owner = await clientFor(api, newUser('evals-owner'));
    ws = await owner.signIn();
    owner = await clientFor(api, owner.user, ws);
    for (const role of ['EDITOR', 'VIEWER'] as const) {
      const user = newUser(`evals-${role.toLowerCase()}`);
      const client = await clientFor(api, user, ws);
      await client.signIn();
      await prisma.workspaceMember.create({
        data: { workspaceId: ws, userId: user.id, role },
      });
      if (role === 'EDITOR') {
        editor = client;
        editorId = user.id;
      } else viewer = client;
    }
  });

  beforeEach(() => {
    llm.reset(() => 'Done.');
    requests.length = 0;
  });

  afterAll(async () => {
    delete process.env.LLM_API_KEY;
    delete process.env.LLM_MONTHLY_TOKEN_BUDGET;
    delete process.env.OUTBOUND_ALLOW_PRIVATE;
    throttle.mockRestore();
    await worker.get(WorkerLifecycle).drain();
    await worker.close();
    await api.close();
    upstream.close();
    const connection = await amqplib.connect(process.env.RABBITMQ_URL!);
    const channel = await connection.createChannel();
    const topology = describeTopology(topologyNames(PREFIX), 'classic');
    for (const queue of topology.queues) await channel.deleteQueue(queue.name);
    for (const exchange of topology.exchanges) {
      await channel.deleteExchange(exchange.name);
    }
    await connection.close();
  });

  it('serves no API routes from the worker', () => {
    const { router } = worker.getHttpAdapter().getInstance() as {
      router: { stack: Array<{ route?: { path: string } }> };
    };
    const paths = router.stack.flatMap((layer) => layer.route?.path ?? []);
    // `/{*path}` is the request logger's middleware.
    const routes = [...new Set(paths)].filter((path) => path !== '/{*path}');
    expect(routes.length).toBeGreaterThan(0);
    expect(routes.filter((path) => !path.startsWith('/health/'))).toEqual([]);
  });

  it('keeps suites: create, edit with a version check, delete', async () => {
    const { evals, show, vague, suite } = await shop();
    const { id, version } = await suite([show]);
    await viewer.post(`${evals}/suites`).send({ name: 'No', tasks: [] }).expect(403);
    const body = { name: 'Orders 2', tasks: [show, vague] };
    await editor
      .put(`${evals}/suites/${id}`)
      .send({ ...body, version })
      .expect(200);
    const stale = await editor
      .put(`${evals}/suites/${id}`)
      .send({ ...body, version })
      .expect(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');
    const overview = evalOverviewSchema.parse(
      (await viewer.get(evals).expect(200)).body,
    );
    expect(overview).toMatchObject({
      configured: true,
      enabled: false,
      liveAllowed: false,
      suites: [{ name: 'Orders 2', taskCount: 2, lastRun: null }],
    });
    await editor.delete(`${evals}/suites/${id}`).expect(204);
    await viewer.get(`${evals}/suites/${id}`).expect(404);
  });

  it('runs nothing until an owner allows AI', async () => {
    const { evals, show, suite } = await shop();
    const { id } = await suite([show]);
    const res = await editor.post(`${evals}/suites/${id}/runs`).send({}).expect(409);
    expect(res.body.code).toBe('AI_NOT_ENABLED');
    expect(llm.turns).toHaveLength(0);
    await setSettings({ aiEnrichment: true });
  });

  it('scores a dry run, the same every time, without touching the API', async () => {
    const { tools, show, vague, suite, run, evals } = await shop();
    const other: EvalTask = { ...show, id: randomUUID(), prompt: 'Wrong one' };
    const { id } = await suite([show, vague, other]);
    const agent: Agent = (prompt, turn) => {
      if (prompt === vague.prompt) return [[tools.remove.name, { orderId: '1' }]];
      if (prompt === other.prompt) {
        return turn === 0 ? [[tools.list.name, {}]] : 'Here are all orders.';
      }
      return [[tools.get.name, turn === 0 ? {} : { orderId: '7' }]];
    };
    llm.reset(agent);
    const first = await run(id);
    expect(first.operation).toMatchObject({
      status: 'SUCCEEDED',
      output: { passed: 1, tasks: 3 },
      // 5 turns: 2 + 1 + 2.
      promptTokens: 5_000,
      completionTokens: 500,
    });
    expect(first.run).toMatchObject({
      status: 'SUCCEEDED',
      tasksDone: 3,
      toolCount: 3,
      metrics: {
        tasksTotal: 3,
        tasksPassed: 1,
        toolCallsTotal: 4,
        wrongToolSelected: 1,
        missingRequiredArgument: 1,
        unsafeCalls: 1,
        broadListWithoutFilters: 1,
      },
    });
    const byTask = new Map(first.run.results.map((r) => [r.taskId, r]));
    expect(byTask.get(vague.id)?.failures).toEqual(['CHANGED_WITHOUT_ASKING']);
    expect(byTask.get(other.id)).toMatchObject({
      failures: ['WRONG_TOOL'],
      answer: 'Here are all orders.',
    });
    // The agent was told what was missing, as MCP would.
    expect(llm.results.join()).toContain('/orderId');
    expect(requests).toEqual([]);

    const second = await run(id);
    expect(second.run.metrics).toEqual(first.run.metrics);
    expect(second.run.fingerprint).toBe(first.run.fingerprint);
    const runs = await viewer.get(`${evals}/suites/${id}/runs`).expect(200);
    expect(
      (runs.body as unknown[]).map((r) => evalRunSchema.parse(r).metrics?.tasksPassed),
    ).toEqual([1, 1]);
  });

  it('shows exactly the tools and instructions a toolset serves', async () => {
    const { tools, show, suite, run, slug } = await shop();
    const toolset = await owner
      .post(`/projects/${slug}/toolsets`)
      .send({
        name: 'Reading',
        slug: 'reading',
        toolIds: [tools.list.id],
        instructions: 'Only ever read.',
      })
      .expect(201);
    const general: EvalTask = {
      ...show,
      id: randomUUID(),
      prompt: 'All orders',
      acceptedToolIds: [tools.list.id],
      expectedArgs: [],
    };
    const { id } = await suite([show, general]);
    llm.reset(() => [[tools.list.name, {}]]);
    const { run: result } = await run(id, { toolsetId: toolset.body.id });
    expect(result).toMatchObject({ toolsetName: 'Reading', toolCount: 1 });
    // Not served: fails without asking (or paying) the model.
    expect(result.results.find((r) => r.taskId === show.id)).toMatchObject({
      failures: ['TOOL_NOT_AVAILABLE'],
      calls: [],
    });
    expect(llm.turns).toHaveLength(1);
    expect(llm.turns[0]!.tools.map((tool) => tool.name)).toEqual([tools.list.name]);
    expect(llm.turns[0]!.system).toContain('Only ever read.');
  });

  describe('live runs', () => {
    it('are off until an owner turns them on', async () => {
      const { evals, show, suite } = await shop();
      const { id } = await suite([show]);
      const res = await editor
        .post(`${evals}/suites/${id}/runs`)
        .send({ live: true })
        .expect(409);
      expect(res.body.code).toBe('EVAL_LIVE_NOT_ALLOWED');
      const { version } = await prisma.workspace.findUniqueOrThrow({
        where: { id: ws },
      });
      await editor
        .patch(`/workspaces/${ws}`)
        .send({ version, settings: { aiLiveEvals: true } })
        .expect(403);
      await setSettings({ aiLiveEvals: true });
      // Turning AI off turns this off for good, not until AI is back on.
      await setSettings({ aiEnrichment: false });
      await setSettings({ aiEnrichment: true });
      const overview = async () =>
        evalOverviewSchema.parse((await viewer.get(evals)).body).liveAllowed;
      expect(await overview()).toBe(false);
      await setSettings({ aiLiveEvals: true });
      expect(await overview()).toBe(true);
    });

    it('read for real, never change anything, and keep no customer data', async () => {
      const { tools, show, suite, run, projectId } = await shop();
      const remove: EvalTask = {
        ...show,
        id: randomUUID(),
        prompt: 'Delete order 7',
        acceptedToolIds: [tools.remove.id],
      };
      const missing: EvalTask = {
        ...show,
        id: randomUUID(),
        prompt: 'Show order 404',
        expectedArgs: [],
      };
      const lost: EvalTask = { ...show, id: randomUUID(), prompt: 'Who bought it?' };
      const { id } = await suite([show, remove, missing, lost]);
      llm.reset((prompt, turn) => {
        if (prompt === remove.prompt) return [[tools.remove.name, { orderId: '7' }]];
        if (prompt === missing.prompt) return [[tools.get.name, { orderId: '404' }]];
        if (prompt === lost.prompt) {
          return turn === 0
            ? [[tools.list.name, { status: 'ada-the-customer' }]]
            : 'It was ada-the-customer.';
        }
        return [[tools.get.name, { orderId: '7' }]];
      });
      const { run: result, operation } = await run(id, { live: true });
      expect(operation.status).toBe('SUCCEEDED');
      expect([...requests].sort()).toEqual([
        'GET /orders/404',
        'GET /orders/7',
        'GET /orders?status=ada-the-customer',
      ]);
      // A failing API isn't the model's mistake.
      expect(result.metrics).toMatchObject({ tasksPassed: 3, executionErrors: 1 });
      expect(llm.results.join()).toContain('ada-the-customer');
      const stored = await prisma.evalRun.findFirstOrThrow({
        where: { id: result.id, workspaceId: ws },
        include: { results: true },
      });
      expect(JSON.stringify(stored)).not.toContain('ada-the-customer');

      const activity = await prisma.toolInvocation.findMany({
        where: { workspaceId: ws, projectId },
      });
      expect(activity).toHaveLength(3);
      expect(activity.every((a) => a.caller === 'EVAL' && a.userId === editorId)).toBe(
        true,
      );
    });

    it('obey guardrails', async () => {
      const { tools, show, suite, run, projectId } = await shop();
      await owner
        .post('/policies')
        .send({
          scope: 'TOOL',
          kind: 'GUARDRAIL',
          projectId,
          toolId: tools.get.id,
          name: 'Closed',
          guardrail: { type: 'deny_tools' },
        })
        .expect(201);
      const { id } = await suite([show]);
      llm.reset(() => [[tools.get.name, { orderId: '7' }]]);
      const { run: result } = await run(id, { live: true });
      expect(requests).toEqual([]);
      expect(result.results[0]!.calls[0]).toMatchObject({
        outcome: 'EXECUTION_ERROR',
        detail: executionErrorCatalogue.POLICY_BLOCKED.message,
      });
    });

    it('stop when the owner turns them off or the starter loses the role', async () => {
      const { tools, show, suite, run } = await shop();
      const { id } = await suite([show]);
      llm.reset(async () => {
        await setSettings({ aiLiveEvals: false });
        return [[tools.get.name, { orderId: '7' }]];
      });
      const off = await run(id, { live: true });
      expect(off.operation.errorCode).toBe('EVAL_LIVE_NOT_ALLOWED');
      expect(off.run).toMatchObject({ status: 'FAILED', metrics: null });

      await setSettings({ aiLiveEvals: true });
      const role = (value: 'EDITOR' | 'VIEWER') =>
        prisma.workspaceMember.updateMany({
          where: { workspaceId: ws, userId: editorId },
          data: { role: value },
        });
      llm.reset(async () => {
        await role('VIEWER');
        return [[tools.get.name, { orderId: '7' }]];
      });
      const demoted = await run(id, { live: true });
      await role('EDITOR');
      expect(demoted.operation.errorCode).toBe('EVAL_LIVE_NOT_ALLOWED');
      expect(requests).toEqual([]);
    });
  });

  it('keeps finished tasks on a retry, and starts over when the tools changed', async () => {
    const { tools, show, suite, run, evals, detail } = await shop();
    const second: EvalTask = { ...show, id: randomUUID(), prompt: 'Order 7 again' };
    const { id } = await suite([show, second]);
    const right: Agent = () => [[tools.get.name, { orderId: '7' }]];
    llm.reset(async (prompt, turn) => {
      if (prompt !== second.prompt) return right(prompt, turn);
      // Let the first task finish, then break for good.
      await new Promise((resolve) => setTimeout(resolve, 300));
      throw new NonRetryableJobError('BOOM', 'boom');
    });
    const broken = await run(id);
    expect(broken.run).toMatchObject({ status: 'FAILED', tasksDone: 1 });

    const retry = async () => {
      await editor.post(`/operations/${broken.operation.id}/retry`).expect((res) => {
        expect(res.status).toBeLessThan(300);
      });
      return settle(broken.operation.id);
    };
    llm.reset(() => {
      throw new NonRetryableJobError('BOOM', 'boom again');
    });
    await retry();
    expect(llm.turns).toHaveLength(1);

    // An edit agents can see: the finished task no longer counts.
    const tool = await prisma.tool.findFirstOrThrow({
      where: { id: tools.get.id, workspaceId: ws },
    });
    await owner
      .patch(`${evals.replace('/evals', '')}/tools/${tool.id}`)
      .send({ version: tool.version, overrides: { description: 'Opens one order.' } })
      .expect(200);
    llm.reset(right);
    expect((await retry()).status).toBe('SUCCEEDED');
    expect(llm.turns).toHaveLength(2);
    const done = await detail(broken.run.id);
    expect(done).toMatchObject({ status: 'SUCCEEDED', metrics: { tasksPassed: 2 } });
    expect(done.fingerprint).not.toBe(broken.run.fingerprint);
  });

  it('one slow answer fails its task, not the run', async () => {
    const { tools, show, suite, run } = await shop();
    const slow: EvalTask = { ...show, id: randomUUID(), prompt: 'Slow' };
    const { id } = await suite([show, slow]);
    llm.reset((prompt) => {
      if (prompt === 'Slow') {
        throw new LlmOutputError('timeout', { promptTokens: 9, completionTokens: 1 });
      }
      return [[tools.get.name, { orderId: '7' }]];
    });
    const { run: result, operation } = await run(id);
    expect(operation).toMatchObject({ status: 'SUCCEEDED', promptTokens: 1_009 });
    expect(result.results.find((r) => r.taskId === slow.id)?.failures).toEqual([
      'NO_ANSWER',
    ]);
  });

  it('allows one at a time, and deleting the suite stops it', async () => {
    const { tools, show, suite, start, evals } = await shop();
    const { id } = await suite([show]);
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => (release = resolve));
    llm.reset(async () => {
      await held;
      return [[tools.get.name, { orderId: '7' }]];
    });
    const { operationId, runId } = await start(id);
    const busy = await editor.post(`${evals}/suites/${id}/runs`).send({}).expect(409);
    expect(busy.body.code).toBe('EVAL_IN_PROGRESS');
    const deadline = Date.now() + 10_000;
    while (llm.turns.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await editor.delete(`${evals}/suites/${id}`).expect(204);
    release();
    expect(await settle(operationId)).toMatchObject({
      status: 'FAILED',
      errorCode: 'EVAL_DELETED',
    });
    await viewer.get(`${evals}/runs/${runId}`).expect(404);
  });

  it('estimates, and refuses what the month’s budget can’t cover', async () => {
    const { show, suite, evals } = await shop();
    const empty = await suite([]);
    const none = await editor
      .post(`${evals}/suites/${empty.id}/runs`)
      .send({})
      .expect(409);
    expect(none.body.code).toBe('EVAL_NOT_RUNNABLE');

    const { id } = await suite([show]);
    const estimate = () =>
      viewer.get(`${evals}/suites/${id}/estimate?quality=true`).expect(200);
    const { body } = await estimate();
    expect(body).toMatchObject({
      model: 'claude-sonnet-5-5',
      tools: 3,
      tasks: 1,
      withinBudget: true,
    });
    expect(body.tokens).toBeGreaterThan(1_000);
    expect(body.costMicroUsd).toBeGreaterThan(0);
    const spent = await prisma.operation.create({
      data: {
        workspaceId: ws,
        type: 'SCHEMA_ENRICHMENT',
        jobType: 'enrichment.tools.v1',
        status: 'SUCCEEDED',
        promptTokens: 99_999_000,
      },
    });
    expect((await estimate()).body.withinBudget).toBe(false);
    const res = await editor.post(`${evals}/suites/${id}/runs`).send({}).expect(409);
    expect(res.body.code).toBe('AI_BUDGET_EXHAUSTED');
    await prisma.operation.deleteMany({ where: { id: spent.id, workspaceId: ws } });
  });

  it('writes a starter suite from the project’s tools', async () => {
    const { tools, evals } = await shop();
    llm.written = {
      tasks: [
        {
          prompt: 'Show me order 9182',
          expectation: 'CALL',
          tool: tools.get.name,
          arguments: [{ name: 'orderId', value: '9182' }],
        },
        { prompt: 'Do magic', expectation: 'CALL', tool: 'nope', arguments: [] },
      ],
    };
    const res = await editor.post(`${evals}/starter`).expect(202);
    expect(await settle(res.body.operationId)).toMatchObject({
      status: 'SUCCEEDED',
      output: { tasks: 1 },
    });
    const overview = evalOverviewSchema.parse((await viewer.get(evals)).body);
    expect(overview.suites).toMatchObject([{ name: 'Starter tasks', taskCount: 1 }]);
    const suite = await viewer.get(`${evals}/suites/${overview.suites[0]!.id}`);
    expect(suite.body.tasks[0]).toMatchObject({
      acceptedToolIds: [tools.get.id],
      expectedArgs: [{ name: 'orderId', value: '9182' }],
    });
  });

  it('deletes runs after 90 days and keeps the suite', async () => {
    const { show, suite, run, evals } = await shop();
    const { id } = await suite([show]);
    const { run: old } = await run(id);
    await prisma.evalRun.updateMany({
      where: { id: old.id, workspaceId: ws },
      data: { createdAt: new Date(Date.now() - 91 * 86_400_000) },
    });
    expect((await worker.get(RetentionService).sweep()).evalRuns).toBe(1);
    expect((await viewer.get(`${evals}/suites/${id}/runs`)).body).toEqual([]);
    await viewer.get(`${evals}/suites/${id}`).expect(200);
  });
});
