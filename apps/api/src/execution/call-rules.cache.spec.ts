import type { PrismaService } from '../prisma/prisma.service';
import { CallRulesCache } from './call-rules.cache';

const row = (
  id: string,
  scope: 'ACCOUNT' | 'PROJECT' | 'TOOL',
  toolId: string | null,
) => ({
  id,
  scope,
  toolId,
  projectId: scope === 'ACCOUNT' ? null : 'p1',
});

function setup() {
  const guardrails = [
    row('g-account', 'ACCOUNT', null),
    row('g-project', 'PROJECT', null),
    row('g-tool-a', 'TOOL', 'tool-a'),
    row('g-tool-b', 'TOOL', 'tool-b'),
  ];
  const hooks = [row('h-project', 'PROJECT', null), row('h-tool-b', 'TOOL', 'tool-b')];
  const gates: Array<() => void> = [];
  let gated = false;
  let failNext = false;
  const policyFindMany = jest.fn(async () => {
    if (gated) await new Promise<void>((resolve) => gates.push(resolve));
    if (failNext) {
      failNext = false;
      throw new Error('db down');
    }
    return guardrails;
  });
  const hookFindMany = jest.fn(async () => hooks);
  const prisma = {
    policy: { findMany: policyFindMany },
    hook: { findMany: hookFindMany },
  } as unknown as PrismaService;
  return {
    cache: new CallRulesCache(prisma),
    guardrails,
    policyFindMany,
    hookFindMany,
    gate: () => {
      gated = true;
    },
    open: (n: number) => gates[n]!(),
    failOnce: () => {
      failNext = true;
    },
  };
}

const ids = (rows: readonly { id: string }[]) => rows.map((r) => r.id);

describe('CallRulesCache', () => {
  it('returns workspace, project and only this tool’s rows', async () => {
    const { cache } = setup();
    const rules = await cache.forTool('w1', 'p1', 1, 'tool-a');
    expect(ids(rules.guardrails)).toEqual(['g-account', 'g-project', 'g-tool-a']);
    expect(ids(rules.hooks)).toEqual(['h-project']);
    const other = await cache.forTool('w1', 'p1', 1, 'tool-b');
    expect(ids(other.guardrails)).toEqual(['g-account', 'g-project', 'g-tool-b']);
    expect(ids(other.hooks)).toEqual(['h-project', 'h-tool-b']);
  });

  it('loads enabled guardrails and hooks for the whole project', async () => {
    const { cache, policyFindMany, hookFindMany } = setup();
    await cache.forTool('w1', 'p1', 1, 'tool-a');
    expect(policyFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId: 'w1',
          kind: 'GUARDRAIL',
          enabled: true,
          OR: [
            { scope: 'ACCOUNT' },
            { scope: 'PROJECT', projectId: 'p1' },
            { scope: 'TOOL', projectId: 'p1' },
          ],
        },
      }),
    );
    expect(hookFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ workspaceId: 'w1', enabled: true }),
      }),
    );
  });

  it('reuses rows while the policy version is unchanged', async () => {
    const { cache, policyFindMany, hookFindMany } = setup();
    await cache.forTool('w1', 'p1', 3, 'tool-a');
    await cache.forTool('w1', 'p1', 3, 'tool-b');
    // An older version (a request that read it before a write) is covered too.
    await cache.forTool('w1', 'p1', 2, 'tool-a');
    expect(policyFindMany).toHaveBeenCalledTimes(1);
    expect(hookFindMany).toHaveBeenCalledTimes(1);
  });

  it('reloads once the version moves on, so a change applies to the next call', async () => {
    const { cache, guardrails, policyFindMany } = setup();
    await cache.forTool('w1', 'p1', 1, 'tool-a');
    guardrails.push(row('g-new', 'ACCOUNT', null));
    const rules = await cache.forTool('w1', 'p1', 2, 'tool-a');
    expect(policyFindMany).toHaveBeenCalledTimes(2);
    expect(ids(rules.guardrails)).toContain('g-new');
  });

  it('keeps projects apart', async () => {
    const { cache, policyFindMany } = setup();
    await cache.forTool('w1', 'p1', 1, 'tool-a');
    await cache.forTool('w1', 'p2', 1, 'tool-a');
    expect(policyFindMany).toHaveBeenCalledTimes(2);
  });

  it('shares one load between concurrent calls', async () => {
    const { cache, policyFindMany, gate, open } = setup();
    gate();
    const first = cache.forTool('w1', 'p1', 1, 'tool-a');
    const second = cache.forTool('w1', 'p1', 1, 'tool-b');
    await Promise.resolve();
    open(0);
    await Promise.all([first, second]);
    expect(policyFindMany).toHaveBeenCalledTimes(1);
  });

  it('does not let a load for an older version serve a newer one', async () => {
    const { cache, policyFindMany, gate, open } = setup();
    gate();
    const older = cache.forTool('w1', 'p1', 1, 'tool-a');
    const newer = cache.forTool('w1', 'p1', 2, 'tool-a');
    await new Promise((resolve) => setImmediate(resolve));
    open(0);
    open(1);
    await Promise.all([older, newer]);
    expect(policyFindMany).toHaveBeenCalledTimes(2);
    // The newer entry stays: version 2 is served without another load.
    await cache.forTool('w1', 'p1', 2, 'tool-a');
    expect(policyFindMany).toHaveBeenCalledTimes(2);
  });

  it('propagates load errors and does not cache them', async () => {
    const { cache, policyFindMany, failOnce } = setup();
    failOnce();
    await expect(cache.forTool('w1', 'p1', 1, 'tool-a')).rejects.toThrow('db down');
    const rules = await cache.forTool('w1', 'p1', 1, 'tool-a');
    expect(ids(rules.guardrails)).toContain('g-account');
    expect(policyFindMany).toHaveBeenCalledTimes(2);
  });
});
