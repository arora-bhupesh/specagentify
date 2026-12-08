import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ToolArgumentError,
  buildHttpRequest,
  generateTools,
  type GeneratedTool,
} from '../src';
import { OPTS } from './helpers';

const BASE = 'https://api.example.com/v1';

const nameArb = fc.oneof(
  fc.string({ maxLength: 12 }),
  fc.constantFrom(
    'id',
    'name',
    '__proto__',
    'constructor',
    'prototype',
    'a b',
    'filter[x]',
    'X-Req',
    'dup',
    'dup',
  ),
);

const schemaArb: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
  schema: fc.oneof(
    { maxDepth: 3, depthSize: 'small' },
    fc.constantFrom<unknown>(
      { type: 'string' },
      { type: 'integer' },
      { type: 'boolean', nullable: true },
      { type: ['string', 'null'] },
      { type: 'file' },
      { $ref: '#/nope' },
      true,
      {},
    ),
    fc.record({ type: fc.constant('array'), items: tie('schema') }),
    fc.record({
      type: fc.constant('object'),
      properties: fc.dictionary(nameArb, tie('schema'), { maxKeys: 4 }),
      required: fc.array(nameArb, { maxLength: 3 }),
    }),
    fc.record({ allOf: fc.array(tie('schema'), { maxLength: 3 }) }),
    fc.record({ oneOf: fc.array(tie('schema'), { maxLength: 3 }) }),
  ),
})).schema;

const paramArb = fc.record(
  {
    name: nameArb,
    in: fc.constantFrom(
      'path',
      'query',
      'header',
      'cookie',
      'body',
      'formData',
      'weird',
    ),
    required: fc.boolean(),
    description: fc.string({ maxLength: 20 }),
    style: fc.constantFrom(
      'form',
      'simple',
      'deepObject',
      'spaceDelimited',
      'pipeDelimited',
      'nope',
    ),
    explode: fc.boolean(),
    schema: schemaArb,
  },
  { requiredKeys: ['name', 'in'] },
);

const mediaArb = fc.constantFrom(
  'application/json',
  'application/vnd.x+json',
  'application/x-www-form-urlencoded',
  'multipart/form-data',
  'text/plain',
);

const operationArb = fc.record(
  {
    operationId: fc.string({ maxLength: 12 }),
    summary: fc.string({ maxLength: 30 }),
    description: fc.string({ maxLength: 60 }),
    tags: fc.array(fc.string({ maxLength: 8 }), { maxLength: 3 }),
    deprecated: fc.boolean(),
    parameters: fc.array(paramArb, { maxLength: 5 }),
    requestBody: fc.record(
      {
        required: fc.boolean(),
        content: fc.dictionary(
          mediaArb,
          fc.record({ schema: schemaArb }, { requiredKeys: [] }),
          { maxKeys: 3 },
        ),
      },
      { requiredKeys: [] },
    ),
    responses: fc.dictionary(
      fc.constantFrom('200', '201', '204', 'default', '404'),
      fc.record(
        {
          content: fc.dictionary(mediaArb, fc.record({ schema: schemaArb }), {
            maxKeys: 2,
          }),
        },
        { requiredKeys: [] },
      ),
      { maxKeys: 3 },
    ),
  },
  { requiredKeys: [] },
);

const pathArb = fc.constantFrom(
  '/pets',
  '/pets/{id}',
  '/a/{x}/b/{y}',
  '/orders/{id}/cancel',
  '/{p}',
  'pets',
  '/x/{a}/{a}',
  '/api/v1/things/search',
);

const docArb = fc.record({
  paths: fc.dictionary(
    pathArb,
    fc.dictionary(
      fc.constantFrom(
        'get',
        'post',
        'put',
        'patch',
        'delete',
        'head',
        'options',
        'trace',
      ),
      operationArb,
      { maxKeys: 4 },
    ),
    { maxKeys: 5 },
  ),
});

const RUNS = { numRuns: 150 };

function sampleValue(schema: unknown): unknown {
  const type = (schema as { type?: unknown } | undefined)?.type;
  const t = Array.isArray(type) ? type[0] : type;
  switch (t) {
    case 'integer':
    case 'number':
      return 1;
    case 'boolean':
      return true;
    case 'array':
      return ['v'];
    case 'object':
      return { k: 'v' };
    default:
      return 'v';
  }
}

describe('property: generator sanity', () => {
  it('random documents exercise tools, body bindings, cycles-free output and diagnostics', () => {
    const results = fc.sample(docArb, 300).map((d) => generateTools(d, OPTS));
    const tools = results.flatMap((r) => r.tools);
    expect(tools.length).toBeGreaterThan(200);
    expect(tools.some((t) => t.argMap.some((b) => b.in === 'body'))).toBe(true);
    expect(tools.some((t) => t.argMap.some((b) => b.in === 'query'))).toBe(true);
    expect(tools.some((t) => t.outputWrap !== undefined)).toBe(true);
    expect(results.some((r) => r.diagnostics.length > 0)).toBe(true);
  });
});

describe('property: generation', () => {
  it('never throws on arbitrary input', () => {
    fc.assert(
      fc.property(fc.anything(), (doc) => {
        const r = generateTools(doc, OPTS);
        expect(Array.isArray(r.tools)).toBe(true);
      }),
      RUNS,
    );
  });

  it('never throws on random OpenAPI-shaped documents and always yields acyclic JSON', () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        const r = generateTools(doc, OPTS);
        expect(() => JSON.stringify(r)).not.toThrow();
      }),
      RUNS,
    );
  });

  it('keeps names, wire names and argument names well-formed and unique', () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        const { tools } = generateTools(doc, OPTS);
        expect(new Set(tools.map((t) => t.canonicalName)).size).toBe(tools.length);
        expect(new Set(tools.map((t) => t.wireName)).size).toBe(tools.length);
        for (const t of tools) {
          expect(t.canonicalName.length).toBeLessThanOrEqual(64);
          expect(t.wireName).toMatch(/^[A-Za-z0-9_]{1,64}$/);
          const args = t.argMap.map((b) => b.arg);
          expect(new Set(args).size).toBe(args.length);
          for (const a of args) expect(a).toMatch(/^[A-Za-z0-9_.-]{1,64}$/);
          expect(args).not.toContain('__proto__');
          expect(args).not.toContain('constructor');
          expect(args).not.toContain('prototype');
        }
      }),
      RUNS,
    );
  });

  it('maps every schema property to exactly one binding', () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        for (const t of generateTools(doc, OPTS).tools) {
          const props = Object.keys(
            (t.mcpInputSchema.properties as Record<string, unknown>) ?? {},
          ).sort();
          expect(t.argMap.map((b) => b.arg).sort()).toEqual(props);
          expect(t.mcpInputSchema.type).toBe('object');
          expect((t.mcpOutputSchema?.type ?? 'object') === 'object').toBe(true);
        }
      }),
      RUNS,
    );
  });
});

describe('property: argMap round-trips through buildHttpRequest', () => {
  function argsFor(t: GeneratedTool): Record<string, unknown> {
    const props = (t.mcpInputSchema.properties ?? {}) as Record<string, unknown>;
    const args: Record<string, unknown> = {};
    for (const b of t.argMap) {
      if (b.required) args[b.arg] = sampleValue(props[b.arg]);
    }
    return args;
  }

  it('only ever fails with a typed ToolArgumentError and never changes the host', () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        for (const t of generateTools(doc, OPTS).tools) {
          try {
            const plan = buildHttpRequest(t, argsFor(t), BASE);
            const url = new URL(plan.url);
            expect(url.host).toBe('api.example.com');
            expect(url.pathname.startsWith('/v1/')).toBe(true);
            expect(plan.method).toBe(t.method);
          } catch (e) {
            expect(e).toBeInstanceOf(ToolArgumentError);
          }
        }
      }),
      RUNS,
    );
  });

  it('keeps required path arguments in the URL', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z0-9 _/.:@?#&=+-]{1,20}$/), (value) => {
        const doc = {
          paths: {
            '/things/{thingId}': {
              get: {
                parameters: [
                  {
                    name: 'thingId',
                    in: 'path',
                    required: true,
                    schema: { type: 'string' },
                  },
                ],
                responses: {},
              },
            },
          },
        };
        const t = generateTools(doc, OPTS).tools[0] as GeneratedTool;
        try {
          const plan = buildHttpRequest(t, { thingId: value }, BASE);
          const url = new URL(plan.url);
          expect(url.host).toBe('api.example.com');
          expect(url.search).toBe('');
          expect(url.hash).toBe('');
          expect(decodeURIComponent(url.pathname.slice('/v1/things/'.length))).toBe(
            value,
          );
        } catch (e) {
          expect(e).toBeInstanceOf(ToolArgumentError); // `.` and `..` are rejected
        }
      }),
      { numRuns: 300 },
    );
  });
});
