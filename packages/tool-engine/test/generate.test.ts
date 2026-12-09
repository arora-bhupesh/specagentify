import { describe, expect, it } from 'vitest';
import { generateTools, type GeneratedTool } from '../src';
import { LIMITS, TOOL_DEFINITION_SPEC_VERSION } from '../src/constants';
import { FIXTURES, OPTS, generate, loadFixture, toolByRef } from './helpers';

describe.each(FIXTURES)('snapshot — %s', (name) => {
  it('matches the committed output', () => {
    const { tools, diagnostics } = generate(name);
    expect({ tools, diagnostics }).toMatchSnapshot();
  });
});

describe('petstore 3.0', () => {
  const { tools, diagnostics } = generate('petstore-3.0');

  it('names tools per spec v2', () => {
    expect(tools.map((t) => t.canonicalName)).toEqual([
      'petstore.orders.cancel',
      'petstore.orders.items.create',
      'petstore.pets.list',
      'petstore.pets.create',
      'petstore.pets.search',
      'petstore.pets.get',
      'petstore.pets.update',
      'petstore.pets.delete',
      'petstore.pets.count.list',
    ]);
  });

  it('records operation facts', () => {
    const del = toolByRef(tools, 'DELETE /pets/{petId}');
    expect(del.deprecated).toBe(true);
    expect(del.safety).toMatchObject({
      readOnly: false,
      operation: 'delete',
      requiresConfirmation: true,
    });
    expect(del.operationId).toBe('deletePet');
    expect(del.tags).toEqual([]);
    expect(toolByRef(tools, 'GET /pets').tags).toEqual(['pets']);
    expect(toolByRef(tools, 'GET /pets').intent).toBe('list_pets');
    expect(toolByRef(tools, 'POST /orders/{orderId}/cancel').intent).toBe(
      'cancel_orders',
    );
    expect(toolByRef(tools, 'POST /orders/{orderId}/cancel').safety).toMatchObject({
      operation: 'invoke',
      requiresConfirmation: true,
    });
  });

  it('keeps the faithful schema separate from the MCP schema', () => {
    const create = toolByRef(tools, 'POST /pets');
    const faithful = create.inputSchema.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(faithful)).toEqual(['body']);
    expect((faithful.body?.properties as Record<string, unknown>).id).toBeDefined(); // readOnly kept when faithful
    expect(create.inputSchema.required).toEqual(['body']);
    expect(Object.keys(create.mcpInputSchema.properties as object)).toEqual([
      'name',
      'tag',
      'birthDate',
    ]);
    expect(create.mcpInputSchema.additionalProperties).toBe(false);
  });

  it('drops system fields on create, keeps them on update, infers date-time', () => {
    const create = toolByRef(tools, 'POST /pets');
    const props = create.mcpInputSchema.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(props.id).toBeUndefined();
    expect(props.createdAt).toBeUndefined();
    expect(props.birthDate?.format).toBe('date-time');
    expect(props.tag?.type).toEqual(['string', 'null']);
    const update = toolByRef(tools, 'PUT /pets/{petId}');
    expect(Object.keys(update.mcpInputSchema.properties as object)).toContain('id');
  });

  it('wraps non-object output roots and records outputWrap', () => {
    expect(toolByRef(tools, 'GET /pets').mcpOutputSchema).toMatchObject({
      required: ['items'],
    });
    expect(toolByRef(tools, 'GET /pets').outputSchema).toMatchObject({ type: 'array' });
    expect(toolByRef(tools, 'GET /pets/{petId}/count').outputWrap).toBe('result');
  });

  it('detects pagination and caps maxResults by the limit parameter', () => {
    const list = toolByRef(tools, 'GET /pets');
    expect(list.metadata.pagination).toMatchObject({
      style: 'offset',
      limitParam: 'limit',
      maxLimit: 50,
    });
    expect(list.safety.maxResults).toBe(50);
    expect(toolByRef(tools, 'GET /pets/search').safety.maxResults).toBe(100);
  });

  it('reports ignored/unsupported parameters', () => {
    expect(diagnostics.map((d) => d.code).sort()).toEqual([
      'ignored_header_param',
      'unsupported_cookie_param',
    ]);
  });

  it('is enabled and carries a content hash', () => {
    for (const t of tools) {
      expect(t.suggestEnabled).toBe(true);
      expect(t.contentHash).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(TOOL_DEFINITION_SPEC_VERSION).toBe('2.0.0');
  });
});

describe('swagger 2', () => {
  const { tools } = generate('petstore-swagger2');

  it('treats POST on a single resource as update (no name collision)', () => {
    expect(toolByRef(tools, 'POST /pet').canonicalName).toBe('petstore.pets.create');
    expect(toolByRef(tools, 'POST /pet/{petId}').canonicalName).toBe(
      'petstore.pets.update',
    );
  });

  it('flags multipart as unsupported', () => {
    const upload = toolByRef(tools, 'POST /pet/{petId}/uploadImage');
    expect(upload.suggestEnabled).toBe(false);
    expect(
      (upload.mcpInputSchema.properties as Record<string, Record<string, unknown>>)
        .file,
    ).toEqual({
      type: 'string',
      format: 'binary',
    });
  });

  it('turns formData parameters into a form body', () => {
    const form = toolByRef(tools, 'POST /pet/{petId}');
    expect(
      form.argMap
        .filter((b) => b.in === 'body')
        .map((b) => b.in === 'body' && b.contentType),
    ).toEqual([
      'application/x-www-form-urlencoded',
      'application/x-www-form-urlencoded',
    ]);
  });
});

describe('OpenAPI 3.1', () => {
  const { tools } = generate('github-subset-3.1');

  it('keeps type unions and const, drops writeOnly outputs, keeps vendor extensions', () => {
    const get = toolByRef(tools, 'GET /repos/{owner}/{repo}');
    const out = get.mcpOutputSchema?.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(out.description?.type).toEqual(['string', 'null']);
    expect(out.visibility).toEqual({ const: 'public' });
    expect(out.token).toBeUndefined();
    expect(get.metadata['x-github']).toEqual({ category: 'repos' });
    expect(get.operationId).toBe('repos/get');
  });

  it('merges allOf in responses and titles oneOf branches', () => {
    const list = toolByRef(tools, 'GET /repos/{owner}/{repo}/issues');
    expect(JSON.stringify(list.mcpOutputSchema)).not.toContain('allOf');
    const create = toolByRef(tools, 'POST /repos/{owner}/{repo}/issues');
    const assignees = (
      create.mcpInputSchema.properties as Record<
        string,
        { oneOf: Array<{ title: string }> }
      >
    ).assignees;
    expect(assignees?.oneOf.map((b) => b.title)).toEqual(['string', 'array']);
  });

  it('drops readOnly body fields and system id on create', () => {
    const create = toolByRef(tools, 'POST /repos/{owner}/{repo}/issues');
    const props = Object.keys(create.mcpInputSchema.properties as object);
    expect(props).not.toContain('node_id');
    expect(props).not.toContain('id');
  });

  it('detects page pagination', () => {
    expect(
      toolByRef(tools, 'GET /repos/{owner}/{repo}/issues').metadata.pagination,
    ).toMatchObject({
      style: 'page',
      limitParam: 'per_page',
      pageParam: 'page',
      maxLimit: 100,
    });
  });

  it('can collapse unions for LLM mode', () => {
    const collapsed = generateTools(loadFixture('github-subset-3.1'), {
      ...OPTS,
      simplifyUnions: true,
    }).tools;
    const create = toolByRef(collapsed, 'POST /repos/{owner}/{repo}/issues');
    expect(create.mcpInputSchema).toBeDefined();
  });
});

describe('recursive schemas (object cycles)', () => {
  const { tools, diagnostics } = generate('recursive');

  it('generates without overflow, cuts the cycle and reports it', () => {
    const get = toolByRef(tools, 'GET /nodes/{nodeId}');
    expect(JSON.stringify(get.mcpOutputSchema)).toContain('(recursive: Node)');
    expect(JSON.stringify(get.outputSchema)).toContain('(recursive: Node)');
    expect(diagnostics.some((d) => d.code === 'recursive_schema')).toBe(true);
  });

  it('produces JSON-serialisable output and a hash', () => {
    for (const t of tools) {
      expect(() => JSON.stringify(t)).not.toThrow();
      expect(t.contentHash).toHaveLength(64);
    }
  });
});

describe('forms and unsupported inputs', () => {
  const { tools, diagnostics } = generate('form-and-multipart');

  it('supports urlencoded forms', () => {
    const login = toolByRef(tools, 'POST /login');
    expect(login.suggestEnabled).toBe(true);
    expect(login.mcpInputSchema.required).toEqual(['username', 'password']);
  });

  it('flags multipart and unsupported content types', () => {
    expect(toolByRef(tools, 'POST /upload').suggestEnabled).toBe(false);
    const legacy = toolByRef(tools, 'POST /legacy');
    expect(legacy.suggestEnabled).toBe(false);
    expect(legacy.argMap).toEqual([]);
    expect(diagnostics.map((d) => d.code).sort()).toEqual([
      'unsupported_body_content_type',
      'unsupported_cookie_param',
      'unsupported_multipart',
    ]);
  });
});

describe('argument name clashes', () => {
  const ok = { responses: { '200': { description: 'ok' } } };
  const json = (schema: unknown) => ({ content: { 'application/json': { schema } } });

  it('prefixes a clashing parameter with its location', () => {
    const doc = {
      paths: {
        '/things/{id}': {
          get: {
            parameters: [
              { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
              { name: 'id', in: 'query', schema: { type: 'string' } },
              { name: 'id', in: 'header', schema: { type: 'string' } },
            ],
            ...ok,
          },
        },
      },
    };
    const t = generateTools(doc, OPTS).tools[0] as GeneratedTool;
    expect(t.argMap.map((b) => [b.arg, b.in])).toEqual([
      ['id', 'path'],
      ['query_id', 'query'],
      ['header_id', 'header'],
    ]);
    expect(t.argMap[1]).toMatchObject({ name: 'id' });
  });

  it('keeps flattening when a body field clashes with a parameter (body_ prefix)', () => {
    const doc = {
      paths: {
        '/things/{id}': {
          put: {
            parameters: [
              { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            ],
            requestBody: {
              required: true,
              ...json({
                type: 'object',
                required: ['id', 'name'],
                properties: { id: { type: 'integer' }, name: { type: 'string' } },
              }),
            },
            ...ok,
          },
        },
      },
    };
    const t = generateTools(doc, OPTS).tools[0] as GeneratedTool;
    expect(
      t.argMap.map((b) => (b.in === 'body' ? [b.arg, b.pointer] : [b.arg, b.name])),
    ).toEqual([
      ['id', 'id'],
      ['body_id', '/id'],
      ['name', '/name'],
    ]);
    expect(t.mcpInputSchema.required).toEqual(['id', 'body_id', 'name']);
  });

  it('falls back to numeric suffixes and sanitises awkward names', () => {
    const doc = {
      paths: {
        '/x': {
          get: {
            parameters: [
              { name: 'filter[status]', in: 'query', schema: { type: 'string' } },
              { name: 'filter(status)', in: 'query', schema: { type: 'string' } },
              { name: 'query_filter_status', in: 'query', schema: { type: 'string' } },
              { name: 'filter status', in: 'query', schema: { type: 'string' } },
            ],
            ...ok,
          },
        },
      },
    };
    const t = generateTools(doc, OPTS).tools[0] as GeneratedTool;
    expect(t.argMap.map((b) => b.arg)).toEqual([
      'filter_status',
      'query_filter_status',
      'query_query_filter_status',
      'filter_status_2',
    ]);
    expect(t.argMap.map((b) => b.in !== 'body' && b.name)).toEqual([
      'filter[status]',
      'filter(status)',
      'query_filter_status',
      'filter status',
    ]);
  });

  it('names a whole-body argument requestBody when `body` is taken, then body_1', () => {
    const body = (extra: unknown[]) => ({
      paths: {
        '/x': {
          post: {
            parameters: extra,
            requestBody: json({ type: 'array', items: { type: 'string' } }),
            ...ok,
          },
        },
      },
    });
    const p = (name: string) => ({ name, in: 'query', schema: { type: 'string' } });
    expect(
      generateTools(body([p('body')]), OPTS).tools[0]?.argMap.map((b) => b.arg),
    ).toEqual(['body', 'requestBody']);
    const both = generateTools(body([p('body'), p('requestBody')]), OPTS)
      .tools[0] as GeneratedTool;
    expect(both.argMap.map((b) => b.arg)).toEqual(['body', 'requestBody', 'body_2']);
    expect(Object.keys(both.inputSchema.properties as object)).toEqual([
      'body',
      'requestBody',
      'body_1',
    ]);
  });

  it('does not require flattened fields when requestBody.required is not true', () => {
    const doc = {
      paths: {
        '/x': {
          post: {
            requestBody: json({
              type: 'object',
              required: ['a'],
              properties: { a: { type: 'string' } },
            }),
            ...ok,
          },
        },
      },
    };
    const t = generateTools(doc, OPTS).tools[0] as GeneratedTool;
    expect(t.mcpInputSchema.required).toBeUndefined();
    expect(t.argMap).toEqual([
      {
        arg: 'a',
        in: 'body',
        pointer: '/a',
        contentType: 'application/json',
        required: false,
      },
    ]);
  });
});

describe('naming at scale', () => {
  const op = (id: string) => ({
    operationId: id,
    responses: { '200': { description: 'ok' } },
  });

  it('disambiguates collisions with a stable suffix and unique wire names', () => {
    const doc = {
      paths: {
        '/api/pets': { get: op('a') },
        '/v1/pets': { get: op('b') },
        '/pets': { get: op('c') },
      },
    };
    const first = generateTools(doc, OPTS).tools;
    const names = first.map((t) => t.canonicalName);
    expect(new Set(names).size).toBe(3);
    expect(names[0]).toBe('petstore.pets.list');
    expect(names[1]).toMatch(/^petstore\.pets\.list\.[0-9a-f]{6}$/);
    expect(new Set(first.map((t) => t.wireName)).size).toBe(3);
    // Same input → same suffixes.
    expect(generateTools(doc, OPTS).tools.map((t) => t.canonicalName)).toEqual(names);
  });

  it('omits the project prefix when asked', () => {
    const { tools } = generateTools(
      { paths: { '/pets': { get: op('x') } } },
      { projectSlug: 'x', includeProjectPrefix: false },
    );
    expect(tools[0]?.canonicalName).toBe('pets.list');
  });
});

describe('robustness', () => {
  it('never throws on garbage and reports diagnostics', () => {
    for (const doc of [
      null,
      undefined,
      1,
      'x',
      [],
      {},
      { paths: 5 },
      { paths: { '/a': 5, '/b': { get: 'x' } } },
    ]) {
      const r = generateTools(doc, OPTS);
      expect(r.tools).toEqual([]);
      expect(r.diagnostics.length).toBeGreaterThan(0);
    }
  });

  it('skips operations that throw and keeps going', () => {
    const evil = { get: { operationId: 'ok', responses: {} } };
    const doc = {
      paths: {
        '/boom': {
          get: {
            get tags(): never {
              throw new Error('kaboom');
            },
          },
        },
        '/fine': evil,
      },
    };
    const r = generateTools(doc, OPTS);
    expect(r.tools.map((t) => t.sourceOperationRef)).toEqual(['GET /fine']);
    expect(
      r.diagnostics.find((d) => d.code === 'invalid_operation')?.message,
    ).toContain('kaboom');
  });

  it('normalises path keys and ignores dangerous ones', () => {
    const doc = JSON.parse(
      '{"paths":{"pets":{"get":{"responses":{}}},"__proto__":{"get":{"responses":{}}},"/x":{"get":{"parameters":[{"name":"constructor","in":"query"}],"responses":{}}}}}',
    ) as Record<string, unknown>;
    const { tools } = generateTools(doc, OPTS);
    expect(tools.map((t) => t.sourceOperationRef)).toEqual(['GET /pets', 'GET /x']);
    expect(tools[1]?.argMap).toEqual([]);
  });

  it('caps the number of operations', () => {
    const paths: Record<string, unknown> = {};
    for (let i = 0; i < LIMITS.maxOperations + 25; i += 1)
      paths[`/r${i}`] = { get: { responses: {} } };
    const r = generateTools({ paths }, OPTS);
    expect(r.tools).toHaveLength(LIMITS.maxOperations);
    expect(r.diagnostics.some((d) => d.code === 'too_many_operations')).toBe(true);
  });

  it('flags hidden characters stripped from operation text', () => {
    const r = generateTools(
      { paths: { '/x': { get: { summary: 'List\u200B things', responses: {} } } } },
      OPTS,
    );
    expect(r.tools[0]?.description).toContain('List things');
    expect(r.diagnostics.some((d) => d.code === 'stripped_invisible_chars')).toBe(true);
  });

  it('sorts operations deterministically regardless of document order', () => {
    const a = {
      paths: {
        '/b': { post: { responses: {} }, get: { responses: {} } },
        '/a': { get: { responses: {} } },
      },
    };
    const b = {
      paths: {
        '/a': { get: { responses: {} } },
        '/b': { get: { responses: {} }, post: { responses: {} } },
      },
    };
    const refs = (d: unknown): string[] =>
      generateTools(d, OPTS).tools.map((t: GeneratedTool) => t.sourceOperationRef);
    expect(refs(a)).toEqual(['GET /a', 'GET /b', 'POST /b']);
    expect(refs(a)).toEqual(refs(b));
  });

  it('unresolved $ref schemas degrade gracefully', () => {
    const doc = {
      paths: {
        '/x': {
          post: {
            requestBody: {
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/X' } },
              },
            },
            responses: {
              '200': {
                content: {
                  'application/json': { schema: { $ref: '#/components/schemas/Y' } },
                },
              },
            },
          },
        },
      },
    };
    const r = generateTools(doc, OPTS);
    expect(r.diagnostics.some((d) => d.code === 'unresolved_ref')).toBe(true);
    expect(r.tools).toHaveLength(1);
  });

  it('contentHash ignores naming but reflects operation changes', () => {
    const doc = (summary: string) => ({
      paths: { '/pets': { get: { summary, responses: {} } } },
    });
    const a = generateTools(doc('A'), OPTS).tools[0];
    const renamed = generateTools(doc('A'), {
      projectSlug: 'other',
      includeProjectPrefix: true,
    }).tools[0];
    const changed = generateTools(doc('B'), OPTS).tools[0];
    expect(renamed?.contentHash).toBe(a?.contentHash);
    expect(changed?.contentHash).not.toBe(a?.contentHash);
  });
});
