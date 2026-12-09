import {
  displayKey,
  generateKey,
  hashesEqual,
  hashSecret,
  parseKey,
} from './key-format';

describe('API key format', () => {
  it('round-trips generated keys', () => {
    for (let i = 0; i < 200; i++) {
      const { key, publicId, secret } = generateKey(i % 2 ? 'live' : 'test');
      expect(parseKey(key)).toEqual({
        mode: i % 2 ? 'live' : 'test',
        publicId,
        secret,
      });
      expect(secret).toHaveLength(43);
    }
  });

  it('rejects typos via the check, without any lookup', () => {
    const { key } = generateKey('live');
    const typo = key.slice(0, 20) + (key[20] === 'a' ? 'b' : 'a') + key.slice(21);
    expect(parseKey(typo)).toBeNull();
    expect(parseKey(`${key}x`)).toBeNull();
    expect(parseKey(key.replace('sa_live_', 'sa_prod_'))).toBeNull();
    expect(parseKey('Bearer whatever')).toBeNull();
  });

  it('hashes with a pepper and compares in constant time', () => {
    const pepper = Buffer.alloc(32, 7);
    const hash = hashSecret(pepper, 'secret');
    expect(hashesEqual(hash, hashSecret(pepper, 'secret'))).toBe(true);
    expect(hashesEqual(hash, hashSecret(Buffer.alloc(32, 8), 'secret'))).toBe(false);
    expect(hashesEqual(hash, '')).toBe(false);
  });

  it('displays only the public part', () => {
    expect(displayKey('live', 'ABCDEFGHIJKL')).toBe('sa_live_ABCDEFGHIJKL_…');
  });
});
