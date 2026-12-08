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
};

export type IsolationCase = {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Route pattern as printed by the route inventory, e.g. `/projects/:slug`. */
  route: string;
  url: (f: IsolationFixtures) => string;
  body?: (f: IsolationFixtures) => object;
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
];
