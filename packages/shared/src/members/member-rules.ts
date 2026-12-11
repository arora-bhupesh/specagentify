import { can, type WorkspaceRole } from '../authz/permissions';

/**
 * Who may change whom (S18). Pure, so the API enforces it inside the
 * workspace-row lock and the web uses it for disabled controls.
 */
export type MemberRuleBlocker = 'FORBIDDEN' | 'LAST_OWNER';

/** Owners may invite anyone; admins anyone but owners. */
export function canInviteRole(actor: WorkspaceRole, role: WorkspaceRole): boolean {
  if (!can(actor, 'members:manage')) return false;
  return role !== 'OWNER' || actor === 'OWNER';
}

/** Why `actor` can't move `target` to `next`; null when allowed. */
export function roleChangeBlocker(input: {
  actor: WorkspaceRole;
  target: WorkspaceRole;
  next: WorkspaceRole;
  ownerCount: number;
}): MemberRuleBlocker | null {
  const { actor, target, next, ownerCount } = input;
  if (!can(actor, 'members:manage')) return 'FORBIDDEN';
  if ((target === 'OWNER' || next === 'OWNER') && actor !== 'OWNER') return 'FORBIDDEN';
  if (target === 'OWNER' && next !== 'OWNER' && ownerCount <= 1) return 'LAST_OWNER';
  return null;
}

/** Why `actor` can't remove `target` (`self`: leaving); null when allowed. */
export function removalBlocker(input: {
  actor: WorkspaceRole;
  target: WorkspaceRole;
  ownerCount: number;
  self: boolean;
}): MemberRuleBlocker | null {
  const { actor, target, ownerCount, self } = input;
  if (!self) {
    if (!can(actor, 'members:manage')) return 'FORBIDDEN';
    if (target === 'OWNER' && actor !== 'OWNER') return 'FORBIDDEN';
  }
  if (target === 'OWNER' && ownerCount <= 1) return 'LAST_OWNER';
  return null;
}
