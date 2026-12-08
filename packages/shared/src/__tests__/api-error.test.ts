import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  apiErrorSchema,
  errorCatalogue,
  errorCodes,
  isErrorCode,
  toValidationErrorDetails,
} from '../index';

describe('error catalogue', () => {
  it('has an entry with a 4xx/5xx status for every code', () => {
    for (const code of errorCodes) {
      const entry = errorCatalogue[code];
      expect(entry.status).toBeGreaterThanOrEqual(400);
      expect(entry.status).toBeLessThan(600);
      expect(entry.message.length).toBeGreaterThan(0);
    }
  });

  it('recognises known codes only', () => {
    expect(isErrorCode('NOT_FOUND')).toBe(true);
    expect(isErrorCode('SOMETHING_ELSE')).toBe(false);
    expect(isErrorCode(42)).toBe(false);
  });

  it('parses an error body with an unknown future code', () => {
    const parsed = apiErrorSchema.safeParse({
      statusCode: 418,
      code: 'CODE_FROM_THE_FUTURE',
      message: 'nope',
      requestId: 'req-1',
    });
    expect(parsed.success).toBe(true);
  });
});

describe('toValidationErrorDetails', () => {
  it('maps nested Zod issues to dotted field paths', () => {
    const schema = z.object({
      name: z.string().min(1),
      items: z.array(z.object({ qty: z.number().int().positive() })),
    });
    const result = schema.safeParse({ name: '', items: [{ qty: 1 }, { qty: -1 }] });
    expect(result.success).toBe(false);
    if (result.success) return;

    const details = toValidationErrorDetails(result.error.issues);
    expect(Object.keys(details.fieldErrors).sort()).toEqual(['items.1.qty', 'name']);
    expect(details.formErrors).toEqual([]);
  });

  it('puts root-level issues in formErrors', () => {
    const result = z.string().safeParse(5);
    expect(result.success).toBe(false);
    if (result.success) return;
    const details = toValidationErrorDetails(result.error.issues);
    expect(details.formErrors).toHaveLength(1);
    expect(details.fieldErrors).toEqual({});
  });
});
