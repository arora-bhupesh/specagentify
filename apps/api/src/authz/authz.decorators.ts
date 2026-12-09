import { SetMetadata } from '@nestjs/common';
import type { Permission } from '@specagentify/shared';

export const ROUTE_ACCESS_KEY = 'routeAccess';

export type RouteAccess =
  /** Any signed-in user; the route is not scoped to a workspace. */
  | { kind: 'authenticated' }
  /**
   * The caller's role in the active workspace must grant `permission`. The
   * workspace comes from `X-Workspace-Id` (or the user's default), or from
   * the route parameter `workspaceParam` when set.
   */
  | { kind: 'permission'; permission: Permission; workspaceParam?: string }
  /** An agent's API key (`ApiKeyGuard`); no user session involved. */
  | { kind: 'apiKey' };

/**
 * Requires `permission` in the active workspace and makes the workspace
 * available via `@ActiveWorkspace()`. Every non-public route needs this or
 * `@Authenticated()` — the route inventory test enforces it.
 */
export const RequirePermission = (
  permission: Permission,
  options: { workspaceParam?: string } = {},
) =>
  SetMetadata<string, RouteAccess>(ROUTE_ACCESS_KEY, {
    kind: 'permission',
    permission,
    ...options,
  });

/** Signed-in user, no workspace scope (e.g. `GET /auth/me`, `GET /workspaces`). */
export const Authenticated = () =>
  SetMetadata<string, RouteAccess>(ROUTE_ACCESS_KEY, { kind: 'authenticated' });
