import type {
  ImportDiffItem,
  ImportPreview,
  OperationDetail,
} from '@specagentify/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { mockApi, renderWithProviders } from '@/test/render';
import { contentTypeFor, detectSpecFormat } from './api';
import { ImportPage } from './import-page';

const PREVIEW_ID = '55555555-5555-4555-8555-555555555555';
const OP_ID = '66666666-6666-4666-8666-666666666666';

function item(ref: string, overrides: Partial<ImportDiffItem> = {}): ImportDiffItem {
  const [method, path] = ref.split(' ') as [string, string];
  return {
    ref,
    canonicalName: `petstore.${path}`,
    wireName: `petstore_${method.toLowerCase()}`,
    method,
    path,
    tags: ['pets'],
    summary: `${method} ${path}`,
    deprecated: false,
    suggestEnabled: true,
    qualityScore: 90,
    reviewRequired: false,
    changedFields: [],
    currentlyEnabled: null,
    ...overrides,
  };
}

function preview(overrides: Partial<ImportPreview> = {}): ImportPreview {
  return {
    previewId: PREVIEW_ID,
    expiresAt: '2030-01-01T00:00:00.000Z',
    sourceKind: 'paste',
    title: 'Petstore',
    specVersion: '1.0.0',
    counts: { added: 2, changed: 1, removed: 0, reappeared: 0, unchanged: 3 },
    added: [
      item('GET /pets'),
      item('DELETE /pets/{id}', { reviewRequired: true, suggestEnabled: false }),
    ],
    changed: [
      item('PUT /pets/{id}', {
        changedFields: ['description', 'inputSchema'],
        currentlyEnabled: true,
      }),
    ],
    removed: [],
    reappeared: [],
    diagnostics: [
      {
        code: 'unresolved_ref',
        severity: 'warning',
        message: 'Unresolved $ref other.yaml',
      },
    ],
    servers: [{ url: 'https://api.petstore.example.com/v1', description: null }],
    hasEnvironment: false,
    enabledAfterImport: 2,
    ...overrides,
  };
}

const operationDetail = (
  overrides: Partial<OperationDetail> = {},
): OperationDetail => ({
  id: OP_ID,
  type: 'OPENAPI_IMPORT',
  status: 'SUCCEEDED',
  summary: 'Import Petstore',
  projectId: null,
  projectSlug: 'petstore',
  parentId: null,
  progress: null,
  attempt: 1,
  cancelRequested: false,
  errorCode: null,
  errorMessage: null,
  toolCount: null,
  promptTokens: null,
  completionTokens: null,
  costMicroUsd: null,
  durationMs: 900,
  createdById: null,
  queuedAt: '2026-12-09T10:00:00.000Z',
  startedAt: '2026-12-09T10:00:00.100Z',
  finishedAt: '2026-12-09T10:00:01.000Z',
  deadLetteredAt: null,
  input: null,
  output: {
    added: 1,
    changed: 1,
    removed: 0,
    reappeared: 0,
    unchanged: 3,
    excluded: 1,
  },
  children: [],
  ...overrides,
});

const renderImport = (role: 'OWNER' | 'VIEWER' = 'OWNER') =>
  renderWithProviders(<ImportPage />, {
    role,
    route: '/projects/petstore/import',
    path: '/projects/:slug/import',
  });

afterEach(() => vi.unstubAllGlobals());

describe('helpers', () => {
  it('detects JSON/YAML and the OpenAPI flavour', () => {
    expect(detectSpecFormat('openapi: 3.1.0\npaths: {}')).toEqual({
      format: 'YAML',
      flavor: 'OpenAPI 3.1.0',
    });
    expect(detectSpecFormat('{"swagger": "2.0"}')).toEqual({
      format: 'JSON',
      flavor: 'Swagger 2.0',
    });
    expect(detectSpecFormat('  ')).toEqual({ format: null, flavor: null });
  });

  it('types YAML files the browser leaves untyped', () => {
    expect(contentTypeFor(new File(['x'], 'api.yml'))).toBe('application/yaml');
    expect(contentTypeFor(new File(['x'], 'api.json'))).toBe('application/json');
  });
});

describe('ImportPage', () => {
  it('previews a pasted spec, then commits only what stays ticked', async () => {
    const user = userEvent.setup();
    let commitBody: unknown;
    const api = mockApi({
      'POST /projects/petstore/imports/preview': () => ({ body: preview() }),
      [`POST /projects/petstore/imports/${PREVIEW_ID}/commit`]: (init) => {
        commitBody = JSON.parse(String(init.body));
        return { status: 202, body: operationDetail({ status: 'QUEUED' }) };
      },
      [`GET /operations/${OP_ID}`]: () => ({ body: operationDetail() }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { container } = renderImport();

    await user.click(screen.getByRole('button', { name: /Paste/ }));
    await user.type(screen.getByLabelText('OpenAPI JSON or YAML'), 'openapi: 3.0.3');
    expect(screen.getByText('YAML · OpenAPI 3.0.3')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Preview changes' }));

    expect(
      await screen.findByRole('heading', { name: /Petstore/ }),
    ).toBeInTheDocument();
    const previewCall = api.calls.find(
      (c) => c.key === 'POST /projects/petstore/imports/preview',
    )!;
    expect(JSON.parse(String(previewCall.init.body))).toEqual({
      source: { kind: 'paste', text: 'openapi: 3.0.3' },
    });
    expect(screen.getByText('Review required')).toBeInTheDocument();
    expect(screen.getByText('Changed: description, parameters')).toBeInTheDocument();
    expect(screen.getByText(/no environment yet/)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    await user.click(screen.getByRole('checkbox', { name: /DELETE \/pets\/\{id\}/ }));
    await user.click(screen.getByRole('button', { name: 'Import' }));

    expect(
      await screen.findByRole('region', { name: 'Import finished' }),
    ).toBeInTheDocument();
    expect(commitBody).toEqual({
      enableNewTools: true,
      excludeRefs: ['DELETE /pets/{id}'],
    });
    const commitCall = api.calls.find((c) => c.key.endsWith('/commit'))!;
    expect(commitCall.headers.get('Idempotency-Key')).toBeTruthy();
    expect(screen.getByText(/1 added, 1 updated/)).toBeInTheDocument();
  });

  it('selects a whole tag group at once and warns above 40 enabled tools', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 45 }, (_, i) =>
      item(`GET /r${i}`, { tags: ['bulk'] }),
    );
    const api = mockApi({
      'POST /projects/petstore/imports/preview': () => ({
        body: preview({
          added: many,
          changed: [],
          counts: { added: 45, changed: 0, removed: 0, reappeared: 0, unchanged: 0 },
          enabledAfterImport: 45,
          hasEnvironment: true,
        }),
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderImport();
    await user.click(screen.getByRole('button', { name: /Paste/ }));
    await user.type(
      screen.getByLabelText('OpenAPI JSON or YAML'),
      '{{"openapi":"3.0.0"}',
    );
    await user.click(screen.getByRole('button', { name: 'Preview changes' }));
    expect(await screen.findByText(/45 tools would be enabled/)).toBeInTheDocument();
    const group = screen.getByRole('group', { name: 'bulk' });
    await user.click(within(group).getByRole('button', { name: /None/ }));
    expect(
      within(group)
        .getAllByRole('checkbox')
        .every((box) => !(box as HTMLInputElement).checked),
    ).toBe(true);
    expect(screen.queryByText(/tools would be enabled/)).not.toBeInTheDocument();
  });

  it('shows a failed import with a way back', async () => {
    const user = userEvent.setup();
    const api = mockApi({
      'POST /projects/petstore/imports/preview': () => ({ body: preview() }),
      [`POST /projects/petstore/imports/${PREVIEW_ID}/commit`]: () => ({
        status: 202,
        body: operationDetail({ status: 'QUEUED' }),
      }),
      [`GET /operations/${OP_ID}`]: () => ({
        body: operationDetail({
          status: 'FAILED',
          errorMessage:
            'The project’s tools changed after the preview. Run the preview again.',
        }),
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderImport();
    await user.click(screen.getByRole('button', { name: /Paste/ }));
    await user.type(screen.getByLabelText('OpenAPI JSON or YAML'), 'openapi: 3.0.3');
    await user.click(screen.getByRole('button', { name: 'Preview changes' }));
    await user.click(await screen.findByRole('button', { name: 'Import' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'changed after the preview',
    );
    await user.click(screen.getByRole('button', { name: 'Run the preview again' }));
    expect(screen.getByRole('button', { name: 'Preview changes' })).toBeInTheDocument();
  });

  it('disables importing for viewers', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('fetch', mockApi({}).fetchMock);
    renderImport('VIEWER');
    await user.click(screen.getByRole('button', { name: /Paste/ }));
    await user.type(screen.getByLabelText('OpenAPI JSON or YAML'), 'openapi: 3.0.3');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Preview changes' })).toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
  });
});
