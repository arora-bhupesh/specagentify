import { describe, expect, it } from 'vitest';
import { generate, toolByRef } from '../../test/helpers';
import { MAX_POLICY_BLOCK_PER_TOOL } from '../constants';
import { resolveEffectiveTool } from '../effective/resolve-effective-tool';
import { renderToolDescription } from '../description/render';
import { definitionHash } from './definition-hash';
import { renderWireTool } from './render-wire-tool';
import { shapeOutput } from './shape-output';
import { wireSafeSchema } from './wire-schema';

const pets = () => generate('petstore-3.0').tools;
const base = () => toolByRef(pets(), 'GET /pets');

describe('resolveEffectiveTool (D9)', () => {
  it('returns the base unchanged when there are no layers', () => {
    const t = base();
    const eff = resolveEffectiveTool(t);
    expect(eff.description).toBe(t.description);
    expect(eff.enabled).toBe(true);
    expect(Object.values(eff.sources).every((s) => s === 'generated')).toBe(true);
  });

  it('applies precedence: override > enrichment > generated', () => {
    const t = base();
    const eff = resolveEffectiveTool(
      t,
      {
        description: 'From enrichment.',
        tags: ['e'],
        intent: 'enriched_intent',
        deprecated: true,
      },
      { description: 'From user.', tags: ['u'] },
      { enabled: false },
    );
    expect(eff.description).toBe('From user.');
    expect(eff.tags).toEqual(['u']);
    expect(eff.intent).toBe('enriched_intent');
    expect(eff.deprecated).toBe(true);
    expect(eff.enabled).toBe(false);
    expect(eff.sources).toMatchObject({
      description: 'override',
      tags: 'override',
      intent: 'enrichment',
      deprecated: 'enrichment',
      safety: 'generated',
    });
  });

  it('renders structuredDescription from the highest layer that provides one', () => {
    const t = base();
    const enrichmentSd = {
      action: 'list' as const,
      resource: 'pets',
      context: 'Enriched lead.',
      constraints: [],
    };
    const overrideSd = {
      action: 'list' as const,
      resource: 'pets',
      context: 'User lead.',
      constraints: ['C.'],
    };

    const e = resolveEffectiveTool(t, { structuredDescription: enrichmentSd });
    expect(e.description).toBe(renderToolDescription(enrichmentSd));
    expect(e.sources.description).toBe('enrichment');
    expect(e.sources.structuredDescription).toBe('enrichment');

    const o = resolveEffectiveTool(
      t,
      { description: 'Enriched plain.' },
      { structuredDescription: overrideSd },
    );
    expect(o.description).toBe('User lead. C.');
    expect(o.structuredDescription).toEqual(overrideSd);
    expect(o.sources.description).toBe('override');

    const mixed = resolveEffectiveTool(
      t,
      { structuredDescription: enrichmentSd },
      { description: 'Plain user text.' },
    );
    expect(mixed.description).toBe('Plain user text.');
    expect(mixed.structuredDescription).toEqual(enrichmentSd);
  });

  it('merges safety and metadata per key', () => {
    const t = base();
    const eff = resolveEffectiveTool(
      t,
      {
        safety: { maxResults: 10 },
        metadata: { examples: [{ description: 'e' }], category: 'read' },
      },
      { safety: { requiresConfirmation: true }, metadata: { category: 'search' } },
    );
    expect(eff.safety).toMatchObject({
      readOnly: true,
      maxResults: 10,
      requiresConfirmation: true,
    });
    expect(eff.metadata.examples).toEqual([{ description: 'e' }]);
    expect(eff.metadata.category).toBe('search');
    expect(eff.metadata.pagination).toBeDefined();
    expect(eff.sources.safety).toBe('override');
    expect(eff.sources.metadata).toBe('override');
    const onlyEnrichment = resolveEffectiveTool(t, {
      safety: { maxResults: 5 },
      metadata: { a: 1 },
    });
    expect(onlyEnrichment.sources.safety).toBe('enrichment');
    expect(onlyEnrichment.sources.metadata).toBe('enrichment');
  });

  it('applies argument descriptions without mutating the base', () => {
    const t = base();
    const before = JSON.stringify(t.mcpInputSchema);
    const eff = resolveEffectiveTool(
      t,
      {
        argDescriptions: {
          offset: 'Enriched offset.',
          nope: 'ignored',
          __proto__: 'x',
        } as Record<string, string>,
      },
      { argDescriptions: { offset: 'User offset.' } },
    );
    const props = eff.mcpInputSchema.properties as Record<
      string,
      { description?: string }
    >;
    expect(props.offset?.description).toBe('User offset.');
    expect(props.nope).toBeUndefined();
    expect(JSON.stringify(t.mcpInputSchema)).toBe(before);
    expect(eff.sources.argDescriptions).toBe('override');
    expect(
      resolveEffectiveTool(t, { argDescriptions: { offset: 'E' } }).sources
        .argDescriptions,
    ).toBe('enrichment');
  });

  it('copes with a schema that has no properties', () => {
    const eff = resolveEffectiveTool(
      { ...base(), mcpInputSchema: { type: 'object' } },
      { argDescriptions: { a: 'x' } },
    );
    expect(eff.mcpInputSchema).toEqual({ type: 'object' });
  });
});

describe('renderWireTool', () => {
  it('builds name, annotations and schemas', () => {
    const t = base();
    const wire = renderWireTool(t);
    expect(wire.name).toBe('petstore_pets_list');
    expect(wire.inputSchema).toEqual(t.mcpInputSchema);
    expect(wire.outputSchema).toEqual(t.mcpOutputSchema);
    expect(wire.annotations).toEqual({
      readOnlyHint: true,
      openWorldHint: true,
      idempotentHint: true,
    });
    expect(wire.description.startsWith('[Read-only; max ~50 results] List pets.')).toBe(
      true,
    );
  });

  it('chains safety prefix → [Deprecated] → base → policy, capping the policy', () => {
    const t = toolByRef(pets(), 'DELETE /pets/{petId}');
    const policy = 'P'.repeat(MAX_POLICY_BLOCK_PER_TOOL + 500);
    const wire = renderWireTool(t, { policyBlock: ` ${policy} ` });
    expect(wire.description.startsWith('[Mutating] [Deprecated] Delete pets.')).toBe(
      true,
    );
    const [body, tail] = wire.description.split('\n\n--- Policy ---\n');
    expect(body).toContain('Endpoint: DELETE');
    expect(tail).toHaveLength(MAX_POLICY_BLOCK_PER_TOOL);
    expect(wire.annotations.destructiveHint).toBe(true);
    expect(renderWireTool(t, { policyBlock: '   ' }).description).not.toContain(
      'Policy',
    );
  });

  it('omits outputSchema when there is none', () => {
    const t = toolByRef(pets(), 'DELETE /pets/{petId}');
    expect('outputSchema' in renderWireTool(t)).toBe(false);
  });

  it('moves compacted constraints to _meta.specagentify.selectionConstraints', () => {
    const t = {
      ...base(),
      structuredDescription: {
        action: 'list' as const,
        resource: 'pets',
        context: 'List the pets. Endpoint: GET /pets.',
        constraints: ['Query parameters: ' + 'abc, '.repeat(60) + 'z.'],
      },
      description: '',
    };
    t.description = renderToolDescription(t.structuredDescription);
    const meta = renderWireTool(t)._meta.specagentify;
    expect(meta.selectionConstraints).toEqual(t.structuredDescription.constraints);
  });

  it('emits LLM-tier and _system-tier metadata with sanitised values', () => {
    const eff = resolveEffectiveTool(base(), {
      metadata: {
        category: 'read',
        confidenceHints: ['  Use for listing. ', '', 5, 'x'.repeat(400)],
        usage: { commonFor: ['list pets'], frequency: 'high' },
        avoidWhen: ['never'],
        requires: ['auth'],
        relatedTools: ['petstore.pets.get'],
        disambiguation: 'Use get for one.',
        defaultBehavior: 'Returns first page.',
        responseShapeHints: ['array'],
        priority: 2,
        cost: 'low',
        responseFormat: 'concise',
        parameterHints: [
          { argument: 'limit', hint: 'Page size.' },
          { argument: '', hint: 'x' },
          'bad',
        ],
        identifierSemantics: { petId: 'Pet id.', empty: '' },
        enumValueHints: [
          { property: 'status', value: 'sold', label: 'Sold' },
          { property: 'a' },
        ],
        rateLimit: { maxConcurrency: 2 },
        sideEffects: { irreversible: false },
      },
    });
    const meta = renderWireTool(eff)._meta.specagentify as Record<string, unknown> & {
      _system: Record<string, unknown>;
    };
    expect(meta.canonicalName).toBe('petstore.pets.list');
    expect(meta.category).toBe('read');
    expect((meta.confidenceHints as string[])[0]).toBe('Use for listing.');
    expect((meta.confidenceHints as string[])[1]).toHaveLength(300);
    expect(meta.usage).toEqual({ commonFor: ['list pets'] });
    expect(meta.tags).toEqual(['pets']);
    expect(meta.definitionHash).toMatch(/^[0-9a-f]{64}$/);
    expect(meta.disambiguation).toBe('Use get for one.');
    expect(meta._system).toMatchObject({
      priority: 2,
      cost: 'low',
      responseFormat: 'concise',
      usage: { frequency: 'high' },
      parameterHints: [{ argument: 'limit', hint: 'Page size.' }],
      identifierSemantics: { petId: 'Pet id.' },
      enumValueHints: [{ property: 'status', value: 'sold', label: 'Sold' }],
      rateLimit: { maxConcurrency: 2 },
      sideEffects: { irreversible: false },
      sourceOperationRef: 'GET /pets',
      operationId: 'listPets',
      deprecated: false,
    });
    expect(meta._system.pagination).toMatchObject({
      style: 'offset',
      limitParam: 'limit',
      offsetParam: 'offset',
      maxLimit: 50,
      defaultLimit: 20,
    });
  });

  it('normalises example inputs: flatten body wrapper, strip system fields on create, dedupe', () => {
    const create = toolByRef(pets(), 'POST /pets');
    const eff = resolveEffectiveTool(create, {
      metadata: {
        examples: [
          {
            description: 'Flattened',
            input: { body: { name: 'Rex', id: 1, createdAt: 'x' } },
            output: { id: 1 },
          },
          { description: 'Duplicate shape', input: { name: 'Max' } },
          { input: { name: 'A', tag: 't' } },
          'bad',
          { description: 'only text' },
          {},
        ],
      },
    });
    const examples = renderWireTool(eff)._meta.specagentify.examples as Array<
      Record<string, unknown>
    >;
    expect(examples[0]).toEqual({
      description: 'Flattened',
      input: { name: 'Rex' },
      output: { id: 1 },
    });
    expect(examples.map((e) => e.input)).toEqual([
      { name: 'Rex' },
      { name: 'A', tag: 't' },
      undefined,
    ]);
  });

  it('keeps a body wrapper when the body arg is not flattened or would clash', () => {
    const whole = toolByRef(pets(), 'POST /orders/{orderId}/items');
    const eff = resolveEffectiveTool(whole, {
      metadata: { examples: [{ input: { orderId: 'o', body: { sku: 'a' } } }] },
    });
    expect(
      (renderWireTool(eff)._meta.specagentify.examples as Array<{ input: unknown }>)[0]
        ?.input,
    ).toEqual({
      orderId: 'o',
      body: { sku: 'a' },
    });
    const flat = toolByRef(pets(), 'POST /pets');
    const clash = resolveEffectiveTool(flat, {
      metadata: {
        examples: [
          { input: { name: 'x', body: { name: 'y' } } },
          { input: { body: {} } },
        ],
      },
    });
    expect(
      (
        renderWireTool(clash)._meta.specagentify.examples as Array<{ input: unknown }>
      )[0]?.input,
    ).toEqual({
      name: 'x',
      body: { name: 'y' },
    });
  });
});

describe('definitionHash (D18)', () => {
  it('is stable and sensitive to client-visible changes', () => {
    const def = {
      name: 'a',
      description: 'd',
      inputSchema: { b: 1, a: 2 },
      annotations: { x: 1 },
    };
    const h = definitionHash(def);
    expect(definitionHash({ ...def, inputSchema: { a: 2, b: 1 } })).toBe(h);
    expect(definitionHash({ ...def, description: 'changed' })).not.toBe(h);
    expect(definitionHash({ ...def, outputSchema: { type: 'object' } })).not.toBe(h);
    expect(definitionHash({ name: 'a', description: 'd', inputSchema: {} })).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });

  it('changes when the policy block changes the rendered description', () => {
    const t = base();
    const a = renderWireTool(t)._meta.specagentify.definitionHash;
    const b = renderWireTool(t, { policyBlock: 'Be careful.' })._meta.specagentify
      .definitionHash;
    expect(a).not.toBe(b);
    expect(renderWireTool(t)._meta.specagentify.definitionHash).toBe(a);
  });
});

describe('shapeOutput', () => {
  it('passes object bodies through when the schema was not wrapped', () => {
    expect(shapeOutput(undefined, { a: 1 })).toEqual({ structured: { a: 1 } });
    expect(shapeOutput(undefined, [1])).toEqual({});
    expect(shapeOutput(undefined, 'text')).toEqual({});
  });

  it('wraps arrays as items and scalars as result, matching the generated schema', () => {
    expect(shapeOutput('items', [1, 2])).toEqual({
      structured: { items: [1, 2] },
      wrappedKey: 'items',
    });
    expect(shapeOutput('items', { not: 'array' })).toEqual({});
    expect(shapeOutput('result', 5)).toEqual({
      structured: { result: 5 },
      wrappedKey: 'result',
    });
    expect(shapeOutput('result', null)).toEqual({
      structured: { result: null },
      wrappedKey: 'result',
    });
    expect(shapeOutput('result', undefined)).toEqual({});
  });

  it('matches wrap markers produced by generation', () => {
    const list = toolByRef(pets(), 'GET /pets');
    const count = toolByRef(pets(), 'GET /pets/{petId}/count');
    const get = toolByRef(pets(), 'GET /pets/{petId}');
    expect([list.outputWrap, count.outputWrap, get.outputWrap]).toEqual([
      'items',
      'result',
      undefined,
    ]);
    expect(shapeOutput(list.outputWrap, [{ id: 1 }]).structured).toEqual({
      items: [{ id: 1 }],
    });
  });
});

describe('wireSafeSchema', () => {
  it('turns OAS 3.0 boolean exclusive bounds into the numeric form', () => {
    expect(
      wireSafeSchema({
        type: 'object',
        properties: {
          age: { type: 'integer', minimum: 0, exclusiveMinimum: true },
          score: { type: 'number', maximum: 10, exclusiveMaximum: false },
          bad: { type: 'number', exclusiveMaximum: true },
        },
      }),
    ).toEqual({
      type: 'object',
      properties: {
        age: { type: 'integer', exclusiveMinimum: 0 },
        score: { type: 'number', maximum: 10 },
        bad: { type: 'number' },
      },
    });
  });

  it('drops patterns that are not valid unicode regexes and keeps the rest', () => {
    const out = wireSafeSchema({
      type: 'object',
      properties: {
        ok: { type: 'string', pattern: '^[a-z]+$' },
        broken: { type: 'string', pattern: '^[\\w-.]+$' },
      },
      default: { pattern: '(' },
    });
    expect(out.properties).toEqual({
      ok: { type: 'string', pattern: '^[a-z]+$' },
      broken: { type: 'string' },
    });
    expect(out.default).toEqual({ pattern: '(' });
  });

  it('is applied to the wire schemas', () => {
    const t = base();
    const wire = renderWireTool({
      ...t,
      mcpInputSchema: {
        type: 'object',
        properties: { n: { type: 'integer', minimum: 1, exclusiveMinimum: true } },
      },
    });
    expect(wire.inputSchema).toEqual({
      type: 'object',
      properties: { n: { type: 'integer', exclusiveMinimum: 1 } },
    });
  });
});
