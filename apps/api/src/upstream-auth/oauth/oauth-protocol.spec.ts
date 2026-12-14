import { oauthConfigSchema } from '@specagentify/shared';
import {
  authorizationUrl,
  clean,
  configBinding,
  hashState,
  newState,
  parseTokenResponse,
  pkcePair,
  s256,
  tokenRequest,
} from './oauth-protocol';

const config = oauthConfigSchema.parse({
  grant: 'authorization_code',
  tokenUrl: 'https://auth.example.com/token',
  authorizationUrl: 'https://auth.example.com/authorize?prompt=consent',
  clientId: 'client id&1',
  scopes: ['read', 'write'],
  audience: 'https://api.example.com',
  extraParams: { resource: 'r1' },
});
const json = (value: unknown) => Buffer.from(JSON.stringify(value));

describe('PKCE and state', () => {
  it('matches the RFC 7636 Appendix B vector', () => {
    expect(s256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });

  it('makes 43-char verifiers and states, hashed for storage', () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(s256(verifier));
    const state = newState();
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hashState(state)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashState(state)).not.toContain(state);
  });

  it('binds only the settings that define a connection', () => {
    expect(configBinding({ ...config, prefix: 'Token' })).toBe(configBinding(config));
    expect(configBinding({ ...config, clientId: 'other' })).not.toBe(
      configBinding(config),
    );
    expect(configBinding({ ...config, extraParams: { resource: 'r2' } })).not.toBe(
      configBinding(config),
    );
  });
});

describe('authorizationUrl', () => {
  it('sets every parameter it owns, keeping the configured query', () => {
    const url = new URL(
      authorizationUrl(config, {
        state: 'S',
        challenge: 'C',
        redirectUri: 'https://app.example.com/oauth/callback',
      }),
    );
    expect(url.origin + url.pathname).toBe('https://auth.example.com/authorize');
    const params = Object.fromEntries(url.searchParams);
    expect(params).toEqual({
      prompt: 'consent',
      resource: 'r1',
      audience: 'https://api.example.com',
      response_type: 'code',
      client_id: 'client id&1',
      redirect_uri: 'https://app.example.com/oauth/callback',
      scope: 'read write',
      state: 'S',
      code_challenge: 'C',
      code_challenge_method: 'S256',
    });
    expect(url.searchParams.getAll('state')).toHaveLength(1);
  });
});

describe('tokenRequest', () => {
  it('form-encodes client credentials inside Basic (RFC 6749 §2.3.1)', () => {
    const { headers, body } = tokenRequest(config, 'p@ss word', {
      type: 'client_credentials',
    });
    const decoded = Buffer.from(headers.authorization!.slice(6), 'base64').toString();
    expect(decoded).toBe('client+id%261:p%40ss+word');
    const form = new URLSearchParams(body);
    expect(form.get('grant_type')).toBe('client_credentials');
    expect(form.get('scope')).toBe('read write');
    expect(form.has('client_secret')).toBe(false);
  });

  it('puts the secret in the body for client_secret_post and public clients', () => {
    const post = tokenRequest(
      { ...config, tokenEndpointAuth: 'client_secret_post' },
      's',
      {
        type: 'refresh_token',
        refreshToken: 'R',
      },
    );
    expect(post.headers.authorization).toBeUndefined();
    expect(Object.fromEntries(new URLSearchParams(post.body))).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'R',
      client_id: 'client id&1',
      client_secret: 's',
    });
    const pub = tokenRequest(config, null, {
      type: 'authorization_code',
      code: 'CODE',
      verifier: 'V',
      redirectUri: 'https://app/cb',
    });
    expect(Object.fromEntries(new URLSearchParams(pub.body))).toMatchObject({
      grant_type: 'authorization_code',
      code: 'CODE',
      code_verifier: 'V',
      redirect_uri: 'https://app/cb',
      client_id: 'client id&1',
    });
    expect(new URLSearchParams(pub.body).has('client_secret')).toBe(false);
  });
});

describe('parseTokenResponse', () => {
  it('reads tokens and clamps the expiry', () => {
    const outcome = parseTokenResponse(
      200,
      json({
        access_token: 'A',
        token_type: 'Bearer',
        expires_in: '5',
        refresh_token: 'R',
        scope: 'read',
      }),
      'refresh_token',
      [],
    );
    expect(outcome).toEqual({
      ok: true,
      tokens: {
        accessToken: 'A',
        tokenType: 'Bearer',
        expiresIn: 30,
        refreshToken: 'R',
        scope: 'read',
      },
    });
    const long = parseTokenResponse(
      200,
      json({ access_token: 'A', expires_in: 1e12 }),
      'client_credentials',
      [],
    );
    expect(long.ok && long.tokens.expiresIn).toBe(30 * 24 * 3600);
  });

  it('treats a missing expiry as one hour, or never for code tokens without refresh', () => {
    const cc = parseTokenResponse(
      200,
      json({ access_token: 'A' }),
      'client_credentials',
      [],
    );
    expect(cc.ok && cc.tokens.expiresIn).toBe(3600);
    const gh = parseTokenResponse(
      200,
      json({ access_token: 'A' }),
      'authorization_code',
      [],
    );
    expect(gh.ok && gh.tokens.expiresIn).toBeNull();
    const withRefresh = parseTokenResponse(
      200,
      json({ access_token: 'A', refresh_token: 'R' }),
      'authorization_code',
      [],
    );
    expect(withRefresh.ok && withRefresh.tokens.expiresIn).toBe(3600);
  });

  it('refuses tokens that could inject headers, without echoing the body', () => {
    const crlf = parseTokenResponse(
      200,
      json({ access_token: 'A\r\nX-Evil: 1' }),
      'client_credentials',
      [],
    );
    expect(crlf).toEqual({
      ok: false,
      failure: {
        kind: 'transient',
        message: 'The token endpoint returned no usable access token',
        error: null,
      },
    });
    const notJson = parseTokenResponse(
      200,
      Buffer.from('access_token=SECRETVALUE'),
      'client_credentials',
      [],
    );
    expect(notJson.ok).toBe(false);
    expect(JSON.stringify(notJson)).not.toContain('SECRETVALUE');
  });

  it('classifies provider errors and scrubs secrets from descriptions', () => {
    const refused = parseTokenResponse(
      400,
      json({
        error: 'invalid_grant',
        error_description: 'refresh token R-123456 expired\n',
      }),
      'refresh_token',
      ['R-123456'],
    );
    expect(refused).toEqual({
      ok: false,
      failure: {
        kind: 'definitive',
        error: 'invalid_grant',
        message: 'invalid_grant: refresh token •••• expired (HTTP 400)',
      },
    });
    for (const status of [500, 503, 429, 408]) {
      const outcome = parseTokenResponse(
        status,
        Buffer.from('<html>'),
        'client_credentials',
        [],
      );
      expect(!outcome.ok && outcome.failure.kind).toBe('transient');
    }
    const odd = parseTokenResponse(
      401,
      json({ error: 'bad"quote' }),
      'client_credentials',
      [],
    );
    expect(!odd.ok && odd.failure).toMatchObject({ kind: 'definitive', error: null });
  });

  it('cleans text to printable, capped, scrubbed', () => {
    expect(clean('a\u0000b‮c', 10)).toBe('abc');
    expect(clean('x'.repeat(20), 5)).toBe('xxxxx…');
    expect(clean('token=abcd1234', 50, ['abcd1234'])).toBe('token=••••');
  });
});
