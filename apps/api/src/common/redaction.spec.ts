import { redactSensitive, scrubSecrets, sensitiveValues } from './redaction';

describe('redactSensitive', () => {
  it('masks whole subtrees under sensitive keys and credential-looking values', () => {
    expect(
      redactSensitive({
        name: 'Rex',
        auth: { password: 'p', nested: 1 },
        credentials: { user: 'u' },
        note: 'use Bearer abc.def for access',
        list: [{ api_key: 'k' }],
      }),
    ).toEqual({
      name: 'Rex',
      auth: { password: '•••', nested: 1 },
      credentials: '•••',
      note: 'use ••• for access',
      list: [{ api_key: '•••' }],
    });
  });
});

describe('scrubSecrets', () => {
  it('replaces the secret and its encoded forms', () => {
    const secret = 'p@ss w"rd';
    const text = `raw ${secret} url ${encodeURIComponent(secret)} json ${JSON.stringify(secret)}`;
    expect(scrubSecrets(text, [secret])).toBe('raw ••• url ••• json "•••"');
  });

  it('ignores very short values', () => {
    expect(scrubSecrets('a b c', ['a'])).toBe('a b c');
  });
});

describe('sensitiveValues', () => {
  it('collects strings under sensitive keys at any depth', () => {
    expect(
      sensitiveValues({
        name: 'Rex',
        password: 'p1',
        nested: { apiKey: 'k1', n: 2 },
        list: [{ token: 't1' }],
      }),
    ).toEqual(['p1', 'k1', 't1']);
    expect(sensitiveValues('x')).toEqual([]);
  });
});
