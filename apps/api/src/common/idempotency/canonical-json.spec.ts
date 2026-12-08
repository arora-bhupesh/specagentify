import { canonicalJson, hashRequest } from './canonical-json';

describe('canonicalJson / hashRequest', () => {
  it('is independent of key order at any depth', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: 2 } })).toBe(
      canonicalJson({ a: { c: 2, d: [1, { y: 2, z: 1 }] }, b: 1 }),
    );
  });

  it('distinguishes method, path and body', () => {
    const base = hashRequest('POST', '/api/x', { a: 1 });
    expect(hashRequest('post', '/api/x', { a: 1 })).toBe(base);
    expect(hashRequest('PUT', '/api/x', { a: 1 })).not.toBe(base);
    expect(hashRequest('POST', '/api/y', { a: 1 })).not.toBe(base);
    expect(hashRequest('POST', '/api/x', { a: 2 })).not.toBe(base);
  });

  it('treats a missing body as null', () => {
    expect(hashRequest('POST', '/x', undefined)).toBe(hashRequest('POST', '/x', null));
  });
});
