/**
 * Role-based access control matrix (02 §3). Single source of truth: the API
 * enforces it, the web disables controls with `permissionDeniedReason`.
 * Deny by default: a permission missing from a role's list is not granted.
 */

export const workspaceRoles = ['OWNER', 'ADMIN', 'EDITOR', 'VIEWER'] as const;

export type WorkspaceRole = (typeof workspaceRoles)[number];

export const permissions = [
  /** See the workspace, its projects, environments and tools. */
  'workspace:read',
  /** Rename, settings, MFA policy, deletion. */
  'workspace:manage',
  'members:manage',
  'projects:write',
  'tools:write',
  'import:run',
  /** Upstream auth profiles (S07/S08). */
  'credentials:write',
  /** Every API key in the workspace. */
  'apikeys:manage',
  /** Only keys the caller created. */
  'apikeys:manage:own',
  'policies:write',
  'hooks:write',
  /** Activity metadata (status, latency, tool). */
  'activity:read',
  /** Request/response payloads in activity. */
  'activity:read:payloads',
  'audit:read',
  /** Requeue dead-lettered operations (jobs that ran out of retries). */
  'operations:manage',
] as const;

export type Permission = (typeof permissions)[number];

const editor: readonly Permission[] = [
  'workspace:read',
  'projects:write',
  'tools:write',
  'import:run',
  'apikeys:manage:own',
  'policies:write',
  'hooks:write',
  'activity:read',
  'activity:read:payloads',
];

const admin: readonly Permission[] = [
  ...editor,
  'members:manage',
  'credentials:write',
  'apikeys:manage',
  'audit:read',
  'operations:manage',
];

export const rolePermissions: Readonly<Record<WorkspaceRole, readonly Permission[]>> = {
  OWNER: [...admin, 'workspace:manage'],
  ADMIN: admin,
  EDITOR: editor,
  VIEWER: ['workspace:read', 'activity:read'],
};

export function can(role: WorkspaceRole, permission: Permission): boolean {
  return rolePermissions[role].includes(permission);
}

export function permissionsFor(role: WorkspaceRole): Permission[] {
  return permissions.filter((permission) => can(role, permission));
}

export const roleLabels: Record<WorkspaceRole, string> = {
  OWNER: 'Owner',
  ADMIN: 'Admin',
  EDITOR: 'Editor',
  VIEWER: 'Viewer',
};

/** Roles from most to least privileged. */
const roleOrder: readonly WorkspaceRole[] = ['OWNER', 'ADMIN', 'EDITOR', 'VIEWER'];

/** The least privileged role that holds `permission`. */
export function minimumRoleFor(permission: Permission): WorkspaceRole {
  const granted = roleOrder.filter((role) => can(role, permission));
  return granted[granted.length - 1] ?? 'OWNER';
}

/**
 * User-facing explanation for a disabled control, e.g. "Only owners and
 * admins can manage credentials."
 */
export function permissionDeniedReason(permission: Permission): string {
  const roles = roleOrder
    .filter((role) => can(role, permission))
    .map((role) => `${roleLabels[role].toLowerCase()}s`);
  const who =
    roles.length <= 1
      ? (roles[0] ?? 'owners')
      : `${roles.slice(0, -1).join(', ')} and ${roles[roles.length - 1]}`;
  return `Only ${who} can ${permissionActions[permission]}.`;
}

const permissionActions: Record<Permission, string> = {
  'workspace:read': 'view this workspace',
  'workspace:manage': 'change workspace settings',
  'members:manage': 'manage members',
  'projects:write': 'create or change projects',
  'tools:write': 'change tools',
  'import:run': 'import specs',
  'credentials:write': 'manage credentials',
  'apikeys:manage': 'manage all API keys',
  'apikeys:manage:own': 'create API keys',
  'policies:write': 'change policies',
  'hooks:write': 'change hooks',
  'activity:read': 'view activity',
  'activity:read:payloads': 'view request and response payloads',
  'audit:read': 'view the audit log',
  'operations:manage': 'requeue dead-lettered operations',
};
