import { applyCredential, redactedRequest } from './credential-merge';

describe('applyCredential', () => {
  it('lets the credential header win and strips passthrough headers', () => {
    const { headers } = applyCredential(
      {
        url: 'https://api.example.com/pets',
        headers: {
          'X-API-Key': 'from-arg',
          Authorization: 'Bearer agent',
          Cookie: 'a=1',
          'X-Trace': '1',
        },
      },
      { headers: { 'x-api-key': 'secret' }, query: {} },
    );
    expect(Object.fromEntries(headers)).toEqual({
      'x-trace': '1',
      'x-api-key': 'secret',
    });
  });

  it('drops query pairs that collide with auth names, keeping other encodings', () => {
    const { url } = applyCredential(
      {
        url: 'https://api.example.com/pets?q=a%20b&API_KEY=evil&filter%5Bx%5D=1&api%5Fkey=evil2',
        headers: {},
      },
      { headers: {}, query: { api_key: 's3cr3t' } },
    );
    expect(url).toBe(
      'https://api.example.com/pets?q=a%20b&filter%5Bx%5D=1&api_key=s3cr3t',
    );
  });

  it('leaves requests alone without a credential', () => {
    const plan = {
      url: 'https://api.example.com/x?a=1',
      headers: { Accept: 'text/plain' },
    };
    const { url, headers } = applyCredential(plan, null);
    expect(url).toBe(plan.url);
    expect(Object.fromEntries(headers)).toEqual({ accept: 'text/plain' });
  });
});

describe('redactedRequest', () => {
  it('masks credential headers, sensitive-looking headers and auth query values', () => {
    const shown = redactedRequest(
      'GET',
      'https://api.example.com/x?a=1&api_key=s3cr3t',
      new Map([
        ['authorization', 'Bearer s3cr3t'],
        ['x-session-token', 't'],
        ['accept', 'application/json'],
      ]),
      { headers: { authorization: 'Bearer s3cr3t' }, query: { api_key: 's3cr3t' } },
      (name) => /token/i.test(name),
    );
    expect(shown).toEqual({
      method: 'GET',
      url: 'https://api.example.com/x?a=1&api_key=•••',
      headers: {
        authorization: '•••',
        'x-session-token': '•••',
        accept: 'application/json',
      },
    });
  });
});
