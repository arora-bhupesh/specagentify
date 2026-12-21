import type {
  EnrichmentProposalView,
  EnrichmentStatus,
  Operation,
  ToolSummary,
} from '@specagentify/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Toaster } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { WorkspaceSettingsPage } from '@/features/workspaces/workspace-settings-page';
import { workspaceView } from '@/test/fixtures';
import { mockApi, renderWithProviders } from '@/test/render';
import { SuggestionsPage } from './suggestions-page';
import { ToolSuggestions } from './tool-suggestions';

const ORDERS = '77777777-7777-4777-8777-777777777771';
const REFUNDS = '77777777-7777-4777-8777-777777777772';
const OPERATION = '88888888-8888-4888-8888-888888888888';
const id = (n: number) => `99999999-9999-4999-8999-99999999999${n}`;

const status = (overrides: Partial<EnrichmentStatus> = {}): EnrichmentStatus => ({
  configured: true,
  enabled: true,
  provider: 'anthropic',
  fast: { model: 'claude-haiku-5-5', tools: 40, costPerToolMicroUsd: 500 },
  quality: { model: 'claude-sonnet-5-5', tools: 40, costPerToolMicroUsd: 10_000 },
  budget: { used: 12_000, limit: 1_000_000 },
  pending: 3,
  ...overrides,
});

function proposal(
  n: number,
  overrides: Partial<EnrichmentProposalView>,
): EnrichmentProposalView {
  return {
    id: id(n),
    toolId: ORDERS,
    toolName: 'list_orders',
    field: 'description',
    before: null,
    after: 'Lists orders.',
    status: 'PENDING',
    scoreGain: 0,
    model: 'claude-haiku-5-5',
    createdAt: '2026-12-17T10:00:00.000Z',
    decidedAt: null,
    ...overrides,
  };
}

const pending = [
  proposal(1, { before: 'GET /orders', after: 'Lists the shop’s orders.' }),
  proposal(2, {
    field: 'argDescriptions.status',
    after: 'Payment state to filter by.',
    scoreGain: 20,
  }),
  proposal(3, {
    toolId: REFUNDS,
    toolName: 'list_refunds',
    field: 'examples',
    after: [{ description: 'This week', input: { since: '2026-12-14' } }],
  }),
];

const operation = (overrides: Partial<Operation>): Operation => ({
  id: OPERATION,
  type: 'SCHEMA_ENRICHMENT',
  status: 'RUNNING',
  summary: 'AI suggestions for 40 tools',
  projectId: null,
  projectSlug: 'shop',
  parentId: null,
  progress: { done: 10, total: 40 },
  attempt: 1,
  cancelRequested: false,
  errorCode: null,
  errorMessage: null,
  toolCount: 40,
  promptTokens: null,
  completionTokens: null,
  costMicroUsd: null,
  durationMs: null,
  createdById: null,
  queuedAt: '2026-12-17T10:00:00.000Z',
  startedAt: null,
  finishedAt: null,
  deadLetteredAt: null,
  ...overrides,
});

const page = (items: unknown[]) => ({ body: { items, nextCursor: null } });

type Handlers = Parameters<typeof mockApi>[0];

function setup(handlers: Handlers = {}, role: 'OWNER' | 'VIEWER' = 'OWNER') {
  const api = mockApi({
    'GET /projects/shop/enrichment': () => ({ body: status() }),
    'GET /projects/shop/enrichment/proposals': () => page(pending),
    'POST /projects/shop/enrichment/proposals/decide': () => ({
      body: { accepted: 1, rejected: 0, stale: 0 },
    }),
    'GET /operations': () => page([]),
    ...handlers,
  });
  vi.stubGlobal('fetch', api.fetchMock);
  const view = renderWithProviders(
    <>
      <SuggestionsPage />
      <Toaster />
    </>,
    {
      role,
      route: '/projects/shop/suggestions',
      path: '/projects/:slug/suggestions',
    },
  );
  return {
    ...view,
    api,
    user: userEvent.setup(),
    sent: (key: string) =>
      api.calls
        .filter((call) => call.key === key)
        .map((call) => JSON.parse(String(call.init.body)) as unknown),
  };
}

const DECIDE = 'POST /projects/shop/enrichment/proposals/decide';

afterEach(() => vi.unstubAllGlobals());

describe('SuggestionsPage', () => {
  it('groups suggestions by tool with before, after, reason and gain', async () => {
    const { container } = setup();
    const orders = await screen.findByRole('region', {
      name: 'Suggestions for list_orders',
    });
    expect(within(orders).getByText('GET /orders')).toBeInTheDocument();
    expect(within(orders).getByText('Lists the shop’s orders.')).toBeInTheDocument();
    expect(within(orders).getByText('+20 quality')).toBeInTheDocument();
    expect(
      within(orders).getByText('The argument has no description'),
    ).toBeInTheDocument();
    const refunds = screen.getByRole('region', {
      name: 'Suggestions for list_refunds',
    });
    expect(within(refunds).getByText('{"since":"2026-12-14"}')).toBeInTheDocument();
    expect(screen.getByText(/12,000 of 1,000,000 AI tokens/)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('accepts one, a whole tool, and all safe ones', async () => {
    const { user, sent } = setup();
    await user.click(
      await screen.findByRole('button', {
        name: 'Reject Description for list_orders',
      }),
    );
    await waitFor(() => expect(sent(DECIDE)).toHaveLength(1));
    await user.click(
      await screen.findByRole('button', { name: 'Accept all for list_orders' }),
    );
    await waitFor(() => expect(sent(DECIDE)).toHaveLength(2));
    await user.click(screen.getByRole('button', { name: 'Accept all safe' }));
    await waitFor(() => expect(sent(DECIDE)).toHaveLength(3));
    expect(sent(DECIDE)).toEqual([
      { ids: [id(1)], decision: 'reject' },
      { ids: [id(1), id(2)], decision: 'accept' },
      { ids: [id(2)], decision: 'accept' },
    ]);
  });

  it('says when a suggestion no longer applied', async () => {
    const { user } = setup({
      [DECIDE]: () => ({ body: { accepted: 0, rejected: 0, stale: 1 } }),
    });
    await user.click(
      await screen.findByRole('button', { name: 'Accept Description for list_orders' }),
    );
    expect(await screen.findByText('1 no longer applied')).toBeInTheDocument();
  });

  it('undoes an accepted suggestion', async () => {
    const { user, sent, api } = setup();
    await user.click(await screen.findByRole('button', { name: 'Accepted' }));
    await user.click(
      await screen.findByRole('button', { name: 'Undo Description for list_orders' }),
    );
    await waitFor(() =>
      expect(sent(DECIDE)).toEqual([{ ids: [id(1)], decision: 'reject' }]),
    );
    expect(
      api.calls.some((call) => call.url.searchParams.get('status') === 'ACCEPTED'),
    ).toBe(true);
  });

  it('shows the cost before starting, and follows the model choice', async () => {
    const RUN = 'POST /projects/shop/enrichment/runs';
    const { user, sent } = setup({
      [RUN]: () => ({ status: 202, body: { operationId: OPERATION, tools: 40 } }),
    });
    await user.click(
      await screen.findByRole('button', { name: 'Suggest improvements' }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText(/definitions of 40 tools to Anthropic/),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('$0.02')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('switch'));
    expect(within(dialog).getByText('$0.40')).toBeInTheDocument();
    expect(await axe(dialog)).toHaveNoViolations();
    await user.click(within(dialog).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(sent(RUN)).toEqual([{ quality: true }]));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows progress and blocks a second run', async () => {
    setup({ 'GET /operations': () => page([operation({})]) });
    expect(await screen.findByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '10',
    );
    expect(screen.getByRole('button', { name: 'Suggest improvements' })).toBeDisabled();
  });

  it('notices a run an import started, and loads its results', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let runs: Operation[] = [];
      let found: unknown[] = [];
      setup({
        'GET /operations': () => page(runs),
        'GET /projects/shop/enrichment/proposals': () => page(found),
      });
      expect(await screen.findByText('Nothing to review')).toBeInTheDocument();
      runs = [operation({ status: 'SUCCEEDED' })];
      found = pending;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await screen.findByText('Lists the shop’s orders.')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('explains a failed run', async () => {
    setup({
      'GET /operations': () =>
        page([operation({ status: 'FAILED', errorMessage: 'The AI key is invalid.' })]),
    });
    expect(
      await screen.findByText('The last AI run failed: The AI key is invalid.'),
    ).toBeInTheDocument();
  });

  it.each([
    [{ configured: false, enabled: false }, /This server has no AI provider/],
    [{ enabled: false }, /An owner can turn them on/],
  ])('explains why it can’t run: %j', async (overrides, text) => {
    setup({
      'GET /projects/shop/enrichment': () => ({ body: status(overrides) }),
      'GET /projects/shop/enrichment/proposals': () => page([]),
    });
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(await screen.findByText('Nothing to review')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Suggest improvements' }),
    ).not.toBeInTheDocument();
  });

  it('lets viewers read but not decide', async () => {
    const { user, sent } = setup({}, 'VIEWER');
    const accept = await screen.findByRole('button', {
      name: 'Accept Description for list_orders',
    });
    expect(accept).toHaveAttribute('aria-disabled', 'true');
    await user.click(accept);
    expect(sent(DECIDE)).toEqual([]);
  });
});

describe('ToolSuggestions', () => {
  const tool = {
    id: ORDERS,
    enabled: true,
    reviewRequired: false,
    pendingSuggestions: 0,
  };
  const renderTool = (current: EnrichmentStatus) => {
    const api = mockApi({
      'GET /projects/shop/enrichment': () => ({ body: current }),
      'GET /projects/shop/enrichment/proposals': () => page(pending.slice(0, 2)),
      'GET /operations': () => page([]),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderWithProviders(<ToolSuggestions slug="shop" tool={tool as ToolSummary} />);
    return api;
  };

  it('lists only this tool’s suggestions', async () => {
    const api = renderTool(status());
    expect(await screen.findByText('Lists the shop’s orders.')).toBeInTheDocument();
    expect(
      api.calls
        .find((call) => call.key.endsWith('/proposals'))
        ?.url.searchParams.get('toolId'),
    ).toBe(ORDERS);
  });

  it('stays out of the way when AI isn’t in use', async () => {
    const api = renderTool(status({ configured: false, enabled: false }));
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(screen.queryByText('AI suggestions')).not.toBeInTheDocument();
  });
});

describe('workspace opt-in', () => {
  const NAME = 'Suggestions and evaluations';
  const LIVE = 'Live evaluations';

  it('names the provider and changes only its own setting', async () => {
    const api = mockApi({
      'PATCH /workspaces/11111111-1111-4111-8111-111111111111': () => ({
        body: workspaceView('OWNER'),
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { container } = renderWithProviders(<WorkspaceSettingsPage />, {
      session: { aiProvider: 'anthropic' },
    });
    const toggle = screen.getByRole('switch', { name: NAME });
    expect(toggle).toHaveAccessibleDescription(
      /test requests people write to Anthropic/,
    );
    expect(await axe(container)).toHaveNoViolations();
    await userEvent.click(toggle);
    await waitFor(() =>
      expect(api.calls.map((call) => call.init.body)).toContain(
        JSON.stringify({ version: 1, settings: { aiEnrichment: true } }),
      ),
    );
  });

  it('allows live evaluations only while AI is on', async () => {
    const api = mockApi({
      'PATCH /workspaces/11111111-1111-4111-8111-111111111111': () => ({
        body: workspaceView('OWNER'),
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const off = renderWithProviders(<WorkspaceSettingsPage />, {
      session: { aiProvider: 'anthropic' },
    });
    expect(screen.getByRole('switch', { name: LIVE })).toBeDisabled();
    off.unmount();
    renderWithProviders(<WorkspaceSettingsPage />, {
      session: { aiProvider: 'anthropic' },
      workspace: {
        settings: { requireMfa: false, aiEnrichment: true, aiLiveEvals: false },
      },
    });
    const toggle = screen.getByRole('switch', { name: LIVE });
    expect(toggle).toHaveAccessibleDescription(/your API returns is then sent/);
    await userEvent.click(toggle);
    await waitFor(() =>
      expect(api.calls.map((call) => call.init.body)).toContain(
        JSON.stringify({ version: 1, settings: { aiLiveEvals: true } }),
      ),
    );
  });

  it('can’t be turned on without a provider, but can be turned off', () => {
    const first = renderWithProviders(<WorkspaceSettingsPage />);
    expect(screen.getByRole('switch', { name: NAME })).toBeDisabled();
    first.unmount();
    renderWithProviders(<WorkspaceSettingsPage />, {
      workspace: {
        settings: { requireMfa: false, aiEnrichment: true, aiLiveEvals: false },
      },
    });
    expect(screen.getByRole('switch', { name: NAME })).toBeEnabled();
  });
});
