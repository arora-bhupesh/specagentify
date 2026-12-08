import { assertSafeAuditMetadata, UnsafeAuditMetadataError } from './audit-metadata';

describe('assertSafeAuditMetadata', () => {
  it('accepts summaries', () => {
    expect(() =>
      assertSafeAuditMetadata({
        projectId: 'p1',
        changedFields: ['name', 'baseUrl'],
        before: { name: 'Old' },
        after: { name: 'New' },
        hasSecret: true,
        secretHint: '••••abcd',
        tokenCount: 3,
      }),
    ).not.toThrow();
  });

  it.each([
    [{ password: 'hunter2' }, 'password'],
    [{ after: { apiKey: 'abc' } }, 'after.apiKey'],
    [{ headers: { Authorization: 'x' } }, 'headers.Authorization'],
    [{ client_secret: 'abc' }, 'client_secret'],
    [{ note: 'Bearer abc.def' }, 'note'],
    [{ list: ['ok', 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig'] }, 'list[1]'],
    [{ key: 'sa_live_abc123_secret' }, 'key'], // gitleaks:allow (fake, tests detection)
    [{ pem: '-----BEGIN RSA PRIVATE KEY-----\nabc' }, 'pem'],
    [{ aws: 'AKIAABCDEFGHIJKLMNOP' }, 'aws'], // gitleaks:allow (fake, tests detection)
    [{ secretHint: 'plain-text-not-masked' }, 'secretHint'],
  ])('rejects %j at %s', (metadata, path) => {
    let error: unknown;
    try {
      assertSafeAuditMetadata(metadata);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(UnsafeAuditMetadataError);
    expect((error as UnsafeAuditMetadataError).path).toBe(path);
    // The rejected value is never echoed.
    expect(String(error)).not.toMatch(/hunter2|BEGIN|AKIA|sa_live/);
  });

  it('rejects oversized metadata', () => {
    expect(() => assertSafeAuditMetadata({ blob: 'x'.repeat(5000) })).toThrow(
      UnsafeAuditMetadataError,
    );
  });

  it('rejects deeply nested metadata', () => {
    expect(() =>
      assertSafeAuditMetadata({ a: { b: { c: { d: { e: { f: { g: 1 } } } } } } }),
    ).toThrow(UnsafeAuditMetadataError);
  });
});
