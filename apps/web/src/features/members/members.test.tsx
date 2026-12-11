import type { AuditEventView, MemberView } from '@specagentify/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { session as sessionFixture, WORKSPACE_ID } from '@/test/fixtures';
import { mockApi, renderWithProviders } from '@/test/render';
import { AuditLogPage } from './audit-page';
import { MembersPage } from './members-page';

const ME = sessionFixture().user;
const BOB = '00000000-0000-4000-8000-000000000002';
const INVITE_ID = '77777777-7777-4777-8777-777777777771';
const team = { personal: false, name: 'Acme' };

function member(overrides: Partial<MemberView> = {}): MemberView {
  return {
    userId: ME.id,
    email: ME.email,
    displayName: 'Ada Lovelace',
    avatarUrl: null,
    role: 'OWNER',
    joinedAt: '2026-12-01T10:00:00.000Z',
    you: true,
    ...overrides,
  };
}

const members = (role: MemberView['role'] = 'OWNER') => [
  member({ role }),
  member({
    userId: BOB,
    email: 'bob@example.com',
    displayName: null,
    role: 'EDITOR',
    you: false,
  }),
];

const invite = {
  id: INVITE_ID,
  email: 'carol@example.com',
  role: 'VIEWER',
  invitedById: ME.id,
  invitedByEmail: ME.email,
  expiresAt: '2026-12-18T10:00:00.000Z',
  createdAt: '2026-12-11T10:00:00.000Z',
};

afterEach(() => vi.unstubAllGlobals());

describe('MembersPage', () => {
  it('lists members and pending invites, accessibly', async () => {
    const api = mockApi({
      [`GET /workspaces/${WORKSPACE_ID}/members`]: () => ({
        body: { items: members() },
      }),
      [`GET /workspaces/${WORKSPACE_ID}/invites`]: () => ({
        body: { items: [invite] },
      }),
      [`DELETE /workspaces/${WORKSPACE_ID}/invites/${INVITE_ID}`]: () => ({
        status: 204,
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { container } = renderWithProviders(<MembersPage />, { workspace: team });

    expect(await screen.findByText('bob@example.com')).toBeInTheDocument();
    expect(await screen.findByText('carol@example.com')).toBeInTheDocument();
    // The only owner can't leave or be demoted.
    expect(screen.getByRole('button', { name: 'Leave' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.queryByRole('combobox', { name: `Role of ${ME.email}` })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();

    await userEvent.click(
      screen.getByRole('button', { name: 'Revoke invite for carol@example.com' }),
    );
    await waitFor(() =>
      expect(api.calls.map((c) => c.key)).toContain(
        `DELETE /workspaces/${WORKSPACE_ID}/invites/${INVITE_ID}`,
      ),
    );
  });

  it('changes a role, asks before making an owner, and removes members', async () => {
    const api = mockApi({
      [`GET /workspaces/${WORKSPACE_ID}/members`]: () => ({
        body: { items: members() },
      }),
      [`GET /workspaces/${WORKSPACE_ID}/invites`]: () => ({ body: { items: [] } }),
      [`PATCH /workspaces/${WORKSPACE_ID}/members/${BOB}`]: (init) => ({
        body: member({
          userId: BOB,
          email: 'bob@example.com',
          you: false,
          role: JSON.parse(String(init.body)).role,
        }),
      }),
      [`DELETE /workspaces/${WORKSPACE_ID}/members/${BOB}`]: () => ({ status: 204 }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderWithProviders(<MembersPage />, { workspace: team });

    const select = await screen.findByRole('combobox', {
      name: 'Role of bob@example.com',
    });
    await userEvent.selectOptions(select, 'VIEWER');
    await waitFor(() =>
      expect(api.calls.find((c) => c.key.startsWith('PATCH'))?.init.body).toBe(
        JSON.stringify({ role: 'VIEWER' }),
      ),
    );

    await userEvent.selectOptions(select, 'OWNER');
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText(/Make bob@example.com an owner/),
    ).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Make owner' }));
    await waitFor(() =>
      expect(api.calls.filter((c) => c.key.startsWith('PATCH')).at(-1)?.init.body).toBe(
        JSON.stringify({ role: 'OWNER' }),
      ),
    );

    await userEvent.click(
      screen.getByRole('button', { name: 'Remove bob@example.com' }),
    );
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }),
    );
    await waitFor(() =>
      expect(api.calls.map((c) => c.key)).toContain(
        `DELETE /workspaces/${WORKSPACE_ID}/members/${BOB}`,
      ),
    );
  });

  it('invites by email and shows the one-time link', async () => {
    const api = mockApi({
      [`GET /workspaces/${WORKSPACE_ID}/members`]: () => ({
        body: { items: members() },
      }),
      [`GET /workspaces/${WORKSPACE_ID}/invites`]: () => ({ body: { items: [] } }),
      [`POST /workspaces/${WORKSPACE_ID}/invites`]: () => ({
        status: 201,
        body: {
          invite: { ...invite, email: 'dan@example.com', role: 'EDITOR' },
          inviteUrl:
            'http://localhost:5173/invite#token=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
          emailed: false,
        },
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    renderWithProviders(<MembersPage />, { workspace: team });

    await userEvent.click(await screen.findByRole('button', { name: 'Invite' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Email'), 'dan@example.com');
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Create invite' }),
    );
    expect(await within(dialog).findByLabelText('Invite link')).toHaveValue(
      'http://localhost:5173/invite#token=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
    );
    expect(
      within(dialog).getByText(/share this link with dan@example.com/),
    ).toBeInTheDocument();
    expect(api.calls.find((c) => c.key.startsWith('POST'))?.init.body).toBe(
      JSON.stringify({ email: 'dan@example.com', role: 'EDITOR' }),
    );
  });

  it('keeps personal workspaces personal and read-only for viewers', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({
        [`GET /workspaces/${WORKSPACE_ID}/members`]: () => ({
          body: { items: [member()] },
        }),
      }).fetchMock,
    );
    renderWithProviders(<MembersPage />);
    expect(
      await screen.findByText('Personal workspaces are just for you'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Invite' })).toBeNull();
  });

  it('shows viewers the team without controls', async () => {
    vi.stubGlobal(
      'fetch',
      mockApi({
        [`GET /workspaces/${WORKSPACE_ID}/members`]: () => ({
          body: { items: members('VIEWER') },
        }),
      }).fetchMock,
    );
    renderWithProviders(<MembersPage />, { role: 'VIEWER', workspace: team });
    expect(await screen.findByText('bob@example.com')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Invite' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Leave' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });
});

const event: AuditEventView = {
  id: '88888888-8888-4888-8888-888888888881',
  createdAt: '2026-12-11T10:00:00.000Z',
  action: 'member.role_changed',
  actor: { type: 'user', id: ME.id, label: ME.email },
  targetType: 'user',
  targetId: BOB,
  ip: '127.0.0.1',
  userAgent: 'test',
  requestId: 'req-1',
  metadata: { before: 'EDITOR', after: 'VIEWER' },
};

describe('AuditLogPage', () => {
  it('lists entries, filters by action and shows details as text', async () => {
    const api = mockApi({
      [`GET /workspaces/${WORKSPACE_ID}/members`]: () => ({
        body: { items: members() },
      }),
      [`GET /workspaces/${WORKSPACE_ID}/audit`]: () => ({
        body: { items: [event], nextCursor: null },
      }),
    });
    vi.stubGlobal('fetch', api.fetchMock);
    const { container } = renderWithProviders(<AuditLogPage />, { workspace: team });

    await screen.findByRole('button', { name: 'member.role_changed' });
    expect(await axe(container)).toHaveNoViolations();
    await userEvent.selectOptions(screen.getByLabelText('Action'), 'invite.created');
    await waitFor(() =>
      expect(
        api.calls.some((c) => c.url.searchParams.get('action') === 'invite.created'),
      ).toBe(true),
    );

    await userEvent.click(
      await screen.findByRole('button', { name: 'member.role_changed' }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/"after": "VIEWER"/)).toBeInTheDocument();
  });

  it('explains who can read it', async () => {
    renderWithProviders(<AuditLogPage />, { role: 'EDITOR' });
    expect(await screen.findByText('You can’t view the audit log')).toBeInTheDocument();
    expect(
      screen.getByText('Only owners and admins can view the audit log.'),
    ).toBeInTheDocument();
  });
});
