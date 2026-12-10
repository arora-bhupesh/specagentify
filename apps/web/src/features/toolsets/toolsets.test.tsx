import type { Toolset, ToolsetPreviewResult } from '@specagentify/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Outlet, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { projectDetail } from '@/test/fixtures';
import { mockApi, renderWithProviders } from '@/test/render';
import { ToolsetBuilderPage } from './toolset-builder-page';
import { ToolsetsPage } from './toolsets-page';

const TOOL_A = '55555555-5555-4555-8555-555555555551';
const TOOL_B = '55555555-5555-4555-8555-555555555552';
const BASE = '/projects/petstore-api/toolsets';

function toolset(overrides: Partial<Toolset> = {}): Toolset {
  return {
    id: '66666666-6666-4666-8666-666666666666',
    projectId: projectDetail().id,
    name: 'Support bot',
    slug: 'support',
    description: 'Order questions',
    instructions: null,
    rules: [{ type: 'tag', anyOf: ['pets'] }],
    toolIds: [],
    memberCount: 1,
    endpointPath: '/mcp/petstore-api/support',
    version: 3,
    createdAt: '2026-12-09T10:00:00.000Z',
    updatedAt: '2026-12-09T10:00:00.000Z',
    ...overrides,
  };
}

const tool = (id: string, wireName: string, via: 'rule' | 'pick' | 'both') => ({
  id,
  wireName,
  title: wireName,
  description: `Does ${wireName}`,
  readOnly: true,
  qualityScore: 80,
  via,
});

function preview(tools: ReturnType<typeof tool>[]): ToolsetPreviewResult {
  return {
    count: tools.length,
    readOnlyCount: tools.length,
    averageQuality: tools.length ? 80 : null,
    availableTags: ['pets', 'store'],
    tools,
  };
}

/** Answers previews by request: the match-all catalog vs the draft's. */
const previewHandler =
  (draft: (body: { rules: unknown[]; toolIds?: string[] }) => unknown) =>
  (init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { rules: Array<{ type: string }> };
    if (body.rules.some((r) => r.type === 'nameGlob')) {
      return {
        body: preview([
          tool(TOOL_A, 'petstore_list_pets', 'rule'),
          tool(TOOL_B, 'petstore_get_order', 'rule'),
        ]),
      };
    }
    return { body: draft(body as { rules: unknown[]; toolIds?: string[] }) };
  };

function renderAt(route: string, role: 'OWNER' | 'VIEWER' = 'OWNER') {
  return renderWithProviders(
    <Routes>
      <Route path="/projects/:slug" element={<Outlet context={projectDetail()} />}>
        <Route path="toolsets" element={<ToolsetsPage />} />
        <Route path="toolsets/new" element={<ToolsetBuilderPage />} />
        <Route path="toolsets/:toolsetSlug" element={<ToolsetBuilderPage />} />
      </Route>
    </Routes>,
    { role, route, path: '/*' },
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('ToolsetsPage', () => {
  it('explains toolsets when there are none, accessibly', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({ [`GET ${BASE}`]: () => ({ body: [] }) }).fetchMock,
    );
    const { container } = renderAt(BASE);
    expect(await screen.findByText('No toolsets yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /New toolset/ })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('lists toolsets with their endpoint and size; viewers see add disabled', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({ [`GET ${BASE}`]: () => ({ body: [toolset()] }) }).fetchMock,
    );
    renderAt(BASE, 'VIEWER');
    expect(
      await screen.findByRole('link', { name: 'Support bot' }),
    ).toBeInTheDocument();
    expect(screen.getByText('1 tool')).toBeInTheDocument();
    expect(screen.getByText(/\/mcp\/petstore-api\/support/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /New toolset/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });
});

describe('ToolsetBuilderPage', () => {
  it('builds a toolset from a tag and a pick with a live preview, then creates it', async () => {
    const user = userEvent.setup();
    const api = mockApi({
      [`POST ${BASE}/preview`]: previewHandler((body) =>
        preview(
          body.rules.length
            ? [
                tool(
                  TOOL_A,
                  'petstore_list_pets',
                  body.toolIds?.includes(TOOL_A) ? 'both' : 'rule',
                ),
              ]
            : (body.toolIds ?? []).map((id) => tool(id, 'petstore_get_order', 'pick')),
        ),
      ),
      [`POST ${BASE}`]: (init) => ({
        status: 201,
        body: toolset({ ...JSON.parse(String(init.body)), version: 1 }),
      }),
      [`GET ${BASE}/support`]: () => ({ body: toolset({ version: 1 }) }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { container, router } = renderAt(`${BASE}/new`);

    await user.type(await screen.findByLabelText('Name'), 'Support bot');
    expect(screen.getByLabelText('URL slug')).toHaveValue('support-bot');
    await user.clear(screen.getByLabelText('URL slug'));
    await user.type(screen.getByLabelText('URL slug'), 'support');

    await user.click(await screen.findByRole('button', { name: 'pets' }));
    expect(screen.getByRole('button', { name: 'pets' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(screen.getByRole('checkbox', { name: 'petstore_get_order' }));
    expect(await screen.findByText('1 tool')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    await user.click(screen.getByRole('button', { name: 'Create toolset' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`${BASE}/support`));
    const sent = api.calls.find((c) => c.key === `POST ${BASE}`)!;
    expect(JSON.parse(String(sent.init.body))).toEqual({
      name: 'Support bot',
      slug: 'support',
      description: null,
      instructions: null,
      rules: [{ type: 'tag', anyOf: ['pets'] }],
      toolIds: [TOOL_B],
    });
  });

  it('edits with the version, keeps the slug fixed, and explains a toolset in use', async () => {
    const user = userEvent.setup();
    const api = mockApi({
      [`GET ${BASE}/support`]: () => ({ body: toolset() }),
      [`POST ${BASE}/preview`]: previewHandler(() =>
        preview([tool(TOOL_A, 'petstore_list_pets', 'rule')]),
      ),
      [`PATCH ${BASE}/support`]: (init) => ({
        body: toolset({ ...JSON.parse(String(init.body)), version: 4 }),
      }),
      [`DELETE ${BASE}/support`]: () => ({
        status: 409,
        body: {
          statusCode: 409,
          code: 'TOOLSET_IN_USE',
          message: 'API keys use this toolset',
          requestId: 'r',
        },
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderAt(`${BASE}/support`);

    expect(await screen.findByLabelText('URL slug')).toHaveAttribute('readonly');
    await user.click(screen.getByRole('switch', { name: 'Read-only tools only' }));
    await user.click(screen.getByRole('button', { name: 'Save toolset' }));
    await waitFor(() =>
      expect(api.calls.some((c) => c.key === `PATCH ${BASE}/support`)).toBe(true),
    );
    const patch = api.calls.find((c) => c.key === `PATCH ${BASE}/support`)!;
    expect(JSON.parse(String(patch.init.body))).toMatchObject({
      version: 3,
      rules: [
        { type: 'tag', anyOf: ['pets'] },
        { type: 'safety', value: 'readOnly' },
      ],
    });
    expect(JSON.parse(String(patch.init.body))).not.toHaveProperty('slug');

    await user.click(screen.getByRole('button', { name: /Delete/ }));
    await user.click(await screen.findByRole('button', { name: 'Delete toolset' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'API keys are limited to this toolset',
    );
  });

  it('is read-only for viewers', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({
        [`GET ${BASE}/support`]: () => ({ body: toolset() }),
        [`POST ${BASE}/preview`]: previewHandler(() => preview([])),
      }).fetchMock,
    );
    renderAt(`${BASE}/support`, 'VIEWER');
    expect(await screen.findByLabelText('Name')).toBeDisabled();
    for (const name of ['Save toolset', /Delete/]) {
      expect(screen.getByRole('button', { name })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
    }
  });
});
