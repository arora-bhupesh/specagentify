import { describe, expect, it } from 'vitest';
import {
  createApiKeySchema,
  createToolsetSchema,
  globMatch,
  matchesRules,
  resolveMembers,
  toolsetRuleSchema,
  toolsetSlugSchema,
} from '../index';

const tool = (
  id: string,
  canonicalName: string,
  tags: string[],
  readOnly: boolean,
) => ({
  id,
  canonicalName,
  tags,
  readOnly,
});

describe('globMatch', () => {
  it('matches the whole name with * and ?, case-insensitively', () => {
    expect(globMatch('orders_*', 'Orders_List')).toBe(true);
    expect(globMatch('orders_*', 'list_orders')).toBe(false);
    expect(globMatch('*refund*', 'orders_refund_create')).toBe(true);
    expect(globMatch('get_?', 'get_a')).toBe(true);
    expect(globMatch('get_?', 'get_ab')).toBe(false);
    expect(globMatch('*', '')).toBe(true);
    expect(globMatch('a**', 'a')).toBe(true);
  });

  it('treats regex metacharacters literally', () => {
    expect(globMatch('a.b', 'a.b')).toBe(true);
    expect(globMatch('a.b', 'axb')).toBe(false);
    expect(globMatch('(x)+[y]', '(x)+[y]')).toBe(true);
    expect(globMatch('^a$', 'a')).toBe(false);
  });

  it('stays fast on a pathological pattern', () => {
    const pattern = `${'*a'.repeat(49)}*b`;
    const name = 'a'.repeat(5_000);
    const started = performance.now();
    expect(globMatch(pattern, name)).toBe(false);
    expect(performance.now() - started).toBeLessThan(50);
  });
});

describe('membership', () => {
  const tools = [
    tool('1', 'orders_list', ['Orders'], true),
    tool('2', 'orders_refund', ['orders', 'refunds'], false),
    tool('3', 'reports_get', ['reports'], true),
  ];

  it('ANDs rules; a tag rule matches any of its tags', () => {
    const rules = toolsetRuleSchema.array().parse([
      { type: 'tag', anyOf: ['orders', 'reports'] },
      { type: 'safety', value: 'readOnly' },
    ]);
    expect(tools.filter((t) => matchesRules(t, rules)).map((t) => t.id)).toEqual([
      '1',
      '3',
    ]);
  });

  it('no rules match nothing; picks are added whatever the rules say', () => {
    expect(matchesRules(tools[0]!, [])).toBe(false);
    const members = resolveMembers(
      tools,
      [{ type: 'nameGlob', pattern: 'orders_*' }],
      ['2', '3', 'not-a-tool'],
    );
    expect(members.map((m) => [m.tool.id, m.via])).toEqual([
      ['1', 'rule'],
      ['2', 'both'],
      ['3', 'pick'],
    ]);
  });
});

describe('schemas', () => {
  it('reserves slugs that clash with routes', () => {
    expect(toolsetSlugSchema.safeParse('preview').success).toBe(false);
    expect(toolsetSlugSchema.safeParse('new').success).toBe(false);
    expect(toolsetSlugSchema.safeParse('support-bot').success).toBe(true);
  });

  it('is strict and rejects unknown rule types and duplicate picks', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(
      createToolsetSchema.safeParse({
        name: 'X',
        slug: 'xx',
        rules: [{ type: 'method' }],
      }).success,
    ).toBe(false);
    expect(
      createToolsetSchema.safeParse({ name: 'X', slug: 'xx', toolIds: [id, id] })
        .success,
    ).toBe(false);
    expect(
      createToolsetSchema.safeParse({ name: 'X', slug: 'xx', extra: 1 }).success,
    ).toBe(false);
  });

  it('accepts toolset ids on key projects, but not an empty list', () => {
    const projectId = '11111111-1111-4111-8111-111111111111';
    const ok = createApiKeySchema.safeParse({
      name: 'bot',
      projects: [{ projectId, toolsetIds: ['22222222-2222-4222-8222-222222222222'] }],
    });
    expect(ok.success).toBe(true);
    expect(
      createApiKeySchema.safeParse({
        name: 'bot',
        projects: [{ projectId, toolsetIds: [] }],
      }).success,
    ).toBe(false);
  });
});
