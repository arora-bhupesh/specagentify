import { Prisma } from '@specagentify/database';

/**
 * Models that belong to a workspace. Every query on them must be scoped by
 * `workspaceId` (02 §3). Later stories add their tenant-owned models here.
 */
export const TENANT_MODELS: ReadonlySet<string> = new Set([
  'Project',
  'ProjectEnvironment',
  'Operation',
  'Tool',
  'ImportPreview',
  'SpecImport',
  'UpstreamAuthProfile',
  'UpstreamOAuthState',
  'OAuthAuthorizationRequest',
  'ToolInvocation',
  'Toolset',
  'ToolsetTool',
  'Policy',
  'Hook',
  'WorkspaceInvite',
  'Notification',
  'EnrichmentProposal',
  'EvalSuite',
  'EvalRun',
  'EvalTaskResult',
]);

/** Thrown when a query on a tenant model is not scoped to a workspace. */
export class TenantScopeError extends Error {
  constructor(model: string, operation: string, problem: string) {
    super(`Tenant guard: ${model}.${operation} ${problem}`);
    this.name = 'TenantScopeError';
  }
}

const WHERE_OPERATIONS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
  'delete',
  'deleteMany',
  'count',
  'aggregate',
  'groupBy',
]);

const CREATE_OPERATIONS = new Set(['create', 'createMany', 'createManyAndReturn']);
const UPDATE_OPERATIONS = new Set(['update', 'updateMany', 'updateManyAndReturn']);

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWorkspaceIdFilter(value: unknown): boolean {
  if (typeof value === 'string') return value.length > 0;
  if (!isObject(value)) return false;
  if (typeof value.equals === 'string') return true;
  return (
    Array.isArray(value.in) &&
    value.in.length > 0 &&
    value.in.every((id) => typeof id === 'string')
  );
}

/**
 * True when `where` pins the workspace: directly, through a compound unique
 * key (`workspaceId_slug`), or inside an `AND`. `OR`/`NOT` don't count.
 */
export function hasWorkspaceScope(where: unknown): boolean {
  if (!isObject(where)) return false;
  if (isWorkspaceIdFilter(where.workspaceId)) return true;
  for (const [key, value] of Object.entries(where)) {
    if (
      key !== 'workspaceId' &&
      key.split('_').includes('workspaceId') &&
      isObject(value) &&
      isWorkspaceIdFilter(value.workspaceId)
    ) {
      return true;
    }
  }
  const and = where.AND;
  if (Array.isArray(and)) return and.some(hasWorkspaceScope);
  return hasWorkspaceScope(and);
}

function hasWorkspaceOnCreate(data: unknown): boolean {
  if (!isObject(data)) return false;
  if (typeof data.workspaceId === 'string' && data.workspaceId.length > 0) return true;
  const workspace = data.workspace;
  return (
    isObject(workspace) &&
    isObject(workspace.connect) &&
    typeof workspace.connect.id === 'string'
  );
}

function movesTenant(data: unknown): boolean {
  return isObject(data) && ('workspaceId' in data || 'workspace' in data);
}

/** Throws `TenantScopeError` when a tenant-model query escapes its workspace. */
export function assertTenantScoped(
  model: string,
  operation: string,
  args: unknown,
): void {
  if (!TENANT_MODELS.has(model)) return;
  const input = isObject(args) ? args : {};

  if (WHERE_OPERATIONS.has(operation) && !hasWorkspaceScope(input.where)) {
    throw new TenantScopeError(model, operation, 'is missing where.workspaceId');
  }

  if (CREATE_OPERATIONS.has(operation)) {
    const rows = Array.isArray(input.data) ? input.data : [input.data];
    if (rows.length === 0 || !rows.every(hasWorkspaceOnCreate)) {
      throw new TenantScopeError(model, operation, 'is missing data.workspaceId');
    }
  }

  if (operation === 'upsert') {
    if (!hasWorkspaceOnCreate(input.create)) {
      throw new TenantScopeError(model, operation, 'is missing create.workspaceId');
    }
    if (movesTenant(input.update)) {
      throw new TenantScopeError(model, operation, 'must not change workspaceId');
    }
  }

  if (UPDATE_OPERATIONS.has(operation) && movesTenant(input.data)) {
    throw new TenantScopeError(model, operation, 'must not change workspaceId');
  }
}

/**
 * Prisma client extension enforcing workspace scoping on tenant models. It
 * throws in every environment: an unscoped query is a bug, never a fallback.
 */
export const tenantGuardExtension = Prisma.defineExtension({
  name: 'tenant-guard',
  query: {
    $allModels: {
      $allOperations({ model, operation, args, query }) {
        assertTenantScoped(model, operation, args);
        return query(args);
      },
    },
  },
});
