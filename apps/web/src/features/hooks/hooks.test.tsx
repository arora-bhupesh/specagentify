import type { Hook, ToolDetail } from '@specagentify/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { mockApi, renderWithProviders } from '@/test/render';
import { HooksPage } from './hooks-page';
import { ToolHooks } from './tool-hooks';

const HOOK_ID = '66666666-6666-4666-8666-666666666661';
const TOOL_ID = '55555555-5555-4555-8555-555555555551';
const PROJECT_ID = '44444444-4444-4444-8444-444444444441';
const page = <T,>(items: T[]) => ({ body: { items, nextCursor: null } });

function hook(overrides: Partial<Hook> = {}): Hook {
  return {
    id: HOOK_ID,
    scope: 'ACCOUNT',
    phase: 'PRE',
    projectId: null,
    projectSlug: null,
    projectName: null,
    toolId: null,
    toolName: null,
    name: 'Tenant header',
    steps: [{ type: 'set_header', name: 'X-Tenant', value: 'acme' }],
    appliesTo: null,
    priority: 100,
    enabled: true,
    version: 1,
    createdAt: '2026-12-11T10:00:00.000Z',
    updatedAt: '2026-12-11T10:00:00.000Z',
    ...overrides,
  };
}

const validation = (fieldErrors: Record<string, string[]>) => ({
  status: 400,
  body: {
    statusCode: 400,
    code: 'VALIDATION_FAILED',
    message: 'Invalid',
    requestId: 'r',
    details: { fieldErrors, formErrors: [] },
  },
});

afterEach(() => vi.unstubAllGlobals());

describe('HooksPage', () => {
  it('explains hooks when there are none, accessibly', async () => {
    vi.stubGlobal('fetch', mockApi({ 'GET /hooks': () => ({ body: [] }) }).fetchMock);
    const { container } = renderWithProviders(<HooksPage />);
    expect(await screen.findByText('No hooks yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /New hook/ })).toBeEnabled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('groups hooks by phase, flags broken ones; viewers can’t change them', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({
        'GET /hooks': () => ({
          body: [
            hook(),
            hook({
              id: '66666666-6666-4666-8666-666666666662',
              phase: 'POST',
              name: 'Slim',
              steps: [
                { type: 'pick', path: 'data' },
                { type: 'omit', paths: ['[*].email'] },
              ],
              appliesTo: { tags: ['orders'] },
            }),
            hook({
              id: '66666666-6666-4666-8666-666666666663',
              phase: 'ERROR',
              name: 'Corrupt',
              steps: null,
            }),
          ],
        }),
      }).fetchMock,
    );
    const { container } = renderWithProviders(<HooksPage />, { role: 'VIEWER' });
    const before = await screen.findByRole('region', { name: 'Before the request' });
    expect(before).toHaveTextContent('Tenant header');
    expect(before).toHaveTextContent('Set a header');
    const after = screen.getByRole('region', { name: 'On the response' });
    expect(after).toHaveTextContent('Keep only one part → Remove fields');
    expect(after).toHaveTextContent('tools tagged orders');
    expect(screen.getByRole('region', { name: 'On errors' })).toHaveTextContent(
      'Broken',
    );
    expect(screen.getByRole('button', { name: /New hook/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Edit Slim' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('builds steps, tries them on a sample, and shows step errors', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    const api = mockApi({
      'GET /hooks': () => ({ body: [] }),
      'GET /projects': () => page([]),
      'POST /hooks/dry-run': () => ({
        body: {
          result: { args: { q: 'shoes' }, headers: { 'X-Tenant': 'acme' }, query: {} },
          trace: [
            { step: 0, type: 'set_header', outcome: 'applied', note: 'X-Tenant set' },
          ],
        },
      }),
      'POST /hooks': (init) =>
        ++attempt === 1
          ? validation({ 'steps.0': ['Credentials set this header'] })
          : { status: 201, body: hook(JSON.parse(String(init.body)) as Partial<Hook>) },
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderWithProviders(<HooksPage />);
    await user.click(await screen.findByRole('button', { name: /New hook/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Tenant header');
    await user.selectOptions(within(dialog).getByLabelText('Add a step'), 'set_header');
    await user.type(within(dialog).getByLabelText('Header'), 'X-Tenant');
    await user.type(within(dialog).getByLabelText('Value'), 'acme');

    await user.click(within(dialog).getByRole('button', { name: 'Run on sample' }));
    expect(
      await within(dialog).findByRole('list', { name: 'What each step did' }),
    ).toHaveTextContent('applied — X-Tenant set');
    const dry = api.calls.find((c) => c.key === 'POST /hooks/dry-run')!;
    expect(JSON.parse(String(dry.init.body))).toMatchObject({
      phase: 'PRE',
      steps: [{ type: 'set_header', name: 'X-Tenant', value: 'acme' }],
    });

    await user.click(within(dialog).getByRole('button', { name: 'Create hook' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Step 1: Credentials set this header',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Create hook' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const posts = api.calls.filter((c) => c.key === 'POST /hooks');
    expect(JSON.parse(String(posts[1]!.init.body))).toEqual({
      scope: 'ACCOUNT',
      phase: 'PRE',
      name: 'Tenant header',
      steps: [{ type: 'set_header', name: 'X-Tenant', value: 'acme' }],
      priority: 100,
      enabled: true,
    });
  });

  it('edits steps as JSON and back', async () => {
    const user = userEvent.setup();
    const api = mockApi({
      'GET /hooks': () => ({ body: [hook()] }),
      'GET /projects': () => page([]),
      [`PATCH /hooks/${HOOK_ID}`]: (init) => ({
        body: hook({ ...(JSON.parse(String(init.body)) as Partial<Hook>), version: 2 }),
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderWithProviders(<HooksPage />);
    await user.click(await screen.findByRole('button', { name: 'Edit Tenant header' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('When')).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Edit as JSON' }));
    const json = within(dialog).getByLabelText('Steps as JSON');
    await user.clear(json);
    await user.click(json);
    await user.paste('[{"type":"remove_arg","arg":"debug"}]');
    await user.click(
      within(dialog).getByRole('button', { name: 'Use the step builder' }),
    );
    expect(within(dialog).getByLabelText('Argument')).toHaveValue('debug');
    await user.click(within(dialog).getByRole('button', { name: 'Save hook' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const patch = api.calls.find((c) => c.key === `PATCH /hooks/${HOOK_ID}`)!;
    expect(JSON.parse(String(patch.init.body))).toMatchObject({
      version: 1,
      steps: [{ type: 'remove_arg', arg: 'debug' }],
      appliesTo: null,
    });
  });
});

describe('ToolHooks', () => {
  const tool = (overrides: Partial<ToolDetail> = {}): ToolDetail => ({
    id: TOOL_ID,
    canonicalName: 'shop.orders.list',
    wireName: 'shop_orders_list',
    method: 'GET',
    path: '/orders',
    source: 'OPENAPI',
    summary: 'List orders.',
    enabled: true,
    removedFromSpecAt: null,
    deprecated: false,
    readOnly: true,
    reviewRequired: false,
    qualityScore: 80,
    pendingSuggestions: 0,
    version: 3,
    updatedAt: '2026-12-11T10:00:00.000Z',
    effective: {
      description: 'List orders.',
      intent: 'orders.list',
      tags: ['orders'],
      deprecated: false,
      safety: { readOnly: true },
      examples: [],
      mcpInputSchema: { type: 'object' },
      mcpOutputSchema: null,
    },
    sources: {},
    overrides: {},
    wirePreview: { name: 'shop_orders_list' },
    quality: { score: 80, findings: [] },
    orphanedArgDescriptions: [],
    lastImport: null,
    manualDefinition: null,
    credential: null,
    ...overrides,
  });

  const slim = hook({
    phase: 'POST',
    scope: 'TOOL',
    projectId: PROJECT_ID,
    toolId: TOOL_ID,
    name: 'Slim',
    steps: [{ type: 'pick', path: 'data' }],
  });

  it('derives the output schema from a sample through the response hooks', async () => {
    const user = userEvent.setup();
    const api = mockApi({
      'GET /hooks': () => ({ body: [slim] }),
      'POST /hooks/dry-run': () => ({
        body: {
          result: [{ id: 1, total: 10 }],
          trace: [{ step: 0, type: 'pick', outcome: 'applied', note: 'kept data' }],
        },
      }),
      [`PATCH /projects/shop/tools/${TOOL_ID}`]: () => ({ body: tool() }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderWithProviders(<ToolHooks slug="shop" projectId={PROJECT_ID} tool={tool()} />);
    expect(
      await screen.findByText(/agents get no output schema for it/),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Derive output schema from sample' }),
    );
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByLabelText('Sample response'));
    await user.paste('{"data":[{"id":1,"total":10}],"next":null}');
    await user.click(within(dialog).getByRole('button', { name: 'Derive schema' }));
    expect(await within(dialog).findByLabelText('Derived schema')).toHaveTextContent(
      'items',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Publish schema' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const patch = api.calls.find(
      (c) => c.key === `PATCH /projects/shop/tools/${TOOL_ID}`,
    )!;
    const body = JSON.parse(String(patch.init.body)) as {
      version: number;
      overrides: { hookedOutputSchema: { type: string; required: string[] } };
    };
    expect(body.version).toBe(3);
    expect(body.overrides.hookedOutputSchema).toMatchObject({
      type: 'object',
      required: ['items'],
    });
  });

  it('says nothing about schemas when no response hook applies', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({
        'GET /hooks': () => ({
          body: [
            {
              ...slim,
              scope: 'ACCOUNT',
              toolId: null,
              appliesTo: { tags: ['billing'] },
            },
          ],
        }),
      }).fetchMock,
    );
    renderWithProviders(<ToolHooks slug="shop" projectId={PROJECT_ID} tool={tool()} />);
    expect(await screen.findByText('Slim')).toBeInTheDocument();
    expect(screen.queryByText(/output schema/)).not.toBeInTheDocument();
  });
});
