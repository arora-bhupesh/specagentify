import type { NotificationView } from '@specagentify/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { AuthProvider } from '@/features/auth/auth-context';
import {
  useWorkspace,
  WorkspaceProvider,
} from '@/features/workspaces/workspace-context';
import { OTHER_WORKSPACE_ID, session, WORKSPACE_ID } from '@/test/fixtures';
import { mockApi, renderWithProviders } from '@/test/render';
import { NotificationBell } from './notification-bell';
import { NotificationSettingsPage } from './notification-settings-page';

const note = (overrides: Partial<NotificationView> = {}): NotificationView => ({
  id: '66666666-6666-4666-8666-666666666666',
  type: 'oauth.connection_error',
  title: 'OAuth connection “Salesforce” broke',
  body: 'Reconnect it on the project’s Credentials tab.',
  link: '/projects/crm/credentials',
  readAt: null,
  createdAt: new Date().toISOString(),
  ...overrides,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('NotificationBell', () => {
  function setup(
    items: NotificationView[],
    count = items.filter((i) => !i.readAt).length,
  ) {
    const api = mockApi({
      'GET /notifications/unread-count': () => ({ body: { count } }),
      'GET /notifications': () => ({ body: { items, nextCursor: null } }),
      [`POST /notifications/${items[0]?.id}/read`]: () => ({ status: 204 }),
      'POST /notifications/read-all': () => ({ status: 204 }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    return { api, ...renderWithProviders(<NotificationBell />) };
  }

  it('shows the unread count, lists alerts and follows one', async () => {
    const { api, container } = setup([
      note(),
      note({
        id: '77777777-7777-4777-8777-777777777777',
        readAt: new Date().toISOString(),
      }),
    ]);
    const bell = await screen.findByRole('button', { name: 'Notifications, 1 unread' });
    expect(await axe(container)).toHaveNoViolations();
    await userEvent.click(bell);
    // Wait for the list (role+name queries over the open menu are slow in jsdom).
    await screen.findAllByText('Reconnect it on the project’s Credentials tab.');
    const items = (await screen.findAllByRole('menuitem')).filter((el) =>
      el.textContent?.includes('OAuth connection'),
    );
    expect(items).toHaveLength(2);
    const item = items[0]!;
    expect(item).toHaveTextContent(/^Unread: OAuth connection/);
    await userEvent.click(item);
    await waitFor(() =>
      expect(api.calls.map((c) => c.key)).toContain(
        `POST /notifications/${note().id}/read`,
      ),
    );
    expect(await screen.findByText('Navigated away')).toBeVisible();
  });

  it('caps the count and marks everything read', async () => {
    const { api } = setup([note()], 250);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Notifications, 99+ unread' }),
    );
    await userEvent.click(await screen.findByRole('button', { name: /Mark all read/ }));
    await waitFor(() =>
      expect(api.calls.map((c) => c.key)).toContain('POST /notifications/read-all'),
    );
  });

  it('never follows a link that leaves the app', async () => {
    setup([note({ link: '//evil.example/phish' })]);
    await userEvent.click(await screen.findByRole('button', { name: /Notifications/ }));
    await userEvent.click(
      await screen.findByRole('menuitem', { name: /OAuth connection/ }),
    );
    expect(screen.queryByText('Navigated away')).toBeNull();
  });

  it('says when there is nothing new', async () => {
    setup([]);
    await userEvent.click(await screen.findByRole('button', { name: 'Notifications' }));
    expect(await screen.findByText(/You’re all caught up/)).toBeVisible();
  });
});

describe('NotificationSettingsPage', () => {
  const prefs = (emailAvailable = true) => ({
    emailAvailable,
    items: [
      {
        type: 'oauth.connection_error',
        label: 'An OAuth connection broke',
        description: 'An upstream sign-in stopped working.',
        email: true,
      },
      {
        type: 'activity.error_rate_spike',
        label: 'A project’s error rate spiked',
        description: 'A quarter of calls failed.',
        email: false,
      },
    ],
  });

  it('turns email on for a type', async () => {
    const api = mockApi({
      'GET /notification-preferences': () => ({ body: prefs() }),
      'PUT /notification-preferences/activity.error_rate_spike': (init) => {
        expect(JSON.parse(String(init.body))).toEqual({ email: true });
        const next = prefs();
        next.items[1]!.email = true;
        return { body: next };
      },
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { container } = renderWithProviders(<NotificationSettingsPage />);
    const spike = await screen.findByRole('switch', {
      name: 'A project’s error rate spiked',
    });
    expect(spike).not.toBeChecked();
    expect(await axe(container)).toHaveNoViolations();
    await userEvent.click(spike);
    await waitFor(() => expect(spike).toBeChecked());
  });

  it('reports a failed save and keeps the old value', async () => {
    const error = vi.spyOn(toast, 'error').mockImplementation(() => 'id');
    vi.stubGlobal(
      'fetch',
      mockApi({ 'GET /notification-preferences': () => ({ body: prefs() }) }).fetchMock,
    );
    renderWithProviders(<NotificationSettingsPage />);
    const oauth = await screen.findByRole('switch', {
      name: 'An OAuth connection broke',
    });
    await userEvent.click(oauth);
    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(oauth).toBeChecked();
  });

  it('disables email when the server can’t send any', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({ 'GET /notification-preferences': () => ({ body: prefs(false) }) })
        .fetchMock,
    );
    renderWithProviders(<NotificationSettingsPage />);
    expect(await screen.findByText(/can’t send email/)).toBeVisible();
    for (const toggle of screen.getAllByRole('switch')) expect(toggle).toBeDisabled();
  });
});

describe('WorkspaceProvider ?workspace=', () => {
  function Probe() {
    return <p>Active: {useWorkspace().workspace.id}</p>;
  }

  it('opens the workspace named in the link, remembers it and drops the parameter', async () => {
    const api = mockApi({
      'GET /auth/me': () => ({ body: session() }),
      [`POST /workspaces/${OTHER_WORKSPACE_ID}/activate`]: () => ({ status: 204 }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const router = createMemoryRouter(
      [
        {
          path: '/api-keys',
          element: (
            <WorkspaceProvider>
              <Probe />
            </WorkspaceProvider>
          ),
        },
      ],
      { initialEntries: [`/api-keys?workspace=${OTHER_WORKSPACE_ID}`] },
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(`Active: ${OTHER_WORKSPACE_ID}`)).toBeVisible();
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(Object.values({ ...localStorage })).toContain(OTHER_WORKSPACE_ID);
    expect(api.calls.map((c) => c.key)).toContain(
      `POST /workspaces/${OTHER_WORKSPACE_ID}/activate`,
    );
  });

  it('ignores a workspace the person isn’t in', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({ 'GET /auth/me': () => ({ body: session() }) }).fetchMock,
    );
    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <WorkspaceProvider>
              <Probe />
            </WorkspaceProvider>
          ),
        },
      ],
      { initialEntries: ['/?workspace=99999999-9999-4999-8999-999999999999'] },
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(`Active: ${WORKSPACE_ID}`)).toBeVisible();
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });
});
