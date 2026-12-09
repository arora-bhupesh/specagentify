import type { WorkspaceRole } from '@specagentify/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { TooltipProvider } from '@/components/ui/tooltip';
import { StaticWorkspaceProvider } from '@/features/workspaces/workspace-context';
import { session as sessionFixture } from './fixtures';

type Options = {
  role?: WorkspaceRole;
  /** Initial URL; the element is mounted at `path`. */
  route?: string;
  path?: string;
  switchWorkspace?: (id: string) => void;
};

/**
 * Renders `ui` inside the providers real pages rely on: data router (for
 * useBlocker), React Query (no retries), tooltips and a fixed workspace.
 */
export function renderWithProviders(ui: ReactElement, options: Options = {}) {
  const {
    role = 'OWNER',
    route = '/',
    path = '/',
    switchWorkspace = () => {},
  } = options;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const session = sessionFixture(role);
  const workspace = session.workspaces[0]!;
  const router = createMemoryRouter(
    [
      {
        path,
        element: (
          <StaticWorkspaceProvider
            value={{
              session,
              workspaces: session.workspaces,
              workspace,
              switchWorkspace,
            }}
          >
            {ui}
          </StaticWorkspaceProvider>
        ),
      },
      { path: '*', element: <div>Navigated away</div> },
    ],
    { initialEntries: [route] },
  );
  const result = render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return { ...result, router, queryClient };
}

/** A `fetch` mock that answers JSON per "METHOD path" and records calls. */
export function mockApi(
  handlers: Record<string, (init: RequestInit) => { status?: number; body?: unknown }>,
) {
  const calls: Array<{ key: string; url: URL; init: RequestInit; headers: Headers }> =
    [];
  const fetchMock = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), 'http://localhost');
    const key = `${init.method ?? 'GET'} ${url.pathname.replace(/^\/api/, '')}`;
    calls.push({ key, url, init, headers: new Headers(init.headers) });
    const handler = handlers[key];
    const { status = 200, body = null } = handler
      ? handler(init)
      : {
          status: 404,
          body: {
            statusCode: 404,
            code: 'NOT_FOUND',
            message: `No mock for ${key}`,
            requestId: 'test',
          },
        };
    return new Response(body === null ? null : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', 'x-request-id': 'req-test' },
    });
  };
  return { fetchMock, calls };
}
