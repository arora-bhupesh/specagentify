import { describe, expect, it } from 'vitest';
import { DELETE, getAt, MISSING, parsePath, pathError, updateAt } from '../hooks/path';

const seg = (text: string) => {
  const parsed = parsePath(text);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.segments;
};

describe('parsePath', () => {
  it('parses keys, indexes and wildcards', () => {
    expect(seg('')).toEqual([]);
    expect(seg('a.b[*].c')).toEqual([
      { kind: 'key', key: 'a' },
      { kind: 'key', key: 'b' },
      { kind: 'all' },
      { kind: 'key', key: 'c' },
    ]);
    expect(seg('[0][*]')).toEqual([{ kind: 'index', index: 0 }, { kind: 'all' }]);
    expect(seg('data[2].id')).toHaveLength(3);
  });

  it('rejects malformed, dangerous and oversized paths', () => {
    for (const bad of [
      'a.',
      '.a',
      'a..b',
      'a[',
      'a[x]',
      'a[01]',
      'a]b',
      'a[0]b',
      '__proto__',
      'a.constructor',
    ]) {
      expect(pathError(bad)).not.toBeNull();
    }
    expect(pathError('a'.repeat(201))).toMatch(/200/);
    expect(pathError(Array.from({ length: 17 }, () => 'a').join('.'))).toMatch(/16/);
  });

  it('stays linear on hostile input', () => {
    const started = performance.now();
    pathError(`${'['.repeat(100)}${'.a'.repeat(49)}`);
    expect(performance.now() - started).toBeLessThan(50);
  });
});

describe('getAt / updateAt', () => {
  const doc = { data: [{ id: 1, meta: { x: 1 } }, { id: 2 }], total: 2 };

  it('reads through arrays and reports missing values', () => {
    expect(getAt(doc, seg('data[*].id'))).toEqual([1, 2]);
    expect(getAt(doc, seg('data[*].meta'))).toEqual([{ x: 1 }]);
    expect(getAt(doc, seg('data[5]'))).toBe(MISSING);
    expect(getAt(doc, seg('nope.deeper'))).toBe(MISSING);
  });

  it('deletes inside arrays without touching the input; arrays stay arrays', () => {
    const out = updateAt(doc, seg('data[*].meta'), () => DELETE);
    expect(out).toEqual({ data: [{ id: 1 }, { id: 2 }], total: 2 });
    expect(doc.data[0]).toHaveProperty('meta');
    const top = updateAt([{ a: 1, b: 2 }], seg('[*].b'), () => DELETE);
    expect(top).toEqual([{ a: 1 }]);
  });

  it('counts touched slots and keeps key order on replace', () => {
    const touched = { count: 0 };
    const out = updateAt({ a: 1, b: 2, c: 3 }, seg('b'), () => 20, touched);
    expect(Object.keys(out as object)).toEqual(['a', 'b', 'c']);
    expect(touched.count).toBe(1);
    const missing = { count: 0 };
    expect(updateAt({ a: 1 }, seg('x.y'), () => 1, missing)).toEqual({ a: 1 });
    expect(missing.count).toBe(0);
  });
});
