import { Controller, Get } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { listRoutes, type RouteAccessKind } from '../../src/authz/route-inventory';
import { createTestApp } from './test-app';

function describeAccess(access: RouteAccessKind): string {
  if (access === null) return 'UNGUARDED';
  if (access === 'public') return 'public';
  if (access.kind === 'authenticated') return 'authenticated';
  if (access.kind === 'apiKey') return 'api-key';
  return access.workspaceParam
    ? `${access.permission} (workspace from :${access.workspaceParam})`
    : access.permission;
}

@Controller('test-forgotten')
class ForgottenController {
  @Get()
  oops() {
    return { leaked: true };
  }
}

describe('Route inventory', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('guards every route with @Public, @Authenticated or @RequirePermission', () => {
    const offenders = listRoutes(app).filter((r) => r.access === null || r.conflicting);
    expect(offenders).toEqual([]);
  });

  // Who may call what is a security decision. Adding or changing a route
  // means updating this table on purpose (and the tenant-isolation registry).
  it('matches the reviewed access table', () => {
    expect(
      listRoutes(app).map(
        (r) => `${r.method.padEnd(6)} ${r.path} → ${describeAccess(r.access)}`,
      ),
    ).toEqual([
      'GET    /.well-known/oauth-protected-resource/mcp/:projectSlug → public',
      'GET    /.well-known/oauth-protected-resource/mcp/:projectSlug/:toolsetSlug → public',
      'GET    /activity → activity:read',
      'GET    /activity/:id → activity:read',
      'GET    /activity/export → activity:read',
      'GET    /activity/stats → activity:read',
      'GET    /agent/whoami → api-key',
      'GET    /api-keys → apikeys:manage:own',
      'POST   /api-keys → apikeys:manage:own',
      'DELETE /api-keys/:id → apikeys:manage:own',
      'PATCH  /api-keys/:id → apikeys:manage:own',
      'POST   /api-keys/:id/revoke → apikeys:manage:own',
      'POST   /api-keys/:id/rotate → apikeys:manage:own',
      'GET    /auth/me → authenticated',
      'GET    /auth/security-events → authenticated',
      'GET    /dashboard → workspace:read',
      'GET    /demo-upstream/books → public',
      'GET    /demo-upstream/books/:bookId → public',
      'GET    /demo-upstream/openapi.json → public',
      'POST   /demo-upstream/orders → public',
      'GET    /demo-upstream/orders/:orderId → public',
      'GET    /health/live → public',
      'GET    /health/ready → public',
      'GET    /hooks → workspace:read',
      'POST   /hooks → hooks:write',
      'DELETE /hooks/:id → hooks:write',
      'PATCH  /hooks/:id → hooks:write',
      'POST   /hooks/dry-run → workspace:read',
      'POST   /invites/accept → authenticated',
      'POST   /invites/lookup → authenticated',
      'GET    /mcp-grants → apikeys:manage:own',
      'POST   /mcp-grants → apikeys:manage:own',
      'DELETE /mcp-grants/:id → apikeys:manage:own',
      'DELETE /mcp/:projectSlug → api-key',
      'GET    /mcp/:projectSlug → api-key',
      'POST   /mcp/:projectSlug → api-key',
      'DELETE /mcp/:projectSlug/:toolsetSlug → api-key',
      'GET    /mcp/:projectSlug/:toolsetSlug → api-key',
      'POST   /mcp/:projectSlug/:toolsetSlug → api-key',
      'GET    /notification-preferences → workspace:read',
      'PUT    /notification-preferences/:type → workspace:read',
      'GET    /notifications → workspace:read',
      'POST   /notifications/:id/read → workspace:read',
      'POST   /notifications/read-all → workspace:read',
      'GET    /notifications/unread-count → workspace:read',
      'POST   /oauth/complete → authenticated',
      'GET    /oauth/redirect-uri → authenticated',
      'POST   /onboarding/demo-project → projects:write',
      'GET    /operations → workspace:read',
      'GET    /operations/:id → workspace:read',
      'POST   /operations/:id/cancel → import:run',
      'POST   /operations/:id/requeue → operations:manage',
      'POST   /operations/:id/retry → import:run',
      'GET    /policies → workspace:read',
      'POST   /policies → policies:write',
      'DELETE /policies/:id → policies:write',
      'PATCH  /policies/:id → policies:write',
      'GET    /projects → workspace:read',
      'POST   /projects → projects:write',
      'DELETE /projects/:slug → projects:write',
      'GET    /projects/:slug → workspace:read',
      'PATCH  /projects/:slug → projects:write',
      'GET    /projects/:slug/auth-profiles → workspace:read',
      'POST   /projects/:slug/auth-profiles → credentials:write',
      'DELETE /projects/:slug/auth-profiles/:profileId → credentials:write',
      'PATCH  /projects/:slug/auth-profiles/:profileId → credentials:write',
      'POST   /projects/:slug/auth-profiles/:profileId/oauth/authorize → credentials:write',
      'POST   /projects/:slug/auth-profiles/:profileId/oauth/disconnect → credentials:write',
      'POST   /projects/:slug/auth-profiles/:profileId/oauth/test → credentials:write',
      'POST   /projects/:slug/change-slug → projects:write',
      'GET    /projects/:slug/enrichment → workspace:read',
      'GET    /projects/:slug/enrichment/proposals → workspace:read',
      'POST   /projects/:slug/enrichment/proposals/decide → tools:write',
      'POST   /projects/:slug/enrichment/runs → tools:write',
      'GET    /projects/:slug/environments → workspace:read',
      'POST   /projects/:slug/environments → projects:write',
      'DELETE /projects/:slug/environments/:environmentId → projects:write',
      'PATCH  /projects/:slug/environments/:environmentId → projects:write',
      'GET    /projects/:slug/evals → workspace:read',
      'GET    /projects/:slug/evals/runs/:runId → workspace:read',
      'POST   /projects/:slug/evals/starter → tools:write',
      'POST   /projects/:slug/evals/suites → tools:write',
      'DELETE /projects/:slug/evals/suites/:suiteId → tools:write',
      'GET    /projects/:slug/evals/suites/:suiteId → workspace:read',
      'PUT    /projects/:slug/evals/suites/:suiteId → tools:write',
      'GET    /projects/:slug/evals/suites/:suiteId/estimate → workspace:read',
      'GET    /projects/:slug/evals/suites/:suiteId/runs → workspace:read',
      'POST   /projects/:slug/evals/suites/:suiteId/runs → tools:write',
      'GET    /projects/:slug/imports → workspace:read',
      'POST   /projects/:slug/imports/:previewId/commit → import:run',
      'POST   /projects/:slug/imports/preview → import:run',
      'POST   /projects/:slug/mcp/test → workspace:read',
      'POST   /projects/:slug/policies/preview → workspace:read',
      'POST   /projects/:slug/restore → projects:write',
      'GET    /projects/:slug/tools → workspace:read',
      'DELETE /projects/:slug/tools/:toolId → tools:write',
      'GET    /projects/:slug/tools/:toolId → workspace:read',
      'PATCH  /projects/:slug/tools/:toolId → tools:write',
      'POST   /projects/:slug/tools/:toolId/execute → tools:write',
      'PUT    /projects/:slug/tools/:toolId/manual → tools:write',
      'POST   /projects/:slug/tools/bulk → tools:write',
      'POST   /projects/:slug/tools/manual → tools:write',
      'GET    /projects/:slug/toolsets → workspace:read',
      'POST   /projects/:slug/toolsets → tools:write',
      'DELETE /projects/:slug/toolsets/:toolsetSlug → tools:write',
      'GET    /projects/:slug/toolsets/:toolsetSlug → workspace:read',
      'PATCH  /projects/:slug/toolsets/:toolsetSlug → tools:write',
      'POST   /projects/:slug/toolsets/preview → workspace:read',
      'GET    /projects/trash → workspace:read',
      'POST   /storage/presign-upload → import:run',
      'GET    /workspaces → authenticated',
      'POST   /workspaces → authenticated',
      'DELETE /workspaces/:id → workspace:manage (workspace from :id)',
      'PATCH  /workspaces/:id → workspace:manage (workspace from :id)',
      'POST   /workspaces/:id/activate → workspace:read (workspace from :id)',
      'GET    /workspaces/:id/audit → audit:read (workspace from :id)',
      'GET    /workspaces/:id/audit/export → audit:read (workspace from :id)',
      'POST   /workspaces/:id/export → workspace:manage (workspace from :id)',
      'GET    /workspaces/:id/invites → members:manage (workspace from :id)',
      'POST   /workspaces/:id/invites → members:manage (workspace from :id)',
      'DELETE /workspaces/:id/invites/:inviteId → members:manage (workspace from :id)',
      'GET    /workspaces/:id/members → workspace:read (workspace from :id)',
      'DELETE /workspaces/:id/members/:userId → workspace:read (workspace from :id)',
      'PATCH  /workspaces/:id/members/:userId → members:manage (workspace from :id)',
    ]);
  });

  describe('with a route that forgot its decorator', () => {
    let leaky: NestExpressApplication;

    beforeAll(async () => {
      leaky = await createTestApp([ForgottenController]);
    });

    afterAll(async () => {
      await leaky.close();
    });

    it('is reported by the inventory', () => {
      expect(
        listRoutes(leaky)
          .filter((r) => r.access === null)
          .map((r) => `${r.method} ${r.path}`),
      ).toEqual(['GET /test-forgotten']);
    });

    it('is refused at runtime (deny by default)', async () => {
      const res = await request(leaky.getHttpServer())
        .get('/api/test-forgotten')
        .expect(403);
      expect(res.body.code).toBe('FORBIDDEN');
    });
  });
});
