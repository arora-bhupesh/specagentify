import {
  can,
  type Permission,
  permissionDeniedReason,
  roleLabels,
} from '@specagentify/shared';
import type { UserPrincipal } from '../auth/principal';
import { AppException } from '../common/errors/app-exception';
import type { WorkspaceContext } from './workspace-context';

/**
 * The checks a resolved workspace needs before a user acts in it. Shared by
 * `AuthzGuard` and flows that resolve the workspace themselves (S08 OAuth
 * completion), so the rules can't drift.
 *
 * MFA is a human-session control, checked before the permission so an aal1
 * session learns what to do; API keys never reach here.
 */
export function assertWorkspaceAccess(
  workspace: Pick<WorkspaceContext, 'role' | 'requireMfa'>,
  principal: Pick<UserPrincipal, 'isDevBypass' | 'aal'>,
  permission: Permission,
): void {
  if (workspace.requireMfa && !principal.isDevBypass && principal.aal !== 'aal2') {
    throw new AppException('MFA_REQUIRED');
  }
  if (!can(workspace.role, permission)) {
    throw new AppException('FORBIDDEN', {
      message: permissionDeniedReason(permission),
      hint: `Your role in this workspace is ${roleLabels[workspace.role]}. Ask an owner or admin for access.`,
    });
  }
}
