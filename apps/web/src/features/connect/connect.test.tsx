import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { projectDetail } from '@/test/fixtures';
import { mockApi, renderWithProviders } from '@/test/render';
import { ConnectPage } from './connect-page';

const urlState = vi.hoisted(() => ({ configured: true }));
vi.mock('@/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/config/env')>();
  return {
    ...actual,
    mcpUrl: (slug: string, toolsetSlug?: string | null) =>
      urlState.configured ? actual.mcpUrl(slug, toolsetSlug) : null,
  };
});

const FULL_KEY = 'sa_live_AbCdEfGhIjKl_0123456789abcdefghijklmnopqrstuv';
const MCP_URL = 'http://localhost:3000/mcp/petstore-api';

function createdKey() {
  return {
    apiKey: {
      id: '77777777-7777-4777-8777-777777777777',
      name: 'Claude Code',
      displayKey: 'sa_live_AbCdEfGhIjKl_…',
      publicId: 'AbCdEfGhIjKl',
      projects: [
        {
          projectId: projectDetail().id,
          projectName: 'Petstore API',
          projectSlug: 'petstore-api',
          environmentId: null,
          environmentName: null,
          toolsets: null,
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
    },
    key: FULL_KEY,
  };
}

const handlers = (extra: Parameters<typeof mockApi>[0] = {}) =>
  mockApi({
    'GET /projects': () => ({ body: { items: [projectDetail()], nextCursor: null } }),
    'GET /projects/petstore-api': () => ({ body: projectDetail() }),
    ...extra,
  });

const renderPage = (role: 'OWNER' | 'VIEWER' = 'OWNER') =>
  renderWithProviders(<ConnectPage />, { role, route: '/connect', path: '/connect' });

afterEach(() => {
  vi.unstubAllGlobals();
  urlState.configured = true;
});

describe('ConnectPage', () => {
  it('shows the endpoint and per-client configs with a key placeholder, accessibly', async () => {
    vi.stubGlobal('fetch', handlers().fetchMock);
    const user = userEvent.setup();
    const { container } = renderPage();
    expect(await screen.findByText(MCP_URL)).toBeInTheDocument();
    const tabs = screen.getByRole('tablist', { name: 'AI client' });
    const claudeCode = within(tabs).getByRole('tab', { name: 'Claude Code' });
    expect(claudeCode).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent(
      `claude mcp add --transport http petstore-api ${MCP_URL}`,
    );
    expect(screen.getByRole('tabpanel')).toHaveTextContent('<YOUR_API_KEY>');

    claudeCode.focus();
    await user.keyboard('{ArrowRight}');
    expect(within(tabs).getByRole('tab', { name: 'Claude Desktop' })).toHaveFocus();
    expect(screen.getByRole('tabpanel')).toHaveTextContent('mcp-remote@');
    await user.keyboard('{End}');
    expect(within(tabs).getByRole('tab', { name: 'curl' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('never renders a new key once its dialog closes, but copies and tests with it', async () => {
    const user = userEvent.setup();
    let tested: unknown = null;
    const api = handlers({
      'POST /api-keys': () => ({ status: 201, body: createdKey() }),
      'POST /projects/petstore-api/mcp/test': (init) => {
        tested = JSON.parse(String(init.body));
        return {
          body: {
            ok: true,
            toolCount: 3,
            serverName: 'petstore-api',
            protocolVersion: '2025-11-25',
            durationMs: 42,
          },
        };
      },
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'Create a key for this project' }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByLabelText('Petstore API')).toBeChecked();
    await user.type(within(dialog).getByLabelText('Name'), 'Claude Code');
    await user.click(within(dialog).getByRole('button', { name: 'Create key' }));

    const shown = await screen.findByRole('dialog', { name: /Copy the key/ });
    await user.click(within(shown).getByLabelText('I’ve saved the key'));
    await user.click(within(shown).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    expect(await screen.findByText(/Using your new key/)).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(FULL_KEY);

    await user.click(screen.getByRole('button', { name: 'Copy with your new key' }));
    expect(await navigator.clipboard.readText()).toContain(`Bearer ${FULL_KEY}`);

    await user.click(screen.getByRole('button', { name: 'Test with your new key' }));
    expect(await screen.findByText(/Connected: 3 tools available/)).toBeInTheDocument();
    expect(tested).toEqual({ apiKey: FULL_KEY });
    expect(document.body.innerHTML).not.toContain(FULL_KEY);
  });

  it('explains a failed test with a way to fix it', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      handlers({
        'POST /projects/petstore-api/mcp/test': () => ({
          body: {
            ok: false,
            code: 'MISSING_CAPABILITY',
            message: 'This key can’t list tools. Edit the key to allow it.',
          },
        }),
      }).fetchMock,
    );
    renderPage('VIEWER');
    await user.type(await screen.findByLabelText('API key'), 'sa_live_x_y');
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText(/can’t list tools/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit the key' })).toHaveAttribute(
      'href',
      '/api-keys',
    );
    expect(
      screen.getByRole('button', { name: 'Create a key for this project' }),
    ).toHaveAttribute('aria-disabled', 'true');
  });

  it('connects to one toolset: its URL, server name and test', async () => {
    const user = userEvent.setup();
    const api = handlers({
      'GET /projects/petstore-api/toolsets': () => ({
        body: [
          {
            id: '66666666-6666-4666-8666-666666666666',
            projectId: projectDetail().id,
            name: 'Support set',
            slug: 'support',
            description: null,
            instructions: null,
            rules: [],
            toolIds: [],
            memberCount: 2,
            endpointPath: '/mcp/petstore-api/support',
            version: 1,
            createdAt: '2026-12-09T10:00:00.000Z',
            updatedAt: '2026-12-09T10:00:00.000Z',
          },
        ],
      }),
      'POST /projects/petstore-api/mcp/test': () => ({
        body: {
          ok: false,
          code: 'KEY_NOT_FOR_TOOLSET',
          message: 'This key is limited to other toolsets.',
        },
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderPage();
    await user.selectOptions(
      await screen.findByLabelText('Connect to'),
      'Toolset: Support set (2)',
    );
    expect(await screen.findByText(`${MCP_URL}/support`)).toBeInTheDocument();
    expect(screen.getByRole('tabpanel')).toHaveTextContent(
      `claude mcp add --transport http petstore-api-support ${MCP_URL}/support`,
    );
    await user.type(screen.getByLabelText('API key'), 'sa_live_x_y');
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText(/limited to other toolsets/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit the key' })).toBeInTheDocument();
    const sent = api.calls.find(
      (c) => c.key === 'POST /projects/petstore-api/mcp/test',
    )!;
    expect(JSON.parse(String(sent.init.body))).toEqual({
      apiKey: 'sa_live_x_y',
      toolsetSlug: 'support',
    });
  });

  it('says so instead of guessing when the public API URL is not configured', async () => {
    urlState.configured = false;
    vi.stubGlobal('fetch', handlers().fetchMock);
    renderPage();
    expect(await screen.findByText(/VITE_PUBLIC_API_URL/)).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });

  it('asks for a project first when there is none', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({ 'GET /projects': () => ({ body: { items: [], nextCursor: null } }) })
        .fetchMock,
    );
    renderPage();
    expect(await screen.findByText('No projects yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create a project' })).toHaveAttribute(
      'href',
      '/projects?new=1',
    );
  });
});
