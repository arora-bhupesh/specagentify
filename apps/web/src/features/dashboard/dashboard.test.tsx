import type { ActivityItem, ActivityStats, Dashboard } from '@specagentify/shared';
import { onboardingStepIds } from '@specagentify/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { mockApi, renderWithProviders } from '@/test/render';
import { fillDays } from './calls-chart';
import { DashboardPage } from './dashboard-page';

function dashboard(
  done: number,
  overrides: Partial<Dashboard['attention']> = {},
): Dashboard {
  return {
    onboarding: {
      steps: onboardingStepIds.map((id, i) => ({ id, done: i < done })),
      complete: done === onboardingStepIds.length,
      project: done > 0 ? { slug: 'petstore-api', name: 'Petstore API' } : null,
    },
    attention: {
      failedOperations: 0,
      reviewRequiredTools: 0,
      expiringKeys: 0,
      ...overrides,
    },
  };
}

const today = new Date().toISOString().slice(0, 10);

function stats(calls: number): ActivityStats {
  return {
    range: '7d',
    totals: {
      calls,
      errors: calls ? 3 : 0,
      errorRate: calls ? 3 / calls : 0,
      p50Ms: calls ? 120 : null,
      p95Ms: calls ? 840 : null,
    },
    perDay: calls ? [{ day: today, calls, errors: 3 }] : [],
    topTools: calls
      ? [
          {
            toolId: '66666666-6666-4666-8666-666666666666',
            toolName: 'petstore_pets_get',
            calls,
            errors: 3,
          },
        ]
      : [],
  };
}

const failed: ActivityItem = {
  id: '55555555-5555-4555-8555-555555555555',
  createdAt: new Date(Date.now() - 60_000).toISOString(),
  project: {
    id: '44444444-4444-4444-8444-444444444444',
    slug: 'petstore-api',
    name: 'Petstore API',
  },
  toolId: '66666666-6666-4666-8666-666666666666',
  toolName: 'petstore_pets_get',
  caller: 'MCP',
  apiKey: null,
  userId: null,
  environmentName: 'prod',
  ok: false,
  errorCode: 'UPSTREAM_TIMEOUT',
  errorMessage: 'Timed out',
  httpStatus: null,
  durationMs: 10_000,
  upstreamMs: null,
  requestId: 'req-1',
  appliedHooks: [],
};

const api = (
  summary: Dashboard,
  calls: number,
  extra: Parameters<typeof mockApi>[0] = {},
) =>
  mockApi({
    'GET /dashboard': () => ({ body: summary }),
    'GET /activity/stats': () => ({ body: stats(calls) }),
    'GET /activity': () => ({ body: { items: [failed], nextCursor: null } }),
    ...extra,
  });

const renderPage = (role: 'OWNER' | 'VIEWER' = 'OWNER') =>
  renderWithProviders(<DashboardPage />, { role, route: '/', path: '/' });

afterEach(() => vi.unstubAllGlobals());

describe('DashboardPage', () => {
  it('greets a brand-new account with step 1 active and no stats yet', async () => {
    vi.stubGlobal('fetch', api(dashboard(0), 0).fetchMock);
    const { container } = renderPage();
    const active = await screen.findByText('Create a project', { selector: 'p' });
    expect(active.closest('li')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByText('0 of 6 done')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create a project' })).toHaveAttribute(
      'href',
      '/projects?new=1',
    );
    expect(
      screen.getByRole('button', { name: /Try the demo API/ }),
    ).toBeInTheDocument();
    expect(await screen.findByText('No calls in the last 7 days')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('points the active step at the newest project', async () => {
    vi.stubGlobal('fetch', api(dashboard(3), 0).fetchMock);
    renderPage();
    const active = await screen.findByText('Set up upstream auth', { selector: 'p' });
    expect(active.closest('li')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByRole('link', { name: 'Add a credential' })).toHaveAttribute(
      'href',
      '/projects/petstore-api/credentials',
    );
    expect(
      screen.getByRole('link', { name: 'No auth needed? Try a tool' }),
    ).toHaveAttribute('href', '/projects/petstore-api/tools');
  });

  it('shows a complete account only its stats, chart, top tools and errors', async () => {
    vi.stubGlobal('fetch', api(dashboard(6), 40).fetchMock);
    const { container } = renderPage();
    expect(await screen.findByText('Calls (7 days)')).toBeInTheDocument();
    expect(screen.getByText('Calls (7 days)').nextElementSibling).toHaveTextContent(
      '40',
    );
    expect(
      screen.queryByText(/Get your first agent call working/),
    ).not.toBeInTheDocument();
    expect(screen.getByText('7.5%')).toBeInTheDocument();
    expect(screen.getByText('840 ms')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: /Calls per day/ });
    expect(
      within(table).getByRole('row', { name: `${today} 37 3` }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'petstore_pets_get' })).toHaveAttribute(
      'href',
      '/activity?tool=66666666-6666-4666-8666-666666666666&range=7d',
    );
    const recent = await screen.findByRole('link', { name: /UPSTREAM_TIMEOUT/ });
    expect(recent).toHaveAttribute('href', `/activity?status=error&call=${failed.id}`);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('lists what needs attention', async () => {
    vi.stubGlobal(
      'fetch',
      api(dashboard(6, { failedOperations: 2, expiringKeys: 1 }), 0).fetchMock,
    );
    renderPage();
    expect(await screen.findByText('Needs attention')).toBeInTheDocument();
    expect(
      screen.getByText('2 operations failed in the last 7 days'),
    ).toBeInTheDocument();
    expect(screen.getByText('1 API key expires within 14 days')).toBeInTheDocument();
    expect(screen.queryByText(/critical lint/)).not.toBeInTheDocument();
  });

  it('shows errors per section instead of a blank page', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({
        'GET /dashboard': () => ({
          status: 500,
          body: {
            statusCode: 500,
            code: 'INTERNAL_ERROR',
            message: 'Boom',
            requestId: 'r',
          },
        }),
        'GET /activity/stats': () => ({ body: stats(0) }),
      }).fetchMock,
    );
    renderPage();
    expect(
      await screen.findByRole('button', { name: /Retry|Try again/ }),
    ).toBeInTheDocument();
    expect(await screen.findByText('No calls in the last 7 days')).toBeInTheDocument();
  });

  it('sets up the demo project and opens its tools', async () => {
    const user = userEvent.setup();
    const calls = api(dashboard(0), 0, {
      'POST /onboarding/demo-project': () => ({
        body: {
          project: { slug: 'demo-bookshop', name: 'Demo bookshop' },
          operationId: '88888888-8888-4888-8888-888888888888',
          created: true,
        },
      }),
    });
    vi.stubGlobal('fetch', calls.fetchMock);
    const { router } = renderPage();
    await user.click(await screen.findByRole('button', { name: /Try the demo API/ }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/projects/demo-bookshop/tools'),
    );
  });

  it('disables the demo for viewers', async () => {
    vi.stubGlobal('fetch', api(dashboard(0), 0).fetchMock);
    renderPage('VIEWER');
    expect(
      await screen.findByRole('button', { name: /Try the demo API/ }),
    ).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('fillDays', () => {
  it('fills the last N UTC days with zeros, oldest first', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    expect(fillDays([{ day: '2026-12-09', calls: 5, errors: 2 }], 3, now)).toEqual([
      { day: '2026-12-08', ok: 0, errors: 0 },
      { day: '2026-12-09', ok: 3, errors: 2 },
      { day: '2026-12-10', ok: 0, errors: 0 },
    ]);
  });
});
