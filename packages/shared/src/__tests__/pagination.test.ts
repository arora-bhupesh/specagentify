import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PAGE_SIZE_DEFAULT, pageSchema, paginationQuerySchema } from '../index';

describe('paginationQuerySchema', () => {
  it('applies the default limit', () => {
    expect(paginationQuerySchema.parse({}).limit).toBe(PAGE_SIZE_DEFAULT);
  });

  it('coerces query-string numbers', () => {
    expect(paginationQuerySchema.parse({ limit: '10' }).limit).toBe(10);
  });

  it.each(['0', '101', 'abc', '2.5'])('rejects limit=%s', (limit) => {
    expect(paginationQuerySchema.safeParse({ limit }).success).toBe(false);
  });

  it('rejects oversized cursors', () => {
    expect(paginationQuerySchema.safeParse({ cursor: 'x'.repeat(513) }).success).toBe(
      false,
    );
  });
});

describe('pageSchema', () => {
  it('validates items and nextCursor', () => {
    const schema = pageSchema(z.object({ id: z.string() }));
    expect(schema.parse({ items: [{ id: 'a' }], nextCursor: null }).items).toHaveLength(
      1,
    );
    expect(schema.safeParse({ items: [{ id: 1 }], nextCursor: null }).success).toBe(
      false,
    );
  });
});
