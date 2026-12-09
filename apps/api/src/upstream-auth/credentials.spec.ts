import { createAuthProfileSchema, updateAuthProfileSchema } from '@specagentify/shared';
import { credentialValues, pickProfile, type ProfileCandidate } from './credentials';

const TOOL = 'tool-1';
const ENV = 'env-1';

function candidate(
  id: string,
  overrides: Partial<ProfileCandidate> = {},
): ProfileCandidate {
  return {
    id,
    toolId: null,
    environmentId: null,
    isActive: true,
    hasSecret: true,
    createdAt: new Date('2026-01-01'),
    ...overrides,
  };
}

describe('pickProfile (precedence)', () => {
  const all = [
    candidate('project'),
    candidate('project+env', { environmentId: ENV }),
    candidate('tool', { toolId: TOOL }),
    candidate('tool+env', { toolId: TOOL, environmentId: ENV }),
    candidate('other-tool', { toolId: 'tool-2' }),
    candidate('other-env', { environmentId: 'env-2' }),
  ];
  const pick = (
    cands: ProfileCandidate[],
    toolId: string | null,
    environmentId: string | null,
  ) => pickProfile(cands, { toolId, environmentId });

  it.each([
    ['tool+environment', all, TOOL, ENV, 'tool+env'],
    ['tool', all.filter((c) => c.id !== 'tool+env'), TOOL, ENV, 'tool'],
    [
      'project+environment',
      all.filter((c) => !c.id.startsWith('tool')),
      TOOL,
      ENV,
      'project+env',
    ],
    [
      'project',
      [candidate('project'), candidate('other-env', { environmentId: 'env-2' })],
      TOOL,
      ENV,
      'project',
    ],
  ])('picks the %s level first', (scope, cands, toolId, environmentId, expected) => {
    expect(pick(cands, toolId, environmentId)).toMatchObject({
      profile: { id: expected },
      scope,
    });
  });

  it('never uses another tool’s or environment’s credential', () => {
    expect(
      pick(
        [
          candidate('other-tool', { toolId: 'tool-2' }),
          candidate('other-env', { environmentId: 'env-2' }),
        ],
        TOOL,
        ENV,
      ),
    ).toBeNull();
  });

  it('skips inactive profiles and profiles without a secret', () => {
    const cands = [
      candidate('tool', { toolId: TOOL, isActive: false }),
      candidate('tool2', { toolId: TOOL, hasSecret: false }),
      candidate('project'),
    ];
    expect(pick(cands, TOOL, null)).toMatchObject({
      profile: { id: 'project' },
      scope: 'project',
    });
  });

  it('does not let an environment-specific credential apply to all environments', () => {
    expect(
      pick([candidate('prod-only', { environmentId: ENV })], TOOL, null),
    ).toBeNull();
  });
});

describe('credentialValues', () => {
  it('puts each type where it belongs, with lower-case header names', () => {
    expect(
      credentialValues(
        { type: 'HEADER', config: { headerName: 'X-Api-Token' } },
        's3cret',
      ),
    ).toEqual({ headers: { 'x-api-token': 's3cret' }, query: {} });
    expect(
      credentialValues(
        { type: 'API_KEY', config: { in: 'query', name: 'api_key' } },
        'k é',
      ),
    ).toEqual({ headers: {}, query: { api_key: 'k é' } });
    expect(
      credentialValues({ type: 'BEARER', config: { prefix: 'Token' } }, 'abc'),
    ).toEqual({ headers: { authorization: 'Token abc' }, query: {} });
    const basic = credentialValues(
      { type: 'BASIC', config: { username: 'jöhn' } },
      'pässword',
    );
    expect(
      Buffer.from(basic.headers.authorization!.slice(6), 'base64').toString('utf8'),
    ).toBe('jöhn:pässword');
  });
});

describe('profile schemas', () => {
  const base = { name: 'Prod key', secret: 'abcdefghijklmnop' };

  it('refuses headers the platform owns and header-unsafe secrets', () => {
    for (const headerName of [
      'Host',
      'x-forwarded-for',
      'Cookie',
      'traceparent',
      'Proxy-Authorization',
      'bad header',
    ]) {
      expect(
        createAuthProfileSchema.safeParse({
          ...base,
          type: 'HEADER',
          config: { headerName },
        }).success,
      ).toBe(false);
    }
    for (const secret of ['line\r\nInjected: 1', ' padded', 'emoji😀', 'del\x7f']) {
      expect(
        createAuthProfileSchema.safeParse({
          ...base,
          type: 'BEARER',
          config: {},
          secret,
        }).success,
      ).toBe(false);
    }
    expect(
      createAuthProfileSchema.safeParse({
        ...base,
        type: 'BASIC',
        config: { username: 'a:b' },
      }).success,
    ).toBe(false);
  });

  it('allows any text for query and basic secrets', () => {
    expect(
      createAuthProfileSchema.safeParse({
        ...base,
        type: 'API_KEY',
        config: { in: 'query', name: 'key' },
        secret: 'ünïcode key',
      }).success,
    ).toBe(true);
    expect(
      createAuthProfileSchema.safeParse({
        ...base,
        type: 'BASIC',
        config: { username: 'u' },
        secret: 'pässwörd',
      }).success,
    ).toBe(true);
  });

  it('keeps, clears or replaces the secret on update', () => {
    expect(
      updateAuthProfileSchema.parse({ version: 1, isActive: false }),
    ).not.toHaveProperty('secret');
    expect(
      updateAuthProfileSchema.parse({ version: 1, secret: null }).secret,
    ).toBeNull();
    expect(
      updateAuthProfileSchema.safeParse({ version: 1, type: 'BASIC' }).success,
    ).toBe(false);
  });

  it('never echoes the secret in validation messages', () => {
    const secret = 'line\r\nsecret-value-123';
    const result = createAuthProfileSchema.safeParse({
      ...base,
      type: 'BEARER',
      config: {},
      secret,
    });
    expect(JSON.stringify(result.error?.issues)).not.toContain('secret-value-123');
  });
});
