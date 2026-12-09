import { describe, expect, it } from 'vitest';
import {
  can,
  minimumRoleFor,
  permissionDeniedReason,
  permissions,
  permissionsFor,
  workspaceRoles,
} from '../index';

describe('RBAC matrix', () => {
  // Changing who can do what is a security decision: update this table on
  // purpose, together with 02-security-architecture §3.
  it('matches the reviewed matrix', () => {
    const matrix = Object.fromEntries(
      workspaceRoles.map((role) => [role, permissionsFor(role)]),
    );
    expect(matrix).toEqual({
      OWNER: [...permissions],
      ADMIN: permissions.filter((p) => p !== 'workspace:manage'),
      EDITOR: [
        'workspace:read',
        'projects:write',
        'tools:write',
        'import:run',
        'apikeys:manage:own',
        'policies:write',
        'hooks:write',
        'activity:read',
        'activity:read:payloads',
      ],
      VIEWER: ['workspace:read', 'activity:read'],
    });
  });

  it('is deny-by-default for unknown roles and permissions', () => {
    expect(can('VIEWER', 'projects:write')).toBe(false);
    expect(can('EDITOR', 'credentials:write')).toBe(false);
    expect(can('ADMIN', 'workspace:manage')).toBe(false);
  });

  it('names the least privileged role holding a permission', () => {
    expect(minimumRoleFor('projects:write')).toBe('EDITOR');
    expect(minimumRoleFor('credentials:write')).toBe('ADMIN');
    expect(minimumRoleFor('operations:manage')).toBe('ADMIN');
    expect(minimumRoleFor('workspace:manage')).toBe('OWNER');
    expect(minimumRoleFor('workspace:read')).toBe('VIEWER');
  });

  it('explains a denied permission in plain language', () => {
    expect(permissionDeniedReason('credentials:write')).toBe(
      'Only owners and admins can manage credentials.',
    );
    expect(permissionDeniedReason('projects:write')).toBe(
      'Only owners, admins and editors can create or change projects.',
    );
    expect(permissionDeniedReason('operations:manage')).toBe(
      'Only owners and admins can requeue dead-lettered operations.',
    );
    expect(permissionDeniedReason('workspace:manage')).toBe(
      'Only owners can change workspace settings.',
    );
  });
});
