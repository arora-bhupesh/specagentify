import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import * as auth from '@/features/auth/auth-context';
import { WorkspaceSettingsPage } from '@/features/workspaces/workspace-settings-page';
import { WORKSPACE_ID } from '@/test/fixtures';
import { mockApi, renderWithProviders } from '@/test/render';
import { AccountSecurityPage } from './account-security-page';
import { InvitePage } from './invite-page';
import { MfaGate } from './mfa-gate';

const TOKEN = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
const team = { personal: false, name: 'Acme' };

function authEnabled() {
  const actual = auth.useAuth;
  vi.spyOn(auth, 'useAuth').mockImplementation(() => ({
    ...actual(),
    authDisabled: false,
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('MfaGate', () => {
  it('blocks an aal1 session in a workspace that requires MFA', async () => {
    authEnabled();
    const switchWorkspace = vi.fn();
    const { container } = renderWithProviders(
      <MfaGate>
        <p>Secret page</p>
      </MfaGate>,
      {
        workspace: {
          ...team,
          settings: { requireMfa: true, aiEnrichment: false, aiLiveEvals: false },
        },
        switchWorkspace,
      },
    );
    expect(
      screen.getByText('Acme requires two-factor authentication'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Secret page')).toBeNull();
    expect(screen.getByRole('link', { name: 'Set up or verify now' })).toHaveAttribute(
      'href',
      '/account/security',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Partner Co' }));
    expect(switchWorkspace).toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('lets verified sessions, unprotected workspaces and dev mode through', () => {
    authEnabled();
    renderWithProviders(
      <MfaGate>
        <p>Secret page</p>
      </MfaGate>,
      {
        workspace: {
          settings: { requireMfa: true, aiEnrichment: false, aiLiveEvals: false },
        },
        session: { aal: 'aal2' },
      },
    );
    expect(screen.getByText('Secret page')).toBeInTheDocument();
    vi.restoreAllMocks();
    renderWithProviders(
      <MfaGate>
        <p>Dev page</p>
      </MfaGate>,
      {
        workspace: {
          settings: { requireMfa: true, aiEnrichment: false, aiLiveEvals: false },
        },
      },
    );
    expect(screen.getByText('Dev page')).toBeInTheDocument();
  });
});

describe('Workspace settings: security and data', () => {
  it('only lets a verified session require MFA', async () => {
    authEnabled();
    const api = mockApi({
      [`PATCH /workspaces/${WORKSPACE_ID}`]: (init) => ({
        body: { ...JSON.parse(String(init.body)) },
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const first = renderWithProviders(<WorkspaceSettingsPage />, { workspace: team });
    const toggle = screen.getByRole('switch', {
      name: 'Require two-factor authentication',
    });
    expect(toggle).toBeDisabled();
    expect(
      screen.getByText(/Verify two-factor authentication on your account first/),
    ).toBeInTheDocument();
    first.unmount();

    renderWithProviders(<WorkspaceSettingsPage />, {
      workspace: team,
      session: { aal: 'aal2' },
    });
    await userEvent.click(
      screen.getByRole('switch', { name: 'Require two-factor authentication' }),
    );
    await waitFor(() =>
      expect(api.calls.find((c) => c.key.startsWith('PATCH'))?.init.body).toBe(
        JSON.stringify({ version: 1, settings: { requireMfa: true } }),
      ),
    );
  });

  it('deletes a team workspace only after its name is typed', async () => {
    const api = mockApi({
      [`DELETE /workspaces/${WORKSPACE_ID}`]: () => ({ status: 204 }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { container } = renderWithProviders(<WorkspaceSettingsPage />, {
      workspace: team,
    });
    expect(await axe(container)).toHaveNoViolations();
    await userEvent.click(screen.getByRole('button', { name: 'Delete workspace' }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Delete workspace' });
    expect(confirm).toBeDisabled();
    await userEvent.type(within(dialog).getByRole('textbox'), 'Acme');
    await userEvent.click(confirm);
    await waitFor(() =>
      expect(api.calls.find((c) => c.key.startsWith('DELETE'))?.init.body).toBe(
        JSON.stringify({ confirmName: 'Acme' }),
      ),
    );
  });

  it('never offers to delete a personal workspace', () => {
    renderWithProviders(<WorkspaceSettingsPage />);
    expect(
      screen.getByText('Your personal workspace can’t be deleted.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete workspace' })).toBeNull();
  });
});

describe('InvitePage', () => {
  beforeEach(() => window.history.replaceState(null, '', `/invite#token=${TOKEN}`));

  it('takes the token out of the address bar and joins on accept', async () => {
    const api = mockApi({
      'POST /invites/lookup': () => ({
        body: {
          workspaceName: 'Acme',
          role: 'EDITOR',
          invitedBy: 'Ada',
          emailMasked: 'd•••@example.com',
          emailMatches: true,
          expiresAt: '2026-12-18T10:00:00.000Z',
        },
      }),
      'POST /invites/accept': () => ({ body: { workspaceId: WORKSPACE_ID } }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { container, router } = renderWithProviders(<InvitePage />, {
      route: '/invite',
      path: '/invite',
    });
    expect(window.location.hash).toBe('');
    const join = await screen.findByRole('button', { name: 'Join Acme' });
    expect(await axe(container)).toHaveNoViolations();
    await userEvent.click(join);
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(api.calls.find((c) => c.key === 'POST /invites/accept')?.init.body).toBe(
      JSON.stringify({ token: TOKEN }),
    );
    expect(sessionStorage.getItem('specagentify.pendingInvite')).toBeNull();
  });

  it('explains an invite for another address and a dead link', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({
        'POST /invites/lookup': () => ({
          body: {
            workspaceName: 'Acme',
            role: 'VIEWER',
            invitedBy: null,
            emailMasked: 'j•••@acme.com',
            emailMatches: false,
            expiresAt: '2026-12-18T10:00:00.000Z',
          },
        }),
      }).fetchMock,
    );
    const first = renderWithProviders(<InvitePage />, {
      route: '/invite',
      path: '/invite',
    });
    expect(
      await screen.findByText(/This invite is for j•••@acme.com/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Join/ })).toBeNull();
    first.unmount();

    vi.stubGlobal(
      'fetch',
      mockApi({
        'POST /invites/lookup': () => ({
          status: 404,
          body: {
            statusCode: 404,
            code: 'INVITE_INVALID',
            message: 'This invite link is not valid',
            requestId: 'r',
          },
        }),
      }).fetchMock,
    );
    renderWithProviders(<InvitePage />, { route: '/invite', path: '/invite' });
    expect(await screen.findByText(/Invite links work once/)).toBeInTheDocument();
    expect(sessionStorage.getItem('specagentify.pendingInvite')).toBeNull();
  });
});

describe('AccountSecurityPage', () => {
  it('lists recent security activity (MFA needs real auth)', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({
        'GET /auth/security-events': () => ({
          body: {
            items: [
              {
                id: '99999999-9999-4999-8999-999999999991',
                action: 'apikey.created',
                createdAt: '2026-12-11T10:00:00.000Z',
                ip: '203.0.113.7',
                userAgent: 'test',
                workspaceName: 'Acme',
              },
            ],
          },
        }),
      }).fetchMock,
    );
    const { container } = renderWithProviders(<AccountSecurityPage />);
    expect(await screen.findByText('Created an API key')).toBeInTheDocument();
    expect(
      screen.getByText(/aren’t available with authentication disabled/),
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});
