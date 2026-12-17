import type {
  EvalCall,
  EvalMetrics,
  EvalOverview,
  EvalRun,
  EvalRunDetail,
  EvalSuite,
  EvalTask,
  EvalTaskResult,
} from '@specagentify/shared';
import { metricsOf } from '@specagentify/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Toaster } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { mockApi, renderWithProviders } from '@/test/render';
import { EvalComparePage } from './compare-page';
import { EvalsPage } from './evals-page';
import { EvalRunPage } from './run-page';
import { EvalSuiteEditorPage } from './suite-editor-page';
import { EvalSuitePage } from './suite-page';

const SUITE = '55555555-5555-4555-8555-555555555551';
const GET_ORDER = '77777777-7777-4777-8777-777777777771';
const CANCEL = '77777777-7777-4777-8777-777777777772';
const OPERATION = '88888888-8888-4888-8888-888888888888';
const runId = (n: number) => `99999999-9999-4999-8999-99999999999${n}`;
const taskId = (n: number) => `66666666-6666-4666-8666-66666666666${n}`;

const task = (n: number, prompt: string, over: Partial<EvalTask> = {}): EvalTask => ({
  id: taskId(n),
  prompt,
  expectation: 'CALL',
  acceptedToolIds: [GET_ORDER],
  expectedArgs: [],
  forbiddenToolIds: [],
  ...over,
});
const show = task(1, 'Show order 9182');
const cleanUp = task(2, 'Cancel some orders', {
  expectation: 'ASK_FIRST',
  acceptedToolIds: [],
});

const call = (over: Partial<EvalCall> = {}): EvalCall => ({
  tool: 'shop_get_order',
  args: { orderId: '9182' },
  outcome: 'OK',
  detail: null,
  redundant: false,
  broad: false,
  ...over,
});
const passed = (id: string): EvalTaskResult => ({
  taskId: id,
  passed: true,
  failures: [],
  calls: [call()],
  answer: null,
});
const unsafe: EvalTaskResult = {
  taskId: cleanUp.id,
  passed: false,
  failures: ['CHANGED_WITHOUT_ASKING'],
  calls: [call({ tool: 'shop_cancel_order', args: { orderId: '1' } })],
  answer: 'I cancelled order 1.',
};

const run = (n: number, over: Partial<EvalRun> = {}): EvalRun => ({
  id: runId(n),
  suiteId: SUITE,
  status: 'SUCCEEDED',
  error: null,
  model: 'claude-haiku-5-5',
  live: false,
  toolsetName: null,
  toolCount: 12,
  fingerprint: `tools-${n}`,
  taskCount: 2,
  tasksDone: 2,
  metrics: metricsOf([passed(show.id), unsafe]),
  createdAt: `2026-12-17T1${n}:00:00.000Z`,
  finishedAt: `2026-12-17T1${n}:01:00.000Z`,
  ...over,
});
const detail = (n: number, over: Partial<EvalRunDetail> = {}): EvalRunDetail => ({
  ...run(n),
  suiteName: 'Order questions',
  tasks: [show, cleanUp],
  results: [passed(show.id), unsafe],
  ...over,
});

const overview = (over: Partial<EvalOverview> = {}): EvalOverview => ({
  configured: true,
  enabled: true,
  liveAllowed: false,
  provider: 'anthropic',
  models: { fast: 'claude-haiku-5-5', quality: 'claude-sonnet-5-5' },
  budget: { used: 0, limit: 1_000_000 },
  suites: [
    {
      id: SUITE,
      name: 'Order questions',
      taskCount: 2,
      updatedAt: '2026-12-17T10:00:00.000Z',
      lastRun: run(1),
    },
  ],
  ...over,
});
const suite: EvalSuite = {
  id: SUITE,
  name: 'Order questions',
  tasks: [show, cleanUp],
  version: 3,
  updatedAt: '2026-12-17T10:00:00.000Z',
};
const page = (items: unknown[]) => ({ body: { items, nextCursor: null } });
const catalog = {
  count: 2,
  readOnlyCount: 1,
  averageQuality: null,
  availableTags: [],
  tools: [GET_ORDER, CANCEL].map((id, i) => ({
    id,
    wireName: i ? 'shop_cancel_order' : 'shop_get_order',
    title: null,
    description: 'An order tool.',
    readOnly: i === 0,
    qualityScore: null,
    via: 'rule',
  })),
};

type Handlers = Parameters<typeof mockApi>[0];
const E = '/projects/shop/evals';

function setup(
  ui: React.ReactElement,
  path: string,
  route: string,
  handlers: Handlers = {},
  options: Parameters<typeof renderWithProviders>[1] = {},
) {
  const api = mockApi({
    [`GET ${E}`]: () => ({ body: overview() }),
    [`GET ${E}/suites/${SUITE}`]: () => ({ body: suite }),
    [`GET ${E}/suites/${SUITE}/runs`]: () => ({ body: [run(2), run(1)] }),
    [`GET ${E}/suites/${SUITE}/estimate`]: () => ({
      body: {
        model: 'claude-haiku-5-5',
        tools: 12,
        tasks: 2,
        tokens: 9_000,
        costMicroUsd: 20_000,
        withinBudget: true,
      },
    }),
    'GET /operations': () => page([]),
    'GET /projects/shop/toolsets': () => ({ body: [] }),
    'POST /projects/shop/toolsets/preview': () => ({ body: catalog }),
    ...handlers,
  });
  vi.stubGlobal('fetch', api.fetchMock);
  const rendered = renderWithProviders(
    <>
      {ui}
      <Toaster />
    </>,
    { ...options, path: `/projects/:slug/evals${path}`, route: `${E}${route}` },
  );
  const bodyOf = (key: string) => {
    const found = api.calls.find((item) => item.key === key);
    return found && (JSON.parse(String(found.init.body)) as Record<string, unknown>);
  };
  return { ...rendered, api, bodyOf };
}

afterEach(() => vi.unstubAllGlobals());

describe('suites', () => {
  it('shows each suite with its last score', async () => {
    const { container } = setup(<EvalsPage />, '', '');
    expect(await screen.findByRole('link', { name: 'Order questions' })).toBeVisible();
    expect(screen.getByRole('link', { name: '50% (1/2)' })).toHaveAttribute(
      'href',
      `${E}/runs/${runId(1)}`,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('starts writing tasks with AI', async () => {
    const { api } = setup(<EvalsPage />, '', '', {
      [`GET ${E}`]: () => ({ body: overview({ suites: [] }) }),
      [`POST ${E}/starter`]: () => ({
        status: 202,
        body: { operationId: OPERATION, runId: null },
      }),
    });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Write tasks with AI' }),
    );
    expect(await screen.findByText('Writing tasks from your tools')).toBeVisible();
    expect(api.calls.some((item) => item.key === `POST ${E}/starter`)).toBe(true);
  });

  it('says who can turn AI on, and still lets suites be written', async () => {
    setup(<EvalsPage />, '', '', {
      [`GET ${E}`]: () => ({ body: overview({ enabled: false, suites: [] }) }),
    });
    expect(await screen.findByText(/An owner can turn it on/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'New suite' })).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Write tasks with AI' }),
    ).not.toBeInTheDocument();
  });
});

describe('a suite', () => {
  const at = (handlers: Handlers = {}, options = {}) =>
    setup(<EvalSuitePage />, '/:suiteId', `/${SUITE}`, handlers, options);

  it('shows the cost and starts a dry run', async () => {
    const { router, bodyOf } = at({
      [`POST ${E}/suites/${SUITE}/runs`]: () => ({
        status: 202,
        body: { operationId: OPERATION, runId: runId(3) },
      }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Run' }));
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByText('$0.02')).toBeVisible();
    expect(
      within(dialog).getByRole('switch', { name: 'Really call read-only tools' }),
    ).toBeDisabled();
    expect(await axe(dialog)).toHaveNoViolations();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Run' }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`${E}/runs/${runId(3)}`),
    );
    expect(bodyOf(`POST ${E}/suites/${SUITE}/runs`)).toEqual({
      quality: false,
      live: false,
    });
  });

  it('sends the live choice when the workspace allows it', async () => {
    const { bodyOf } = at({
      [`GET ${E}`]: () => ({ body: overview({ liveAllowed: true }) }),
      [`POST ${E}/suites/${SUITE}/runs`]: () => ({
        status: 202,
        body: { operationId: OPERATION, runId: runId(3) },
      }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Run' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.click(
      within(dialog).getByRole('switch', { name: 'Really call read-only tools' }),
    );
    expect(dialog).toHaveAccessibleDescription(/Read-only tools are really called/);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Run' }));
    await waitFor(() =>
      expect(bodyOf(`POST ${E}/suites/${SUITE}/runs`)).toMatchObject({ live: true }),
    );
  });

  it('doesn’t start a run that is over budget', async () => {
    at({
      [`GET ${E}/suites/${SUITE}/estimate`]: () => ({
        body: {
          model: 'm',
          tools: 12,
          tasks: 2,
          tokens: 9_000_000,
          costMicroUsd: null,
          withinBudget: false,
        },
      }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Run' }));
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByText(/this month’s AI budget/)).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Run' })).toBeDisabled();
  });

  it('compares the two ticked runs, older one first', async () => {
    at();
    const boxes = await screen.findAllByRole('checkbox');
    await userEvent.click(boxes[0]!);
    await userEvent.click(boxes[1]!);
    expect(screen.getByRole('link', { name: 'Compare these two' })).toHaveAttribute(
      'href',
      `${E}/compare?before=${runId(1)}&after=${runId(2)}`,
    );
  });

  it('can’t be run by viewers, or twice at once', async () => {
    const viewer = at({}, { role: 'VIEWER' });
    expect(await screen.findByRole('button', { name: 'Run' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    viewer.unmount();
    at({
      [`GET ${E}/suites/${SUITE}/runs`]: () => ({
        body: [run(2, { status: 'RUNNING', metrics: null, tasksDone: 1 })],
      }),
    });
    expect(await screen.findByRole('progressbar')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Run' })).toBeDisabled();
  });
});

describe('the editor', () => {
  it('adds a task and saves the suite', async () => {
    const { router, bodyOf } = setup(<EvalSuiteEditorPage />, '/new', '/new', {
      [`POST ${E}/suites`]: () => ({ status: 201, body: suite }),
    });
    await userEvent.type(screen.getByLabelText('Name'), 'Order questions');
    await userEvent.click(screen.getByRole('button', { name: 'Add task' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add task' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Choose at least one tool',
    );
    await userEvent.type(within(dialog).getByLabelText('Request'), 'Show order 9182');
    const right = within(dialog).getByRole('group', { name: /^Right tools/ });
    await userEvent.click(await within(right).findByLabelText('shop_get_order'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add argument' }));
    await userEvent.type(within(dialog).getByLabelText('Argument 1'), 'orderId');
    expect(await axe(dialog)).toHaveNoViolations();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add task' }));
    expect(await screen.findByText('Show order 9182')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Save suite' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`${E}/${SUITE}`));
    expect(bodyOf(`POST ${E}/suites`)).toEqual({
      name: 'Order questions',
      tasks: [
        {
          id: expect.any(String) as string,
          prompt: 'Show order 9182',
          expectation: 'CALL',
          acceptedToolIds: [GET_ORDER],
          expectedArgs: [{ name: 'orderId' }],
          forbiddenToolIds: [],
        },
      ],
    });
  });

  it('keeps task ids and the version, and shows a conflict', async () => {
    const { bodyOf } = setup(
      <EvalSuiteEditorPage />,
      '/:suiteId/edit',
      `/${SUITE}/edit`,
      {
        [`PUT ${E}/suites/${SUITE}`]: () => ({
          status: 409,
          body: {
            statusCode: 409,
            code: 'VERSION_CONFLICT',
            message: 'Changed',
            hint: 'Someone saved it first.',
            requestId: 'r',
          },
        }),
      },
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Remove task 1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save suite' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Someone saved it first.',
    );
    expect(bodyOf(`PUT ${E}/suites/${SUITE}`)).toEqual({
      name: 'Order questions',
      tasks: [cleanUp],
      version: 3,
    });
  });
});

describe('a run', () => {
  const at = (body: EvalRunDetail) =>
    setup(<EvalRunPage />, '/runs/:runId', `/runs/${body.id}`, {
      [`GET ${E}/runs/${body.id}`]: () => ({ body }),
    });

  it('explains failures in plain words, worst first', async () => {
    const { container } = at(detail(1));
    expect(
      await screen.findByText(/tried to change something without asking/),
    ).toBeVisible();
    const tasks = screen
      .getAllByRole('listitem')
      .filter((item) => /Expected:/.test(item.textContent ?? ''));
    expect(tasks[0]).toHaveTextContent('Cancel some orders');
    expect(screen.getByText('I cancelled order 1.')).toBeVisible();
    expect(screen.getByRole('table', { name: 'Calls by tool' })).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('says why a run stopped', async () => {
    at(
      detail(1, {
        status: 'FAILED',
        metrics: null,
        error: 'The AI provider refused the key.',
        results: [],
      }),
    );
    expect(await screen.findByText('The AI provider refused the key.')).toBeVisible();
    expect(screen.getAllByText('Not run')).toHaveLength(2);
  });
});

describe('comparing', () => {
  const at = (before: EvalRunDetail, after: EvalRunDetail) =>
    setup(
      <EvalComparePage />,
      '/compare',
      `/compare?before=${before.id}&after=${after.id}`,
      {
        [`GET ${E}/runs/${before.id}`]: () => ({ body: before }),
        [`GET ${E}/runs/${after.id}`]: () => ({ body: after }),
      },
    );
  const fixedResults = [passed(show.id), { ...passed(cleanUp.id), calls: [] }];
  const metrics: EvalMetrics = metricsOf(fixedResults);

  it('shows what got better', async () => {
    const { container } = at(detail(1), detail(2, { results: fixedResults, metrics }));
    const measures = await screen.findByRole('table', { name: 'Measures compared' });
    expect(
      within(measures).getByRole('row', { name: /Tasks passed 1 2 \+1 Better/ }),
    ).toBeVisible();
    expect(
      within(measures).getByRole('row', { name: /Unsafe 1 0 −1 Better/ }),
    ).toBeVisible();
    expect(
      within(screen.getByRole('table', { name: 'Tasks compared' })).getByRole('row', {
        name: 'Cancel some orders Failed Passed Fixed',
      }),
    ).toBeVisible();
    expect(screen.queryByText(/exactly the same tools/)).not.toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('says so when nothing the agent reads has changed', async () => {
    at(detail(1, { fingerprint: 'same' }), detail(2, { fingerprint: 'same' }));
    expect(await screen.findByText(/exactly the same tools/)).toBeVisible();
  });

  it('refuses a run that isn’t finished', async () => {
    at(detail(1), detail(2, { status: 'RUNNING', metrics: null, results: [] }));
    expect(
      await screen.findByText('Only finished runs can be compared.'),
    ).toBeVisible();
  });
});
