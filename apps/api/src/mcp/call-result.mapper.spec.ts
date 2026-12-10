import type { ExecutionResult } from '@specagentify/shared';
import {
  cutText,
  errorResult,
  toCallToolResult,
  truncateWithNotice,
} from './call-result.mapper';

const ID = '11111111-1111-4111-8111-111111111111';
const ok = (extra: Partial<ExecutionResult> = {}): ExecutionResult => ({
  ok: true,
  invocationId: ID,
  durationMs: 5,
  http: { status: 200, durationMs: 4 },
  ...extra,
});
const textOf = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text;

describe('toCallToolResult', () => {
  it('returns JSON output as text without structured content when there is no output schema', () => {
    const r = toCallToolResult(ok({ output: { a: 1 }, structuredContent: { a: 1 } }), {
      maxChars: 1_000,
    });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toBeUndefined();
    expect(JSON.parse(textOf(r))).toEqual({ a: 1 });
    expect(r._meta).toEqual({ specagentify: { invocationId: ID } });
  });

  it('returns text bodies as-is and says when there is no content', () => {
    expect(textOf(toCallToolResult(ok({ output: 'plain' }), { maxChars: 100 }))).toBe(
      'plain',
    );
    expect(
      textOf(
        toCallToolResult(ok({ output: null, http: { status: 204, durationMs: 1 } }), {
          maxChars: 100,
        }),
      ),
    ).toBe('The call succeeded (HTTP 204) with no content.');
  });

  it('truncates long text with a notice and a narrowing hint (W7)', () => {
    const r = toCallToolResult(ok({ output: 'x'.repeat(5_000) }), { maxChars: 1_000 });
    const text = textOf(r);
    expect(r.isError).toBeUndefined();
    expect(text.startsWith('x'.repeat(1_000))).toBe(true);
    expect(text).toContain('[Truncated: showing the first 1000 of 5000 characters.');
    expect(text).toContain('pagination');
  });

  it('returns valid structured content with the same JSON as text', () => {
    const r = toCallToolResult(ok({ output: { a: 1 }, structuredContent: { a: 1 } }), {
      maxChars: 1_000,
      validateOutput: () => true,
    });
    expect(r.structuredContent).toEqual({ a: 1 });
    expect(JSON.parse(textOf(r))).toEqual({ a: 1 });
  });

  it('reports an output-schema mismatch as an error that keeps the data', () => {
    for (const structuredContent of [{ a: 'wrong' }, undefined]) {
      const r = toCallToolResult(
        ok({
          output: { a: 'wrong' },
          ...(structuredContent ? { structuredContent } : {}),
        }),
        { maxChars: 1_000, validateOutput: () => false },
      );
      expect(r.isError).toBe(true);
      expect(r.structuredContent).toBeUndefined();
      expect(textOf(r)).toMatch(
        /^OUTPUT_SCHEMA_MISMATCH: The call succeeded \(HTTP 200\)/,
      );
      expect(textOf(r)).toContain('"a": "wrong"');
      expect(r._meta).toEqual({
        specagentify: { invocationId: ID, errorCode: 'OUTPUT_SCHEMA_MISMATCH' },
      });
    }
  });

  it('reports an over-cap structured result as RESULT_TOO_LARGE with a preview', () => {
    const big = { items: Array.from({ length: 500 }, (_, i) => ({ i })) };
    const r = toCallToolResult(ok({ output: big.items, structuredContent: big }), {
      maxChars: 2_000,
      validateOutput: () => true,
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/^RESULT_TOO_LARGE: /);
    expect(textOf(r).length).toBeLessThan(2_300);
  });

  it('maps failures to isError with code, hint and field issues', () => {
    const r = toCallToolResult(
      {
        ok: false,
        invocationId: ID,
        durationMs: 1,
        error: {
          code: 'ARGS_INVALID',
          message: 'The arguments don’t match',
          details: { issues: [{ path: '/limit', message: 'must be <= 100' }] },
        },
      },
      { maxChars: 1_000 },
    );
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe(
      'ARGS_INVALID: The arguments don’t match\nHint: Fix the listed fields and try again.\n- /limit: must be <= 100',
    );
  });

  it('includes retry time, required capability and a capped body preview', () => {
    const r = errorResult(
      {
        code: 'UPSTREAM_HTTP_ERROR',
        message: 'The API returned HTTP 422',
        details: {
          retryAfterMs: 1_500,
          required: 'mcp:tools:call:write',
          bodyPreview: { error: 'y'.repeat(5_000) },
        },
      },
      100_000,
    );
    const text = textOf(r);
    expect(text).toContain('Retry after 2 s.');
    expect(text).toContain('Required capability: mcp:tools:call:write');
    expect(text).toContain('Response body: {');
    expect(text.length).toBeLessThan(2_400);
    expect(r._meta).toEqual({ specagentify: { errorCode: 'UPSTREAM_HTTP_ERROR' } });
  });
});

describe('text helpers', () => {
  it('never cuts a surrogate pair in half', () => {
    expect(cutText('ab😀', 3)).toBe('ab');
    expect(cutText('ab😀', 4)).toBe('ab😀');
  });

  it('leaves short text alone', () => {
    expect(truncateWithNotice('short', 10)).toEqual({
      text: 'short',
      truncated: false,
    });
  });
});
