import type { ActivityDetail, ActivityItem } from '@specagentify/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { mockApi, renderWithProviders } from '@/test/render';
import { replayArgs } from './activity-detail-dialog';
import { ActivityPage } from './activity-page';
import { filtersFromParams } from './activity-view';
import { activityQuery } from './api';

const CALL_ID = '55555555-5555-4555-8555-555555555555';
const TOOL_ID = '66666666-6666-4666-8666-666666666666';

function item(overrides: Partial<ActivityItem> = {}): ActivityItem {
  return {
    id: CALL_ID,
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    project: {
      id: '44444444-4444-4444-8444-444444444444',
      slug: 'petstore-api',
      name: 'Petstore API',
    },
    toolId: TOOL_ID,
    toolName: 'petstore_pets_get',
    caller: 'MCP',
    apiKey: { id: '77777777-7777-4777-8777-777777777777', name: 'Claude Code' },
    userId: null,
    environmentName: 'prod',
    ok: true,
    errorCode: null,
    errorMessage: null,
    httpStatus: 200,
    durationMs: 120,
    upstreamMs: 100,
    requestId: 'req-1',
    appliedHooks: [],
    ...overrides,
  };
}

function detail(overrides: Partial<ActivityDetail> = {}): ActivityDetail {
  return {
    ...item(),
    payloads: 'shown',
    input: { petId: 'rex', password: '•••', auth: 'Bearer •••' },
    output: { id: 'rex' },
    inputTruncated: false,
    outputTruncated: false,
    ...overrides,
  };
}

const page = (items: ActivityItem[]) => ({ body: { items, nextCursor: null } });
const renderPage = (role: 'OWNER' | 'VIEWER' = 'OWNER', route = '/activity') =>
  renderWithProviders(<ActivityPage />, { role, route, path: '/activity' });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('activity filters', () => {
  it('reads known filters from the URL and ignores junk', () => {
    const params = new URLSearchParams(
      `status=error&code=UPSTREAM_TIMEOUT&caller=MCP&range=1h&tool=${TOOL_ID}&key=nope&project=pets`,
    );
    expect(filtersFromParams(params)).toEqual({
      projectSlug: 'pets',
      toolId: TOOL_ID,
      status: 'error',
      errorCode: 'UPSTREAM_TIMEOUT',
      caller: 'MCP',
      range: '1h',
    });
    expect(filtersFromParams(new URLSearchParams('status=maybe'), 'fixed')).toEqual({
      projectSlug: 'fixed',
    });
  });

  it('turns a time range into `from` at request time', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    expect(activityQuery({ range: '1h', status: 'ok' }, now).toString()).toBe(
      'status=ok&from=2026-12-10T11%3A00%3A00.000Z',
    );
  });

  it('keeps quick filters in the URL and sends them to the API', async () => {
    const api = mockApi({ 'GET /activity': () => page([item()]) });
    vi.stubGlobal('fetch', api.fetchMock);
    const { router } = renderPage();
    await screen.findByText('petstore_pets_get');
    await userEvent.click(screen.getByRole('button', { name: 'Errors only' }));
    await waitFor(() => expect(router.state.location.search).toContain('status=error'));
    await waitFor(() =>
      expect(api.calls.at(-1)?.url.searchParams.get('status')).toBe('error'),
    );
    expect(screen.getByRole('button', { name: 'Errors only' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});

describe('ActivityPage', () => {
  it('lists calls with caller and status, accessibly', async () => {
    const api = mockApi({
      'GET /activity': () =>
        page([
          item(),
          item({
            id: '88888888-8888-4888-8888-888888888888',
            ok: false,
            errorCode: 'UPSTREAM_TIMEOUT',
            caller: 'CONSOLE',
            apiKey: null,
          }),
        ]),
      'GET /api-keys': () => ({ body: { items: [] } }),
      'GET /projects': () => page([]),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { container } = renderPage();
    expect(await screen.findByText('MCP · Claude Code')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Tool calls' });
    expect(within(table).getByText('UPSTREAM_TIMEOUT')).toBeInTheDocument();
    expect(within(table).getByText('Console (Try it)')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows payloads, the hint and a fix link in the detail, and replays without the URL', async () => {
    const api = mockApi({
      'GET /activity': () => page([item()]),
      [`GET /activity/${CALL_ID}`]: () => ({
        body: detail({
          ok: false,
          errorCode: 'CREDENTIAL_UNAVAILABLE',
          errorMessage: 'No key',
        }),
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { router } = renderPage('OWNER', `/activity?call=${CALL_ID}`);
    const dialog = await screen.findByRole('dialog');
    expect(
      await within(dialog).findByText(/Re-enter the credential/),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole('link', { name: 'Open credentials' }),
    ).toHaveAttribute('href', '/projects/petstore-api/credentials');
    expect(within(dialog).getByRole('region', { name: 'Arguments' })).toHaveTextContent(
      '"petId": "rex"',
    );
    await userEvent.click(
      within(dialog).getByRole('button', { name: /Replay in Try it/ }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        `/projects/petstore-api/tools/${TOOL_ID}/try`,
      ),
    );
    expect(router.state.location.search).toBe('');
    expect(router.state.location.state).toEqual({
      replay: { args: { petId: 'rex' }, masked: ['password', 'auth'] },
    });
  });

  it('explains hidden and unlogged payloads', async () => {
    const api = mockApi({
      'GET /activity': () => page([item()]),
      [`GET /activity/${CALL_ID}`]: () => ({
        body: detail({ payloads: 'hidden', input: undefined, output: undefined }),
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderPage('VIEWER', `/activity?call=${CALL_ID}`);
    expect(
      await screen.findByText(/can see call details but not their arguments/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Replay in Try it/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('exports the current filter with the workspace header', async () => {
    const api = mockApi({
      'GET /activity': () => page([item()]),
      'GET /activity/export': () => ({ body: [] }),
      'GET /api-keys': () => ({ body: { items: [] } }),
      'GET /projects': () => page([]),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const createObjectURL = vi.fn(() => 'blob:x');
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }),
    );
    renderPage('OWNER', '/activity?status=error');
    await screen.findByText('petstore_pets_get');
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'CSV' }));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalled());
    const call = api.calls.find((c) => c.key === 'GET /activity/export')!;
    expect(call.url.searchParams.get('format')).toBe('csv');
    expect(call.url.searchParams.get('status')).toBe('error');
    expect(call.headers.get('X-Workspace-Id')).toBeTruthy();
  });
});

describe('replayArgs', () => {
  it('drops arguments that contain a redacted value, even partly', () => {
    expect(replayArgs({ a: 1, b: '•••', c: { d: 'Bearer •••' } })).toEqual({
      args: { a: 1 },
      masked: ['b', 'c'],
    });
    expect(replayArgs(['x'])).toBeNull();
  });
});
