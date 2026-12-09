import { describe, expect, it } from 'vitest';
import { isDangerousKey, isPlainObject, sha256Hex, stableStringify } from './json';
import { clean, sanitizeText, trimChar, trimCharEnd } from './text';

describe('json utils', () => {
  it('stableStringify sorts keys deeply and drops undefined', () => {
    expect(stableStringify({ b: 1, a: { d: undefined, c: [{ z: 1, y: 2 }] } })).toBe(
      '{"a":{"c":[{"y":2,"z":1}]},"b":1}',
    );
  });

  it('sha256Hex is stable', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('isPlainObject and isDangerousKey', () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject(null)).toBe(false);
    expect(isDangerousKey('__proto__')).toBe(true);
    expect(isDangerousKey('name')).toBe(false);
  });
});

describe('sanitizeText', () => {
  it('normalises, strips controls and invisibles, collapses whitespace, caps length', () => {
    expect(sanitizeText('  Cafe\u0301 \t\n x\u0007y  ')).toEqual({
      text: 'Caf\u00E9 x y',
      strippedInvisible: false,
    });
    expect(sanitizeText('a\u200Bb\u202Ec\uFEFFd')).toEqual({
      text: 'abcd',
      strippedInvisible: true,
    });
    expect(sanitizeText('abcdef', 3).text).toBe('abc');
  });

  it('strips Unicode tag characters (hidden ASCII smuggling)', () => {
    const hidden = String.fromCodePoint(0xe0041, 0xe0042);
    const r = sanitizeText(`hi${hidden}`);
    expect(r).toEqual({ text: 'hi', strippedInvisible: true });
  });

  it('clean returns an empty string for non-strings', () => {
    expect(clean(5)).toBe('');
    expect(clean(' x ')).toBe('x');
    expect(clean('abcdef', 2)).toBe('ab');
  });

  it('trimChar and trimCharEnd strip repeated characters in linear time', () => {
    expect(trimChar('___foo_bar___', '_')).toBe('foo_bar');
    expect(trimChar('____', '_')).toBe('');
    expect(trimChar('...a.b..', '.')).toBe('a.b');
    expect(trimCharEnd('https://example.com///', '/')).toBe('https://example.com');
    expect(trimCharEnd('///', '/')).toBe('');
  });
});
