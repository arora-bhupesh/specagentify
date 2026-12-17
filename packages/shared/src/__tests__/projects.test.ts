import { describe, expect, it } from 'vitest';
import {
  baseUrlSchema,
  createEnvironmentSchema,
  createProjectSchema,
  hostPatternSchema,
  projectSettingsSchema,
  redactPathSchema,
  projectSlugSchema,
  slugify,
  updateProjectSchema,
} from '../index';

describe('project slugs', () => {
  it.each([
    ['Petstore API', 'petstore-api'],
    ['  Café  Ünïcode!! ', 'cafe-unicode'],
    ['a', 'project'],
    ['Trash', 'trash-project'],
    ['x'.repeat(60), 'x'.repeat(40)],
    [`${'a'.repeat(39)} b`, 'a'.repeat(39)],
  ])('slugify(%j) = %j', (name, slug) => {
    expect(slugify(name)).toBe(slug);
    expect(projectSlugSchema.safeParse(slug).success).toBe(true);
  });

  it.each(['A-b', '-ab', 'ab-', 'a', 'a_b', 'trash', 'x'.repeat(41)])(
    'rejects %j',
    (slug) => {
      expect(projectSlugSchema.safeParse(slug).success).toBe(false);
    },
  );
});

describe('base URLs', () => {
  it('normalises a trailing slash', () => {
    expect(baseUrlSchema.parse(' https://api.example.com/v1/ ')).toBe(
      'https://api.example.com/v1',
    );
  });

  it.each([
    'ftp://example.com',
    'javascript:alert(1)',
    'https://user:pass@example.com', // gitleaks:allow
    'https://example.com/?token=abc',
    'https://example.com/#x',
    'not a url',
  ])('rejects %j', (url) => {
    expect(baseUrlSchema.safeParse(url).success).toBe(false);
  });
});

describe('host patterns', () => {
  it.each(['api.example.com', '*.example.com', 'LOCALHOST', '10.0.0.1'])(
    'accepts %j',
    (host) => {
      expect(hostPatternSchema.safeParse(host).success).toBe(true);
    },
  );

  it.each(['*', '*.', 'a.*.com', 'example.com:8080', 'https://x.com', '-bad.com'])(
    'rejects %j',
    (host) => {
      expect(hostPatternSchema.safeParse(host).success).toBe(false);
    },
  );
});

describe('write schemas', () => {
  it('rejects unknown keys (strict objects)', () => {
    expect(createProjectSchema.safeParse({ name: 'x', workspaceId: 'y' }).success).toBe(
      false,
    );
    expect(
      updateProjectSchema.safeParse({ version: 1, slug: 'new-slug' }).success,
    ).toBe(false);
    expect(
      createEnvironmentSchema.safeParse({
        name: 'prod',
        baseUrl: 'https://x.com',
        projectId: 'y',
      }).success,
    ).toBe(false);
  });

  it('requires a version on updates', () => {
    expect(updateProjectSchema.safeParse({ name: 'x' }).success).toBe(false);
  });

  it('fills project settings defaults and keeps stored values', () => {
    expect(projectSettingsSchema.parse({})).toEqual({
      requestTimeoutMs: 30_000,
      maxConcurrentCalls: 10,
      activityRetentionDays: 30,
      logPayloads: false,
      payloadCapKb: 64,
      redactPaths: [],
      encryptPayloads: false,
      autoAcceptEnrichment: 'descriptions',
    });
    expect(projectSettingsSchema.parse({ logPayloads: true }).logPayloads).toBe(true);
  });

  it('updates only the settings that were sent (no defaults filled in)', () => {
    const parsed = updateProjectSchema.parse({
      version: 1,
      settings: { requestTimeoutMs: 5_000 },
    });
    expect(parsed.settings).toEqual({ requestTimeoutMs: 5_000 });
  });

  it('accepts dot paths with wildcards for redaction and rejects others', () => {
    for (const path of ['customer.email', 'items.*.ssn', 'x-trace', '*']) {
      expect(redactPathSchema.safeParse(path).success).toBe(true);
    }
    for (const path of ['', 'a..b', '.a', 'a.', 'a b', '/a/b', 'a[0]']) {
      expect(redactPathSchema.safeParse(path).success).toBe(false);
    }
    expect(
      projectSettingsSchema.safeParse({ activityRetentionDays: 366 }).success,
    ).toBe(false);
    expect(projectSettingsSchema.safeParse({ payloadCapKb: 513 }).success).toBe(false);
  });
});
