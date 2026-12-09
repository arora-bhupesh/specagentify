import { describe, expect, it } from 'vitest';
import type { ArgBinding, RequestableTool } from '../types';
import { buildHttpRequest, ToolArgumentError } from './build-http-request';
import {
  escapePointerToken,
  parsePointer,
  setByPointer,
  unescapePointerToken,
} from './pointer';
import { serializeQueryParam, serializeSimple } from './serialize';
import { sanitizeArgName } from './arg-map';

const BASE = 'https://api.example.com/v1';

function tool(
  method: RequestableTool['method'],
  canonicalPath: string,
  argMap: ArgBinding[],
): RequestableTool {
  return { method, canonicalPath, argMap };
}

const path = (arg: string, name = arg): ArgBinding => ({
  arg,
  in: 'path',
  name,
  required: true,
});
const query = (
  arg: string,
  name = arg,
  extra: Partial<Extract<ArgBinding, { in: 'query' }>> = {},
): ArgBinding => ({ arg, in: 'query', name, ...extra }) as ArgBinding;
const header = (arg: string, name = arg): ArgBinding => ({ arg, in: 'header', name });
const body = (arg: string, pointer: string, required = false): ArgBinding => ({
  arg,
  in: 'body',
  pointer,
  contentType: 'application/json',
  required,
});

function fails(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ToolArgumentError);
    expect((e as ToolArgumentError).code).toBe(code);
    return;
  }
  throw new Error(`expected ToolArgumentError ${code}`);
}

describe('buildHttpRequest: path', () => {
  it('encodes values and keeps the base URL path prefix', () => {
    const plan = buildHttpRequest(
      tool('GET', '/pets/{petId}', [path('petId')]),
      { petId: 'a b/c' },
      BASE,
    );
    expect(plan.url).toBe('https://api.example.com/v1/pets/a%20b%2Fc');
    expect(plan.method).toBe('GET');
  });

  it('tolerates a trailing slash on the base URL', () => {
    const plan = buildHttpRequest(
      tool('GET', '/p/{id}', [path('id')]),
      { id: 1 },
      `${BASE}///`,
    );
    expect(plan.url).toBe('https://api.example.com/v1/p/1');
  });

  it('rejects dot segments', () => {
    const t = tool('GET', '/pets/{id}', [path('id')]);
    fails(() => buildHttpRequest(t, { id: '..' }, BASE), 'invalid_arg');
    fails(() => buildHttpRequest(t, { id: '.' }, BASE), 'invalid_arg');
    fails(() => buildHttpRequest(t, { id: [] }, BASE), 'invalid_arg');
  });

  it('cannot escape the host via path values', () => {
    const plan = buildHttpRequest(
      tool('GET', '/x/{id}', [path('id')]),
      { id: '@evil.com/?q=#' },
      BASE,
    );
    expect(new URL(plan.url).host).toBe('api.example.com');
    expect(new URL(plan.url).search).toBe('');
  });

  it('errors when a required path arg is missing', () => {
    fails(
      () => buildHttpRequest(tool('GET', '/pets/{id}', [path('id')]), {}, BASE),
      'missing_required_arg',
    );
  });

  it('errors on unresolved templates', () => {
    fails(
      () => buildHttpRequest(tool('GET', '/pets/{id}', []), {}, BASE),
      'missing_required_arg',
    );
  });

  it('maps an MCP arg name back to a different wire name', () => {
    const plan = buildHttpRequest(
      tool('GET', '/r/{issue_number}', [path('issue-number', 'issue_number')]),
      { 'issue-number': 7 },
      BASE,
    );
    expect(plan.url.endsWith('/r/7')).toBe(true);
  });

  it('ignores prototype keys on args', () => {
    const args = JSON.parse('{"__proto__": {"id": 1}}') as Record<string, unknown>;
    fails(
      () => buildHttpRequest(tool('GET', '/x/{id}', [path('id')]), args, BASE),
      'missing_required_arg',
    );
  });
});

describe('buildHttpRequest: query', () => {
  it('explodes arrays by default (form, explode=true)', () => {
    const plan = buildHttpRequest(
      tool('GET', '/p', [query('status', 'status', { style: 'form', explode: true })]),
      { status: ['a', 'b c'] },
      BASE,
    );
    expect(plan.url).toBe(`${BASE}/p?status=a&status=b%20c`);
  });

  it('joins arrays when explode=false and honours space/pipe delimiters', () => {
    const csv = buildHttpRequest(
      tool('GET', '/p', [query('l', 'l', { style: 'form', explode: false })]),
      { l: ['x', 'y'] },
      BASE,
    );
    expect(csv.url).toBe(`${BASE}/p?l=x%2Cy`);
    const pipe = buildHttpRequest(
      tool('GET', '/p', [query('l', 'l', { style: 'pipeDelimited', explode: false })]),
      { l: ['x', 'y'] },
      BASE,
    );
    expect(pipe.url).toBe(`${BASE}/p?l=x%7Cy`);
    const space = buildHttpRequest(
      tool('GET', '/p', [query('l', 'l', { style: 'spaceDelimited', explode: false })]),
      { l: ['x', 'y'] },
      BASE,
    );
    expect(space.url).toBe(`${BASE}/p?l=x%20y`);
  });

  it('serialises deepObject and exploded objects', () => {
    expect(serializeQueryParam('f', { a: 1, b: 'x' }, 'deepObject', true)).toEqual([
      'f%5Ba%5D=1',
      'f%5Bb%5D=x',
    ]);
    expect(serializeQueryParam('f', { a: 1, b: 'x' }, 'form', true)).toEqual([
      'a=1',
      'b=x',
    ]);
    expect(serializeQueryParam('f', { a: 1 }, 'form', false)).toEqual(['f=a%2C1']);
    expect(serializeQueryParam('f', {}, 'form', false)).toEqual([]);
  });

  it('skips undefined/null and empty arrays; stringifies scalars', () => {
    const plan = buildHttpRequest(
      tool('GET', '/p', [query('a'), query('b'), query('c'), query('d'), query('e')]),
      { a: undefined, b: null, c: [], d: true, e: 5 },
      BASE,
    );
    expect(plan.url).toBe(`${BASE}/p?d=true&e=5`);
  });

  it('JSON-encodes nested values inside arrays', () => {
    expect(serializeQueryParam('x', [{ a: 1 }], 'form', true)).toEqual([
      'x=%7B%22a%22%3A1%7D',
    ]);
    expect(serializeQueryParam('x', 'v', 'form', true)).toEqual(['x=v']);
  });
});

describe('buildHttpRequest: headers', () => {
  it('sets headers lower-cased', () => {
    const plan = buildHttpRequest(
      tool('GET', '/p', [header('X-Request-Id')]),
      { 'X-Request-Id': 'abc' },
      BASE,
    );
    expect(plan.headers).toEqual({ 'x-request-id': 'abc' });
  });

  it('rejects CR/LF injection and forbidden names', () => {
    fails(
      () =>
        buildHttpRequest(
          tool('GET', '/p', [header('X-A')]),
          { 'X-A': 'a\r\nHost: evil' },
          BASE,
        ),
      'invalid_arg',
    );
    fails(
      () =>
        buildHttpRequest(
          tool('GET', '/p', [header('Host')]),
          { Host: 'evil.com' },
          BASE,
        ),
      'invalid_arg',
    );
    fails(
      () =>
        buildHttpRequest(
          tool('GET', '/p', [header('Proxy-Authorization')]),
          { 'Proxy-Authorization': 'x' },
          BASE,
        ),
      'invalid_arg',
    );
    fails(
      () =>
        buildHttpRequest(
          tool('GET', '/p', [header('bad name')]),
          { 'bad name': 'x' },
          BASE,
        ),
      'invalid_arg',
    );
  });

  it('serialises array and object header values', () => {
    expect(serializeSimple(['a', 'b'], false, false)).toBe('a,b');
    expect(serializeSimple({ a: 1, b: 2 }, true, false)).toBe('a=1,b=2');
    expect(serializeSimple({ a: 1, b: 2 }, false, false)).toBe('a,1,b,2');
  });
});

describe('buildHttpRequest: body', () => {
  it('rebuilds a flattened JSON body from pointers (W1 regression)', () => {
    const plan = buildHttpRequest(
      tool('POST', '/pets', [
        body('name', '/name', true),
        body('tag', '/tag'),
        body('owner_name', '/owner/name'),
      ]),
      { name: 'Rex', owner_name: 'Sam' },
      BASE,
    );
    expect(plan.body).toEqual({
      contentType: 'application/json',
      json: { name: 'Rex', owner: { name: 'Sam' } },
    });
  });

  it('sends a whole-body argument as-is', () => {
    const plan = buildHttpRequest(
      tool('POST', '/x', [body('body', '', true)]),
      { body: [1, 2] },
      BASE,
    );
    expect(plan.body).toEqual({ contentType: 'application/json', json: [1, 2] });
  });

  it('sends no body when no body arg is present', () => {
    const plan = buildHttpRequest(
      tool('POST', '/x', [body('name', '/name')]),
      {},
      BASE,
    );
    expect(plan.body).toBeUndefined();
  });

  it('errors on a missing required body field', () => {
    fails(
      () =>
        buildHttpRequest(tool('POST', '/x', [body('name', '/name', true)]), {}, BASE),
      'missing_required_arg',
    );
  });

  it('refuses prototype-polluting pointers', () => {
    fails(
      () =>
        buildHttpRequest(
          tool('POST', '/x', [body('a', '/__proto__/polluted')]),
          { a: 1 },
          BASE,
        ),
      'invalid_arg',
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('rejects malformed pointers', () => {
    fails(
      () =>
        buildHttpRequest(tool('POST', '/x', [body('a', 'no-slash')]), { a: 1 }, BASE),
      'invalid_arg',
    );
  });

  it('serialises form bodies', () => {
    const form: ArgBinding[] = [
      {
        arg: 'u',
        in: 'body',
        pointer: '/user name',
        contentType: 'application/x-www-form-urlencoded',
      },
      {
        arg: 'scope',
        in: 'body',
        pointer: '/scope',
        contentType: 'application/x-www-form-urlencoded',
      },
    ];
    const plan = buildHttpRequest(
      tool('POST', '/login', form),
      { u: 'a b', scope: ['x', 'y'] },
      BASE,
    );
    expect(plan.body).toEqual({
      contentType: 'application/x-www-form-urlencoded',
      form: 'user%20name=a%20b&scope=x&scope=y',
    });
  });

  it('rejects a non-object form body', () => {
    const form: ArgBinding[] = [
      {
        arg: 'body',
        in: 'body',
        pointer: '',
        contentType: 'application/x-www-form-urlencoded',
      },
    ];
    fails(
      () => buildHttpRequest(tool('POST', '/x', form), { body: 'text' }, BASE),
      'invalid_arg',
    );
  });

  it('refuses multipart', () => {
    const mp: ArgBinding[] = [
      { arg: 'f', in: 'body', pointer: '/f', contentType: 'multipart/form-data' },
    ];
    fails(
      () => buildHttpRequest(tool('POST', '/x', mp), { f: 'x' }, BASE),
      'unsupported_content_type',
    );
  });
});

describe('buildHttpRequest: null and required bodies', () => {
  const field: ArgBinding[] = [
    { arg: 'note', in: 'body', pointer: '/note', contentType: 'application/json' },
  ];

  it('keeps an explicit null body field but drops undefined', () => {
    expect(
      buildHttpRequest(tool('PATCH', '/x', field), { note: null }, BASE).body,
    ).toEqual({ contentType: 'application/json', json: { note: null } });
    expect(
      buildHttpRequest(tool('PATCH', '/x', field), { note: undefined }, BASE).body,
    ).toBeUndefined();
  });

  it('still treats a null query/header/whole-body arg as not provided', () => {
    const whole: ArgBinding[] = [
      { arg: 'body', in: 'body', pointer: '', contentType: 'application/json' },
      { arg: 'q', in: 'query', name: 'q' },
    ];
    const plan = buildHttpRequest(
      tool('POST', '/x', whole),
      { body: null, q: null },
      BASE,
    );
    expect(plan.body).toBeUndefined();
    expect(plan.url).toBe(`${BASE}/x`);
  });

  it('sends an empty object when the body is required but no field is given', () => {
    const required: ArgBinding[] = [
      {
        arg: 'note',
        in: 'body',
        pointer: '/note',
        contentType: 'application/json',
        bodyRequired: true,
      },
    ];
    expect(buildHttpRequest(tool('POST', '/x', required), {}, BASE).body).toEqual({
      contentType: 'application/json',
      json: {},
    });
  });
});

describe('buildHttpRequest: base URL', () => {
  it('rejects a base URL with a query string or fragment', () => {
    fails(
      () => buildHttpRequest(tool('GET', '/p', []), {}, 'https://x.com/v1?key=1'),
      'invalid_base_url',
    );
    fails(
      () => buildHttpRequest(tool('GET', '/p', []), {}, 'https://x.com/v1#frag'),
      'invalid_base_url',
    );
  });

  it('rejects non-http base URLs', () => {
    fails(
      () => buildHttpRequest(tool('GET', '/p', []), {}, 'file:///etc'),
      'invalid_base_url',
    );
    fails(
      () => buildHttpRequest(tool('GET', '/p', []), {}, 'not a url'),
      'invalid_base_url',
    );
  });
});

describe('pointer helpers', () => {
  it('escapes and unescapes tokens', () => {
    expect(escapePointerToken('a/b~c')).toBe('a~1b~0c');
    expect(unescapePointerToken('a~1b~0c')).toBe('a/b~c');
    expect(parsePointer('')).toEqual([]);
    expect(parsePointer('/a~1b/c')).toEqual(['a/b', 'c']);
  });

  it('sets nested values and overwrites non-objects', () => {
    const root: Record<string, unknown> = { a: 1 };
    setByPointer(root, '/a/b', 2);
    expect(root).toEqual({ a: { b: 2 } });
    expect(() => setByPointer(root, '', 1)).toThrow();
  });
});

describe('sanitizeArgName', () => {
  it.each([
    ['filter[status]', 'filter_status'],
    ['X-Request-Id', 'X-Request-Id'],
    ['  ', 'arg'],
    ['__proto__', 'proto'],
    ['constructor', 'arg'],
    ['prototype', 'arg'],
    ['a b', 'a_b'],
  ])('%s → %s', (input, expected) => {
    expect(sanitizeArgName(input)).toBe(expected);
  });

  it('caps the length', () => {
    expect(sanitizeArgName('x'.repeat(100))).toHaveLength(64);
  });
});
