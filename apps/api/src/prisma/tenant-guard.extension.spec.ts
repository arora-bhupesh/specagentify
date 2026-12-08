import {
  assertTenantScoped,
  hasWorkspaceScope,
  TenantScopeError,
} from './tenant-guard.extension';

const WS = '11111111-1111-4111-8111-111111111111';

describe('hasWorkspaceScope', () => {
  it.each([
    [{ workspaceId: WS }],
    [{ workspaceId: { equals: WS } }],
    [{ workspaceId: { in: [WS] } }],
    [{ workspaceId_slug: { workspaceId: WS, slug: 'x' } }],
    [{ id_workspaceId: { id: 'p', workspaceId: WS } }],
    [{ AND: [{ name: 'x' }, { workspaceId: WS }] }],
    [{ AND: { workspaceId: WS } }],
  ])('accepts %j', (where) => {
    expect(hasWorkspaceScope(where)).toBe(true);
  });

  it.each([
    [undefined],
    [{}],
    [{ id: 'p' }],
    [{ workspaceId: '' }],
    [{ workspaceId: { not: WS } }],
    [{ workspaceId: { in: [] } }],
    [{ OR: [{ workspaceId: WS }, { id: 'p' }] }],
    [{ NOT: { workspaceId: WS } }],
    [{ project: { workspaceId: WS } }],
    [{ AND: [{ id: 'p' }] }],
  ])('rejects %j', (where) => {
    expect(hasWorkspaceScope(where)).toBe(false);
  });
});

describe('assertTenantScoped', () => {
  it('ignores models that are not tenant-owned', () => {
    expect(() => assertTenantScoped('User', 'findMany', {})).not.toThrow();
    expect(() =>
      assertTenantScoped('Workspace', 'update', { where: { id: 'x' } }),
    ).not.toThrow();
  });

  it.each([
    'findMany',
    'findFirst',
    'findUnique',
    'count',
    'updateMany',
    'deleteMany',
    'delete',
  ])('requires where.workspaceId for Project.%s', (operation) => {
    expect(() =>
      assertTenantScoped('Project', operation, { where: { id: 'p' } }),
    ).toThrow(TenantScopeError);
    expect(() =>
      assertTenantScoped('Project', operation, { where: { id: 'p', workspaceId: WS } }),
    ).not.toThrow();
  });

  it('treats a missing args object as unscoped', () => {
    expect(() => assertTenantScoped('ProjectEnvironment', 'count', undefined)).toThrow(
      /missing where.workspaceId/,
    );
  });

  it('requires workspaceId on every created row', () => {
    expect(() =>
      assertTenantScoped('Project', 'create', { data: { name: 'x' } }),
    ).toThrow(/missing data.workspaceId/);
    expect(() =>
      assertTenantScoped('Project', 'create', { data: { workspaceId: WS, name: 'x' } }),
    ).not.toThrow();
    expect(() =>
      assertTenantScoped('Project', 'create', {
        data: { workspace: { connect: { id: WS } }, name: 'x' },
      }),
    ).not.toThrow();
    expect(() =>
      assertTenantScoped('ProjectEnvironment', 'createMany', {
        data: [{ workspaceId: WS }, { name: 'no tenant' }],
      }),
    ).toThrow(TenantScopeError);
    expect(() => assertTenantScoped('Project', 'createMany', { data: [] })).toThrow(
      TenantScopeError,
    );
  });

  it('never lets an update move a row to another workspace', () => {
    expect(() =>
      assertTenantScoped('Project', 'updateMany', {
        where: { workspaceId: WS },
        data: { workspaceId: 'other' },
      }),
    ).toThrow(/must not change workspaceId/);
    expect(() =>
      assertTenantScoped('Project', 'update', {
        where: { id: 'p', workspaceId: WS },
        data: { workspace: { connect: { id: 'other' } } },
      }),
    ).toThrow(/must not change workspaceId/);
  });

  it('checks both halves of an upsert', () => {
    const where = { id_workspaceId: { id: 'p', workspaceId: WS } };
    expect(() =>
      assertTenantScoped('Project', 'upsert', {
        where,
        create: { name: 'x' },
        update: {},
      }),
    ).toThrow(/create.workspaceId/);
    expect(() =>
      assertTenantScoped('Project', 'upsert', {
        where,
        create: { workspaceId: WS },
        update: { workspaceId: 'other' },
      }),
    ).toThrow(/must not change/);
    expect(() =>
      assertTenantScoped('Project', 'upsert', {
        where,
        create: { workspaceId: WS },
        update: { name: 'y' },
      }),
    ).not.toThrow();
  });
});
