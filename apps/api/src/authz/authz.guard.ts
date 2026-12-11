import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { can, permissionDeniedReason, roleLabels } from '@specagentify/shared';
import { IS_PUBLIC_KEY } from '../auth/public.decorator';
import { AppException } from '../common/errors/app-exception';
import { WorkspaceResolver } from '../workspaces/workspace-resolver.service';
import { ROUTE_ACCESS_KEY, type RouteAccess } from './authz.decorators';
import type { WorkspaceScopedRequest } from './workspace-context';

export const WORKSPACE_HEADER_NAME = 'x-workspace-id';

/**
 * Global authorization guard (runs after authentication). Deny by default:
 * a route without `@Public`, `@Authenticated` or `@RequirePermission` is
 * refused. For permission routes it resolves the active workspace, checks
 * membership (404 when not a member) and the role's permission (403).
 */
@Injectable()
export class AuthzGuard implements CanActivate {
  private readonly logger = new Logger(AuthzGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly resolver: WorkspaceResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) {
      return true;
    }

    const request = context.switchToHttp().getRequest<WorkspaceScopedRequest>();
    const access = this.reflector.getAllAndOverride<RouteAccess | undefined>(
      ROUTE_ACCESS_KEY,
      targets,
    );
    if (!access) {
      this.logger.error(
        `Route ${request.method} ${request.route?.path ?? request.path} has no access decorator; refusing`,
      );
      throw new AppException('FORBIDDEN');
    }

    // API-key routes are authorised by ApiKeyGuard (route-level).
    if (access.kind === 'apiKey') return true;

    const principal = request.principal;
    if (!principal || principal.kind !== 'user' || !request.user) {
      throw new AppException('UNAUTHENTICATED');
    }
    if (access.kind === 'authenticated') return true;

    const requested = access.workspaceParam
      ? request.params[access.workspaceParam]
      : request.headers[WORKSPACE_HEADER_NAME];
    if (Array.isArray(requested)) {
      throw new AppException('BAD_REQUEST', {
        message: 'Send a single X-Workspace-Id header',
      });
    }

    const workspace = await this.resolver.resolve(
      principal,
      request.user,
      requested === '' ? undefined : requested,
    );
    // MFA is a human-session control: checked before the permission so an
    // aal1 session learns what to do, never for API keys (returned above).
    if (workspace.requireMfa && !principal.isDevBypass && principal.aal !== 'aal2') {
      throw new AppException('MFA_REQUIRED');
    }
    if (!can(workspace.role, access.permission)) {
      throw new AppException('FORBIDDEN', {
        message: permissionDeniedReason(access.permission),
        hint: `Your role in this workspace is ${roleLabels[workspace.role]}. Ask an owner or admin for access.`,
      });
    }
    request.workspace = workspace;
    return true;
  }
}
