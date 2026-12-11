import type { HookStep } from '@specagentify/shared';
import {
  HookClock,
  HookFailure,
  type HookRecord,
  mapErrorMessage,
  orderHooks,
  type ReadyHook,
  renderTemplate,
  retryPolicy,
  runArgHooks,
  runRequestHooks,
  runResponseHooks,
  selectHooks,
  type TraceRow,
  wrapHookedOutput,
} from './engine';

const P = 'p1';
const tool = {
  id: 't1',
  canonicalName: 'orders_list',
  tags: ['Orders'],
  readOnly: true,
};
const clock = () => new HookClock();
const ready = (...steps: HookStep[]): ReadyHook[] => [{ name: 'h', steps }];

function record(overrides: Partial<HookRecord>): HookRecord {
  return {
    id: overrides.id ?? 'id',
    name: overrides.name ?? 'hook',
    scope: 'ACCOUNT',
    phase: 'POST',
    projectId: null,
    toolId: null,
    steps: [{ type: 'pick', path: 'data' }],
    appliesTo: null,
    priority: 100,
    enabled: true,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  };
}

describe('selection and order', () => {
  it('orders workspace → project → tool, then priority, then age', () => {
    const ordered = orderHooks([
      record({
        id: 'c',
        name: 'tool',
        scope: 'TOOL',
        projectId: P,
        toolId: 't1',
        priority: 999,
      }),
      record({
        id: 'b',
        name: 'project-low',
        scope: 'PROJECT',
        projectId: P,
        priority: 1,
      }),
      record({ id: 'a', name: 'account', scope: 'ACCOUNT', priority: 0 }),
      record({
        id: 'd',
        name: 'project-high',
        scope: 'PROJECT',
        projectId: P,
        priority: 500,
      }),
    ]);
    expect(ordered.map((h) => h.name)).toEqual([
      'account',
      'project-high',
      'project-low',
      'tool',
    ]);
  });

  it('filters by phase, enabled, project, tool and tags', () => {
    const hooks = [
      record({ name: 'on', appliesTo: { tags: ['orders'] } }),
      record({ name: 'off', enabled: false }),
      record({ name: 'pre', phase: 'PRE', steps: [{ type: 'remove_arg', arg: 'x' }] }),
      record({ name: 'other-project', scope: 'PROJECT', projectId: 'p2' }),
      record({ name: 'other-tool', scope: 'TOOL', projectId: P, toolId: 't2' }),
      record({ name: 'writes', appliesTo: { safety: 'write' } }),
    ];
    expect(selectHooks(hooks, 'POST', P, tool).map((h) => h.name)).toEqual(['on']);
  });

  it('fails closed on unreadable steps and too many hooks', () => {
    expect(() =>
      selectHooks([record({ steps: [{ type: 'teleport' }] })], 'POST', P, tool),
    ).toThrow(HookFailure);
    const many = Array.from({ length: 11 }, (_, i) => record({ id: `h${i}` }));
    expect(() => selectHooks(many, 'POST', P, tool)).toThrow(/too_many_hooks/);
  });
});

describe('PRE', () => {
  it('defaults, removes and renames arguments without mutating the input', () => {
    const args = { q: 'shoes', internal: true };
    const out = runArgHooks(
      ready(
        { type: 'set_arg_default', arg: 'limit', value: 20 },
        { type: 'set_arg_default', arg: 'q', value: 'ignored' },
        { type: 'remove_arg', arg: 'internal' },
        { type: 'rename_arg', from: 'q', to: 'query' },
      ),
      args,
      clock(),
    );
    expect(out.args).toEqual({ limit: 20, query: 'shoes' });
    expect([...out.touched].sort()).toEqual(['internal', 'limit', 'q', 'query']);
    expect(args).toEqual({ q: 'shoes', internal: true });
  });

  it('sets headers and query parameters, beating values from arguments', () => {
    const out = runRequestHooks(
      ready(
        { type: 'set_header', name: 'X-Tenant', value: 'acme' },
        { type: 'set_query', name: 'tenant', value: 'acme' },
      ),
      {
        url: 'https://api.test/o?Tenant=evil&page=2#top',
        headers: { 'x-tenant': 'evil', accept: 'json' },
      },
      clock(),
    );
    expect(out.headers).toEqual({ accept: 'json', 'X-Tenant': 'acme' });
    expect(out.url).toBe('https://api.test/o?page=2&tenant=acme#top');
  });
});

describe('POST', () => {
  it('keeps arrays as arrays (W12) and omits inside them', () => {
    const body = [
      { id: 1, secret: 'x', meta: { a: 1, b: 2 } },
      { id: 2, meta: { b: 3 } },
    ];
    const out = runResponseHooks(
      ready({ type: 'omit', paths: ['[*].secret', '[*].meta.b'] }),
      body,
      clock(),
    );
    expect(out).toEqual([
      { id: 1, meta: { a: 1 } },
      { id: 2, meta: {} },
    ]);
    expect(Array.isArray(out)).toBe(true);
    expect(body[0]).toHaveProperty('secret');
  });

  it('picks, renames, limits and maps', () => {
    const body = {
      data: {
        items: [{ id: 1, name: 'a', extra: { x: 1, y: 2 } }, { id: 2, name: 'b' }, 3],
      },
      total: 3,
    };
    const trace: TraceRow[] = [];
    const out = runResponseHooks(
      ready(
        { type: 'pick', path: 'data.items' },
        { type: 'limit_array', max: 2 },
        { type: 'map_array', fields: ['id', 'extra.x'] },
        { type: 'rename', path: '[*].id', to: 'orderId' },
      ),
      body,
      clock(),
      trace,
    );
    expect(out).toEqual([{ orderId: 1, extra: { x: 1 } }, { orderId: 2 }]);
    expect(trace.map((t) => t.outcome)).toEqual([
      'applied',
      'applied',
      'applied',
      'applied',
    ]);
  });

  it('leaves data alone when a path is missing', () => {
    const trace: TraceRow[] = [];
    const body = { a: 1 };
    expect(
      runResponseHooks(
        ready({ type: 'pick', path: 'nope' }, { type: 'omit', paths: ['x.y'] }),
        body,
        clock(),
        trace,
      ),
    ).toEqual({ a: 1 });
    expect(trace.map((t) => t.outcome)).toEqual(['noop', 'noop']);
  });

  it('times out over the budget', () => {
    let t = 0;
    const slow = new HookClock(() => (t += 30), 50);
    expect(() =>
      runResponseHooks(
        ready({ type: 'pick', path: 'a' }, { type: 'pick', path: 'b' }),
        { a: { b: 1 } },
        slow,
      ),
    ).toThrow(/HOOK_TIMEOUT/);
  });

  it('counts only time spent in hooks, not the upstream call between phases', () => {
    let t = 0;
    const clock = new HookClock(() => t, 50);
    runArgHooks(ready({ type: 'remove_arg', arg: 'x' }), {}, clock);
    t += 5_000; // the upstream call
    expect(runResponseHooks(ready({ type: 'pick', path: 'a' }), { a: 1 }, clock)).toBe(
      1,
    );
    expect(
      mapErrorMessage(
        ready({ type: 'map_error', match: { kind: 'unreachable' }, message: 'Down' }),
        { code: 'UPSTREAM_UNREACHABLE' },
        clock,
      )?.message,
    ).toBe('Down');
  });

  it('wraps hooked output for structured content', () => {
    expect(wrapHookedOutput([1])).toEqual({ items: [1] });
    expect(wrapHookedOutput('x')).toEqual({ result: 'x' });
    expect(wrapHookedOutput({ a: 1 })).toEqual({ a: 1 });
  });
});

describe('ERROR', () => {
  const mapping = ready(
    {
      type: 'map_error',
      match: { kind: 'status', min: 400, max: 499 },
      message: 'Bad request ({status}): {body.error.message}',
    },
    {
      type: 'map_error',
      match: { kind: 'status', min: 400, max: 599 },
      message: 'Second',
    },
    {
      type: 'map_error',
      match: { kind: 'timeout' },
      message: 'The API is slow; try a smaller page',
    },
  );

  it('uses the first match; the stored message never holds body values', () => {
    const out = mapErrorMessage(
      mapping,
      {
        code: 'UPSTREAM_HTTP_ERROR',
        status: 422,
        body: { error: { message: 'name\nis required' } },
      },
      clock(),
    );
    expect(out).toEqual({
      message: 'Bad request (422): name is required',
      stored: 'Bad request (422): {body.error.message}',
      hook: 'h',
    });
    expect(
      mapErrorMessage(mapping, { code: 'UPSTREAM_TIMEOUT' }, clock())?.message,
    ).toMatch(/slow/);
    expect(
      mapErrorMessage(mapping, { code: 'UPSTREAM_UNREACHABLE' }, clock()),
    ).toBeUndefined();
  });

  it('substitutes only allowlisted placeholders, capped', () => {
    const ctx = {
      code: 'UPSTREAM_HTTP_ERROR',
      status: 500,
      body: { long: 'x'.repeat(500), list: [1] },
    };
    expect(renderTemplate('{env.SECRET} {status} {code}', ctx, true)).toBe(
      '{env.SECRET} 500 UPSTREAM_HTTP_ERROR',
    );
    expect(renderTemplate('{body.long}', ctx, true)).toHaveLength(201);
    expect(renderTemplate('{body.list[*]} {body.missing}|', ctx, true)).toBe(
      '{body.list[*]} |',
    );
    expect(renderTemplate('unclosed {status', ctx, true)).toBe('unclosed {status');
  });

  it('keeps the original error when over budget', () => {
    let t = 0;
    const slow = new HookClock(() => (t += 100), 50);
    expect(
      mapErrorMessage(mapping, { code: 'UPSTREAM_TIMEOUT' }, slow),
    ).toBeUndefined();
  });

  it('retries only idempotent tools; the last retry step wins', () => {
    const hooks: ReadyHook[] = [
      { name: 'a', steps: [{ type: 'retry', maxRetries: 2 }] },
      { name: 'b', steps: [{ type: 'retry', maxRetries: 1, statuses: [500] }] },
    ];
    expect(retryPolicy(hooks, true)).toEqual({ maxRetries: 1, statuses: [500] });
    const trace: TraceRow[] = [];
    expect(retryPolicy(hooks, false, trace)).toBeUndefined();
    expect(trace.every((t) => t.outcome === 'skipped')).toBe(true);
  });
});
