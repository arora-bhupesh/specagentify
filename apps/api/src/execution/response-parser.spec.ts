import { gzipSync } from 'node:zlib';
import {
  DecompressedTooLargeError,
  outputOf,
  parseBody,
  previewOf,
} from './response-parser';

describe('parseBody', () => {
  it('parses JSON, falls back to text for invalid JSON', () => {
    expect(
      parseBody(
        'GET',
        200,
        { 'content-type': 'application/json' },
        Buffer.from('{"a":1}'),
      ),
    ).toMatchObject({
      kind: 'json',
      value: { a: 1 },
    });
    expect(
      parseBody(
        'GET',
        200,
        { 'content-type': 'application/problem+json' },
        Buffer.from('{oops'),
      ),
    ).toEqual({
      kind: 'text',
      text: '{oops',
    });
  });

  it('treats HEAD, 204 and empty bodies as empty', () => {
    expect(parseBody('HEAD', 200, {}, Buffer.from('x'))).toEqual({ kind: 'empty' });
    expect(parseBody('DELETE', 204, {}, Buffer.alloc(0))).toEqual({ kind: 'empty' });
    expect(outputOf({ kind: 'empty' })).toBeNull();
  });

  it('decodes declared charsets', () => {
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]); // "café"
    expect(
      parseBody(
        'GET',
        200,
        { 'content-type': 'text/plain; charset=iso-8859-1' },
        latin1,
      ),
    ).toEqual({
      kind: 'text',
      text: 'café',
    });
  });

  it('never inlines binary bodies', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]);
    expect(
      outputOf(parseBody('GET', 200, { 'content-type': 'image/png' }, png)),
    ).toEqual({
      binary: true,
      contentType: 'image/png',
      bytes: 6,
    });
    expect(parseBody('GET', 200, {}, png).kind).toBe('binary');
  });

  it('inflates gzip and refuses zip bombs', () => {
    const gz = gzipSync(Buffer.from('{"ok":true}'));
    expect(
      parseBody(
        'GET',
        200,
        { 'content-type': 'application/json', 'content-encoding': 'gzip' },
        gz,
      ),
    ).toMatchObject({ kind: 'json', value: { ok: true } });
    const bomb = gzipSync(Buffer.alloc(6 * 1024 * 1024));
    expect(() => parseBody('GET', 200, { 'content-encoding': 'gzip' }, bomb)).toThrow(
      DecompressedTooLargeError,
    );
    expect(
      parseBody('GET', 200, { 'content-encoding': 'br' }, Buffer.from('xx')).kind,
    ).toBe('binary');
  });
});

describe('previewOf', () => {
  it('cuts long bodies on a code-point boundary', () => {
    const text = '😀'.repeat(3000);
    const preview = previewOf({ kind: 'text', text })!;
    expect(Array.from(preview)).toHaveLength(2049);
    expect(preview.endsWith('😀…')).toBe(true);
  });
});
