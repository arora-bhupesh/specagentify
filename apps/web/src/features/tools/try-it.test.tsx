import type { ExecutionResult, ToolDetail } from '@specagentify/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { projectDetail } from '@/test/fixtures';
import { mockApi, renderWithProviders } from '@/test/render';
import { ToolDetailLayout } from './tool-detail-layout';
import { curlOf, scalarFields, ToolTryIt } from './try-it';

const TOOL_ID = '77777777-7777-4777-8777-777777777777';
const INVOCATION_ID = '66666666-6666-4666-8666-666666666666';

function detail(overrides: Partial<ToolDetail> = {}): ToolDetail {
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
    effective: {
      description: 'List products.',
      intent: 'products.list',
      tags: [],
      deprecated: false,
      safety: { readOnly: true },
      examples: [{ input: { limit: 5, sort: 'name' } }],
      mcpInputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'integer', description: 'How many' },
          sort: { type: 'string', enum: ['name', 'price'] },
          filter: { type: 'object' },
        },
        required: ['limit'],
      },
      mcpOutputSchema: null,
    },
    sources: {},
    overrides: {},
    wirePreview: { name: 'shop_products_list', description: 'List products.' },
    quality: { score: 82, findings: [] },
    orphanedArgDescriptions: [],
    lastImport: null,
    manualDefinition: null,
    credential: null,
    ...overrides,
  };
}

const success: ExecutionResult = {
  ok: true,
  invocationId: INVOCATION_ID,
  durationMs: 120,
  output: { items: [{ id: 1, name: 'Lamp' }] },
  http: { status: 200, durationMs: 110 },
  request: {
    method: 'GET',
    url: 'https://shop.example.com/products?limit=5&api_key=•••',
    headers: { authorization: '•••', accept: 'application/json' },
  },
  environment: { id: '33333333-3333-4333-8333-333333333333', name: 'production' },
};

const renderTryIt = (
  tool: ToolDetail,
  extra = {},
  role: 'OWNER' | 'VIEWER' = 'OWNER',
) => {
  let sent: Record<string, unknown> | undefined;
  const api = mockApi({
    [`GET /projects/shop/tools/${TOOL_ID}`]: () => ({ body: tool }),
    'GET /projects/shop': () => ({ body: projectDetail({ slug: 'shop' }) }),
    [`POST /projects/shop/tools/${TOOL_ID}/execute`]: (init) => {
      sent = JSON.parse(String(init.body)) as Record<string, unknown>;
      return { body: success };
    },
    ...extra,
  });
  vi.stubGlobal('fetch', api.fetchMock);
  const view = renderWithProviders(
    <Routes>
      <Route path="/projects/:slug/tools/:toolId" element={<ToolDetailLayout />}>
        <Route path="try" element={<ToolTryIt />} />
      </Route>
    </Routes>,
    { route: `/projects/shop/tools/${TOOL_ID}/try`, path: '/*', role },
  );
  return { ...view, sent: () => sent, api };
};

afterEach(() => vi.unstubAllGlobals());

describe('scalarFields and curlOf', () => {
  it('turns top-level scalars into fields', () => {
    expect(scalarFields(detail().effective.mcpInputSchema).map((f) => f.name)).toEqual([
      'limit',
      'sort',
    ]);
  });

  it('builds a curl command from the redacted request', () => {
    expect(curlOf({ ...success.request!, body: `{"a":"it's"}` })).toBe(
      [
        `curl -X GET 'https://shop.example.com/products?limit=5&api_key=•••'`,
        `-H 'authorization: •••'`,
        `-H 'accept: application/json'`,
        `--data '{"a":"it'\\''s"}'`,
      ].join(' \\\n  '),
    );
  });
});

describe('ToolTryIt', () => {
  it('runs a read-only tool from an example and shows the response', async () => {
    const user = userEvent.setup();
    const { container, sent } = renderTryIt(detail());
    await user.click(await screen.findByRole('button', { name: 'Example 1' }));
    expect(screen.getByLabelText('limit *')).toHaveValue(5);
    await user.selectOptions(screen.getByLabelText('sort'), 'price');
    await user.click(screen.getByRole('button', { name: /Run/ }));
    await waitFor(() => expect(sent()).toEqual({ args: { limit: 5, sort: 'price' } }));
    const result = screen.getByRole('region', { name: 'Result' });
    expect(await within(result).findByText('Succeeded')).toBeInTheDocument();
    expect(within(result).getByText(/"Lamp"/)).toBeInTheDocument();
    expect(within(result).getByText(/api_key=•••/)).toBeInTheDocument();
    expect(
      within(result).getByRole('button', { name: 'Copy as curl' }),
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('asks before running a tool that changes data', async () => {
    const user = userEvent.setup();
    const { sent } = renderTryIt(detail({ method: 'DELETE', readOnly: false }));
    await user.click(await screen.findByRole('button', { name: /Run/ }));
    const dialog = await screen.findByRole('dialog', {
      name: /Run shop_products_list/,
    });
    expect(sent()).toBeUndefined();
    await user.click(within(dialog).getByRole('button', { name: 'Run it' }));
    await waitFor(() => expect(sent()).toMatchObject({ confirmed: true }));
  });

  it('explains failures with the field issues and a hint', async () => {
    const user = userEvent.setup();
    renderTryIt(detail(), {
      [`POST /projects/shop/tools/${TOOL_ID}/execute`]: () => ({
        body: {
          ok: false,
          invocationId: INVOCATION_ID,
          durationMs: 3,
          error: {
            code: 'ARGS_INVALID',
            message: 'The arguments don’t match the tool’s input schema',
            details: { issues: [{ path: '/limit', message: 'is required' }] },
          },
        } satisfies ExecutionResult,
      }),
    });
    await user.click(await screen.findByRole('button', { name: /Run/ }));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('/limit')).toBeInTheDocument();
    expect(within(alert).getByText(/Fix the listed fields/)).toBeInTheDocument();
  });

  it('blocks invalid JSON and disables running for viewers', async () => {
    const user = userEvent.setup();
    renderTryIt(detail(), {}, 'VIEWER');
    const run = await screen.findByRole('button', { name: /Run/ });
    expect(run).toHaveAttribute('aria-disabled', 'true');
    const editor = screen.getByLabelText('Arguments (JSON)');
    await user.clear(editor);
    await user.type(editor, '[[1]');
    expect(screen.getByText(/Enter a JSON object/)).toBeInTheDocument();
  });
});
