import type { ToolDetail, ToolSummary } from '@specagentify/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { mockApi, renderWithProviders } from '@/test/render';
import { ManualToolForm } from './manual-tool-form';
import { ToolDetailLayout } from './tool-detail-layout';
import { ToolEdit } from './tool-edit';
import { ToolOverview } from './tool-overview';
import { ToolsPage } from './tools-page';

const TOOL_ID = '77777777-7777-4777-8777-777777777777';

function summary(overrides: Partial<ToolSummary> = {}): ToolSummary {
  return {
    id: TOOL_ID,
    canonicalName: 'shop.products.list',
    wireName: 'shop_products_list',
    method: 'GET',
    path: '/products',
    source: 'OPENAPI',
    summary: 'List products.',
    enabled: true,
    removedFromSpecAt: null,
    deprecated: false,
    readOnly: true,
    reviewRequired: false,
    qualityScore: 82,
    pendingSuggestions: 0,
    version: 3,
    updatedAt: '2026-12-09T10:00:00.000Z',
    ...overrides,
  };
}

function detail(overrides: Partial<ToolDetail> = {}): ToolDetail {
  return {
    ...summary(),
    effective: {
      description: 'List products.',
      intent: 'products.list',
      tags: ['products'],
      deprecated: false,
      safety: { readOnly: true },
      examples: [],
      mcpInputSchema: { type: 'object', properties: { limit: { type: 'integer' } } },
      mcpOutputSchema: null,
    },
    sources: { description: 'generated', intent: 'generated', tags: 'generated' },
    overrides: {},
    wirePreview: {
      name: 'shop_products_list',
      description: '[Read-only] List products.',
    },
    quality: {
      score: 82,
      findings: [
        {
          code: 'short_description',
          severity: 'warning',
          path: 'description',
          message: 'Description is short',
        },
      ],
    },
    orphanedArgDescriptions: [],
    lastImport: null,
    manualDefinition: null,
    credential: null,
    ...overrides,
  };
}

const page = (items: ToolSummary[]) => ({ body: { items, nextCursor: null } });

afterEach(() => vi.unstubAllGlobals());

describe('ToolsPage', () => {
  const renderList = (role: 'OWNER' | 'VIEWER' = 'OWNER') =>
    renderWithProviders(<ToolsPage />, {
      role,
      route: '/projects/shop/tools',
      path: '/projects/:slug/tools',
    });

  it('lists tools with badges and filters through the URL', async () => {
    const user = userEvent.setup();
    const api = mockApi({
      'GET /projects/shop/tools': () =>
        page([
          summary(),
          summary({
            id: '88888888-8888-4888-8888-888888888888',
            wireName: 'shop_orders_create',
            method: 'POST',
            readOnly: false,
            reviewRequired: true,
            enabled: false,
          }),
        ]),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { container } = renderList();
    const table = await screen.findByRole('table', { name: 'Tools' });
    expect(await within(table).findByText('shop_products_list')).toBeInTheDocument();
    expect(within(table).getByText('Review required')).toBeInTheDocument();
    expect(
      within(table).getByRole('switch', { name: 'Enable shop_orders_create' }),
    ).toBeDisabled();
    expect(await axe(container)).toHaveNoViolations();
    await user.selectOptions(screen.getByLabelText('Kind'), 'write');
    await waitFor(() =>
      expect(api.calls.at(-1)?.url.searchParams.get('kind')).toBe('write'),
    );
  });

  it('disables selected tools in bulk', async () => {
    const user = userEvent.setup();
    let bulkBody: unknown;
    const api = mockApi({
      'GET /projects/shop/tools': () => page([summary()]),
      'POST /projects/shop/tools/bulk': (init) => {
        bulkBody = JSON.parse(String(init.body));
        return { body: { changed: 1, skipped: [] } };
      },
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderList();
    await user.click(
      await screen.findByRole('checkbox', { name: 'Select shop_products_list' }),
    );
    const bar = screen.getByRole('region', { name: 'Bulk actions' });
    await user.click(within(bar).getByRole('button', { name: 'Disable' }));
    await waitFor(() =>
      expect(bulkBody).toEqual({ toolIds: [TOOL_ID], action: 'disable' }),
    );
  });

  it('is read-only for viewers', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({ 'GET /projects/shop/tools': () => page([summary()]) }).fetchMock,
    );
    renderList('VIEWER');
    expect(
      await screen.findByRole('switch', { name: 'Disable shop_products_list' }),
    ).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('tool detail', () => {
  const renderDetail = (route: string) =>
    renderWithProviders(
      <Routes>
        <Route path="/projects/:slug/tools/:toolId" element={<ToolDetailLayout />}>
          <Route index element={<ToolOverview />} />
          <Route path="edit" element={<ToolEdit />} />
        </Route>
      </Routes>,
      { route, path: '/*' },
    );

  it('shows the wire definition and quality findings', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({ [`GET /projects/shop/tools/${TOOL_ID}`]: () => ({ body: detail() }) })
        .fetchMock,
    );
    const { container } = renderDetail(`/projects/shop/tools/${TOOL_ID}`);
    expect(
      await screen.findByText(/"\[Read-only\] List products\."/),
    ).toBeInTheDocument();
    expect(screen.getByText('Description is short')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('marks a flagged tool reviewed', async () => {
    const user = userEvent.setup();
    let sent: unknown;
    vi.stubGlobal(
      'fetch',
      mockApi({
        [`GET /projects/shop/tools/${TOOL_ID}`]: () => ({
          body: detail({ reviewRequired: true, enabled: false }),
        }),
        [`PATCH /projects/shop/tools/${TOOL_ID}`]: (init) => {
          sent = JSON.parse(String(init.body));
          return { body: detail({ version: 4 }) };
        },
      }).fetchMock,
    );
    renderDetail(`/projects/shop/tools/${TOOL_ID}`);
    await user.click(await screen.findByRole('button', { name: 'Mark reviewed' }));
    await waitFor(() => expect(sent).toEqual({ version: 3, reviewed: true }));
  });

  it('saves only changed fields as overrides and offers reset for edited ones', async () => {
    const user = userEvent.setup();
    let sent: unknown;
    vi.stubGlobal(
      'fetch',
      mockApi({
        [`GET /projects/shop/tools/${TOOL_ID}`]: () => ({
          body: detail({
            sources: {
              description: 'generated',
              intent: 'generated',
              tags: 'override',
            },
            overrides: { tags: ['products'] },
          }),
        }),
        [`PATCH /projects/shop/tools/${TOOL_ID}`]: (init) => {
          sent = JSON.parse(String(init.body));
          return { body: detail() };
        },
      }).fetchMock,
    );
    renderDetail(`/projects/shop/tools/${TOOL_ID}/edit`);
    const description = await screen.findByLabelText('Description');
    expect(screen.getByText('Reset').closest('button')).toHaveTextContent('Reset Tags');
    await user.clear(description);
    await user.type(description, 'Our product catalogue.');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(sent).toEqual({
        version: 3,
        overrides: { description: 'Our product catalogue.' },
      }),
    );
  });
});

describe('ManualToolForm', () => {
  it('checks path placeholders against parameters before submitting', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderWithProviders(
      <ManualToolForm pending={false} submitLabel="Create tool" onSubmit={onSubmit} />,
    );
    await user.clear(screen.getByLabelText(/^Path/));
    await user.type(screen.getByLabelText(/^Path/), '/orders/{{orderId}');
    await user.type(screen.getByLabelText('Summary'), 'Get an order');
    await user.click(screen.getByRole('button', { name: 'Create tool' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Add a path parameter for {orderId}',
    );
    expect(onSubmit).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /Add parameter/ }));
    await user.type(screen.getByLabelText('Parameter 1 name'), 'orderId');
    await user.selectOptions(screen.getByLabelText('Parameter 1 location'), 'path');
    await user.click(screen.getByRole('button', { name: 'Create tool' }));
    expect(onSubmit).toHaveBeenCalledWith({
      method: 'GET',
      path: '/orders/{orderId}',
      summary: 'Get an order',
      parameters: [{ name: 'orderId', in: 'path', type: 'string', required: false }],
    });
  });
});
