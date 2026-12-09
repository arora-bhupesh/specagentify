import {
  analyzeSpec,
  type Candidate,
  computeImportPlan,
  enabledOnAdd,
  enabledOnChange,
  enabledOnReappear,
  type ExistingTool,
  generateOptionsFor,
} from './import-plan';
import { normalizedBytes } from './spec-parse';

const options = generateOptionsFor({ slug: 'pets', toolNamePrefix: true });

function spec(paths: Record<string, unknown>): Buffer {
  return normalizedBytes({
    openapi: '3.0.3',
    info: { title: 'Pets', version: '1' },
    paths,
  });
}

const listPets = {
  get: {
    operationId: 'listPets',
    summary: 'List pets',
    responses: { 200: { description: 'ok' } },
  },
};
const getPet = {
  get: {
    operationId: 'getPet',
    summary: 'Get a pet',
    parameters: [
      { name: 'petId', in: 'path', required: true, schema: { type: 'string' } },
    ],
    responses: { 200: { description: 'ok' } },
  },
};

function candidates(paths: Record<string, unknown>): Candidate[] {
  return analyzeSpec(spec(paths), options).candidates;
}

/** What the database would hold after importing `c`. */
function stored(c: Candidate, overrides: Partial<ExistingTool> = {}): ExistingTool {
  return {
    id: `id-${c.tool.sourceOperationRef}`,
    source: 'OPENAPI',
    sourceOperationRef: c.tool.sourceOperationRef,
    canonicalName: c.tool.canonicalName,
    wireName: c.tool.wireName,
    contentHash: c.tool.contentHash,
    enabled: true,
    removedFromSpecAt: null,
    enabledBeforeRemoval: null,
    reviewRequired: false,
    base: c.tool,
    ...overrides,
  };
}

describe('analyzeSpec', () => {
  it('is deterministic for the same bytes and options', () => {
    const a = analyzeSpec(
      spec({ '/pets': listPets, '/pets/{petId}': getPet }),
      options,
    );
    const b = analyzeSpec(
      spec({ '/pets': listPets, '/pets/{petId}': getPet }),
      options,
    );
    expect(a.candidates.map((c) => [c.tool.wireName, c.tool.contentHash])).toEqual(
      b.candidates.map((c) => [c.tool.wireName, c.tool.contentHash]),
    );
    expect(a.title).toBe('Pets');
  });

  it('stays fast on schemas whose shared refs would explode', () => {
    const schemas: Record<string, unknown> = { L0: { type: 'string' } };
    for (let i = 1; i <= 30; i++) {
      schemas[`L${i}`] = {
        type: 'object',
        properties: {
          a: { $ref: `#/components/schemas/L${i - 1}` },
          b: { $ref: `#/components/schemas/L${i - 1}` },
        },
      };
    }
    const bytes = normalizedBytes({
      openapi: '3.0.3',
      info: { title: 'Bomb', version: '1' },
      paths: {
        '/x': {
          post: {
            requestBody: {
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/L30' } },
              },
            },
            responses: { 200: { description: 'ok' } },
          },
        },
      },
      components: { schemas },
    });
    const started = performance.now();
    const result = analyzeSpec(bytes, options);
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(result.diagnostics.some((d) => d.code === 'schema_too_large')).toBe(true);
  });
});

describe('computeImportPlan', () => {
  const [pets, pet] = candidates({ '/pets': listPets, '/pets/{petId}': getPet }) as [
    Candidate,
    Candidate,
  ];

  it('adds everything on a first import', () => {
    const plan = computeImportPlan([], [pets, pet]);
    expect(plan.added.map((t) => t.wireName)).toEqual([
      pets.tool.wireName,
      pet.tool.wireName,
    ]);
    expect(plan.unchanged).toBe(0);
  });

  it('reports an identical re-import as all unchanged', () => {
    const plan = computeImportPlan([stored(pets), stored(pet)], [pets, pet]);
    expect(plan).toMatchObject({
      added: [],
      changed: [],
      removed: [],
      reappeared: [],
      unchanged: 2,
    });
  });

  it('marks a changed operation and lists the changed fields, keeping its names', () => {
    const [changed] = candidates({
      '/pets': {
        get: { ...listPets.get, operationId: 'listAllPets', summary: 'List every pet' },
      },
    }) as [Candidate];
    const plan = computeImportPlan([stored(pets)], [changed]);
    expect(plan.changed).toHaveLength(1);
    expect(plan.changed[0]!.wireName).toBe(pets.tool.wireName);
    expect(plan.changed[0]!.changedFields).toEqual(
      expect.arrayContaining(['description']),
    );
  });

  it('removes vanished operations once, and restores them when they come back', () => {
    const removedOnce = computeImportPlan([stored(pets), stored(pet)], [pets]);
    expect(removedOnce.removed.map((t) => t.sourceOperationRef)).toEqual([
      pet.tool.sourceOperationRef,
    ]);

    const alreadyRemoved = stored(pet, {
      removedFromSpecAt: new Date(),
      enabled: false,
      enabledBeforeRemoval: true,
    });
    expect(computeImportPlan([stored(pets), alreadyRemoved], [pets]).removed).toEqual(
      [],
    );

    // Back with the SAME hash: still reappeared, not "unchanged".
    const back = computeImportPlan([stored(pets), alreadyRemoved], [pets, pet]);
    expect(back.reappeared.map((t) => t.existing.id)).toEqual([alreadyRemoved.id]);
    expect(back.unchanged).toBe(1);
  });

  it('never gives a new tool a name an existing tool holds', () => {
    const removed = stored(pets, {
      sourceOperationRef: 'GET /old-pets',
      removedFromSpecAt: new Date(),
      enabled: false,
    });
    const plan = computeImportPlan([removed], [pets]);
    expect(plan.added).toHaveLength(1);
    expect(plan.added[0]!.canonicalName).not.toBe(pets.tool.canonicalName);
    expect(plan.added[0]!.wireName).not.toBe(pets.tool.wireName);
    expect(plan.added[0]!.wireName).toMatch(/^[A-Za-z0-9_]{1,64}$/);
  });

  it('ignores manual tools for matching but reserves their names', () => {
    const manual = stored(pets, { source: 'MANUAL', sourceOperationRef: null });
    const plan = computeImportPlan([manual], [pets]);
    expect(plan.added).toHaveLength(1);
    expect(plan.added[0]!.wireName).not.toBe(manual.wireName);
  });
});

describe('enable rules', () => {
  const [pets] = candidates({ '/pets': listPets }) as [Candidate];
  const poisoned: Candidate = { ...pets, reviewRequired: true };

  it('follows suggestions unless new tools are off or review is required', () => {
    expect(enabledOnAdd(pets, {})).toBe(pets.tool.suggestEnabled);
    expect(enabledOnAdd(pets, { enableNewTools: false })).toBe(false);
    expect(enabledOnAdd(poisoned, {})).toBe(false);
  });

  it('disables a changed or reappearing tool that now needs review', () => {
    const update = {
      candidate: poisoned,
      existing: stored(pets),
      canonicalName: 'x',
      wireName: 'x',
      changedFields: [],
    };
    expect(enabledOnChange(update)).toBe(false);
    expect(enabledOnChange({ ...update, candidate: pets })).toBe(true);
    const removed = stored(pets, { enabled: false, enabledBeforeRemoval: true });
    expect(enabledOnReappear({ ...update, candidate: pets, existing: removed })).toBe(
      true,
    );
    expect(enabledOnReappear({ ...update, existing: removed })).toBe(false);
  });
});
