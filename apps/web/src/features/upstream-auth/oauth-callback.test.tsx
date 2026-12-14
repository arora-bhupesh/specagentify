import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { OTHER_WORKSPACE_ID } from '@/test/fixtures';
import { mockApi, renderWithProviders } from '@/test/render';
import { OAuthCallbackPage } from './oauth-callback-page';

const STATE = 'S'.repeat(43);
const PROFILE_ID = '99999999-9999-4999-8999-999999999999';

const renderAt = (query: string, switchWorkspace = vi.fn()) => {
  const rendered = renderWithProviders(<OAuthCallbackPage />, {
    route: `/oauth/callback?${query}`,
    path: '/oauth/callback',
    switchWorkspace,
  });
  return { ...rendered, switchWorkspace };
};

afterEach(() => vi.unstubAllGlobals());

describe('OAuthCallbackPage', () => {
  it('posts the code once, switches workspace and returns to the credential', async () => {
    let sent: unknown;
    const api = mockApi({
      'POST /oauth/complete': (init) => {
        sent = JSON.parse(String(init.body));
        return {
          body: {
            workspaceId: OTHER_WORKSPACE_ID,
            projectSlug: 'petstore-api',
            profileId: PROFILE_ID,
            status: 'CONNECTED',
            error: null,
          },
        };
      },
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { router, switchWorkspace } = renderAt(`state=${STATE}&code=abc123`);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/projects/petstore-api/credentials'),
    );
    expect(sent).toEqual({ state: STATE, code: 'abc123' });
    expect(switchWorkspace).toHaveBeenCalledWith(OTHER_WORKSPACE_ID);
    expect(api.calls.filter((c) => c.key === 'POST /oauth/complete')).toHaveLength(1);
    // Not scoped to the current workspace: the state says which one.
    expect(api.calls[0]!.headers.get('X-Workspace-Id')).toBeNull();
  });

  it('passes the provider’s error on', async () => {
    let sent: unknown;
    vi.stubGlobal(
      'fetch',
      mockApi({
        'POST /oauth/complete': (init) => {
          sent = JSON.parse(String(init.body));
          return {
            body: {
              workspaceId: OTHER_WORKSPACE_ID,
              projectSlug: 'petstore-api',
              profileId: PROFILE_ID,
              status: 'ERROR',
              error: 'access_denied',
            },
          };
        },
      }).fetchMock,
    );
    renderAt(`state=${'E'.repeat(43)}&error=access_denied&error_description=No+thanks`);
    await waitFor(() =>
      expect(sent).toEqual({
        state: 'E'.repeat(43),
        error: 'access_denied',
        errorDescription: 'No thanks',
      }),
    );
  });

  it('explains an incomplete link without calling the API', async () => {
    const api = mockApi({});
    vi.stubGlobal('fetch', api.fetchMock);
    const { container } = renderAt('code=abc');
    expect(await screen.findByRole('alert')).toHaveTextContent(/incomplete/);
    expect(api.calls).toHaveLength(0);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows why the server refused the sign-in', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({
        'POST /oauth/complete': () => ({
          status: 400,
          body: {
            statusCode: 400,
            code: 'OAUTH_STATE_INVALID',
            message: 'This sign-in link has expired or was already used',
            hint: 'Start again from the credential.',
            requestId: 'r',
          },
        }),
      }).fetchMock,
    );
    renderAt(`state=${'X'.repeat(43)}&code=abc`);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /expired or was already used|Start again/,
    );
  });
});
