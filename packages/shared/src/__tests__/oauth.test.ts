import { describe, expect, it } from 'vitest';
import {
  createAuthProfileSchema,
  oauthCompleteSchema,
  oauthConfigSchema,
} from '../index';

const cc = {
  grant: 'client_credentials',
  tokenUrl: 'https://auth.example.com/oauth/token',
  clientId: 'my-client',
};
const ac = {
  ...cc,
  grant: 'authorization_code',
  authorizationUrl: 'https://auth.example.com/authorize',
};

describe('oauthConfigSchema', () => {
  it('fills defaults', () => {
    expect(oauthConfigSchema.parse(cc)).toEqual({
      ...cc,
      scopes: [],
      extraParams: {},
      tokenEndpointAuth: 'client_secret_basic',
      prefix: 'Bearer',
    });
  });

  it('needs an authorization URL for the code grant', () => {
    const result = oauthConfigSchema.safeParse({ ...ac, authorizationUrl: undefined });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['authorizationUrl']);
    expect(oauthConfigSchema.safeParse(ac).success).toBe(true);
  });

  it.each([
    ['ftp://auth.example.com/token', 'https'],
    ['https://user:pw@auth.example.com/token', 'credentials'],
    ['https://auth.example.com/token#x', 'fragment'],
    ['https://auth.example.com/token?client_secret=x', 'client_secret'],
    ['not a url', 'valid'],
  ])('refuses the token URL %s', (tokenUrl, message) => {
    const result = oauthConfigSchema.safeParse({ ...cc, tokenUrl });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain(message);
  });

  it('keeps reserved parameters out of extra params and scopes clean', () => {
    expect(
      oauthConfigSchema.safeParse({ ...cc, extraParams: { redirect_uri: 'x' } })
        .success,
    ).toBe(false);
    expect(
      oauthConfigSchema.safeParse({ ...cc, extraParams: { resource: 'x' } }).success,
    ).toBe(true);
    expect(oauthConfigSchema.safeParse({ ...cc, scopes: ['read write'] }).success).toBe(
      false,
    );
    expect(
      oauthConfigSchema.safeParse({ ...cc, scopes: ['read', 'api:write'] }).success,
    ).toBe(true);
    expect(oauthConfigSchema.safeParse({ ...cc, unknown: 1 }).success).toBe(false);
  });
});

describe('createAuthProfileSchema (OAUTH2)', () => {
  it('requires the client secret only for client credentials', () => {
    const base = { type: 'OAUTH2', name: 'Provider' };
    const missing = createAuthProfileSchema.safeParse({ ...base, config: cc });
    expect(missing.success).toBe(false);
    expect(missing.error?.issues[0]?.path).toEqual(['secret']);
    expect(
      createAuthProfileSchema.safeParse({ ...base, config: cc, secret: 's' }).success,
    ).toBe(true);
    expect(createAuthProfileSchema.safeParse({ ...base, config: ac }).success).toBe(
      true,
    );
  });
});

describe('oauthCompleteSchema', () => {
  const state = 'a'.repeat(43);
  it('takes a code or an error, never both', () => {
    expect(oauthCompleteSchema.safeParse({ state, code: 'abc' }).success).toBe(true);
    expect(
      oauthCompleteSchema.safeParse({ state, error: 'access_denied' }).success,
    ).toBe(true);
    expect(
      oauthCompleteSchema.safeParse({ state, code: 'a', error: 'x' }).success,
    ).toBe(false);
    expect(oauthCompleteSchema.safeParse({ state: 'short', code: 'abc' }).success).toBe(
      false,
    );
    expect(oauthCompleteSchema.safeParse({ state, code: 'a\r\nb' }).success).toBe(
      false,
    );
  });
});
