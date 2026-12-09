import { describe, expect, it } from 'vitest';
import { createApiKeySchema, updateApiKeySchema } from '../api-keys/api-key.schema';

const projectId = '44444444-4444-4444-8444-444444444444';

describe('createApiKeySchema', () => {
  it('defaults to read-only capabilities', () => {
    expect(
      createApiKeySchema.parse({ name: ' Bot ', projects: [{ projectId }] }),
    ).toEqual({
      name: 'Bot',
      projects: [{ projectId }],
      capabilities: ['mcp:tools:list', 'mcp:tools:call:read'],
    });
  });

  it.each([
    ['no projects', { name: 'Bot', projects: [] }],
    ['a project twice', { name: 'Bot', projects: [{ projectId }, { projectId }] }],
    ['a key in the name', { name: 'sa_live_x', projects: [{ projectId }] }],
    ['a bearer token in the name', { name: 'Bearer abc', projects: [{ projectId }] }],
    ['no capabilities', { name: 'Bot', projects: [{ projectId }], capabilities: [] }],
    [
      'an unknown capability',
      { name: 'Bot', projects: [{ projectId }], capabilities: ['admin'] },
    ],
    ['unknown fields', { name: 'Bot', projects: [{ projectId }], ipAllowlist: [] }],
    ['a non-ISO expiry', { name: 'Bot', projects: [{ projectId }], expiresAt: 'soon' }],
  ])('rejects %s', (_label, body) => {
    expect(createApiKeySchema.safeParse(body).success).toBe(false);
  });

  it('accepts "never expires" (the API decides who may)', () => {
    expect(
      createApiKeySchema.safeParse({
        name: 'Bot',
        projects: [{ projectId }],
        expiresAt: null,
      }).success,
    ).toBe(true);
  });
});

describe('updateApiKeySchema', () => {
  it('needs a version', () => {
    expect(updateApiKeySchema.safeParse({ name: 'Bot' }).success).toBe(false);
    expect(updateApiKeySchema.safeParse({ version: 1, name: 'Bot' }).success).toBe(
      true,
    );
  });
});
