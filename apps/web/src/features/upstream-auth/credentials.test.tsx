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
    oauth: null,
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

  describe('OAuth 2', () => {
    const oauthProfile = (
      status: 'DISCONNECTED' | 'CONNECTED' | 'ERROR' = 'DISCONNECTED',
    ) =>
      profile({
        name: 'GitHub',
        type: 'OAUTH2',
        hasSecret: true,
        config: {
          grant: 'authorization_code',
          tokenUrl: 'https://auth.example.com/token',
          authorizationUrl: 'https://auth.example.com/authorize',
          clientId: 'abc',
          scopes: ['repo'],
          extraParams: {},
          tokenEndpointAuth: 'client_secret_basic',
          prefix: 'Bearer',
        },
        oauth: {
          grant: 'authorization_code',
          status,
          expiresAt: null,
          scopeGranted: null,
          lastError:
            status === 'ERROR' ? 'invalid_grant: Token revoked (HTTP 400)' : null,
          lastRefreshedAt: null,
          connectedAt: null,
          retryAfter: null,
        },
      });
    const listOf = (item: AuthProfile) => ({
      'GET /projects/petstore-api/auth-profiles': () => ({ body: { items: [item] } }),
    });

    it('adds a sign-in credential without a secret and shows the redirect URI', async () => {
      const user = userEvent.setup();
      let sent: unknown;
      vi.stubGlobal(
        'fetch',
        handlers({
          'GET /oauth/redirect-uri': () => ({
            body: { redirectUri: 'https://app.example.com/oauth/callback' },
          }),
          'POST /projects/petstore-api/auth-profiles': (init) => {
            sent = JSON.parse(String(init.body));
            return { status: 201, body: oauthProfile() };
          },
        }).fetchMock,
      );
      const { baseElement } = renderPage();
      await user.click(
        (await screen.findAllByRole('button', { name: /Add credentials/ }))[0]!,
      );
      const dialog = await screen.findByRole('dialog');
      await user.selectOptions(within(dialog).getByLabelText('Kind'), 'oauth');
      await user.selectOptions(
        within(dialog).getByLabelText('How SpecAgentify gets tokens'),
        'authorization_code',
      );
      expect(
        await within(dialog).findByDisplayValue(
          'https://app.example.com/oauth/callback',
        ),
      ).toBeInTheDocument();
      await user.type(within(dialog).getByLabelText('Name'), 'GitHub');
      await user.type(
        within(dialog).getByLabelText('Authorization URL'),
        'https://github.com/login/oauth/authorize',
      );
      await user.type(
        within(dialog).getByLabelText('Token URL'),
        'https://github.com/login/oauth/access_token',
      );
      await user.type(within(dialog).getByLabelText('Client ID'), 'abc');
      await user.type(within(dialog).getByLabelText('Scopes'), 'repo read:org');
      expect(within(dialog).getByLabelText('Client secret (optional)')).toHaveValue('');
      expect(await axe(baseElement)).toHaveNoViolations();
      await user.click(within(dialog).getByRole('button', { name: 'Add' }));
      await waitFor(() =>
        expect(sent).toEqual({
          name: 'GitHub',
          type: 'OAUTH2',
          config: {
            grant: 'authorization_code',
            tokenUrl: 'https://github.com/login/oauth/access_token',
            authorizationUrl: 'https://github.com/login/oauth/authorize',
            clientId: 'abc',
            scopes: ['repo', 'read:org'],
            extraParams: {},
            tokenEndpointAuth: 'client_secret_basic',
            prefix: 'Bearer',
          },
          environmentId: null,
          toolId: null,
        }),
      );
    });

    it('shows problems with the settings before sending', async () => {
      const user = userEvent.setup();
      const api = handlers();
      vi.stubGlobal('fetch', api.fetchMock);
      renderPage();
      await user.click(
        (await screen.findAllByRole('button', { name: /Add credentials/ }))[0]!,
      );
      const dialog = await screen.findByRole('dialog');
      await user.selectOptions(within(dialog).getByLabelText('Kind'), 'oauth');
      await user.type(within(dialog).getByLabelText('Name'), 'Machine');
      await user.type(within(dialog).getByLabelText('Token URL'), 'ftp://x/token');
      await user.type(within(dialog).getByLabelText('Client ID'), 'abc');
      await user.type(within(dialog).getByLabelText('Client secret'), 's3cret');
      await user.click(within(dialog).getByRole('button', { name: 'Add' }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent(/http/i);
      expect(api.calls.some((c) => c.key.startsWith('POST'))).toBe(false);
    });

    it('shows the connection and sends the browser to the provider on Connect', async () => {
      const user = userEvent.setup();
      const assign = vi.fn();
      vi.stubGlobal('location', { ...window.location, assign });
      vi.stubGlobal(
        'fetch',
        handlers({
          ...listOf(oauthProfile('ERROR')),
          [`POST /projects/petstore-api/auth-profiles/${PROFILE_ID}/oauth/authorize`]:
            () => ({
              body: {
                authorizationUrl: 'https://auth.example.com/authorize?state=x',
                redirectUri: 'https://app.example.com/oauth/callback',
                expiresAt: '2026-12-11T10:10:00.000Z',
              },
            }),
        }).fetchMock,
      );
      const { container } = renderPage();
      const table = await screen.findByRole('table', { name: 'Credentials' });
      expect(await within(table).findByText('Needs attention')).toBeInTheDocument();
      expect(
        within(table).getByText('invalid_grant: Token revoked (HTTP 400)'),
      ).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
      await user.click(
        within(table).getByRole('button', { name: /^Connect\s?GitHub/ }),
      );
      await waitFor(() =>
        expect(assign).toHaveBeenCalledWith(
          'https://auth.example.com/authorize?state=x',
        ),
      );
    });

    it('refuses a non-http authorization URL', async () => {
      const user = userEvent.setup();
      const assign = vi.fn();
      vi.stubGlobal('location', { ...window.location, assign });
      vi.stubGlobal(
        'fetch',
        handlers({
          ...listOf(oauthProfile()),
          [`POST /projects/petstore-api/auth-profiles/${PROFILE_ID}/oauth/authorize`]:
            () => ({
              body: {
                authorizationUrl: 'javascript:alert(1)',
                redirectUri: 'https://app.example.com/oauth/callback',
                expiresAt: '2026-12-11T10:10:00.000Z',
              },
            }),
        }).fetchMock,
      );
      renderPage();
      await user.click(
        await screen.findByRole('button', { name: /^Connect\s?GitHub/ }),
      );
      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: /^Connect\s?GitHub/ }),
        ).toBeEnabled(),
      );
      expect(assign).not.toHaveBeenCalled();
    });

    it('tests and disconnects a connected credential', async () => {
      const user = userEvent.setup();
      const api = handlers({
        ...listOf(oauthProfile('CONNECTED')),
        [`POST /projects/petstore-api/auth-profiles/${PROFILE_ID}/oauth/test`]: () => ({
          body: oauthProfile('CONNECTED'),
        }),
        [`POST /projects/petstore-api/auth-profiles/${PROFILE_ID}/oauth/disconnect`]:
          () => ({
            body: oauthProfile('DISCONNECTED'),
          }),
      });
      vi.stubGlobal('fetch', api.fetchMock);
      renderPage();
      expect(await screen.findByText('Connected')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /^Test\s?GitHub/ }));
      await waitFor(() =>
        expect(api.calls.some((c) => c.key.endsWith('/oauth/test'))).toBe(true),
      );
      await user.click(screen.getByRole('button', { name: /^Disconnect\s?GitHub/ }));
      const confirm = await screen.findByRole('dialog');
      await user.click(within(confirm).getByRole('button', { name: 'Disconnect' }));
      await waitFor(() =>
        expect(api.calls.some((c) => c.key.endsWith('/oauth/disconnect'))).toBe(true),
      );
    });
  });
});
