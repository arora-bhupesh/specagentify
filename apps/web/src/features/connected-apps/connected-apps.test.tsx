import type { McpGrant } from '@specagentify/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import * as auth from '@/features/auth/auth-context';
import * as supabaseModule from '@/lib/supabase';
import { projectDetail, session, WORKSPACE_ID, workspaceView } from '@/test/fixtures';
import { mockApi, renderWithProviders } from '@/test/render';
import { ConnectedAppsSection } from './connected-apps-section';
import { browser, ConsentPage, safeRedirect } from './consent-page';
import { SignedInAppsCard } from './signed-in-apps-card';

const AUTHORIZATION_ID = 'auth_req_123456';
const CLIENT_ID = '9b0c3f5e-1111-4222-8333-444455556666';
const OTHER_WS = '33333333-3333-4333-8333-333333333333';

type FakeOAuth = {
  getAuthorizationDetails: ReturnType<typeof vi.fn>;
  approveAuthorization: ReturnType<typeof vi.fn>;
  denyAuthorization: ReturnType<typeof vi.fn>;
  listGrants: ReturnType<typeof vi.fn>;
  revokeGrant: ReturnType<typeof vi.fn>;
};

function fakeSupabase(overrides: Partial<FakeOAuth> = {}): FakeOAuth {
  const oauth: FakeOAuth = {
    getAuthorizationDetails: vi.fn(async () => ({
      data: {
        authorization_id: AUTHORIZATION_ID,
        redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
        client: {
          id: CLIENT_ID,
          name: 'Claude',
          uri: 'https://claude.ai',
          logo_uri: '',
        },
        user: { id: 'u', email: 'ada@example.com' },
        scope: 'email',
      },
      error: null,
    })),
    approveAuthorization: vi.fn(async () => ({
      data: {
        redirect_url: 'https://claude.ai/api/mcp/auth_callback?code=abc&state=s',
      },
      error: null,
    })),
    denyAuthorization: vi.fn(async () => ({
      data: {
        redirect_url: 'https://claude.ai/api/mcp/auth_callback?error=access_denied',
      },
      error: null,
    })),
    listGrants: vi.fn(async () => ({ data: [], error: null })),
    revokeGrant: vi.fn(async () => ({ data: {}, error: null })),
    ...overrides,
  };
  vi.spyOn(supabaseModule, 'getSupabaseClient').mockReturnValue({
    auth: {
      oauth,
      getSession: async () => ({ data: { session: null } }),
    },
  } as unknown as ReturnType<typeof supabaseModule.getSupabaseClient>);
  return oauth;
}

function signedIn() {
  vi.spyOn(auth, 'useAuth').mockReturnValue({
    user: session().user,
    loading: false,
    authDisabled: false,
    signOut: async () => {},
  });
}

const grant = (overrides: Partial<McpGrant> = {}): McpGrant => ({
  id: '55555555-5555-4555-8555-555555555555',
  clientId: CLIENT_ID,
  clientName: 'Claude',
  user: { id: session().user.id, email: 'ada@example.com' },
  project: { id: projectDetail().id, slug: 'pets', name: 'Pets' },
  toolset: null,
  access: 'read',
  lastUsedAt: null,
  createdAt: '2026-12-14T10:00:00.000Z',
  ...overrides,
});

function consentApi(sessionOverrides: Partial<ReturnType<typeof session>> = {}) {
  const base = session();
  return mockApi({
    'GET /auth/me': () => ({
      body: {
        ...base,
        workspaces: [
          base.workspaces[0],
          workspaceView('OWNER', {
            id: OTHER_WS,
            name: 'Locked',
            personal: false,
            settings: { requireMfa: true, aiEnrichment: false, aiLiveEvals: false },
          }),
        ],
        ...sessionOverrides,
      },
    }),
    'GET /projects': () => ({
      body: {
        items: [projectDetail({ name: 'Pets', slug: 'pets' })],
        nextCursor: null,
      },
    }),
    'GET /projects/pets/toolsets': () => ({ body: [] }),
    'POST /mcp-grants': () => ({ status: 201, body: grant() }),
    [`DELETE /mcp-grants/${grant().id}`]: () => ({ status: 204 }),
  });
}

let assign: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  assign = vi.spyOn(browser, 'assign').mockImplementation(() => {});
  window.history.replaceState(
    null,
    '',
    `/oauth/consent?authorization_id=${AUTHORIZATION_ID}`,
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('safeRedirect', () => {
  it('refuses script-running schemes and keeps app schemes', () => {
    expect(safeRedirect('javascript:alert(1)')).toBeNull();
    expect(safeRedirect('data:text/html,x')).toBeNull();
    expect(safeRedirect('not a url')).toBeNull();
    expect(safeRedirect('https://claude.ai/cb?code=1')).toBe(
      'https://claude.ai/cb?code=1',
    );
    expect(safeRedirect('cursor://anysphere.cursor-mcp/oauth?code=1')).toBe(
      'cursor://anysphere.cursor-mcp/oauth?code=1',
    );
  });
});

describe('ConsentPage', () => {
  const render = () =>
    renderWithProviders(<ConsentPage />, {
      route: '/oauth/consent',
      path: '/oauth/consent',
    });

  it('records the grant, then approves and returns to the app', async () => {
    signedIn();
    const oauth = fakeSupabase();
    const api = consentApi();
    vi.stubGlobal('fetch', api.fetchMock);
    const { container } = render();

    expect(
      await screen.findByRole('heading', { name: 'Connect Claude' }),
    ).toBeVisible();
    expect(screen.getByText(/You’ll be sent back to/)).toHaveTextContent('claude.ai');
    const workspace = screen.getByLabelText('Workspace');
    expect(
      within(workspace).getByRole('option', {
        name: /Locked \(requires a two-factor sign-in\)/,
      }),
    ).toBeDisabled();
    await screen.findByRole('option', { name: 'Pets' });
    await userEvent.click(screen.getByRole('radio', { name: /Read and write/ }));
    expect(await axe(container)).toHaveNoViolations();

    await userEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    const post = api.calls.find((c) => c.key === 'POST /mcp-grants')!;
    expect(post.headers.get('X-Workspace-Id')).toBe(WORKSPACE_ID);
    expect(JSON.parse(String(post.init.body))).toEqual({
      clientId: CLIENT_ID,
      clientName: 'Claude',
      projectId: projectDetail().id,
      toolsetId: null,
      access: 'write',
    });
    expect(oauth.approveAuthorization).toHaveBeenCalledWith(AUTHORIZATION_ID, {
      skipBrowserRedirect: true,
    });
    expect(assign).toHaveBeenCalledWith(
      'https://claude.ai/api/mcp/auth_callback?code=abc&state=s',
    );
    expect(sessionStorage.length).toBe(0);
  });

  it('removes the grant again when approval fails', async () => {
    signedIn();
    fakeSupabase({
      approveAuthorization: vi.fn(async () => ({
        data: null,
        error: new Error('authorization expired'),
      })),
    });
    const api = consentApi();
    vi.stubGlobal('fetch', api.fetchMock);
    render();
    await screen.findByRole('option', { name: 'Pets' });
    await userEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(api.calls.map((c) => c.key)).toContain(`DELETE /mcp-grants/${grant().id}`);
    expect(assign).not.toHaveBeenCalled();
  });

  it('returns straight to the app when it was already approved', async () => {
    signedIn();
    fakeSupabase({
      getAuthorizationDetails: vi.fn(async () => ({
        data: { redirect_url: 'https://claude.ai/cb?code=again' },
        error: null,
      })),
    });
    vi.stubGlobal('fetch', consentApi().fetchMock);
    render();
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith('https://claude.ai/cb?code=again'),
    );
  });

  it('declines, and never opens a script URL the app registered', async () => {
    signedIn();
    const oauth = fakeSupabase({
      denyAuthorization: vi.fn(async () => ({
        data: { redirect_url: 'javascript:alert(document.domain)' },
        error: null,
      })),
    });
    vi.stubGlobal('fetch', consentApi().fetchMock);
    render();
    await userEvent.click(await screen.findByRole('button', { name: 'Deny' }));
    expect(oauth.denyAuthorization).toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent(/won’t open/);
    expect(assign).not.toHaveBeenCalled();
  });

  it('explains a dead request and forgets it', async () => {
    signedIn();
    fakeSupabase({
      getAuthorizationDetails: vi.fn(async () => ({
        data: null,
        error: new Error('gone'),
      })),
    });
    vi.stubGlobal('fetch', consentApi().fetchMock);
    render();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /expired or already been used/,
    );
    await waitFor(() => expect(sessionStorage.length).toBe(0));
  });
});

describe('ConnectedAppsSection', () => {
  it('lists apps and disconnecting also signs the app out', async () => {
    const oauth = fakeSupabase();
    const api = mockApi({
      'GET /mcp-grants': () => ({ body: { items: [grant({ access: 'write' })] } }),
      [`DELETE /mcp-grants/${grant().id}`]: () => ({ status: 204 }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { container } = renderWithProviders(<ConnectedAppsSection seesAll />);
    const row = (await screen.findByText('Read and write')).closest('tr')!;
    expect(within(row).getByText('ada@example.com')).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
    await userEvent.click(within(row).getByRole('button', { name: /Disconnect/ }));
    await userEvent.click(
      within(
        await screen.findByRole('dialog', { name: /Disconnect Claude/ }),
      ).getByRole('button', {
        name: 'Disconnect',
      }),
    );
    await waitFor(() =>
      expect(oauth.revokeGrant).toHaveBeenCalledWith({ clientId: CLIENT_ID }),
    );
    expect(api.calls.map((c) => c.key)).toContain(`DELETE /mcp-grants/${grant().id}`);
  });
});

describe('SignedInAppsCard', () => {
  it('lists apps signed in with the account and signs one out', async () => {
    const oauth = fakeSupabase({
      listGrants: vi.fn(async () => ({
        data: [
          {
            client: { id: CLIENT_ID, name: 'Claude', uri: '', logo_uri: '' },
            scopes: ['email'],
            granted_at: '2026-12-14T10:00:00.000Z',
          },
        ],
        error: null,
      })),
    });
    renderWithProviders(<SignedInAppsCard />);
    await userEvent.click(
      await screen.findByRole('button', { name: /Sign out\s*Claude/ }),
    );
    await waitFor(() =>
      expect(oauth.revokeGrant).toHaveBeenCalledWith({ clientId: CLIENT_ID }),
    );
  });

  it('stays hidden when the OAuth server is off', async () => {
    const oauth = fakeSupabase({
      listGrants: vi.fn(async () => ({ data: null, error: new Error('not enabled') })),
    });
    const { container } = renderWithProviders(<SignedInAppsCard />);
    await waitFor(() => expect(oauth.listGrants).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
