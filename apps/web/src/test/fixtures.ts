import {
  type Permission,
  permissionsFor,
  type ProjectDetail,
  type Session,
  type WorkspaceRole,
  type WorkspaceView,
} from '@specagentify/shared';

export const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
export const OTHER_WORKSPACE_ID = '22222222-2222-4222-8222-222222222222';

export function workspaceView(
  role: WorkspaceRole = 'OWNER',
  overrides: Partial<WorkspaceView> = {},
): WorkspaceView {
  return {
    id: WORKSPACE_ID,
    name: 'Acme',
    slug: 'acme-1234',
    personal: true,
    role,
    permissions: permissionsFor(role) as Permission[],
    settings: { requireMfa: false, aiEnrichment: false, aiLiveEvals: false },
    version: 1,
    createdAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

export function session(role: WorkspaceRole = 'OWNER'): Session {
  return {
    user: {
      id: '00000000-0000-4000-8000-000000000001',
      email: 'ada@example.com',
      displayName: 'Ada Lovelace',
      avatarUrl: null,
    },
    workspaces: [
      workspaceView(role),
      workspaceView('VIEWER', {
        id: OTHER_WORKSPACE_ID,
        name: 'Partner Co',
        personal: false,
      }),
    ],
    defaultWorkspaceId: WORKSPACE_ID,
    aal: 'aal1',
    aiProvider: null,
  };
}

export function projectDetail(overrides: Partial<ProjectDetail> = {}): ProjectDetail {
  const env = {
    id: '33333333-3333-4333-8333-333333333333',
    name: 'production',
    baseUrl: 'https://petstore.example.com/v1',
    extraAllowedHosts: [],
    isDefault: true,
    version: 1,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  };
  return {
    id: '44444444-4444-4444-8444-444444444444',
    slug: 'petstore-api',
    name: 'Petstore API',
    description: 'Pets',
    toolNamePrefix: true,
    settings: {
      requestTimeoutMs: 30_000,
      maxConcurrentCalls: 10,
      activityRetentionDays: 30,
      logPayloads: false,
      payloadCapKb: 64,
      redactPaths: [],
      encryptPayloads: false,
      autoAcceptEnrichment: 'descriptions',
    },
    version: 1,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    deletedAt: null,
    restorableUntil: null,
    defaultEnvironment: env,
    environmentCount: 1,
    environments: [env],
    ...overrides,
  };
}
