import { describe, expect, it } from 'vitest';
import {
  authUserSchema,
  DEV_AUTH_USER,
  loginSchema,
  presignUploadRequestSchema,
  readinessResponseSchema,
} from '../index';

describe('shared schemas', () => {
  it('parses DEV_AUTH_USER', () => {
    expect(authUserSchema.parse(DEV_AUTH_USER)).toEqual(DEV_AUTH_USER);
  });

  it('rejects short passwords on login', () => {
    const result = loginSchema.safeParse({ email: 'a@b.co', password: 'short' });
    expect(result.success).toBe(false);
  });

  it('parses readiness response', () => {
    const parsed = readinessResponseSchema.parse({
      status: 'degraded',
      checks: { db: { status: 'down', latencyMs: 12 } },
      timestamp: new Date().toISOString(),
    });
    expect(parsed.checks.db?.status).toBe('down');
  });

  it('parses presign request for a spec file', () => {
    const parsed = presignUploadRequestSchema.parse({
      filename: 'openapi.yaml',
      contentType: 'application/yaml',
    });
    expect(parsed.filename).toBe('openapi.yaml');
  });

  it('only presigns JSON/YAML spec uploads', () => {
    expect(
      presignUploadRequestSchema.safeParse({
        filename: 'doc.pdf',
        contentType: 'application/pdf',
      }).success,
    ).toBe(false);
  });

  it('rejects unknown keys on presign request', () => {
    const result = presignUploadRequestSchema.safeParse({
      filename: 'openapi.json',
      contentType: 'application/json',
      key: 'workspaces/other/uploads/x',
    });
    expect(result.success).toBe(false);
  });
});
