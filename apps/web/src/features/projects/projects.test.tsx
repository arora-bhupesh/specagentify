import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { projectDetail, WORKSPACE_ID } from '@/test/fixtures';
import { mockApi, renderWithProviders } from '@/test/render';
import { CreateProjectDialog } from './create-project-dialog';
import { GeneralSettingsForm } from './general-settings-form';
import { ProjectsPage } from './projects-page';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ProjectsPage', () => {
  it('shows a first-run empty state with the create action', async () => {
    const api = mockApi({
      'GET /projects': () => ({ body: { items: [], nextCursor: null } }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { container } = renderWithProviders(<ProjectsPage />);
    expect(
      await screen.findByRole('region', { name: 'Create your first project' }),
    ).toBeInTheDocument();
    expect(api.calls[0]?.headers.get('X-Workspace-Id')).toBe(WORKSPACE_ID);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('lists projects with links to them', async () => {
    const project = projectDetail();
    const api = mockApi({
      'GET /projects': () => ({ body: { items: [project], nextCursor: null } }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderWithProviders(<ProjectsPage />);
    const link = await screen.findByRole('link', { name: 'Petstore API' });
    expect(link).toHaveAttribute('href', '/projects/petstore-api');
    expect(screen.getByText('https://petstore.example.com/v1')).toBeInTheDocument();
  });

  it('disables creation for viewers with an explanation', async () => {
    const api = mockApi({
      'GET /projects': () => ({ body: { items: [], nextCursor: null } }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderWithProviders(<ProjectsPage />, { role: 'VIEWER' });
    const region = await screen.findByRole('region', {
      name: 'Create your first project',
    });
    for (const button of screen.getAllByRole('button', { name: /New project/ })) {
      expect(button).toHaveAttribute('aria-disabled', 'true');
    }
    expect(region).toBeInTheDocument();
  });
});

describe('CreateProjectDialog', () => {
  it('opens the create dialog from ?new=1 once, for editors only', async () => {
    const api = mockApi({
      'GET /projects': () => ({ body: { items: [], nextCursor: null } }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { router, unmount } = renderWithProviders(<ProjectsPage />, {
      route: '/projects?new=1',
      path: '/projects',
    });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.search).toBe(''));
    unmount();

    renderWithProviders(<ProjectsPage />, {
      role: 'VIEWER',
      route: '/projects?new=1',
      path: '/projects',
    });
    expect(
      await screen.findByText(/No projects yet|first project/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('previews the slug from the name and submits a strict payload', async () => {
    const user = userEvent.setup();
    let sent: unknown;
    const api = mockApi({
      'POST /projects': (init) => {
        sent = JSON.parse(String(init.body));
        return { status: 201, body: projectDetail() };
      },
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { router } = renderWithProviders(
      <CreateProjectDialog open onOpenChange={() => {}} />,
    );

    await user.type(screen.getByLabelText('Name'), 'Petstore API');
    expect(screen.getByLabelText('Slug')).toHaveValue('petstore-api');
    await user.type(
      screen.getByLabelText(/Base URL/),
      'https://petstore.example.com/v1/',
    );
    await user.click(screen.getByRole('button', { name: 'Create project' }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/projects/petstore-api'),
    );
    expect(sent).toEqual({
      name: 'Petstore API',
      slug: 'petstore-api',
      environment: {
        name: 'production',
        baseUrl: 'https://petstore.example.com/v1',
        extraAllowedHosts: [],
      },
    });
    const call = api.calls.find((c) => c.key === 'POST /projects');
    expect(call?.headers.get('Idempotency-Key')).toMatch(/[0-9a-f-]{36}/);
  });

  it('keeps a manually edited slug and shows server field errors inline', async () => {
    const user = userEvent.setup();
    const api = mockApi({
      'POST /projects': () => ({
        status: 409,
        body: {
          statusCode: 409,
          code: 'CONFLICT',
          message: 'Another project already uses this slug',
          requestId: 'req-1',
          details: {
            fieldErrors: { slug: ['Already used by another project'] },
            formErrors: [],
          },
        },
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderWithProviders(<CreateProjectDialog open onOpenChange={() => {}} />);

    const slug = screen.getByLabelText('Slug');
    await user.type(screen.getByLabelText('Name'), 'Billing');
    await user.clear(slug);
    await user.type(slug, 'billing');
    await user.type(screen.getByLabelText('Name'), ' v2');
    expect(slug).toHaveValue('billing');

    await user.click(screen.getByRole('button', { name: 'Create project' }));
    expect(
      await screen.findByText('Already used by another project'),
    ).toBeInTheDocument();
    expect(slug).toHaveAttribute('aria-invalid', 'true');
  });

  it('validates locally before calling the API', async () => {
    const user = userEvent.setup();
    const api = mockApi({});
    vi.stubGlobal('fetch', api.fetchMock);
    renderWithProviders(<CreateProjectDialog open onOpenChange={() => {}} />);
    await user.type(screen.getByLabelText(/Base URL/), 'ftp://nope');
    await user.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByText('Name is required')).toBeInTheDocument();
    expect(screen.getByText('Use an http or https URL')).toBeInTheDocument();
    expect(api.calls).toHaveLength(0);
  });
});

describe('GeneralSettingsForm', () => {
  it('saves only the activity settings that changed', async () => {
    const user = userEvent.setup();
    const bodies: Array<Record<string, unknown>> = [];
    const api = mockApi({
      'PATCH /projects/petstore-api': (init) => {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return { body: projectDetail({ version: 2 }) };
      },
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderWithProviders(<GeneralSettingsForm project={projectDetail()} />);

    await user.click(
      screen.getByRole('switch', { name: 'Store arguments and results' }),
    );
    const paths = screen.getByLabelText('Extra fields to redact');
    await user.type(paths, 'customer.email{enter}bad path');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/"bad path" isn’t a dot path/)).toBeInTheDocument();
    expect(bodies).toEqual([]);

    await user.clear(paths);
    await user.type(paths, 'customer.email{enter}items.*.ssn');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(bodies).toEqual([
        {
          version: 1,
          settings: {
            logPayloads: true,
            redactPaths: ['customer.email', 'items.*.ssn'],
          },
        },
      ]),
    );
  });

  it('shows a merge prompt on a version conflict and can keep my version', async () => {
    const user = userEvent.setup();
    const theirs = projectDetail({ name: 'Their name', version: 2 });
    const bodies: Array<Record<string, unknown>> = [];
    const api = mockApi({
      'PATCH /projects/petstore-api': (init) => {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        bodies.push(body);
        return body.version === 1
          ? {
              status: 409,
              body: {
                statusCode: 409,
                code: 'VERSION_CONFLICT',
                message: 'This item was changed by someone else',
                requestId: 'req-2',
                details: { current: theirs },
              },
            }
          : { body: projectDetail({ name: 'My name', version: 3 }) };
      },
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderWithProviders(<GeneralSettingsForm project={projectDetail()} />);

    const name = screen.getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'My name');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    const dialog = await screen.findByRole('dialog', {
      name: 'Someone else changed this project',
    });
    const row = within(dialog).getByRole('row', { name: /Name/ });
    expect(within(row).getByText('My name')).toBeInTheDocument();
    expect(within(row).getByText('Their name')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Keep my version' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toEqual({ version: 2, name: 'My name' });
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: /Someone else/ }),
      ).not.toBeInTheDocument(),
    );
  });

  it('can take their version instead', async () => {
    const user = userEvent.setup();
    const theirs = projectDetail({ name: 'Their name', version: 2 });
    const api = mockApi({
      'PATCH /projects/petstore-api': () => ({
        status: 409,
        body: {
          statusCode: 409,
          code: 'VERSION_CONFLICT',
          message: 'Changed',
          requestId: 'r',
          details: { current: theirs },
        },
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderWithProviders(<GeneralSettingsForm project={projectDetail()} />);
    const name = screen.getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'My name');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await user.click(await screen.findByRole('button', { name: 'Use their version' }));
    expect(name).toHaveValue('Their name');
  });

  it('is read-only for viewers with the reason shown', () => {
    renderWithProviders(<GeneralSettingsForm project={projectDetail()} />, {
      role: 'VIEWER',
    });
    expect(screen.getByLabelText('Name')).toBeDisabled();
    expect(
      screen.getByText(
        'Only owners, admins and editors can create or change projects.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });
});
