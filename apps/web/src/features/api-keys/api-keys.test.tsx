import type { ApiKeyView } from '@specagentify/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { projectDetail } from '@/test/fixtures';
import { mockApi, renderWithProviders } from '@/test/render';
import { ApiKeysPage } from './api-keys-page';

const KEY_ID = '99999999-9999-4999-8999-999999999999';
const PROJECT_ID = '44444444-4444-4444-8444-444444444444';
const ENV_ID = '33333333-3333-4333-8333-333333333333';
const FULL_KEY = `sa_test_AbCdEfGhIjKl_${'x'.repeat(43)}_Zz0123`;

function apiKey(overrides: Partial<ApiKeyView> = {}): ApiKeyView {
  return {
    id: KEY_ID,
    name: 'Support bot',
    displayKey: 'sa_test_AbCdEfGhIjKl_…',
    publicId: 'AbCdEfGhIjKl',
    projects: [
      {
        projectId: PROJECT_ID,
        projectSlug: 'petstore-api',
        projectName: 'Petstore API',
        environmentId: ENV_ID,
        environmentName: 'production',
      },
    ],
    capabilities: ['mcp:tools:list', 'mcp:tools:call:read'],
    status: 'active',
    expiresAt: '2027-03-09T10:00:00.000Z',
    revokedAt: null,
    rotatedToId: null,
    lastUsedAt: null,
    createdById: '00000000-0000-4000-8000-000000000001',
    createdAt: '2026-12-09T10:00:00.000Z',
    version: 1,
    ...overrides,
  };
}

const handlers = (
  extra: Record<
    string,
    (init: RequestInit) => { status?: number; body?: unknown }
  > = {},
) =>
  mockApi({
    'GET /api-keys': () => ({ body: { items: [apiKey()] } }),
    'GET /projects': () => ({ body: { items: [projectDetail()], nextCursor: null } }),
    'GET /projects/petstore-api': () => ({ body: projectDetail() }),
    ...extra,
  });

const renderPage = (role: 'OWNER' | 'EDITOR' | 'VIEWER' = 'OWNER') =>
  renderWithProviders(<ApiKeysPage />, { role, route: '/api-keys', path: '/api-keys' });

afterEach(() => vi.unstubAllGlobals());

describe('ApiKeysPage', () => {
  it('lists keys by identifier, scope and abilities', async () => {
    vi.stubGlobal('fetch', handlers().fetchMock);
    const { container } = renderPage();
    const table = await screen.findByRole('table', { name: 'API keys' });
    expect(
      await within(table).findByText('sa_test_AbCdEfGhIjKl_…'),
    ).toBeInTheDocument();
    expect(within(table).getByText('Petstore API · production')).toBeInTheDocument();
    expect(within(table).getByText('Call read-only tools')).toBeInTheDocument();
    expect(within(table).getByText('Active')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('creates a key and shows it exactly once', async () => {
    const user = userEvent.setup();
    let sent: Record<string, unknown> = {};
    const api = handlers({
      'POST /api-keys': (init) => {
        sent = JSON.parse(String(init.body));
        return {
          status: 201,
          body: { apiKey: apiKey({ name: 'New bot' }), key: FULL_KEY },
        };
      },
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderPage();
    await user.click(
      (await screen.findAllByRole('button', { name: /Create key/ }))[0]!,
    );
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'New bot');
    await user.click(await within(dialog).findByLabelText('Petstore API'));
    await user.selectOptions(
      await within(dialog).findByLabelText('Environment for Petstore API'),
      ENV_ID,
    );
    await user.click(within(dialog).getByLabelText('Call tools that change data'));
    expect(
      within(dialog).getByText(/create, change and delete data/),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Create key' }));

    await waitFor(() =>
      expect(sent).toMatchObject({
        name: 'New bot',
        projects: [{ projectId: PROJECT_ID, environmentId: ENV_ID }],
        capabilities: ['mcp:tools:list', 'mcp:tools:call:read', 'mcp:tools:call:write'],
      }),
    );
    expect(typeof sent.expiresAt).toBe('string');

    const shown = await screen.findByRole('dialog', {
      name: /Copy the key for New bot/,
    });
    expect(within(shown).getByLabelText('API key')).toHaveValue(FULL_KEY);
    const done = within(shown).getByRole('button', { name: 'Done' });
    expect(done).toBeDisabled();
    await user.click(within(shown).getByLabelText('I’ve saved the key'));
    await user.click(done);
    await waitFor(() =>
      expect(screen.queryByDisplayValue(FULL_KEY)).not.toBeInTheDocument(),
    );
  });

  it('offers "never expires" to owners only', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('fetch', handlers().fetchMock);
    const { unmount } = renderPage('OWNER');
    await user.click(
      (await screen.findAllByRole('button', { name: /Create key/ }))[0]!,
    );
    expect(
      within(await screen.findByRole('dialog')).getByRole('option', { name: /Never/ }),
    ).toBeInTheDocument();
    unmount();

    renderPage('EDITOR');
    await user.click(
      (await screen.findAllByRole('button', { name: /Create key/ }))[0]!,
    );
    expect(
      within(await screen.findByRole('dialog')).queryByRole('option', {
        name: /Never/,
      }),
    ).not.toBeInTheDocument();
  });

  it('rotates after confirmation and shows the new key', async () => {
    const user = userEvent.setup();
    const api = handlers({
      [`POST /api-keys/${KEY_ID}/rotate`]: () => ({
        status: 201,
        body: {
          apiKey: apiKey({ id: '88888888-8888-4888-8888-888888888888' }),
          key: FULL_KEY,
        },
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Actions for Support bot' }),
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Rotate' }));
    const confirm = await screen.findByRole('dialog', { name: /Rotate Support bot/ });
    expect(within(confirm).getByText(/keeps working for 24 hours/)).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Rotate' }));
    expect(
      await screen.findByRole('dialog', { name: /Copy the key for Support bot/ }),
    ).toBeInTheDocument();
    expect(api.calls.map((c) => c.key)).toContain(`POST /api-keys/${KEY_ID}/rotate`);
  });

  it('revokes after confirmation', async () => {
    const user = userEvent.setup();
    const api = handlers({
      [`POST /api-keys/${KEY_ID}/revoke`]: () => ({
        body: apiKey({ status: 'revoked' }),
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Actions for Support bot' }),
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Revoke' }));
    await user.click(
      within(
        await screen.findByRole('dialog', { name: /Revoke Support bot/ }),
      ).getByRole('button', {
        name: 'Revoke',
      }),
    );
    await waitFor(() =>
      expect(api.calls.map((c) => c.key)).toContain(`POST /api-keys/${KEY_ID}/revoke`),
    );
  });

  it('explains to viewers instead of loading keys', async () => {
    const api = handlers();
    vi.stubGlobal('fetch', api.fetchMock);
    const { container } = renderPage('VIEWER');
    expect(
      await screen.findByText('Editors and above manage API keys'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Create key/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(api.calls.map((c) => c.key)).not.toContain('GET /api-keys');
    expect(await axe(container)).toHaveNoViolations();
  });
});
