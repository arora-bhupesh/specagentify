import type { Policy, PolicyPreviewResult } from '@specagentify/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Outlet, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { projectDetail } from '@/test/fixtures';
import { mockApi, renderWithProviders } from '@/test/render';
import { PoliciesPage } from './policies-page';
import { ProjectPoliciesPage } from './project-policies-page';

const POLICY_ID = '77777777-7777-4777-8777-777777777771';
const TOOL_ID = '55555555-5555-4555-8555-555555555551';
const page = <T,>(items: T[]) => ({ body: { items, nextCursor: null } });

function policy(overrides: Partial<Policy> = {}): Policy {
  return {
    id: POLICY_ID,
    scope: 'ACCOUNT',
    kind: 'GUIDANCE',
    projectId: null,
    projectSlug: null,
    projectName: null,
    toolId: null,
    toolName: null,
    name: 'Ask first',
    content: 'Confirm with the user before changing data.',
    appliesTo: { safety: 'write' },
    guardrail: null,
    priority: 100,
    enabled: true,
    version: 1,
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
    ...overrides,
  };
}

function renderWorkspacePage(role: 'OWNER' | 'VIEWER' = 'OWNER') {
  return renderWithProviders(<PoliciesPage />, { role });
}

afterEach(() => vi.unstubAllGlobals());

describe('PoliciesPage', () => {
  it('explains policies when there are none, accessibly', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({ 'GET /policies': () => ({ body: [] }) }).fetchMock,
    );
    const { container } = renderWorkspacePage();
    expect(await screen.findByText('No policies yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /New policy/ })).toBeEnabled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('lists policies with where they apply; viewers can’t change them', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({
        'GET /policies': () => ({
          body: [
            policy({
              id: '77777777-7777-4777-8777-777777777772',
              kind: 'GUARDRAIL',
              name: 'Read only',
              content: null,
              appliesTo: null,
              guardrail: { type: 'require_readonly' },
              priority: 900,
            }),
            policy(),
          ],
        }),
      }).fetchMock,
    );
    renderWorkspacePage('VIEWER');
    const list = await screen.findByRole('list', { name: 'Policies' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Read only');
    expect(rows[0]).toHaveTextContent('Enforced');
    expect(rows[0]).toHaveTextContent('Read-only: block tools that change data');
    expect(rows[1]).toHaveTextContent('On tools that change data');
    expect(screen.getByRole('button', { name: /New policy/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Edit Ask first' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('creates workspace guidance shown on write tools', async () => {
    const user = userEvent.setup();
    const api = mockApi({
      'GET /policies': () => ({ body: [] }),
      'GET /projects': () => page([]),
      'POST /policies': (init) => ({
        status: 201,
        body: policy(JSON.parse(String(init.body)) as Partial<Policy>),
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderWorkspacePage();
    await user.click(await screen.findByRole('button', { name: /New policy/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Ask first');
    await user.selectOptions(within(dialog).getByLabelText('Shown to agents'), 'write');
    await user.type(
      within(dialog).getByLabelText('Guidance for agents'),
      'Confirm before changing data.',
    );
    expect(within(dialog).getByText(/name included/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Create policy' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const post = api.calls.find((c) => c.key === 'POST /policies')!;
    expect(JSON.parse(String(post.init.body))).toEqual({
      scope: 'ACCOUNT',
      kind: 'GUIDANCE',
      name: 'Ask first',
      content: 'Confirm before changing data.',
      priority: 100,
      enabled: true,
      appliesTo: { safety: 'write' },
    });
  });

  it('creates an enforced rule, and shows the server’s field errors', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    const api = mockApi({
      'GET /policies': () => ({ body: [] }),
      'GET /projects': () => page([]),
      'GET /api-keys': () => ({ body: { items: [] } }),
      'POST /policies': () =>
        ++attempt === 1
          ? {
              status: 400,
              body: {
                statusCode: 400,
                code: 'VALIDATION_FAILED',
                message: 'Invalid',
                requestId: 'r',
                details: {
                  fieldErrors: { guardrail: ['Choose tags or a name pattern'] },
                  formErrors: [],
                },
              },
            }
          : { status: 201, body: policy({ kind: 'GUARDRAIL' }) },
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderWorkspacePage();
    await user.click(await screen.findByRole('button', { name: /New policy/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'No deletes');
    await user.click(within(dialog).getByLabelText('Enforced rule'));
    await user.selectOptions(within(dialog).getByLabelText('Rule'), 'deny_tools');
    await user.click(within(dialog).getByRole('button', { name: 'Create policy' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Choose tags or a name pattern',
    );
    await user.type(within(dialog).getByLabelText('Name pattern'), 'delete_*');
    await user.click(within(dialog).getByRole('button', { name: 'Create policy' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const posts = api.calls.filter((c) => c.key === 'POST /policies');
    expect(JSON.parse(String(posts[1]!.init.body))).toMatchObject({
      kind: 'GUARDRAIL',
      content: null,
      guardrail: { type: 'deny_tools', nameGlob: 'delete_*' },
    });
  });
});

describe('ProjectPoliciesPage', () => {
  const slug = projectDetail().slug;

  function preview(overrides: Partial<PolicyPreviewResult> = {}): PolicyPreviewResult {
    return {
      instructions:
        'You are connected to Petstore.\n\n--- Policies ---\n• Tone: Be brief.',
      tool: null,
      decision: null,
      trace: [],
      overflow: { instructions: [], tool: [] },
      ...overrides,
    };
  }

  it('shows what the agent sees and simulates a blocked call', async () => {
    const user = userEvent.setup();
    const api = mockApi({
      'GET /policies': () => ({ body: [policy()] }),
      'GET /api-keys': () => ({ body: { items: [] } }),
      [`GET /projects/${slug}/toolsets`]: () => ({ body: [] }),
      [`POST /projects/${slug}/toolsets/preview`]: () => ({
        body: {
          count: 1,
          readOnlyCount: 0,
          averageQuality: 80,
          availableTags: [],
          tools: [
            {
              id: TOOL_ID,
              wireName: 'petstore_delete_pet',
              title: 'Delete pet',
              description: 'Deletes',
              readOnly: false,
              qualityScore: 80,
              via: 'rule',
            },
          ],
        },
      }),
      [`POST /projects/${slug}/policies/preview`]: (init) => {
        const body = JSON.parse(String(init.body)) as { toolId?: string };
        return {
          body: body.toolId
            ? preview({
                tool: {
                  id: TOOL_ID,
                  wireName: 'petstore_delete_pet',
                  description:
                    'Deletes a pet.\n\n--- Policy ---\n• Ask first: Confirm.',
                },
                decision: 'blocked',
                trace: [
                  {
                    policyId: POLICY_ID,
                    name: 'Read only',
                    type: 'require_readonly',
                    applies: true,
                    effect: 'block',
                    reason: 'The tool changes data',
                  },
                ],
              })
            : preview({ overflow: { instructions: ['Long one'], tool: [] } }),
        };
      },
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { container } = renderWithProviders(
      <Routes>
        <Route path="/projects/:slug" element={<Outlet context={projectDetail()} />}>
          <Route path="policies" element={<ProjectPoliciesPage />} />
        </Route>
      </Routes>,
      { route: `/projects/${slug}/policies`, path: '/*' },
    );
    expect(await screen.findByText(/• Tone: Be brief\./)).toBeInTheDocument();
    expect(screen.getByText(/Out of room, not sent: Long one/)).toBeInTheDocument();
    expect(
      api.calls
        .find((c) => c.key === 'GET /policies')!
        .url.searchParams.get('projectId'),
    ).toBe(projectDetail().id);

    await user.selectOptions(await screen.findByLabelText('Tool'), TOOL_ID);
    expect(await screen.findByRole('status')).toHaveTextContent('Blocked');
    expect(screen.getByRole('list', { name: 'Why' })).toHaveTextContent('Read only');
    expect(screen.getByText(/--- Policy ---/)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});
