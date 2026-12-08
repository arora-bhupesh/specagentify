import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { AuthProvider } from '@/features/auth/auth-context';
import { AppShell } from '@/features/shell/app-shell';
import { ThemeProvider } from '@/lib/theme';
import { OTHER_WORKSPACE_ID } from '@/test/fixtures';
import { mockApi, renderWithProviders } from '@/test/render';

function renderShell(switchWorkspace = vi.fn()) {
  const api = mockApi({
    'GET /projects': () => ({
      body: { items: [], nextCursor: null },
    }),
  });
  vi.stubGlobal('fetch', api.fetchMock);
  const view = renderWithProviders(
    <ThemeProvider>
      <AuthProvider>
        <AppShell />
      </AuthProvider>
    </ThemeProvider>,
    { switchWorkspace },
  );
  return { ...view, api, switchWorkspace };
}

describe('AppShell', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders landmarks, navigation and a skip link without axe violations', async () => {
    const { container } = renderShell();
    const nav = screen.getAllByRole('navigation', { name: 'Main' })[0]!;
    for (const name of [
      'Projects',
      'Activity',
      'API keys',
      'Operations',
      'Workspace settings',
    ]) {
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveAttribute(
      'href',
      '#main',
    );
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('switches workspace from the switcher', async () => {
    const user = userEvent.setup();
    const { switchWorkspace } = renderShell();
    await user.click(screen.getByRole('button', { name: /Workspace: Acme/ }));
    await user.click(await screen.findByRole('menuitemradio', { name: /Partner Co/ }));
    expect(switchWorkspace).toHaveBeenCalledWith(OTHER_WORKSPACE_ID);
  });

  it('opens the command palette with ⌘K and navigates', async () => {
    const user = userEvent.setup();
    const { router } = renderShell();
    await user.keyboard('{Meta>}k{/Meta}');
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' });
    await user.type(within(dialog).getByRole('combobox'), 'trash');
    await user.keyboard('{Enter}');
    expect(router.state.location.pathname).toBe('/projects/trash');
    expect(
      screen.queryByRole('dialog', { name: 'Command palette' }),
    ).not.toBeInTheDocument();
  });

  it('toggles dark mode from the account menu', async () => {
    const user = userEvent.setup();
    renderShell();
    await user.click(screen.getByRole('button', { name: 'Account menu' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Dark' }));
    expect(document.documentElement).toHaveClass('dark');
    expect(localStorage.getItem('specagentify.theme')).toBe('dark');
  });
});

describe('paletteFilter', () => {
  it('prefers word prefixes, allows substrings, rejects fuzzy subsequences', async () => {
    const { paletteFilter } = await import('@/features/shell/command-palette');
    expect(paletteFilter('Petstore API petstore-api', 'pet')).toBe(1);
    expect(paletteFilter('Petstore API petstore-api', 'api')).toBe(1);
    expect(paletteFilter('Workspace settings', 'sett')).toBe(1);
    expect(paletteFilter('Petstore API', 'store')).toBe(0.5);
    expect(paletteFilter('Projects', 'pet')).toBe(0);
    expect(paletteFilter('Trash', 'restore', ['deleted', 'restore'])).toBe(1);
  });
});
