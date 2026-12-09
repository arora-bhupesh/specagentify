import { describe, expect, it } from 'vitest';
import { LIMITS } from '../constants';
import { transformSchema, plainCopy, type WalkOptions } from './clone';
import { collectParams } from './collect-params';
import { DiagnosticSink } from './diagnostics';
import {
  enforceStrictRoot,
  inferDateTimeFormats,
  propertyNameSuggestsDateTime,
} from './optimize-input';
import { selectOutputSchema, wrapOutputRoot } from './output';
import { mediaTypeBase, pickRequestBody } from './request-body';
import {
  collapseObjectUnions,
  mergeAllOf,
  titleUnionBranches,
  applyNullable,
} from './simplify';

function opts(
  over: Partial<WalkOptions> = {},
): WalkOptions & { diagnostics: DiagnosticSink } {
  return {
    mode: 'mcp',
    direction: 'input',
    diagnostics: new DiagnosticSink(),
    ...over,
  };
}

describe('transformSchema (mcp)', () => {
  it('strips xml/example/examples/$schema/x- keys but keeps descriptions', () => {
    const out = transformSchema(
      {
        type: 'object',
        xml: { name: 'a' },
        example: { a: 1 },
        examples: [1],
        $schema: 'x',
        'x-internal': true,
        description: '  Hello \n world ',
        properties: { a: { type: 'string', example: 'x', description: 'A' } },
      },
      opts(),
    );
    expect(out).toEqual({
      type: 'object',
      description: 'Hello world',
      properties: { a: { type: 'string', description: 'A' } },
    });
  });

  it('keeps source shape in faithful mode', () => {
    const out = transformSchema(
      {
        type: 'object',
        example: { a: 1 },
        nullable: true,
        properties: { id: { type: 'integer', readOnly: true } },
      },
      opts({ mode: 'faithful' }),
    );
    expect(out).toEqual({
      type: 'object',
      example: { a: 1 },
      nullable: true,
      properties: { id: { type: 'integer', readOnly: true } },
    });
  });

  it('turns boolean schemas and non-objects into objects', () => {
    expect(transformSchema(true, opts())).toEqual({});
    expect(transformSchema(false, opts())).toEqual({ not: {} });
    expect(transformSchema('nope', opts())).toEqual({});
    expect(
      transformSchema({ items: true, additionalProperties: false }, opts()),
    ).toEqual({
      items: true,
      additionalProperties: false,
    });
  });

  it('reports unresolved $ref', () => {
    const o = opts();
    expect(transformSchema({ $ref: '#/components/schemas/Pet' }, o)).toEqual({
      description: '(unresolved reference)',
    });
    expect(o.diagnostics.items[0]?.code).toBe('unresolved_ref');
  });

  it('converts OAS 3.0 nullable and Swagger 2 file types; keeps 3.1 constructs', () => {
    expect(transformSchema({ type: 'string', nullable: true }, opts())).toEqual({
      type: ['string', 'null'],
    });
    expect(transformSchema({ type: 'file' }, opts())).toEqual({
      type: 'string',
      format: 'binary',
    });
    const v31 = {
      type: ['string', 'null'],
      const: 'x',
      prefixItems: [{ type: 'integer' }],
      $defs: { a: { type: 'string', example: 1 } },
    };
    expect(transformSchema(v31, opts())).toEqual({
      type: ['string', 'null'],
      const: 'x',
      prefixItems: [{ type: 'integer' }],
      $defs: { a: { type: 'string' } },
    });
  });

  it('drops readOnly on input and writeOnly on output, adjusting required', () => {
    const schema = {
      type: 'object',
      required: ['id', 'name', 'secret'],
      properties: {
        id: { type: 'integer', readOnly: true },
        name: { type: 'string' },
        secret: { type: 'string', writeOnly: true },
      },
    };
    expect(transformSchema(schema, opts({ direction: 'input' }))).toEqual({
      type: 'object',
      required: ['name', 'secret'],
      properties: {
        name: { type: 'string' },
        secret: { type: 'string', writeOnly: true },
      },
    });
    const out = transformSchema(schema, opts({ direction: 'output' }));
    expect(Object.keys(out.properties as object)).toEqual(['id', 'name']);
    expect(out.required).toEqual(['id', 'name']);
  });

  it('does not touch `required` that points at sibling allOf properties', () => {
    const out = transformSchema(
      { allOf: [{ properties: { a: { type: 'string' } } }, { required: ['a'] }] },
      opts({ mode: 'faithful' }),
    );
    expect(out.allOf).toEqual([
      { properties: { a: { type: 'string' } } },
      { required: ['a'] },
    ]);
  });

  it('merges allOf and keeps outer keys', () => {
    const out = transformSchema(
      {
        description: 'outer',
        allOf: [
          { type: 'object', required: ['a'], properties: { a: { type: 'string' } } },
          { properties: { b: { type: 'integer' } }, required: ['b'] },
        ],
      },
      opts(),
    );
    expect(out).toEqual({
      type: 'object',
      description: 'outer',
      required: ['a', 'b'],
      properties: { a: { type: 'string' }, b: { type: 'integer' } },
    });
  });

  it('leaves allOf containing oneOf unmerged', () => {
    const input = {
      allOf: [
        { oneOf: [{ type: 'string' }, { type: 'integer' }] },
        { description: 'x' },
      ],
    };
    expect(Object.keys(transformSchema(input, opts()))).toContain('allOf');
  });

  it('titles oneOf/anyOf branches', () => {
    const out = transformSchema(
      {
        oneOf: [
          { type: 'object', properties: { a: {}, b: {} } },
          { type: 'string' },
          { title: 'Keep' },
          {},
        ],
      },
      opts(),
    );
    expect((out.oneOf as Array<{ title: string }>).map((b) => b.title)).toEqual([
      'object{a,b}',
      'string',
      'Keep',
      'option 4',
    ]);
  });

  it('collapses object unions only when asked', () => {
    const schema = {
      oneOf: [
        {
          type: 'object',
          required: ['a', 'b'],
          properties: { a: { type: 'string' }, b: { type: 'integer' } },
        },
        {
          type: 'object',
          required: ['a'],
          properties: { a: { type: 'string' }, c: { type: 'boolean' } },
        },
      ],
    };
    const plain = transformSchema(schema, opts());
    expect(plain.oneOf).toBeDefined();
    const collapsed = transformSchema(schema, opts({ simplifyUnions: true }));
    expect(collapsed.oneOf).toBeUndefined();
    expect(Object.keys(collapsed.properties as object)).toEqual(['a', 'b', 'c']);
    expect(collapsed.required).toEqual(['a']);
  });

  it('never collapses mixed unions', () => {
    const mixed = {
      oneOf: [{ type: 'string' }, { type: 'object', properties: { a: {} } }],
    };
    expect(collapseObjectUnions(mixed)).toBe(mixed);
    expect(
      collapseObjectUnions({ oneOf: [{ type: 'object', properties: { a: {} } }] }),
    ).toHaveProperty('oneOf');
  });
});

describe('transformSchema limits', () => {
  it('cuts recursive schemas (object cycles) and reports once', () => {
    const node: Record<string, unknown> = {
      title: 'Node',
      type: 'object',
      properties: {},
    };
    (node.properties as Record<string, unknown>).child = node;
    (node.properties as Record<string, unknown>).list = { type: 'array', items: node };
    const o = opts();
    const out = transformSchema(node, o);
    expect(JSON.stringify(out)).toContain('(recursive: Node)');
    expect(JSON.stringify(out).length).toBeLessThan(1000);
    expect(
      o.diagnostics.items.filter((d) => d.code === 'recursive_schema').length,
    ).toBeGreaterThan(0);
  });

  it('names untitled recursion by its path', () => {
    const node: Record<string, unknown> = { type: 'object', properties: {} };
    (node.properties as Record<string, unknown>).self = node;
    expect(JSON.stringify(transformSchema(node, opts()))).toContain(
      '(recursive: schema.self)',
    );
  });

  it('cuts schemas deeper than the limit', () => {
    let deep: Record<string, unknown> = { type: 'string' };
    for (let i = 0; i < LIMITS.maxSchemaDepth + 5; i += 1)
      deep = { type: 'object', properties: { n: deep } };
    const o = opts();
    const out = transformSchema(deep, o);
    expect(JSON.stringify(out)).toContain('(schema too deep)');
    expect(o.diagnostics.items.some((d) => d.code === 'schema_depth_exceeded')).toBe(
      true,
    );
  });

  it('caps properties per object', () => {
    const properties: Record<string, unknown> = {};
    for (let i = 0; i < LIMITS.maxPropertiesPerObject + 10; i += 1)
      properties[`p${i}`] = { type: 'string' };
    const o = opts();
    const out = transformSchema({ type: 'object', properties }, o);
    expect(Object.keys(out.properties as object)).toHaveLength(
      LIMITS.maxPropertiesPerObject,
    );
    expect(o.diagnostics.items.some((d) => d.code === 'too_many_properties')).toBe(
      true,
    );
  });

  it('never copies dangerous keys', () => {
    const evil = JSON.parse(
      '{"type":"object","__proto__":{"polluted":true},"properties":{"__proto__":{"type":"string"},"constructor":{"type":"string"},"ok":{"type":"string","default":{"__proto__":{"x":1}}}},"required":["__proto__","ok"]}',
    ) as Record<string, unknown>;
    const out = transformSchema(evil, opts());
    expect(Object.keys(out.properties as object)).toEqual(['ok']);
    expect(out.required).toEqual(['ok']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(
      Object.keys(
        (out.properties as Record<string, Record<string, unknown>>).ok
          ?.default as object,
      ),
    ).toEqual([]);
  });

  it('reports stripped invisible characters', () => {
    const o = opts();
    const out = transformSchema({ description: 'a\u200Bb\u202Ec' }, o);
    expect(out.description).toBe('abc');
    expect(o.diagnostics.items[0]?.code).toBe('stripped_invisible_chars');
  });

  it('plainCopy handles cycles, functions and depth', () => {
    const a: Record<string, unknown> = { v: 1, f: () => 1 };
    a.self = a;
    expect(plainCopy(a, new Set(), 0)).toEqual({ v: 1 });
    expect(plainCopy([1, [2]], new Set(), 0)).toEqual([1, [2]]);
    expect(plainCopy(BigInt(1), new Set(), 0)).toBeUndefined();
  });
});

describe('simplify helpers', () => {
  it('applyNullable variations', () => {
    expect(applyNullable({ type: ['string'], nullable: true })).toEqual({
      type: ['string', 'null'],
    });
    expect(applyNullable({ type: ['string', 'null'], nullable: true })).toEqual({
      type: ['string', 'null'],
    });
    expect(applyNullable({ nullable: true })).toEqual({});
    expect(applyNullable({ nullable: false, type: 'string' })).toEqual({
      type: 'string',
    });
    const same = { type: 'string' };
    expect(applyNullable(same)).toBe(same);
  });

  it('mergeAllOf is a no-op without allOf', () => {
    const s = { type: 'string' };
    expect(mergeAllOf(s)).toBe(s);
    expect(mergeAllOf({ allOf: [] })).toEqual({ allOf: [] });
  });

  it('titleUnionBranches leaves non-object branches alone', () => {
    expect(titleUnionBranches({ anyOf: ['x'] })).toEqual({ anyOf: ['x'] });
  });
});

describe('optimize-input', () => {
  it('infers date-time only for timestamp-looking names', () => {
    for (const n of [
      'createdAt',
      'created_at',
      'startDate',
      'dueDate',
      'timestamp',
      'expires_at',
      'date',
      'time',
    ]) {
      expect(propertyNameSuggestsDateTime(n), n).toBe(true);
    }
    for (const n of [
      'update',
      'candidate',
      'validate',
      'name',
      'sometimes',
      'format',
    ]) {
      expect(propertyNameSuggestsDateTime(n), n).toBe(false);
    }
  });

  it('applies to strings without format/enum, recursively', () => {
    const out = inferDateTimeFormats({
      type: 'object',
      properties: {
        createdAt: { type: 'string' },
        updatedAt: { type: 'string', format: 'date' },
        stateAt: { type: 'string', enum: ['a'] },
        count: { type: 'integer' },
        nested: {
          type: 'object',
          properties: { dueDate: { type: ['string', 'null'] } },
        },
        list: {
          type: 'array',
          items: { type: 'object', properties: { endDate: { type: 'string' } } },
        },
        either: {
          oneOf: [{ type: 'object', properties: { startDate: { type: 'string' } } }],
        },
        map: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            properties: { endDate: { type: 'string' } },
          },
        },
      },
    }) as { properties: Record<string, Record<string, unknown>> };
    const p = out.properties;
    expect(p.createdAt?.format).toBe('date-time');
    expect(p.updatedAt?.format).toBe('date');
    expect(p.stateAt?.format).toBeUndefined();
    expect(p.count?.format).toBeUndefined();
    expect(
      (p.nested?.properties as Record<string, Record<string, unknown>>).dueDate?.format,
    ).toBe('date-time');
    expect(JSON.stringify(p.list)).toContain('date-time');
    expect(JSON.stringify(p.either)).toContain('date-time');
    expect(JSON.stringify(p.map)).toContain('date-time');
  });

  it('enforces a strict root', () => {
    expect(enforceStrictRoot({ type: 'object' })).toEqual({
      type: 'object',
      additionalProperties: false,
    });
    const strict = { additionalProperties: false };
    expect(enforceStrictRoot(strict)).toBe(strict);
  });
});

describe('collectParams', () => {
  const sink = () => new DiagnosticSink();

  it('merges path-level and operation-level params (operation wins)', () => {
    const s = sink();
    const out = collectParams(
      [
        {
          name: 'id',
          in: 'path',
          schema: { type: 'string' },
          description: 'path-level',
        },
      ],
      [
        {
          name: 'id',
          in: 'path',
          schema: { type: 'integer' },
          description: 'op-level',
        },
        { name: 'q', in: 'query', schema: {} },
      ],
      s,
      'GET /x',
    );
    expect(out.params.map((p) => [p.in, p.name, p.description])).toEqual([
      ['path', 'id', 'op-level'],
      ['query', 'q', undefined],
    ]);
    expect(out.params[0]?.required).toBe(true);
  });

  it('orders path, query, header and records diagnostics for bad params', () => {
    const s = sink();
    const out = collectParams(
      undefined,
      [
        { name: 'h', in: 'header', schema: {} },
        { name: 'q', in: 'query', schema: {} },
        { name: 'p', in: 'path', schema: {} },
        { name: 'Authorization', in: 'header', schema: {} },
        { name: 'sid', in: 'cookie', schema: {} },
        { name: 'x', in: 'weird', schema: {} },
        { in: 'query' },
        'not an object',
        { name: '__proto__', in: 'query', schema: {} },
      ],
      s,
      'GET /x',
    );
    expect(out.params.map((p) => p.name)).toEqual(['p', 'q', 'h']);
    expect(s.items.map((d) => d.code).sort()).toEqual(
      // the two malformed entries produce one (deduplicated) diagnostic
      [
        'ignored_header_param',
        'invalid_parameter',
        'invalid_parameter',
        'invalid_parameter',
        'unsupported_cookie_param',
      ].sort(),
    );
  });

  it('reads content-based params and Swagger 2 collectionFormat', () => {
    const out = collectParams(
      undefined,
      [
        {
          name: 'c',
          in: 'query',
          content: { 'application/json': { schema: { type: 'object' } } },
        },
        {
          name: 'ssv',
          in: 'query',
          type: 'array',
          items: { type: 'string' },
          collectionFormat: 'ssv',
        },
        { name: 'pipes', in: 'query', type: 'array', collectionFormat: 'pipes' },
        { name: 'csvq', in: 'query', type: 'array', collectionFormat: 'csv' },
        { name: 'csvh', in: 'header', type: 'array', collectionFormat: 'csv' },
        { name: 'deep', in: 'query', style: 'deepObject', schema: { type: 'object' } },
        { name: 'plain', in: 'query', schema: { type: 'string' }, explode: false },
        { name: 'noType', in: 'query' },
      ],
      sink(),
      'GET /x',
    );
    const by = Object.fromEntries(out.params.map((p) => [p.name, p]));
    expect(by.c?.schema).toEqual({ type: 'object' });
    expect([by.ssv?.style, by.ssv?.explode]).toEqual(['spaceDelimited', false]);
    expect(by.pipes?.style).toBe('pipeDelimited');
    expect([by.csvq?.style, by.csvq?.explode]).toEqual(['form', false]);
    expect(by.csvh?.style).toBe('simple');
    expect(by.deep?.style).toBe('deepObject');
    expect(by.plain?.explode).toBe(false);
    expect(by.noType?.schema).toEqual({ type: 'string' });
  });

  it('collects Swagger 2 body and formData params', () => {
    const s = sink();
    const out = collectParams(
      undefined,
      [
        {
          name: 'b',
          in: 'body',
          required: true,
          schema: { type: 'object' },
          description: 'The body',
        },
        { name: 'b2', in: 'body', schema: {} },
        { name: 'f', in: 'formData', type: 'string', required: true },
      ],
      s,
      'POST /x',
    );
    expect(out.swaggerBody).toEqual({
      schema: { type: 'object' },
      required: true,
      description: 'The body',
    });
    expect(out.formData.map((p) => p.name)).toEqual(['f']);
    expect(s.items.some((d) => d.code === 'invalid_parameter')).toBe(true);
  });
});

describe('pickRequestBody', () => {
  const collected = { params: [], formData: [] };
  const sink = () => new DiagnosticSink();

  it('prefers JSON, then form, then multipart', () => {
    const pick = (types: string[]) =>
      pickRequestBody(
        {
          requestBody: {
            required: true,
            content: Object.fromEntries(
              types.map((t) => [t, { schema: { type: 'object' } }]),
            ),
          },
        },
        collected,
        undefined,
        sink(),
        'POST /x',
      );
    expect(pick(['multipart/form-data', 'application/json'])).toMatchObject({
      contentType: 'application/json',
    });
    expect(
      pick(['application/vnd.api+json', 'application/json; charset=utf-8']),
    ).toMatchObject({ contentType: 'application/json' });
    expect(pick(['application/vnd.api+json'])).toMatchObject({
      contentType: 'application/json',
    });
    expect(
      pick(['multipart/form-data', 'application/x-www-form-urlencoded']),
    ).toMatchObject({
      contentType: 'application/x-www-form-urlencoded',
    });
    expect(pick(['multipart/form-data'])).toMatchObject({
      contentType: 'multipart/form-data',
    });
    expect(pick(['application/xml'])).toMatchObject({
      kind: 'unsupported',
      required: true,
    });
    expect(pick([])).toBeUndefined();
  });

  it('treats a body without a schema as free-form', () => {
    expect(
      pickRequestBody(
        { requestBody: { content: { 'application/json': {} } } },
        collected,
        undefined,
        sink(),
        'POST /x',
      ),
    ).toMatchObject({ kind: 'supported', schema: {}, required: false });
  });

  it('handles Swagger 2 bodies by consumes', () => {
    const withBody = {
      params: [],
      formData: [],
      swaggerBody: { schema: { type: 'object' }, required: true },
    };
    expect(pickRequestBody({}, withBody, undefined, sink(), 'POST /x')).toMatchObject({
      contentType: 'application/json',
    });
    expect(
      pickRequestBody(
        { consumes: ['application/xml'] },
        withBody,
        undefined,
        sink(),
        'POST /x',
      ),
    ).toMatchObject({
      kind: 'unsupported',
    });
    expect(
      pickRequestBody({}, withBody, ['application/json'], sink(), 'POST /x'),
    ).toMatchObject({ kind: 'supported' });
    expect(
      pickRequestBody({}, { params: [], formData: [] }, undefined, sink(), 'POST /x'),
    ).toBeUndefined();
  });

  it('builds Swagger 2 form bodies', () => {
    const forms = {
      params: [],
      formData: [
        {
          in: 'query' as const,
          name: 'a',
          required: true,
          schema: { type: 'string' },
          style: 'form' as const,
          explode: true,
        },
        {
          in: 'query' as const,
          name: 'f',
          required: false,
          description: 'File',
          schema: { type: 'file' },
          style: 'form' as const,
          explode: true,
        },
      ],
    };
    expect(
      pickRequestBody(
        { consumes: ['application/x-www-form-urlencoded'] },
        forms,
        undefined,
        sink(),
        'POST /x',
      ),
    ).toMatchObject({
      contentType: 'multipart/form-data', // a file field forces multipart
    });
    const textOnly = {
      params: [],
      formData: [forms.formData[0] as (typeof forms.formData)[0]],
    };
    const picked = pickRequestBody({}, textOnly, undefined, sink(), 'POST /x');
    expect(picked).toMatchObject({
      contentType: 'application/x-www-form-urlencoded',
      required: true,
    });
    expect(
      pickRequestBody(
        { consumes: ['multipart/form-data'] },
        textOnly,
        undefined,
        sink(),
        'POST /x',
      ),
    ).toMatchObject({
      contentType: 'multipart/form-data',
    });
  });

  it('mediaTypeBase strips parameters and case', () => {
    expect(mediaTypeBase('Application/JSON; v=1.0')).toBe('application/json');
  });
});

describe('output schema', () => {
  it('selects 200/201/202/203 before other 2xx before default', () => {
    const json = (t: string) => ({
      content: { 'application/json': { schema: { type: t } } },
    });
    expect(
      selectOutputSchema({
        responses: {
          default: json('string'),
          '206': json('integer'),
          '201': json('object'),
        },
      }),
    ).toEqual({ type: 'object' });
    expect(
      selectOutputSchema({
        responses: {
          default: json('string'),
          '299': json('integer'),
          '204': json('boolean'),
        },
      }),
    ).toEqual({ type: 'boolean' });
    expect(selectOutputSchema({ responses: { default: json('string') } })).toEqual({
      type: 'string',
    });
    expect(
      selectOutputSchema({ responses: { '404': json('object') } }),
    ).toBeUndefined();
    expect(selectOutputSchema({})).toBeUndefined();
  });

  it('prefers JSON media and supports Swagger 2 schemas and charset parameters', () => {
    const op = {
      responses: {
        '200': {
          content: {
            'text/plain': { schema: { type: 'string' } },
            'application/json; v=1.0': { schema: { type: 'object' } },
          },
        },
      },
    };
    expect(selectOutputSchema(op)).toEqual({ type: 'object' });
    expect(
      selectOutputSchema({ responses: { '200': { schema: { type: 'array' } } } }),
    ).toEqual({ type: 'array' });
    expect(
      selectOutputSchema({
        responses: {
          '200': { content: { 'text/plain': { schema: { type: 'string' } } } },
        },
      }),
    ).toEqual({
      type: 'string',
    });
    expect(
      selectOutputSchema({
        responses: {
          '200': {
            content: { 'application/hal+json': { schema: { type: 'object' } } },
          },
        },
      }),
    ).toEqual({
      type: 'object',
    });
    expect(
      selectOutputSchema({
        responses: {
          '200': { content: { 'text/json': { schema: { type: 'object' } } } },
        },
      }),
    ).toEqual({
      type: 'object',
    });
    expect(selectOutputSchema({ responses: { '200': 'bad' } })).toBeUndefined();
    expect(
      selectOutputSchema({ responses: { '200': { description: 'no content' } } }),
    ).toBeUndefined();
  });

  it('wraps non-object roots', () => {
    expect(wrapOutputRoot({ type: 'array', items: { type: 'string' } })).toEqual({
      schema: {
        type: 'object',
        properties: { items: { type: 'array', items: { type: 'string' } } },
        required: ['items'],
      },
      wrap: 'items',
    });
    expect(wrapOutputRoot({ type: 'integer' })).toEqual({
      schema: {
        type: 'object',
        properties: { result: { type: 'integer' } },
        required: ['result'],
      },
      wrap: 'result',
    });
    expect(wrapOutputRoot({}).wrap).toBe('result');
    expect(wrapOutputRoot({ type: ['object', 'null'] }).wrap).toBe('result');
  });

  it('leaves object roots alone and types untyped ones', () => {
    expect(wrapOutputRoot({ type: 'object', properties: {} })).toEqual({
      schema: { type: 'object', properties: {} },
    });
    expect(wrapOutputRoot({ properties: { a: {} } })).toEqual({
      schema: { type: 'object', properties: { a: {} } },
    });
    expect(
      wrapOutputRoot({ oneOf: [{ type: 'object' }, { properties: {} }] }),
    ).toMatchObject({ schema: { type: 'object' } });
    expect(
      wrapOutputRoot({ oneOf: [{ type: 'object' }, { type: 'string' }] }).wrap,
    ).toBe('result');
  });
});

describe('node budget', () => {
  /** 30 levels, each with two properties pointing at the SAME next level. */
  function convergingRefs(levels: number): Record<string, unknown> {
    let node: Record<string, unknown> = { type: 'string' };
    for (let i = 0; i < levels; i++) {
      node = { type: 'object', properties: { left: node, right: node } };
    }
    return node;
  }

  it('truncates schemas whose shared refs would explode exponentially', () => {
    const o = opts();
    const started = performance.now();
    const out = transformSchema(convergingRefs(30), o);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(JSON.stringify(out)).toContain('(schema too large)');
    const codes = o.diagnostics.items.map((d) => d.code);
    expect(codes.filter((c) => c === 'schema_too_large')).toHaveLength(1);
  });

  it('caps plain copies of shared values too', () => {
    const started = performance.now();
    plainCopy(convergingRefs(30), new Set(), 0);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(LIMITS.maxSchemaNodes).toBe(20_000);
  });

  it('leaves normal schemas untouched', () => {
    const out = transformSchema(convergingRefs(5), opts());
    expect(JSON.stringify(out)).not.toContain('too large');
  });
});
