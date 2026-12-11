import { describe, expect, it } from 'vitest';
import {
  canInviteRole,
  createInviteSchema,
  inviteTokenSchema,
  maskEmail,
  normalizeEmail,
  removalBlocker,
  roleChangeBlocker,
  updateWorkspaceSchema,
  type WorkspaceRole,
} from '../index';

describe('canInviteRole', () => {
  it.each<[WorkspaceRole, WorkspaceRole, boolean]>([
    ['OWNER', 'OWNER', true],
    ['OWNER', 'VIEWER', true],
    ['ADMIN', 'OWNER', false],
    ['ADMIN', 'ADMIN', true],
    ['ADMIN', 'VIEWER', true],
    ['EDITOR', 'VIEWER', false],
    ['VIEWER', 'VIEWER', false],
  ])('%s inviting %s → %s', (actor, role, allowed) => {
    expect(canInviteRole(actor, role)).toBe(allowed);
  });
});

describe('roleChangeBlocker', () => {
  it.each<[WorkspaceRole, WorkspaceRole, WorkspaceRole, number, string | null]>([
    ['OWNER', 'EDITOR', 'OWNER', 1, null],
    ['OWNER', 'OWNER', 'ADMIN', 2, null],
    ['OWNER', 'OWNER', 'ADMIN', 1, 'LAST_OWNER'],
    ['ADMIN', 'EDITOR', 'ADMIN', 1, null],
    ['ADMIN', 'ADMIN', 'VIEWER', 1, null],
    ['ADMIN', 'EDITOR', 'OWNER', 1, 'FORBIDDEN'],
    ['ADMIN', 'OWNER', 'ADMIN', 2, 'FORBIDDEN'],
    ['EDITOR', 'VIEWER', 'EDITOR', 1, 'FORBIDDEN'],
  ])(
    '%s moving %s → %s (%i owners) → %s',
    (actor, target, next, ownerCount, blocker) => {
      expect(roleChangeBlocker({ actor, target, next, ownerCount })).toBe(blocker);
    },
  );
});

describe('removalBlocker', () => {
  it.each<[WorkspaceRole, WorkspaceRole, number, boolean, string | null]>([
    ['OWNER', 'ADMIN', 1, false, null],
    ['OWNER', 'OWNER', 2, false, null],
    ['ADMIN', 'OWNER', 2, false, 'FORBIDDEN'],
    ['ADMIN', 'ADMIN', 1, false, null],
    ['EDITOR', 'VIEWER', 1, false, 'FORBIDDEN'],
    ['VIEWER', 'VIEWER', 1, true, null],
    ['OWNER', 'OWNER', 1, true, 'LAST_OWNER'],
    ['OWNER', 'OWNER', 2, true, null],
  ])(
    '%s removing %s (%i owners, self %s) → %s',
    (actor, target, ownerCount, self, blocker) => {
      expect(removalBlocker({ actor, target, ownerCount, self })).toBe(blocker);
    },
  );
});

describe('email helpers', () => {
  it('normalizes and masks', () => {
    expect(normalizeEmail('  Jane@Acme.COM ')).toBe('jane@acme.com');
    expect(maskEmail('jane@acme.com')).toBe('j•••@acme.com');
    expect(maskEmail('nope')).toBe('•••');
  });
});

describe('member schemas', () => {
  it('validates invites and tokens', () => {
    expect(
      createInviteSchema.safeParse({ email: 'a@b.co', role: 'EDITOR' }).success,
    ).toBe(true);
    expect(
      createInviteSchema.safeParse({ email: 'nope', role: 'EDITOR' }).success,
    ).toBe(false);
    expect(inviteTokenSchema.safeParse({ token: 'a'.repeat(43) }).success).toBe(true);
    expect(inviteTokenSchema.safeParse({ token: 'a b'.repeat(10) }).success).toBe(
      false,
    );
  });

  it('accepts requireMfa in a workspace update and nothing else in settings', () => {
    expect(
      updateWorkspaceSchema.safeParse({ version: 1, settings: { requireMfa: true } })
        .success,
    ).toBe(true);
    expect(
      updateWorkspaceSchema.safeParse({ version: 1, settings: { other: true } })
        .success,
    ).toBe(false);
  });
});
