import type { AuthProfile } from '@specagentify/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { projectDetail } from '@/test/fixtures';
import { mockApi, renderWithProviders } from '@/test/render';
import { CredentialsPage } from './credentials-page';

const PROFILE_ID = '99999999-9999-4999-8999-999999999999';

function profile(overrides: Partial<AuthProfile> = {}): AuthProfile {
  return {
    id: PROFILE_ID,
    name: 'Prod token',
    type: 'BEARER',
    config: { prefix: 'Bearer' },
    hasSecret: true,
    secretHint: '••••abcd',
    toolId: null,
    toolName: null,
    environmentId: null,
    environmentName: null,
    isActive: true,
    notes: null,
    version: 2,
    createdAt: '2026-12-09T10:00:00.000Z',
    updatedAt: '2026-12-09T10:00:00.000Z',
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
    'GET /projects/petstore-api/auth-profiles': () => ({
      body: { items: [profile()] },
    }),
    'GET /projects/petstore-api': () => ({ body: projectDetail() }),
    'GET /projects/petstore-api/tools': () => ({
      body: { items: [], nextCursor: null },
    }),
    ...extra,
  });

const renderPage = (role: 'OWNER' | 'EDITOR' = 'OWNER') =>
  renderWithProviders(<CredentialsPage />, {
    role,
    route: '/projects/petstore-api/credentials',
    path: '/projects/:slug/credentials',
  });

afterEach(() => vi.unstubAllGlobals());

describe('CredentialsPage', () => {
  it('lists credentials with only a hint of the secret', async () => {
    vi.stubGlobal('fetch', handlers().fetchMock);
    const { container } = renderPage();
    const table = await screen.findByRole('table', { name: 'Credentials' });
    expect(
      await within(table).findByText(/Bearer token · ••••abcd/),
    ).toBeInTheDocument();
    expect(within(table).getByText('All environments')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('toggles active by sending only isActive and the version', async () => {
    const user = userEvent.setup();
    let sent: unknown;
    vi.stubGlobal(
      'fetch',
      handlers({
        [`PATCH /projects/petstore-api/auth-profiles/${PROFILE_ID}`]: (init) => {
          sent = JSON.parse(String(init.body));
          return { body: profile({ isActive: false, version: 3 }) };
        },
      }).fetchMock,
    );
    renderPage();
    await user.click(
      await screen.findByRole('switch', { name: 'Deactivate Prod token' }),
    );
    await waitFor(() => expect(sent).toEqual({ version: 2, isActive: false }));
  });

  it('adds an API key in the URL from a preset', async () => {
    const user = userEvent.setup();
    let sent: unknown;
    vi.stubGlobal(
      'fetch',
      handlers({
        'POST /projects/petstore-api/auth-profiles': (init) => {
          sent = JSON.parse(String(init.body));
          return { status: 201, body: profile({ type: 'API_KEY' }) };
        },
      }).fetchMock,
    );
    renderPage();
    await user.click(
      (await screen.findAllByRole('button', { name: /Add credentials/ }))[0]!,
    );
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('Kind'), 'query-key');
    await user.type(within(dialog).getByLabelText('Name'), 'Query key');
    await user.type(within(dialog).getByLabelText('Secret'), 'my-secret-key-value');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(sent).toEqual({
        name: 'Query key',
        type: 'API_KEY',
        config: { in: 'query', name: 'api_key' },
        secret: 'my-secret-key-value',
        environmentId: null,
        toolId: null,
      }),
    );
  });

  it('keeps the secret when editing without typing a new one', async () => {
    const user = userEvent.setup();
    let sent: Record<string, unknown> = {};
    vi.stubGlobal(
      'fetch',
      handlers({
        [`PATCH /projects/petstore-api/auth-profiles/${PROFILE_ID}`]: (init) => {
          sent = JSON.parse(String(init.body));
          return { body: profile({ name: 'Renamed', version: 3 }) };
        },
      }).fetchMock,
    );
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Prod token' }));
    const dialog = await screen.findByRole('dialog');
    await user.clear(within(dialog).getByLabelText('Name'));
    await user.type(within(dialog).getByLabelText('Name'), 'Renamed');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toMatchObject({ version: 2, name: 'Renamed' }));
    expect(sent).not.toHaveProperty('secret');
  });

  it('disables changes for editors with an explanation', async () => {
    vi.stubGlobal('fetch', handlers().fetchMock);
    renderPage('EDITOR');
    expect(
      await screen.findByRole('switch', { name: 'Deactivate Prod token' }),
    ).toHaveAttribute('aria-disabled', 'true');
  });
});
