import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FolderKanban } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { Can } from '@/components/can';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { CopyButton } from '@/components/copy-button';
import { DataTable } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { renderWithProviders } from '@/test/render';

describe('PageHeader + EmptyState', () => {
  it('renders an accessible title, description and action', async () => {
    const { container } = render(
      <main>
        <PageHeader
          title="Projects"
          description="All projects"
          actions={<Button>New</Button>}
        />
        <EmptyState
          icon={FolderKanban}
          title="Create your first project"
          description="A project groups tools."
          action={<Button>Create</Button>}
        />
      </main>,
    );
    expect(
      screen.getByRole('heading', { level: 1, name: 'Projects' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: 'Create your first project' }),
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('DataTable', () => {
  const columns = [
    {
      id: 'name',
      header: 'Name',
      cell: (row: { id: string; name: string }) => row.name,
    },
  ];

  it('marks itself busy with skeleton rows while loading', () => {
    render(
      <DataTable
        label="Things"
        columns={columns}
        rows={undefined}
        getRowId={(r) => r.id}
        loading
      />,
    );
    expect(screen.getByRole('table', { name: 'Things' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    expect(screen.getAllByRole('row')).toHaveLength(5); // header + 4 skeletons
  });

  it('renders the empty slot instead of an empty table', () => {
    render(
      <DataTable
        label="Things"
        columns={columns}
        rows={[]}
        getRowId={(r) => r.id}
        empty={<p>Nothing here</p>}
      />,
    );
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('Nothing here')).toBeInTheDocument();
  });

  it('renders rows accessibly', async () => {
    const { container } = render(
      <DataTable
        label="Things"
        columns={columns}
        rows={[{ id: '1', name: 'Alpha' }]}
        getRowId={(r) => r.id}
      />,
    );
    expect(screen.getByRole('cell', { name: 'Alpha' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('ConfirmDialog', () => {
  it('requires typing the confirmation text for irreversible actions', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        open
        onOpenChange={() => {}}
        title="Delete workspace?"
        description="This can’t be undone."
        confirmLabel="Delete forever"
        destructive
        confirmText="acme"
        onConfirm={onConfirm}
      />,
    );
    const dialog = screen.getByRole('dialog', { name: 'Delete workspace?' });
    const confirm = screen.getByRole('button', { name: 'Delete forever' });
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText(/Type acme to confirm/), 'acm');
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText(/Type acme to confirm/), 'e');
    await user.click(confirm);
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(await axe(dialog)).toHaveNoViolations();
  });
});

describe('CopyButton', () => {
  it('copies and announces success', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    render(<CopyButton value="https://api.example.com" label="Copy base URL" />);
    await user.click(screen.getByRole('button', { name: 'Copy base URL' }));
    expect(writeText).toHaveBeenCalledWith('https://api.example.com');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(screen.getByText('Copied to clipboard')).toBeInTheDocument();
  });
});

describe('Can (permission-aware controls)', () => {
  it('leaves allowed controls untouched', () => {
    const onClick = vi.fn();
    renderWithProviders(
      <Can permission="projects:write">
        <Button onClick={onClick}>New project</Button>
      </Can>,
      { role: 'EDITOR' },
    );
    const button = screen.getByRole('button', { name: 'New project' });
    expect(button).not.toHaveAttribute('aria-disabled');
  });

  it('disables (but keeps focusable) and explains why for roles without permission', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    renderWithProviders(
      <Can permission="projects:write">
        <Button onClick={onClick}>New project</Button>
      </Can>,
      { role: 'VIEWER' },
    );
    const button = await screen.findByRole('button', { name: 'New project' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    // Keyboard users can reach it and get the explanation.
    await user.tab();
    expect(button).toHaveFocus();
    await waitFor(() =>
      expect(
        screen.getAllByText(
          'Only owners, admins and editors can create or change projects.',
        ).length,
      ).toBeGreaterThan(0),
    );
    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});
