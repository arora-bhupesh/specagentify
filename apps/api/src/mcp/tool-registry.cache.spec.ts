import { analyzeSpec, generateOptionsFor } from '../imports/import-plan';
import { normalizedBytes } from '../imports/spec-parse';
import type { PrismaService } from '../prisma/prisma.service';
import { effectiveTool, wirePreview } from '../tools/effective';
import { ToolRegistryCache } from './tool-registry.cache';

const candidates = analyzeSpec(
  normalizedBytes({
    openapi: '3.0.3',
    info: { title: 'Pets', version: '1' },
    paths: {
      '/pets': {
        get: {
          operationId: 'listPets',
          summary: 'List pets',
          responses: {
            200: {
              description: 'ok',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { count: { type: 'integer' } },
                    required: ['count'],
                  },
                },
              },
            },
          },
        },
        post: {
          operationId: 'createPet',
          summary: 'Create a pet',
          responses: { 201: { description: 'created' } },
        },
      },
    },
  }),
  generateOptionsFor({ slug: 'pets', toolNamePrefix: true }),
).candidates;

const rows = candidates.map((candidate, i) => ({
  id: `tool-${i}`,
  method: candidate.tool.method,
  base: candidate.tool as unknown as object,
  enrichment: null,
  overrides: null,
  canonicalName: candidate.tool.canonicalName,
  wireName: candidate.tool.wireName,
  enabled: true,
  qualityScore: 90,
}));

function setup() {
  const gates: Array<() => void> = [];
  let gated = false;
  const findMany = jest.fn(async () => {
    if (gated) await new Promise<void>((resolve) => gates.push(resolve));
    return rows;
  });
  const policies: unknown[] = [];
  const policyFindMany = jest.fn(async () => policies);
  const prisma = {
    tool: { findMany },
    policy: { findMany: policyFindMany },
    hook: { findMany: jest.fn(async () => []) },
  } as unknown as PrismaService;
  return {
    cache: new ToolRegistryCache(prisma),
    findMany,
    policies,
    policyFindMany,
    gate: () => {
      gated = true;
    },
    /** Lets the n-th held build finish. */
    open: (n: number) => gates[n]!(),
  };
}

describe('ToolRegistryCache', () => {
  it('builds wire tools identical to the S06 preview, sorted, with read-only flags', async () => {
    const { cache, findMany } = setup();
    const registry = await cache.get('ws', 'p', 3, 0);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId: 'ws',
          projectId: 'p',
          enabled: true,
          removedFromSpecAt: null,
        },
      }),
    );
    const names = registry.tools.map((t) => t.wire.name);
    expect(names).toEqual([...names].sort());
    for (const row of rows) {
      const tool = registry.byName.get(row.wireName)!;
      expect(tool.wire).toEqual(wirePreview(effectiveTool(row)));
      expect(tool.readOnly).toBe(row.method.toUpperCase() === 'GET');
    }
  });

  it('serves the same registry until toolsVersion moves on', async () => {
    const { cache, findMany } = setup();
    const first = await cache.get('ws', 'p', 1, 0);
    expect(await cache.get('ws', 'p', 1, 0)).toBe(first);
    expect(await cache.get('ws', 'p', 0, 0)).toBe(first);
    expect(findMany).toHaveBeenCalledTimes(1);
    const second = await cache.get('ws', 'p', 2, 0);
    expect(second).not.toBe(first);
    expect(second.version).toBe(2);
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it('shares one build between concurrent misses of the same version', async () => {
    const { cache, findMany } = setup();
    const [a, b] = await Promise.all([
      cache.get('ws', 'p', 1, 0),
      cache.get('ws', 'p', 1, 0),
    ]);
    expect(a).toBe(b);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('never joins or keeps a build older than the version a request read', async () => {
    const { cache, findMany, gate, open } = setup();
    gate();
    const old = cache.get('ws', 'p', 1, 0);
    const fresh = cache.get('ws', 'p', 2, 0);
    await new Promise((r) => setImmediate(r));
    expect(findMany).toHaveBeenCalledTimes(2);
    open(1);
    const b = await fresh;
    open(0);
    const a = await old;
    expect(a.version).toBe(1);
    expect(b.version).toBe(2);
    expect(await cache.get('ws', 'p', 1, 0)).toBe(b);
  });

  it('rebuilds when policyVersion moves on, rendering guidance into descriptions and instructions', async () => {
    const { cache, findMany, policies } = setup();
    const before = await cache.get('ws', 'p', 1, 0);
    policies.push(
      {
        id: '00000000-0000-4000-8000-000000000001',
        scope: 'ACCOUNT',
        kind: 'GUIDANCE',
        projectId: null,
        toolId: null,
        name: 'Ask first',
        content: 'Confirm before changing data.',
        appliesTo: { safety: 'write' },
        guardrail: null,
        priority: 100,
        enabled: true,
        createdAt: new Date(0),
      },
      {
        id: '00000000-0000-4000-8000-000000000002',
        scope: 'PROJECT',
        kind: 'GUIDANCE',
        projectId: 'p',
        toolId: null,
        name: 'Tone',
        content: 'Be brief.',
        appliesTo: null,
        guardrail: null,
        priority: 100,
        enabled: true,
        createdAt: new Date(0),
      },
    );
    expect(await cache.get('ws', 'p', 1, 0)).toBe(before);
    const after = await cache.get('ws', 'p', 1, 1);
    expect(after).not.toBe(before);
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(after.instructionsPolicies.text).toBe('• Tone: Be brief.');
    const create = after.tools.find((t) => !t.readOnly)!;
    const list = after.tools.find((t) => t.readOnly)!;
    expect(create.wire.description).toContain(
      '--- Policy ---\n• Ask first: Confirm before changing data.',
    );
    expect(list.wire.description).not.toContain('--- Policy ---');
    // A newer tools version alone isn't enough when policies moved on too.
    expect(await cache.get('ws', 'p', 2, 0)).not.toBe(after);
    expect(await cache.get('ws', 'p', 1, 1)).not.toBe(after);
  });

  it('compiles output validators with the SDK Ajv and evicts least-recently used projects', async () => {
    const { cache } = setup();
    const registry = await cache.get('ws', 'p', 1, 0);
    const list = registry.tools.find((t) => t.readOnly)!;
    const create = registry.tools.find((t) => !t.readOnly)!;
    const validate = registry.outputValidator(list)!;
    expect(validate({ count: 1 })).toBe(true);
    expect(validate({ count: 'x' })).toBe(false);
    expect(registry.outputValidator(create)).toBeUndefined();

    for (let i = 0; i < 101; i++) await cache.get('ws', `p${i}`, 1, 0);
    expect(await cache.get('ws', 'p', 1, 0)).not.toBe(registry);
  });
});
