import { manualToolDefinitionSchema, type ToolOverrides } from '@specagentify/shared';
import { buildHttpRequest, renderWireTool } from '@specagentify/tool-engine';
import { analyzeSpec, generateOptionsFor } from '../imports/import-plan';
import { normalizedBytes } from '../imports/spec-parse';
import {
  applyOverridesPatch,
  effectiveTool,
  orphanedArgDescriptions,
  wirePreview,
} from './effective';
import {
  generateManualTool,
  ManualToolError,
  manualOpenApiDocument,
} from './manual-tool';

const project = { slug: 'pets', toolNamePrefix: true };

function importedRow() {
  const [candidate] = analyzeSpec(
    normalizedBytes({
      openapi: '3.0.3',
      info: { title: 'Pets', version: '1' },
      paths: {
        '/pets/{petId}': {
          get: {
            operationId: 'getPet',
            summary: 'Get a pet',
            parameters: [
              { name: 'petId', in: 'path', required: true, schema: { type: 'string' } },
            ],
            responses: { 200: { description: 'ok' } },
          },
        },
      },
    }),
    generateOptionsFor(project),
  ).candidates;
  const tool = candidate!.tool;
  return {
    base: tool as unknown as object,
    enrichment: null,
    overrides: null,
    canonicalName: tool.canonicalName,
    wireName: tool.wireName,
    enabled: true,
  };
}

describe('overrides merge patch', () => {
  it('sets, resets and merges per argument', () => {
    let doc: ToolOverrides = applyOverridesPatch(null, {
      description: 'Mine',
      argDescriptions: { petId: 'The pet', other: 'x' },
    });
    doc = applyOverridesPatch(doc, { argDescriptions: { other: null }, tags: ['a'] });
    expect(doc).toEqual({
      description: 'Mine',
      argDescriptions: { petId: 'The pet' },
      tags: ['a'],
    });
    doc = applyOverridesPatch(doc, {
      description: null,
      argDescriptions: { petId: null },
    });
    expect(doc).toEqual({ tags: ['a'] });
  });
});

describe('effective tool', () => {
  it('serves a long override description on the wire (not the generated one)', () => {
    const row = importedRow();
    const mine = `Fetch one pet by its id. ${'Use this for details. '.repeat(15)}`;
    const tool = effectiveTool(row, { description: mine });
    expect(tool.sources.description).toBe('override');
    const wire = wirePreview(tool);
    expect(wire.description).toContain('Fetch one pet by its id.');
    expect(wire).toEqual(renderWireTool(tool));
  });

  it('takes names and enabled from the row, and argument descriptions from overrides', () => {
    const row = {
      ...importedRow(),
      canonicalName: 'pets.renamed.get',
      wireName: 'pets_renamed_get',
      enabled: false,
    };
    const tool = effectiveTool(row, { argDescriptions: { petId: 'The pet id' } });
    expect(tool.wireName).toBe('pets_renamed_get');
    expect(tool.enabled).toBe(false);
    const props = (
      tool.mcpInputSchema as { properties: Record<string, { description?: string }> }
    ).properties;
    expect(props.petId!.description).toBe('The pet id');
  });

  it('lists argument descriptions whose argument is gone', () => {
    const row = importedRow();
    const tool = effectiveTool(row);
    expect(
      orphanedArgDescriptions(tool, { argDescriptions: { petId: 'a', gone: 'b' } }),
    ).toEqual(['gone']);
  });
});

describe('manual tools', () => {
  const definition = manualToolDefinitionSchema.parse({
    method: 'POST',
    path: '/orders/{orderId}/notes',
    summary: 'Add a note to an order',
    parameters: [
      { name: 'orderId', in: 'path', type: 'string', required: true },
      { name: 'notify', in: 'query', type: 'boolean' },
      { name: 'X-Request-Source', in: 'header', type: 'string' },
    ],
    requestBody: {
      required: true,
      schema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
      },
    },
  });

  it('builds an argMap that routes path, query, header and body correctly', () => {
    const tool = generateManualTool(definition, project);
    expect(tool.method).toBe('POST');
    const request = buildHttpRequest(
      tool,
      { orderId: 'o/1', notify: true, 'X-Request-Source': 'agent', text: 'Hello' },
      'https://api.example.com/v1',
    );
    const url = new URL(request.url);
    expect(url.host).toBe('api.example.com');
    expect(url.pathname).toBe('/v1/orders/o%2F1/notes');
    expect(url.searchParams.get('notify')).toBe('true');
    expect(
      Object.entries(request.headers).some(
        ([k, v]) => k.toLowerCase() === 'x-request-source' && v === 'agent',
      ),
    ).toBe(true);
    expect(request.body).toEqual({
      contentType: 'application/json',
      json: { text: 'Hello' },
    });
  });

  it('rejects paths that could change the host, query or traversal', () => {
    const bad = ['orders', '/a?b=1', '/a#x', '//evil.com/x', '/a/../b', '/a b'];
    for (const path of bad) {
      expect(
        manualToolDefinitionSchema.safeParse({ ...definition, path }).success,
      ).toBe(false);
    }
  });

  it('requires path placeholders and path params to match', () => {
    const result = manualToolDefinitionSchema.safeParse({
      ...definition,
      path: '/orders/{id}',
    });
    expect(result.success).toBe(false);
  });

  it('refuses dangerous headers', () => {
    for (const name of [
      'Authorization',
      'Host',
      'X-Forwarded-For',
      'Proxy-Auth',
      'Cookie',
      'bad header',
    ]) {
      const result = manualToolDefinitionSchema.safeParse({
        ...definition,
        parameters: [...definition.parameters, { name, in: 'header', type: 'string' }],
      });
      expect(result.success).toBe(false);
    }
  });

  it('rejects non-object, $ref or hostile body schemas', () => {
    const withBody = (schema: Record<string, unknown>) => ({
      ...definition,
      requestBody: { required: true, schema },
    });
    expect(() => manualOpenApiDocument(withBody({ type: 'array' }))).toThrow(
      ManualToolError,
    );
    expect(() =>
      manualOpenApiDocument(withBody({ properties: { a: { $ref: '#/x' } } })),
    ).toThrow('$ref');
    expect(() => manualOpenApiDocument(withBody({ huge: 'x'.repeat(70_000) }))).toThrow(
      '64 KB',
    );
  });
});
