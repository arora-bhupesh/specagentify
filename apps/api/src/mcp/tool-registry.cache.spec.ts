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
  const prisma = { tool: { findMany } } as unknown as PrismaService;
  return {
    cache: new ToolRegistryCache(prisma),
    findMany,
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
    const registry = await cache.get('ws', 'p', 3);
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
    const first = await cache.get('ws', 'p', 1);
    expect(await cache.get('ws', 'p', 1)).toBe(first);
    expect(await cache.get('ws', 'p', 0)).toBe(first);
    expect(findMany).toHaveBeenCalledTimes(1);
    const second = await cache.get('ws', 'p', 2);
    expect(second).not.toBe(first);
    expect(second.version).toBe(2);
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it('shares one build between concurrent misses of the same version', async () => {
    const { cache, findMany } = setup();
    const [a, b] = await Promise.all([
      cache.get('ws', 'p', 1),
      cache.get('ws', 'p', 1),
    ]);
    expect(a).toBe(b);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('never joins or keeps a build older than the version a request read', async () => {
    const { cache, findMany, gate, open } = setup();
    gate();
    const old = cache.get('ws', 'p', 1);
    const fresh = cache.get('ws', 'p', 2);
    await new Promise((r) => setImmediate(r));
    expect(findMany).toHaveBeenCalledTimes(2);
    open(1);
    const b = await fresh;
    open(0);
    const a = await old;
    expect(a.version).toBe(1);
    expect(b.version).toBe(2);
    expect(await cache.get('ws', 'p', 1)).toBe(b);
  });

  it('compiles output validators with the SDK Ajv and evicts least-recently used projects', async () => {
    const { cache } = setup();
    const registry = await cache.get('ws', 'p', 1);
    const list = registry.tools.find((t) => t.readOnly)!;
    const create = registry.tools.find((t) => !t.readOnly)!;
    const validate = registry.outputValidator(list)!;
    expect(validate({ count: 1 })).toBe(true);
    expect(validate({ count: 'x' })).toBe(false);
    expect(registry.outputValidator(create)).toBeUndefined();

    for (let i = 0; i < 101; i++) await cache.get('ws', `p${i}`, 1);
    expect(await cache.get('ws', 'p', 1)).not.toBe(registry);
  });
});
