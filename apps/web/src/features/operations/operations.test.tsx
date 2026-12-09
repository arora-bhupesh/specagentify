import type { Operation, OperationDetail } from '@specagentify/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { WORKSPACE_ID } from '@/test/fixtures';
import { mockApi, renderWithProviders } from '@/test/render';
import { ACTIVE_POLL_MS } from './api';
import { OperationsPage } from './operations-page';

const OP_ID = '33333333-3333-4333-8333-333333333333';

function operation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: OP_ID,
    type: 'OPENAPI_IMPORT',
    status: 'SUCCEEDED',
    summary: 'Petstore v2',
    projectId: null,
    projectSlug: 'petstore-api',
    parentId: null,
    progress: null,
    attempt: 1,
    cancelRequested: false,
    errorCode: null,
    errorMessage: null,
    toolCount: null,
    promptTokens: null,
    completionTokens: null,
    costMicroUsd: null,
    durationMs: 12_400,
    createdById: null,
    queuedAt: '2026-12-09T10:00:00.000Z',
    startedAt: '2026-12-09T10:00:01.000Z',
    finishedAt: '2026-12-09T10:00:13.400Z',
    deadLetteredAt: null,
    ...overrides,
  };
}

function detail(overrides: Partial<Operation> = {}): OperationDetail {
  return { ...operation(overrides), input: null, output: null, children: [] };
}

const page = (items: Operation[]) => ({ body: { items, nextCursor: null } });

const renderPage = (
  role: 'OWNER' | 'EDITOR' | 'VIEWER' = 'OWNER',
  route = '/operations',
) => renderWithProviders(<OperationsPage />, { role, route, path: '/operations' });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('OperationsPage', () => {
  it('shows a first-run empty state', async () => {
    const api = mockApi({ 'GET /operations': () => page([]) });
    vi.stubGlobal('fetch', api.fetchMock);
    const { container } = renderPage();
    expect(
      await screen.findByRole('region', { name: 'No background work yet' }),
    ).toBeInTheDocument();
    expect(api.calls[0]?.headers.get('X-Workspace-Id')).toBe(WORKSPACE_ID);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('lists operations with status, progress and duration', async () => {
    const api = mockApi({
      'GET /operations': () =>
        page([
          operation({
            id: '44444444-4444-4444-8444-444444444444',
            status: 'RUNNING',
            progress: { done: 3, total: 10 },
            durationMs: null,
            finishedAt: null,
          }),
          operation({ status: 'FAILED', deadLetteredAt: '2026-12-09T10:05:00.000Z' }),
        ]),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { container } = renderPage();
    const table = await screen.findByRole('table', { name: 'Operations' });
    expect(await within(table).findByText('Running')).toBeInTheDocument();
    expect(within(table).getByText('Out of retries')).toBeInTheDocument();
    expect(within(table).getByRole('progressbar')).toHaveAttribute(
      'aria-valuetext',
      '3 of 10',
    );
    expect(within(table).getByText('12 s')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('filters by status and offers to clear filters when nothing matches', async () => {
    const user = userEvent.setup();
    const api = mockApi({ 'GET /operations': () => page([]) });
    vi.stubGlobal('fetch', api.fetchMock);
    renderPage();
    await screen.findByRole('region', { name: 'No background work yet' });
    await user.selectOptions(screen.getByLabelText('Status'), 'FAILED');
    expect(
      await screen.findByRole('region', { name: 'No matching operations' }),
    ).toBeInTheDocument();
    expect(api.calls.at(-1)?.url.searchParams.get('status')).toBe('FAILED');
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(
      await screen.findByRole('region', { name: 'No background work yet' }),
    ).toBeInTheDocument();
  });

  it('polls while work is active and stops once it settles', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let status: Operation['status'] = 'RUNNING';
    const api = mockApi({ 'GET /operations': () => page([operation({ status })]) });
    vi.stubGlobal('fetch', api.fetchMock);
    renderPage();
    const table = await screen.findByRole('table', { name: 'Operations' });
    await within(table).findByText('Running');
    status = 'SUCCEEDED';
    await act(() => vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS + 100));
    await within(table).findByText('Succeeded');
    const settledCalls = api.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS * 3));
    expect(api.calls.length).toBe(settledCalls);
  });

  it('shows dead letters to admins only', async () => {
    const user = userEvent.setup();
    const api = mockApi({ 'GET /operations': () => page([]) });
    vi.stubGlobal('fetch', api.fetchMock);
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Out of retries' }));
    await waitFor(() =>
      expect(api.calls.at(-1)?.url.searchParams.get('deadLettered')).toBe('true'),
    );
    expect(screen.getByRole('button', { name: 'Out of retries' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('disables the dead-letter view for editors with an explanation', async () => {
    const api = mockApi({ 'GET /operations': () => page([]) });
    vi.stubGlobal('fetch', api.fetchMock);
    renderPage('EDITOR');
    expect(
      await screen.findByRole('button', { name: 'Out of retries' }),
    ).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('OperationDetailDialog', () => {
  const route = `/operations?op=${OP_ID}`;

  it('retries a failed operation', async () => {
    const user = userEvent.setup();
    let retried = false;
    const api = mockApi({
      'GET /operations': () => page([]),
      [`GET /operations/${OP_ID}`]: () => ({
        body: retried
          ? detail({ status: 'QUEUED', attempt: 2 })
          : detail({
              status: 'FAILED',
              errorCode: 'UPSTREAM_DOWN',
              errorMessage: 'The upstream API did not respond.',
            }),
      }),
      [`POST /operations/${OP_ID}/retry`]: () => {
        retried = true;
        return { body: detail({ status: 'QUEUED', attempt: 2 }) };
      },
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderPage('EDITOR', route);
    const dialog = await screen.findByRole('dialog', { name: 'OpenAPI import' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'The upstream API did not respond.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
    expect(await within(dialog).findByText('Attempt 2')).toBeInTheDocument();
    expect(api.calls.some((c) => c.key === `POST /operations/${OP_ID}/retry`)).toBe(
      true,
    );
    expect(await axe(dialog)).toHaveNoViolations();
  });

  it('asks before cancelling a running operation', async () => {
    const user = userEvent.setup();
    const api = mockApi({
      'GET /operations': () => page([]),
      [`GET /operations/${OP_ID}`]: () => ({
        body: detail({ status: 'RUNNING', finishedAt: null, durationMs: null }),
      }),
      [`POST /operations/${OP_ID}/cancel`]: () => ({
        body: detail({ status: 'RUNNING', cancelRequested: true }),
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderPage('EDITOR', route);
    const dialog = await screen.findByRole('dialog', { name: 'OpenAPI import' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    const confirm = await screen.findByRole('dialog', {
      name: 'Cancel this operation?',
    });
    await user.click(within(confirm).getByRole('button', { name: 'Cancel operation' }));
    await waitFor(() =>
      expect(api.calls.some((c) => c.key === `POST /operations/${OP_ID}/cancel`)).toBe(
        true,
      ),
    );
    expect(await screen.findByText('Cancelling')).toBeInTheDocument();
  });

  it('lets only admins requeue a dead-lettered operation', async () => {
    const api = mockApi({
      'GET /operations': () => page([]),
      [`GET /operations/${OP_ID}`]: () => ({
        body: detail({
          status: 'FAILED',
          attempt: 3,
          deadLetteredAt: '2026-12-09T10:05:00.000Z',
          errorMessage: 'The upstream API did not respond.',
        }),
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderPage('EDITOR', route);
    const dialog = await screen.findByRole('dialog', { name: 'OpenAPI import' });
    expect(
      within(dialog).queryByRole('button', { name: 'Retry' }),
    ).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Requeue' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('disables actions for viewers', async () => {
    const api = mockApi({
      'GET /operations': () => page([]),
      [`GET /operations/${OP_ID}`]: () => ({ body: detail({ status: 'FAILED' }) }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderPage('VIEWER', route);
    const dialog = await screen.findByRole('dialog', { name: 'OpenAPI import' });
    expect(within(dialog).getByRole('button', { name: 'Retry' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });
});
