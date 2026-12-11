import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DEV_AUTH_USER } from '@specagentify/shared';
import type { UserPrincipal } from '../auth/principal';
import { Public } from '../auth/public.decorator';
import { AppException } from '../common/errors/app-exception';
import type { WorkspaceResolver } from '../workspaces/workspace-resolver.service';
import { Authenticated, RequirePermission } from './authz.decorators';
import { AuthzGuard } from './authz.guard';
import type { WorkspaceContext, WorkspaceScopedRequest } from './workspace-context';

const principal: UserPrincipal = {
  kind: 'user',
  userId: DEV_AUTH_USER.id,
  email: DEV_AUTH_USER.email,
  aal: 'aal1',
  amr: [],
  sessionId: null,
  isDevBypass: false,
};
const WS = '11111111-1111-4111-8111-111111111111';

class Routes {
  @Public() open() {}
  @Authenticated() mine() {}
  @RequirePermission('projects:write') write() {}
  @RequirePermission('workspace:manage', { workspaceParam: 'id' }) manage() {}
  forgotten() {}
}

function contextFor(
  handler: keyof Routes,
  request: Partial<WorkspaceScopedRequest>,
): ExecutionContext {
  return {
    getType: () => 'http',
    getHandler: () => Routes.prototype[handler],
    getClass: () => Routes,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function setup(role: WorkspaceContext['role'] = 'EDITOR', requireMfa = false) {
  const resolve = jest.fn(
    async (p: UserPrincipal, _u: unknown, id?: string): Promise<WorkspaceContext> => ({
      workspaceId: id ?? WS,
      role,
      principal: p,
      requireMfa,
    }),
  );
  const guard = new AuthzGuard(new Reflector(), {
    resolve,
  } as unknown as WorkspaceResolver);
  const request = (extra: Partial<WorkspaceScopedRequest> = {}) =>
    ({
      method: 'GET',
      path: '/x',
      headers: {},
      params: {},
      principal,
      user: DEV_AUTH_USER,
      ...extra,
    }) as Partial<WorkspaceScopedRequest>;
  return { guard, resolve, request };
}

async function errorOf(promise: Promise<unknown>): Promise<AppException> {
  try {
    await promise;
  } catch (error) {
    return error as AppException;
  }
  throw new Error('expected rejection');
}

describe('AuthzGuard', () => {
  it('lets public routes through without a principal', async () => {
    const { guard, request } = setup();
    await expect(
      guard.canActivate(contextFor('open', request({ principal: undefined }))),
    ).resolves.toBe(true);
  });

  it('refuses routes without any access decorator (deny by default)', async () => {
    const { guard, request } = setup();
    const error = await errorOf(guard.canActivate(contextFor('forgotten', request())));
    expect(error.code).toBe('FORBIDDEN');
  });

  it('requires a user principal on non-public routes', async () => {
    const { guard, request } = setup();
    const error = await errorOf(
      guard.canActivate(contextFor('mine', request({ principal: undefined }))),
    );
    expect(error.code).toBe('UNAUTHENTICATED');
  });

  it('allows @Authenticated routes without resolving a workspace', async () => {
    const { guard, resolve, request } = setup();
    await expect(guard.canActivate(contextFor('mine', request()))).resolves.toBe(true);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('resolves the header workspace and attaches it when the role allows', async () => {
    const { guard, resolve, request } = setup('EDITOR');
    const req = request({ headers: { 'x-workspace-id': WS } });
    await expect(guard.canActivate(contextFor('write', req))).resolves.toBe(true);
    expect(resolve).toHaveBeenCalledWith(principal, DEV_AUTH_USER, WS);
    expect(req.workspace).toMatchObject({ workspaceId: WS, role: 'EDITOR' });
  });

  it('falls back to the default workspace when no header is sent', async () => {
    const { guard, resolve, request } = setup();
    await guard.canActivate(
      contextFor('write', request({ headers: { 'x-workspace-id': '' } })),
    );
    expect(resolve).toHaveBeenCalledWith(principal, DEV_AUTH_USER, undefined);
  });

  it('returns 403 with a plain-language reason when the role lacks the permission', async () => {
    const { guard, request } = setup('VIEWER');
    const error = await errorOf(guard.canActivate(contextFor('write', request())));
    expect(error.code).toBe('FORBIDDEN');
    expect(error.message).toBe(
      'Only owners, admins and editors can create or change projects.',
    );
    expect(error.hint).toContain('Viewer');
  });

  it('reads the workspace from the route param when configured', async () => {
    const { guard, resolve, request } = setup('OWNER');
    await guard.canActivate(
      contextFor(
        'manage',
        request({ params: { id: WS }, headers: { 'x-workspace-id': 'ignored' } }),
      ),
    );
    expect(resolve).toHaveBeenCalledWith(principal, DEV_AUTH_USER, WS);
  });

  it('rejects repeated workspace headers', async () => {
    const { guard, request } = setup();
    const error = await errorOf(
      guard.canActivate(
        contextFor(
          'write',
          request({ headers: { 'x-workspace-id': [WS, WS] as unknown as string } }),
        ),
      ),
    );
    expect(error.code).toBe('BAD_REQUEST');
  });

  describe('MFA policy', () => {
    it('refuses an aal1 session in a workspace that requires MFA', async () => {
      const { guard, request } = setup('OWNER', true);
      const error = await errorOf(guard.canActivate(contextFor('write', request())));
      expect(error.code).toBe('MFA_REQUIRED');
    });

    it('checks MFA before the permission, so a viewer also learns to enrol', async () => {
      const { guard, request } = setup('VIEWER', true);
      const error = await errorOf(guard.canActivate(contextFor('write', request())));
      expect(error.code).toBe('MFA_REQUIRED');
    });

    it('lets aal2 sessions and the dev bypass through', async () => {
      const { guard, request } = setup('EDITOR', true);
      await expect(
        guard.canActivate(
          contextFor('write', request({ principal: { ...principal, aal: 'aal2' } })),
        ),
      ).resolves.toBe(true);
      await expect(
        guard.canActivate(
          contextFor(
            'write',
            request({ principal: { ...principal, aal: null, isDevBypass: true } }),
          ),
        ),
      ).resolves.toBe(true);
    });

    it('does not apply to authenticated-only routes', async () => {
      const { guard, request, resolve } = setup('EDITOR', true);
      await expect(guard.canActivate(contextFor('mine', request()))).resolves.toBe(
        true,
      );
      expect(resolve).not.toHaveBeenCalled();
    });
  });
});
