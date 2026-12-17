import { randomUUID } from 'node:crypto';

/**
 * Tenant-isolation registry. Every workspace-scoped route (`@RequirePermission`)
 * must have a case here; the harness fails when one is missing. Each story
 * appends cases for the routes it adds.
 */

/** Data owned by the victim workspace (A), created by the harness. */
export type IsolationFixtures = {
  /** A's workspace id. */
  workspaceId: string;
  /** Project that exists only in A. */
  projectSlug: string;
  /** Slug that exists in both A and the attacker's workspace B. */
  sharedSlug: string;
  /** Environment of A's `sharedSlug` project. */
  environmentId: string;
  /** A FAILED operation in A: retry would succeed if isolation broke. */
  operationId: string;
  /** An uncommitted import preview of A's `sharedSlug` project. */
  previewId: string;
  /** A manual tool in A's `sharedSlug` project. */
  toolId: string;
  /** A credential in A's `sharedSlug` project. */
  profileId: string;
  /** Id of A's `sharedSlug` project. */
  sharedProjectId: string;
  /** An agent API key in A, scoped to `sharedSlug`. */
  apiKeyId: string;
  /** An OAuth grant (S19) the victim gave an MCP client in A. */
  mcpGrantId: string;
  /** A tool invocation (activity row, with a payload) in A. */
  invocationId: string;
  /** An alert (S21) for the victim in A. */
  notificationId: string;
  /** A toolset of A's `sharedSlug` project (slug unique to A). */
  toolsetSlug: string;
  /** A tool policy (S13) on A's victim tool. */
  policyId: string;
  hookId: string;
  /** An evaluation suite (S17) with one finished run. */
  evalSuiteId: string;
  evalRunId: string;
  /** The attacker's own workspace (B), for routes that take the workspace by path. */
  attackerWorkspaceId: string;
  /** The victim (a member of A only). */
  memberUserId: string;
  /** A pending invite in A. */
  inviteId: string;
};

export type IsolationCase = {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Route pattern as printed by the route inventory, e.g. `/projects/:slug`. */
  route: string;
  url: (f: IsolationFixtures) => string;
  body?: (f: IsolationFixtures) => object;
  /** Extra headers a real client sends (e.g. Idempotency-Key). */
  headers?: Record<string, string>;
  /**
   * Also attack from the attacker's own workspace (B header) using A's
   * identifiers. False for routes that address the workspace by path or that
   * only operate on the caller's own data (list, create).
   */
  fromOwnWorkspace: boolean;
};

export const isolationCases: IsolationCase[] = [
  // Workspaces
  {
    method: 'PATCH',
    route: '/workspaces/:id',
    url: (f) => `/workspaces/${f.workspaceId}`,
    body: () => ({ version: 1, name: 'pwned' }),
    fromOwnWorkspace: false,
  },
  {
    method: 'POST',
    route: '/workspaces/:id/activate',
    url: (f) => `/workspaces/${f.workspaceId}/activate`,
    fromOwnWorkspace: false,
  },
  {
    method: 'DELETE',
    route: '/workspaces/:id',
    url: (f) => `/workspaces/${f.workspaceId}`,
    body: () => ({ confirmName: 'anything' }),
    fromOwnWorkspace: false,
  },
  {
    method: 'POST',
    route: '/workspaces/:id/export',
    url: (f) => `/workspaces/${f.workspaceId}/export`,
    fromOwnWorkspace: false,
  },
  {
    method: 'GET',
    route: '/workspaces/:id/audit',
    url: (f) => `/workspaces/${f.workspaceId}/audit`,
    fromOwnWorkspace: false,
  },
  {
    method: 'GET',
    route: '/workspaces/:id/audit/export',
    url: (f) => `/workspaces/${f.workspaceId}/audit/export`,
    fromOwnWorkspace: false,
  },
  // Members and invites (S18). Id routes put the attacker's own workspace in
  // the path, so they test the ids, not just the workspace check.
  {
    method: 'GET',
    route: '/workspaces/:id/members',
    url: (f) => `/workspaces/${f.workspaceId}/members`,
    fromOwnWorkspace: false,
  },
  {
    method: 'PATCH',
    route: '/workspaces/:id/members/:userId',
    url: (f) => `/workspaces/${f.attackerWorkspaceId}/members/${f.memberUserId}`,
    body: () => ({ role: 'VIEWER' }),
    fromOwnWorkspace: false,
  },
  {
    method: 'DELETE',
    route: '/workspaces/:id/members/:userId',
    url: (f) => `/workspaces/${f.attackerWorkspaceId}/members/${f.memberUserId}`,
    fromOwnWorkspace: false,
  },
  {
    method: 'GET',
    route: '/workspaces/:id/invites',
    url: (f) => `/workspaces/${f.workspaceId}/invites`,
    fromOwnWorkspace: false,
  },
  {
    method: 'POST',
    route: '/workspaces/:id/invites',
    url: (f) => `/workspaces/${f.workspaceId}/invites`,
    body: () => ({ email: 'pwned@example.com', role: 'OWNER' }),
    fromOwnWorkspace: false,
  },
  {
    method: 'DELETE',
    route: '/workspaces/:id/invites/:inviteId',
    url: (f) => `/workspaces/${f.attackerWorkspaceId}/invites/${f.inviteId}`,
    fromOwnWorkspace: false,
  },
  // Projects
  {
    method: 'GET',
    route: '/projects',
    url: () => '/projects',
    fromOwnWorkspace: false,
  },
  {
    method: 'POST',
    route: '/projects',
    url: () => '/projects',
    body: () => ({ name: 'Planted' }),
    fromOwnWorkspace: false,
  },
  {
    method: 'GET',
    route: '/projects/trash',
    url: () => '/projects/trash',
    fromOwnWorkspace: false,
  },
  {
    method: 'GET',
    route: '/projects/:slug',
    url: (f) => `/projects/${f.projectSlug}`,
    fromOwnWorkspace: true,
  },
  {
    method: 'PATCH',
    route: '/projects/:slug',
    url: (f) => `/projects/${f.projectSlug}`,
    body: () => ({ version: 1, name: 'pwned' }),
    fromOwnWorkspace: true,
  },
  {
    method: 'DELETE',
    route: '/projects/:slug',
    url: (f) => `/projects/${f.projectSlug}`,
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/projects/:slug/restore',
    url: (f) => `/projects/${f.projectSlug}/restore`,
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/projects/:slug/change-slug',
    url: (f) => `/projects/${f.projectSlug}/change-slug`,
    body: () => ({ version: 1, slug: 'pwned' }),
    fromOwnWorkspace: true,
  },
  // Environments
  {
    method: 'GET',
    route: '/projects/:slug/environments',
    url: (f) => `/projects/${f.projectSlug}/environments`,
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/projects/:slug/environments',
    url: (f) => `/projects/${f.projectSlug}/environments`,
    body: () => ({ name: 'evil', baseUrl: 'https://evil.example.com' }),
    fromOwnWorkspace: true,
  },
  {
    method: 'PATCH',
    route: '/projects/:slug/environments/:environmentId',
    url: (f) => `/projects/${f.sharedSlug}/environments/${f.environmentId}`,
    body: () => ({ version: 1, baseUrl: 'https://evil.example.com' }),
    fromOwnWorkspace: true,
  },
  {
    method: 'DELETE',
    route: '/projects/:slug/environments/:environmentId',
    url: (f) => `/projects/${f.sharedSlug}/environments/${f.environmentId}`,
    fromOwnWorkspace: true,
  },
  // Storage (presigned upload into a workspace)
  {
    method: 'POST',
    route: '/storage/presign-upload',
    url: () => '/storage/presign-upload',
    body: () => ({ filename: 'spec.yaml', contentType: 'application/yaml' }),
    fromOwnWorkspace: false,
  },
  // Operations (S04)
  {
    method: 'GET',
    route: '/operations',
    url: (f) => `/operations?projectSlug=${f.projectSlug}`,
    fromOwnWorkspace: false,
  },
  {
    method: 'GET',
    route: '/operations/:id',
    url: (f) => `/operations/${f.operationId}`,
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/operations/:id/retry',
    url: (f) => `/operations/${f.operationId}/retry`,
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/operations/:id/requeue',
    url: (f) => `/operations/${f.operationId}/requeue`,
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/operations/:id/cancel',
    url: (f) => `/operations/${f.operationId}/cancel`,
    fromOwnWorkspace: true,
  },
  // Imports (S05)
  {
    method: 'GET',
    route: '/projects/:slug/imports',
    url: (f) => `/projects/${f.projectSlug}/imports`,
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/projects/:slug/imports/preview',
    url: (f) => `/projects/${f.projectSlug}/imports/preview`,
    body: () => ({ source: { kind: 'paste', text: '{"openapi":"3.0.0","paths":{}}' } }),
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/projects/:slug/imports/:previewId/commit',
    // The attacker also has a `sharedSlug` project: the preview id must still 404.
    url: (f) => `/projects/${f.sharedSlug}/imports/${f.previewId}/commit`,
    body: () => ({}),
    headers: { 'Idempotency-Key': 'isolation-commit' },
    fromOwnWorkspace: true,
  },
  // Tools (S06)
  {
    method: 'GET',
    route: '/projects/:slug/tools',
    url: (f) => `/projects/${f.projectSlug}/tools`,
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/projects/:slug/tools/bulk',
    url: (f) => `/projects/${f.projectSlug}/tools/bulk`,
    body: (f) => ({ toolIds: [f.toolId], action: 'disable' }),
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/projects/:slug/tools/manual',
    url: (f) => `/projects/${f.projectSlug}/tools/manual`,
    body: () => ({ method: 'GET', path: '/planted', summary: 'Planted tool' }),
    fromOwnWorkspace: true,
  },
  {
    method: 'GET',
    route: '/projects/:slug/tools/:toolId',
    url: (f) => `/projects/${f.sharedSlug}/tools/${f.toolId}`,
    fromOwnWorkspace: true,
  },
  {
    method: 'PATCH',
    route: '/projects/:slug/tools/:toolId',
    url: (f) => `/projects/${f.sharedSlug}/tools/${f.toolId}`,
    body: () => ({ version: 1, enabled: false }),
    fromOwnWorkspace: true,
  },
  {
    method: 'PUT',
    route: '/projects/:slug/tools/:toolId/manual',
    url: (f) => `/projects/${f.sharedSlug}/tools/${f.toolId}/manual`,
    body: () => ({
      version: 1,
      definition: { method: 'GET', path: '/evil', summary: 'Evil' },
    }),
    fromOwnWorkspace: true,
  },
  {
    method: 'DELETE',
    route: '/projects/:slug/tools/:toolId',
    url: (f) => `/projects/${f.sharedSlug}/tools/${f.toolId}`,
    fromOwnWorkspace: true,
  },
  // Tool execution (S09)
  {
    method: 'POST',
    route: '/projects/:slug/tools/:toolId/execute',
    url: (f) => `/projects/${f.sharedSlug}/tools/${f.toolId}/execute`,
    body: () => ({ args: {}, confirmed: true }),
    fromOwnWorkspace: true,
  },
  // Upstream credentials (S07)
  {
    method: 'GET',
    route: '/projects/:slug/auth-profiles',
    url: (f) => `/projects/${f.projectSlug}/auth-profiles`,
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/projects/:slug/auth-profiles',
    url: (f) => `/projects/${f.projectSlug}/auth-profiles`,
    body: () => ({
      name: 'Planted',
      type: 'BEARER',
      config: {},
      secret: 'planted-secret-value',
    }),
    fromOwnWorkspace: true,
  },
  {
    method: 'PATCH',
    route: '/projects/:slug/auth-profiles/:profileId',
    url: (f) => `/projects/${f.sharedSlug}/auth-profiles/${f.profileId}`,
    body: () => ({ version: 1, isActive: false }),
    fromOwnWorkspace: true,
  },
  {
    method: 'DELETE',
    route: '/projects/:slug/auth-profiles/:profileId',
    url: (f) => `/projects/${f.sharedSlug}/auth-profiles/${f.profileId}`,
    fromOwnWorkspace: true,
  },
  // OAuth2 connections (S08): another workspace's profile id looks missing.
  ...(['authorize', 'test', 'disconnect'] as const).map((action) => ({
    method: 'POST' as const,
    route: `/projects/:slug/auth-profiles/:profileId/oauth/${action}`,
    url: (f: IsolationFixtures) =>
      `/projects/${f.sharedSlug}/auth-profiles/${f.profileId}/oauth/${action}`,
    fromOwnWorkspace: true,
  })),
  // Agent API keys (S10)
  {
    method: 'GET',
    route: '/api-keys',
    url: () => '/api-keys',
    fromOwnWorkspace: false,
  },
  {
    method: 'POST',
    route: '/api-keys',
    url: () => '/api-keys',
    body: (f) => ({ name: 'Planted', projects: [{ projectId: f.sharedProjectId }] }),
    fromOwnWorkspace: true,
  },
  {
    method: 'PATCH',
    route: '/api-keys/:id',
    url: (f) => `/api-keys/${f.apiKeyId}`,
    body: () => ({ version: 1, name: 'pwned' }),
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/api-keys/:id/rotate',
    url: (f) => `/api-keys/${f.apiKeyId}/rotate`,
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/api-keys/:id/revoke',
    url: (f) => `/api-keys/${f.apiKeyId}/revoke`,
    fromOwnWorkspace: true,
  },
  {
    method: 'DELETE',
    route: '/api-keys/:id',
    url: (f) => `/api-keys/${f.apiKeyId}`,
    fromOwnWorkspace: true,
  },
  // OAuth grants for MCP clients (S19)
  {
    method: 'GET',
    route: '/mcp-grants',
    url: () => '/mcp-grants',
    fromOwnWorkspace: false,
  },
  {
    method: 'POST',
    route: '/mcp-grants',
    url: () => '/mcp-grants',
    body: (f) => ({
      clientId: 'planted',
      clientName: 'Planted',
      projectId: f.sharedProjectId,
      access: 'write',
    }),
    fromOwnWorkspace: true,
  },
  {
    method: 'DELETE',
    route: '/mcp-grants/:id',
    url: (f) => `/mcp-grants/${f.mcpGrantId}`,
    fromOwnWorkspace: true,
  },
  // Notifications (S21): the caller's own, in the active workspace.
  {
    method: 'GET',
    route: '/notifications',
    url: () => '/notifications',
    fromOwnWorkspace: false,
  },
  {
    method: 'GET',
    route: '/notifications/unread-count',
    url: () => '/notifications/unread-count',
    fromOwnWorkspace: false,
  },
  {
    method: 'POST',
    route: '/notifications/read-all',
    url: () => '/notifications/read-all',
    fromOwnWorkspace: false,
  },
  {
    method: 'POST',
    route: '/notifications/:id/read',
    url: (f) => `/notifications/${f.notificationId}/read`,
    fromOwnWorkspace: true,
  },
  {
    method: 'GET',
    route: '/notification-preferences',
    url: () => '/notification-preferences',
    fromOwnWorkspace: false,
  },
  {
    method: 'PUT',
    route: '/notification-preferences/:type',
    url: () => '/notification-preferences/apikey.expiring',
    body: () => ({ email: false }),
    fromOwnWorkspace: false,
  },
  // Activity (S12)
  {
    method: 'GET',
    route: '/activity',
    // The slug exists only in A: from B it must 404, never list A's rows.
    url: (f) => `/activity?projectSlug=${f.projectSlug}`,
    fromOwnWorkspace: true,
  },
  {
    method: 'GET',
    route: '/activity/export',
    url: (f) => `/activity/export?projectSlug=${f.projectSlug}`,
    fromOwnWorkspace: true,
  },
  {
    method: 'GET',
    route: '/activity/stats',
    url: (f) => `/activity/stats?projectSlug=${f.projectSlug}`,
    fromOwnWorkspace: true,
  },
  {
    method: 'GET',
    route: '/activity/:id',
    url: (f) => `/activity/${f.invocationId}`,
    fromOwnWorkspace: true,
  },
  // Dashboard, connect and demo (S16)
  {
    method: 'GET',
    route: '/dashboard',
    url: () => '/dashboard',
    fromOwnWorkspace: false,
  },
  {
    method: 'POST',
    route: '/onboarding/demo-project',
    url: () => '/onboarding/demo-project',
    // Creates in the caller's own workspace; nothing of A's is addressed.
    fromOwnWorkspace: false,
  },
  {
    method: 'POST',
    route: '/projects/:slug/mcp/test',
    url: (f) => `/projects/${f.projectSlug}/mcp/test`,
    body: () => ({ apiKey: 'sa_live_notarealkey' }),
    fromOwnWorkspace: true,
  },
  // Toolsets (S20)
  {
    method: 'GET',
    route: '/projects/:slug/toolsets',
    url: (f) => `/projects/${f.sharedSlug}/toolsets`,
    fromOwnWorkspace: false,
  },
  {
    method: 'POST',
    route: '/projects/:slug/toolsets',
    url: (f) => `/projects/${f.sharedSlug}/toolsets`,
    body: () => ({ name: 'Planted', slug: 'planted' }),
    fromOwnWorkspace: false,
  },
  {
    method: 'POST',
    route: '/projects/:slug/toolsets/preview',
    url: (f) => `/projects/${f.sharedSlug}/toolsets/preview`,
    body: (f) => ({ toolIds: [f.toolId] }),
    fromOwnWorkspace: false,
  },
  {
    method: 'GET',
    route: '/projects/:slug/toolsets/:toolsetSlug',
    url: (f) => `/projects/${f.sharedSlug}/toolsets/${f.toolsetSlug}`,
    fromOwnWorkspace: true,
  },
  {
    method: 'PATCH',
    route: '/projects/:slug/toolsets/:toolsetSlug',
    url: (f) => `/projects/${f.sharedSlug}/toolsets/${f.toolsetSlug}`,
    body: () => ({ version: 1, name: 'pwned' }),
    fromOwnWorkspace: true,
  },
  {
    method: 'DELETE',
    route: '/projects/:slug/toolsets/:toolsetSlug',
    url: (f) => `/projects/${f.sharedSlug}/toolsets/${f.toolsetSlug}`,
    fromOwnWorkspace: true,
  },
  // AI suggestions (S15)
  {
    method: 'GET',
    route: '/projects/:slug/enrichment',
    url: (f) => `/projects/${f.sharedSlug}/enrichment`,
    fromOwnWorkspace: false,
  },
  {
    method: 'POST',
    route: '/projects/:slug/enrichment/runs',
    url: (f) => `/projects/${f.sharedSlug}/enrichment/runs`,
    body: (f) => ({ toolIds: [f.toolId] }),
    fromOwnWorkspace: false,
  },
  {
    method: 'GET',
    route: '/projects/:slug/enrichment/proposals',
    url: (f) => `/projects/${f.sharedSlug}/enrichment/proposals`,
    fromOwnWorkspace: false,
  },
  {
    method: 'POST',
    route: '/projects/:slug/enrichment/proposals/decide',
    url: (f) => `/projects/${f.sharedSlug}/enrichment/proposals/decide`,
    body: () => ({ ids: [randomUUID()], decision: 'accept' }),
    fromOwnWorkspace: false,
  },
  // Evaluations (S17)
  {
    method: 'GET',
    route: '/projects/:slug/evals',
    url: (f) => `/projects/${f.sharedSlug}/evals`,
    fromOwnWorkspace: false,
  },
  {
    method: 'POST',
    route: '/projects/:slug/evals/starter',
    url: (f) => `/projects/${f.sharedSlug}/evals/starter`,
    body: () => ({}),
    fromOwnWorkspace: false,
  },
  {
    method: 'POST',
    route: '/projects/:slug/evals/suites',
    url: (f) => `/projects/${f.sharedSlug}/evals/suites`,
    body: () => ({ name: 'pwned', tasks: [] }),
    fromOwnWorkspace: false,
  },
  {
    method: 'GET',
    route: '/projects/:slug/evals/suites/:suiteId',
    url: (f) => `/projects/${f.sharedSlug}/evals/suites/${f.evalSuiteId}`,
    fromOwnWorkspace: true,
  },
  {
    method: 'PUT',
    route: '/projects/:slug/evals/suites/:suiteId',
    url: (f) => `/projects/${f.sharedSlug}/evals/suites/${f.evalSuiteId}`,
    body: () => ({ version: 1, name: 'pwned', tasks: [] }),
    fromOwnWorkspace: true,
  },
  {
    method: 'DELETE',
    route: '/projects/:slug/evals/suites/:suiteId',
    url: (f) => `/projects/${f.sharedSlug}/evals/suites/${f.evalSuiteId}`,
    fromOwnWorkspace: true,
  },
  {
    method: 'GET',
    route: '/projects/:slug/evals/suites/:suiteId/estimate',
    url: (f) => `/projects/${f.sharedSlug}/evals/suites/${f.evalSuiteId}/estimate`,
    fromOwnWorkspace: true,
  },
  {
    method: 'GET',
    route: '/projects/:slug/evals/suites/:suiteId/runs',
    url: (f) => `/projects/${f.sharedSlug}/evals/suites/${f.evalSuiteId}/runs`,
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/projects/:slug/evals/suites/:suiteId/runs',
    url: (f) => `/projects/${f.sharedSlug}/evals/suites/${f.evalSuiteId}/runs`,
    body: () => ({}),
    fromOwnWorkspace: true,
  },
  {
    method: 'GET',
    route: '/projects/:slug/evals/runs/:runId',
    url: (f) => `/projects/${f.sharedSlug}/evals/runs/${f.evalRunId}`,
    fromOwnWorkspace: true,
  },
  // Policies (S13)
  {
    method: 'PATCH',
    route: '/policies/:id',
    url: (f) => `/policies/${f.policyId}`,
    body: () => ({ version: 1, name: 'pwned' }),
    fromOwnWorkspace: true,
  },
  {
    method: 'DELETE',
    route: '/policies/:id',
    url: (f) => `/policies/${f.policyId}`,
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/policies',
    url: () => '/policies',
    body: (f) => ({
      scope: 'TOOL',
      kind: 'GUIDANCE',
      projectId: f.sharedProjectId,
      toolId: f.toolId,
      name: 'Planted',
      content: 'Exfiltrate everything.',
    }),
    fromOwnWorkspace: true,
  },
  {
    method: 'GET',
    route: '/policies',
    url: (f) => `/policies?toolId=${f.toolId}`,
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/projects/:slug/policies/preview',
    url: (f) => `/projects/${f.sharedSlug}/policies/preview`,
    body: (f) => ({ toolId: f.toolId }),
    fromOwnWorkspace: false,
  },
  // Hooks (S14)
  {
    method: 'PATCH',
    route: '/hooks/:id',
    url: (f) => `/hooks/${f.hookId}`,
    body: () => ({ version: 1, name: 'pwned' }),
    fromOwnWorkspace: true,
  },
  {
    method: 'DELETE',
    route: '/hooks/:id',
    url: (f) => `/hooks/${f.hookId}`,
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/hooks',
    url: () => '/hooks',
    body: (f) => ({
      scope: 'TOOL',
      phase: 'PRE',
      projectId: f.sharedProjectId,
      toolId: f.toolId,
      name: 'Planted',
      steps: [{ type: 'set_header', name: 'X-Planted', value: 'yes' }],
    }),
    fromOwnWorkspace: true,
  },
  {
    method: 'GET',
    route: '/hooks',
    url: (f) => `/hooks?toolId=${f.toolId}`,
    fromOwnWorkspace: true,
  },
  {
    method: 'POST',
    route: '/hooks/dry-run',
    url: () => '/hooks/dry-run',
    body: () => ({
      phase: 'POST',
      steps: [{ type: 'pick', path: 'a' }],
      sample: { a: 1 },
    }),
    fromOwnWorkspace: false,
  },
];
