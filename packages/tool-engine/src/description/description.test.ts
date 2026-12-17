import { describe, expect, it } from 'vitest';
import { MCP_WIRE_DESCRIPTION_BODY_MAX, MAX_DESCRIPTION } from '../constants';
import { detectPagination } from '../pagination/detect';
import { formatSafetyPrefix, toMcpAnnotations } from '../safety/annotations';
import { deriveToolSafety } from '../safety/safety';
import type { ArgBinding, StructuredDescription } from '../types';
import { renderToolDescription } from './render';
import {
  buildStructuredDescription,
  descriptionSentence,
  hasWeakDescription,
  withDescriptionSentence,
} from './structured';
import { compactDescription } from './wire-compact';

const baseInput = {
  method: 'GET' as const,
  canonicalPath: '/pets',
  resource: 'pets',
  action: 'list' as const,
  queryParamNames: [] as string[],
  hasBody: false,
};

describe('weak descriptions', () => {
  const build = (operation: object) =>
    buildStructuredDescription({ ...baseInput, operation });

  it('recognises our own template and very short text', () => {
    expect(hasWeakDescription(build({}))).toBe(true);
    expect(hasWeakDescription(build({ summary: 'Pets' }))).toBe(true);
    expect(
      hasWeakDescription(build({ description: 'Returns every pet in the store.' })),
    ).toBe(false);
  });

  it('swaps the sentence and keeps the rest', () => {
    const before = build({});
    const after = withDescriptionSentence(before, 'Lists pets, newest first.');
    expect(descriptionSentence(after)).toBe('Lists pets, newest first.');
    expect(renderToolDescription(after)).toContain('GET /pets');
    expect({ ...after, context: before.context }).toEqual(before);
  });
});

describe('buildStructuredDescription', () => {
  it('prefers a long description, then the summary, then a template', () => {
    const long = buildStructuredDescription({
      ...baseInput,
      operation: {
        description: 'Returns every pet in the store.',
        summary: 'List pets',
      },
    });
    expect(long.context).toBe('Returns every pet in the store. Endpoint: GET /pets.');

    const summary = buildStructuredDescription({
      ...baseInput,
      operation: { description: 'short', summary: 'List all pets' },
    });
    expect(summary.context).toBe('List all pets. Endpoint: GET /pets.');

    const template = buildStructuredDescription({ ...baseInput, operation: {} });
    expect(template.context).toBe('List pets. Endpoint: GET /pets.');
  });

  it.each([
    ['search', 'Search pets.'],
    ['create', 'Create pets.'],
    ['update', 'Update pets.'],
    ['delete', 'Delete pets.'],
    ['get', 'Get pet using path parameter values.'],
    ['invoke', 'Invoke this operation for pets.'],
  ] as const)('template for %s', (action, expected) => {
    const sd = buildStructuredDescription({ ...baseInput, action, operation: {} });
    expect(sd.context.startsWith(expected)).toBe(true);
  });

  it('uses the RPC verb in the template', () => {
    const sd = buildStructuredDescription({
      ...baseInput,
      method: 'POST',
      canonicalPath: '/orders/{id}/cancel',
      resource: 'orders',
      action: 'invoke',
      rpcVerb: 'cancel',
      operation: {},
    });
    expect(sd.context.startsWith('Cancel order.')).toBe(true);
    expect(sd.verb).toBe('cancel');
  });

  it('lists up to 8 query params and counts the rest', () => {
    const names = Array.from({ length: 11 }, (_, i) => `q${i}`);
    const sd = buildStructuredDescription({
      ...baseInput,
      queryParamNames: names,
      operation: {},
    });
    expect(sd.constraints[0]).toBe(
      'Query parameters: q0, q1, q2, q3, q4, q5, q6, q7 (+3 more).',
    );
  });

  it('adds delete and partial-body constraints', () => {
    expect(
      buildStructuredDescription({
        ...baseInput,
        action: 'delete',
        method: 'DELETE',
        operation: {},
      }).constraints,
    ).toEqual(['This deletion is permanent and cannot be undone.']);
    expect(
      buildStructuredDescription({
        ...baseInput,
        action: 'update',
        method: 'PATCH',
        hasBody: true,
        operation: {},
      }).constraints,
    ).toEqual(['Only fields included in the request body are applied.']);
  });

  it('does not repeat tags and keeps the Endpoint line when the text is long', () => {
    const sd = buildStructuredDescription({
      ...baseInput,
      operation: { description: 'x'.repeat(3000), tags: ['secret-tag'] },
    });
    expect(sd.context).not.toContain('secret-tag');
    expect(sd.context.endsWith('Endpoint: GET /pets.')).toBe(true);
    expect(sd.context.length).toBeLessThanOrEqual(900);
  });

  it('sanitises untrusted text', () => {
    const sd = buildStructuredDescription({
      ...baseInput,
      operation: { description: 'Hello\u200B   world\u0007 — all good here.' },
    });
    expect(sd.context.startsWith('Hello world — all good here.')).toBe(true);
  });
});

describe('renderToolDescription', () => {
  const sd = (over: Partial<StructuredDescription>): StructuredDescription => ({
    action: 'list',
    resource: 'pets',
    context: '',
    constraints: [],
    ...over,
  });

  it('joins context and constraints', () => {
    expect(
      renderToolDescription(
        sd({ context: 'List pets. Endpoint: GET /pets.', constraints: ['A.', ' B. '] }),
      ),
    ).toBe('List pets. Endpoint: GET /pets. A. B.');
  });

  it('falls back to a verb + resource lead when the context is empty', () => {
    expect(renderToolDescription(sd({}))).toBe('List pets.');
    expect(
      renderToolDescription(
        sd({ action: 'invoke', verb: 'cancel', resource: 'orders' }),
      ),
    ).toBe('Cancel orders.');
  });

  it('caps at 1024 characters', () => {
    expect(renderToolDescription(sd({ context: 'x'.repeat(5000) }))).toHaveLength(
      MAX_DESCRIPTION,
    );
  });
});

describe('compactDescription (wire)', () => {
  it('leaves short descriptions alone', () => {
    expect(compactDescription('  Short one. ')).toEqual({ text: 'Short one.' });
  });

  it('moves constraints out when that makes it fit', () => {
    const sd: StructuredDescription = {
      action: 'list',
      resource: 'pets',
      context: 'List the pets in the store. Endpoint: GET /pets.',
      constraints: ['Query parameters: ' + 'a, '.repeat(60) + 'z.'],
    };
    const full = renderToolDescription(sd);
    expect(full.length).toBeGreaterThan(MCP_WIRE_DESCRIPTION_BODY_MAX);
    const out = compactDescription(full, sd);
    expect(out.text).toBe('List the pets in the store. Endpoint: GET /pets.');
    expect(out.selectionConstraints).toEqual(sd.constraints);
  });

  it('truncates when the lead alone is too long, still surfacing constraints', () => {
    const sd: StructuredDescription = {
      action: 'list',
      resource: 'pets',
      context: 'y'.repeat(400) + ' Endpoint: GET /pets.',
      constraints: ['C.'],
    };
    const out = compactDescription(renderToolDescription(sd), sd);
    expect(out.text.length).toBeLessThanOrEqual(MCP_WIRE_DESCRIPTION_BODY_MAX);
    expect(out.text.endsWith('…')).toBe(true);
    expect(out.selectionConstraints).toEqual(['C.']);
  });

  it('never swaps a hand-written description for the structured one', () => {
    const sd: StructuredDescription = {
      action: 'list',
      resource: 'pets',
      context: 'List the pets in the store. Endpoint: GET /pets.',
      constraints: ['Query parameters: ' + 'a, '.repeat(60) + 'z.'],
    };
    const mine = `My own words about pets. ${'Detail. '.repeat(40)}`;
    const out = compactDescription(mine, sd);
    expect(out.text.startsWith('My own words about pets.')).toBe(true);
    expect(out.text.endsWith('…')).toBe(true);
    expect(out.selectionConstraints).toBeUndefined();
  });

  it('truncates without constraints when none exist', () => {
    const out = compactDescription('z'.repeat(500));
    expect(out.text).toHaveLength(MCP_WIRE_DESCRIPTION_BODY_MAX);
    expect(out.selectionConstraints).toBeUndefined();
  });
});

describe('deriveToolSafety', () => {
  it.each([
    [
      'GET',
      'list',
      {
        readOnly: true,
        operation: 'list',
        idempotent: true,
        maxResults: 100,
        requiresConfirmation: false,
        allowedOperations: ['http:read'],
      },
    ],
    [
      'GET',
      'get',
      {
        readOnly: true,
        operation: 'get',
        idempotent: true,
        requiresConfirmation: false,
        allowedOperations: ['http:read'],
      },
    ],
    [
      'POST',
      'create',
      {
        readOnly: false,
        operation: 'create',
        idempotent: false,
        requiresConfirmation: false,
        allowedOperations: ['http:write'],
      },
    ],
    [
      'PUT',
      'update',
      {
        readOnly: false,
        operation: 'update',
        idempotent: true,
        requiresConfirmation: false,
        allowedOperations: ['http:write'],
      },
    ],
    [
      'PATCH',
      'update',
      {
        readOnly: false,
        operation: 'update',
        idempotent: false,
        requiresConfirmation: false,
        allowedOperations: ['http:write'],
      },
    ],
    [
      'DELETE',
      'delete',
      {
        readOnly: false,
        operation: 'delete',
        idempotent: true,
        requiresConfirmation: true,
        allowedOperations: ['http:write'],
      },
    ],
  ] as const)('%s %s', (method, action, expected) => {
    expect(deriveToolSafety(method, action)).toEqual(expected);
  });

  it('caps maxResults from the pagination hint and covers search', () => {
    expect(deriveToolSafety('GET', 'search', { maxResults: 20 }).maxResults).toBe(20);
  });

  it('treats RPC verbs as invoke; destructive ones need confirmation', () => {
    const cancel = deriveToolSafety('POST', 'invoke', { rpcVerb: 'cancel' });
    expect(cancel).toMatchObject({
      readOnly: false,
      operation: 'invoke',
      idempotent: false,
      requiresConfirmation: true,
    });
    expect(
      deriveToolSafety('POST', 'invoke', { rpcVerb: 'send' }).requiresConfirmation,
    ).toBe(false);
  });
});

describe('annotations and prefixes (spec §9.3/§9.4)', () => {
  it('maps safety to annotations', () => {
    expect(toMcpAnnotations({ readOnly: true, idempotent: true })).toEqual({
      readOnlyHint: true,
      openWorldHint: true,
      idempotentHint: true,
    });
    expect(
      toMcpAnnotations({ readOnly: false, operation: 'delete', idempotent: true }),
    ).toMatchObject({
      destructiveHint: true,
    });
    expect(toMcpAnnotations({ readOnly: false, operation: 'update' })).toMatchObject({
      destructiveHint: false,
    });
    expect(
      toMcpAnnotations({
        readOnly: false,
        operation: 'invoke',
        requiresConfirmation: true,
      }),
    ).toMatchObject({
      destructiveHint: true,
    });
  });

  it('formats the safety prefix', () => {
    expect(formatSafetyPrefix({ readOnly: true, maxResults: 100 })).toBe(
      '[Read-only; max ~100 results] ',
    );
    expect(formatSafetyPrefix({ readOnly: true })).toBe('[Read-only] ');
    expect(formatSafetyPrefix({ readOnly: false })).toBe('[Mutating] ');
  });
});

describe('detectPagination', () => {
  const q = (name: string): ArgBinding => ({ arg: name, in: 'query', name });

  it('detects cursor, page, offset and limit-only', () => {
    const schema = {
      type: 'object',
      properties: { limit: { type: 'integer', default: 20, maximum: 50 } },
    };
    expect(
      detectPagination({ argMap: [q('limit'), q('cursor')], mcpInputSchema: schema }),
    ).toMatchObject({
      style: 'cursor',
      limitParam: 'limit',
      cursorParam: 'cursor',
      defaultLimit: 20,
      maxLimit: 50,
    });
    expect(
      detectPagination({
        argMap: [q('per_page'), q('page')],
        mcpInputSchema: { properties: {} },
      }),
    ).toMatchObject({
      style: 'page',
      limitParam: 'per_page',
      pageParam: 'page',
    });
    expect(
      detectPagination({ argMap: [q('skip'), q('take')], mcpInputSchema: {} }),
    ).toMatchObject({
      style: 'offset',
      offsetParam: 'skip',
      limitParam: 'take',
    });
    expect(
      detectPagination({ argMap: [q('limit')], mcpInputSchema: {} }),
    ).toMatchObject({ style: 'unknown', limitParam: 'limit' });
  });

  it('uses response fields and returns undefined when nothing is paginated', () => {
    expect(
      detectPagination({
        argMap: [],
        mcpInputSchema: {},
        mcpOutputSchema: {
          type: 'object',
          properties: { next_cursor: { type: 'string' } },
        },
      }),
    ).toMatchObject({
      style: 'cursor',
      guidance: 'Responses are paginated; follow the next-page field.',
    });
    expect(
      detectPagination({ argMap: [q('filter')], mcpInputSchema: {} }),
    ).toBeUndefined();
    expect(
      detectPagination({
        argMap: [{ arg: 'id', in: 'path', name: 'id' }],
        mcpInputSchema: {},
      }),
    ).toBeUndefined();
  });

  it('writes guidance that names the continuation argument', () => {
    const hint = detectPagination({ argMap: [q('after')], mcpInputSchema: {} });
    expect(hint?.guidance).toBe('Use "after" to continue.');
    const both = detectPagination({
      argMap: [q('limit'), q('after')],
      mcpInputSchema: {},
    });
    expect(both?.guidance).toBe(
      'Use "limit" to bound results and "after" to continue.',
    );
  });
});
