import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Permission, WorkspaceRole } from '@specagentify/shared';
import { can } from '@specagentify/shared';
import type { AuthenticatedRequest, UserPrincipal } from '../auth/principal';
import { AppException } from '../common/errors/app-exception';

/**
 * The workspace a request acts in, with the caller's role. Services take this
 * instead of raw ids so every query is scoped by construction.
 */
export type WorkspaceContext = {
  workspaceId: string;
  role: WorkspaceRole;
  principal: UserPrincipal;
  /** The workspace's MFA policy, as read by the resolver (S18). */
  requireMfa?: boolean;
};

export function contextCan(context: WorkspaceContext, permission: Permission): boolean {
  return can(context.role, permission);
}

export type WorkspaceScopedRequest = AuthenticatedRequest & {
  workspace?: WorkspaceContext;
};

/** Set by `AuthzGuard` on routes decorated with `@RequirePermission`. */
export const ActiveWorkspace = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): WorkspaceContext => {
    const request = ctx.switchToHttp().getRequest<WorkspaceScopedRequest>();
    if (!request.workspace) {
      // A handler asked for a workspace without @RequirePermission.
      throw new AppException('INTERNAL_ERROR', {
        cause: new Error('ActiveWorkspace used on a route without @RequirePermission'),
      });
    }
    return request.workspace;
  },
);
