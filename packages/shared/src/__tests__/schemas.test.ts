import { describe, expect, it } from 'vitest';
import {
  authUserSchema,
  DEV_AUTH_USER,
  healthResponseSchema,
  loginSchema,
  presignUploadRequestSchema,
} from '../index';

describe('shared schemas', () => {
  it('parses DEV_AUTH_USER', () => {
    expect(authUserSchema.parse(DEV_AUTH_USER)).toEqual(DEV_AUTH_USER);
  });

  it('rejects short passwords on login', () => {
    const result = loginSchema.safeParse({ email: 'a@b.co', password: 'short' });
    expect(result.success).toBe(false);
  });

  it('parses health response', () => {
    const parsed = healthResponseSchema.parse({
      status: 'ok',
      db: 'up',
      timestamp: new Date().toISOString(),
    });
    expect(parsed.status).toBe('ok');
  });

  it('parses presign request', () => {
    const parsed = presignUploadRequestSchema.parse({
      filename: 'doc.pdf',
      contentType: 'application/pdf',
    });
    expect(parsed.filename).toBe('doc.pdf');
  });
});
