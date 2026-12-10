import {
  MASK,
  redactPayload,
  redactSensitive,
  scrubSecrets,
  sensitiveValues,
} from './redaction';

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

describe('redactPayload (S12)', () => {
  it('masks credential and personal-data keys at any depth, case-insensitively', () => {
    const { value } = redactPayload({
      user: {
        name: 'Ann',
        Password: 'hunter22',
        SSN: '123-45-6789',
        card_number: '4111',
      },
      items: [{ CVV: '123', note: 'fine' }],
      Authorization: 'Bearer abc.def',
    });
    expect(value).toEqual({
      user: { name: 'Ann', Password: MASK, SSN: MASK, card_number: MASK },
      items: [{ CVV: MASK, note: 'fine' }],
      Authorization: MASK,
    });
  });

  it('masks extra keys, dot paths with wildcards, and header-style pairs', () => {
    const { value } = redactPayload(
      {
        'X-Partner-Key': 'partner-secret-1',
        customer: { email: 'a@b.example', city: 'Pune' },
        rows: [{ phone: '555' }, { phone: '666' }],
        headers: [
          { name: 'Authorization', value: 'Basic Zm9vOmJhcg==' },
          { name: 'Accept', value: 'application/json' },
        ],
      },
      { keys: ['x-partner-key'], paths: ['customer.email', 'rows.*.phone'] },
    );
    expect(value).toEqual({
      'X-Partner-Key': MASK,
      customer: { email: MASK, city: 'Pune' },
      rows: [{ phone: MASK }, { phone: MASK }],
      headers: [
        { name: 'Authorization', value: MASK },
        { name: 'Accept', value: 'application/json' },
      ],
    });
  });

  it('scrubs echoes of masked values and given secrets elsewhere', () => {
    const { value, found } = redactPayload(
      { password: 'hunter22', echo: 'you sent hunter22 and tok-12345678' },
      { scrub: ['tok-12345678'] },
    );
    expect(found).toEqual(['hunter22']);
    expect(value).toEqual({ password: MASK, echo: `you sent ${MASK} and ${MASK}` });
  });

  it('redacts JSON held in a string and masks credential-looking values', () => {
    const { value } = redactPayload('{"token":"abc","msg":"Bearer xyz"}');
    expect(JSON.parse(value as string)).toEqual({ token: MASK, msg: MASK });
    expect(redactPayload('plain Bearer xyz text').value).toBe(`plain ${MASK} text`);
  });

  it('never corrupts numbers when scrubbing short-looking values', () => {
    const { value } = redactPayload({ pin: 1234, password: '1234', id: 123456 });
    expect(value).toEqual({ pin: 1234, password: MASK, id: 123456 });
  });
});
