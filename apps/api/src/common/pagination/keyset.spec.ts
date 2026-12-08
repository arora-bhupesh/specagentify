import { AppException } from '../errors/app-exception';
import { decodeCursor, encodeCursor, keysetArgs, toPage } from './keyset';

describe('keyset pagination', () => {
  it.each([
    { value: 'beta', id: 'a1' },
    { value: 42, id: 'a2' },
    { value: new Date('2026-12-08T10:00:00.000Z'), id: 'a3' },
  ])('round-trips cursor %#', (cursor) => {
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });

  it.each([
    '%%%',
    'bm90LWpzb24',
    Buffer.from('{"v":{},"id":"x"}').toString('base64url'),
    Buffer.from('{"v":{"s":"a"}}').toString('base64url'),
  ])('rejects tampered cursor %s with VALIDATION_FAILED', (raw) => {
    let error: unknown;
    try {
      decodeCursor(raw);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(AppException);
    expect((error as AppException).code).toBe('VALIDATION_FAILED');
  });

  it('builds the first-page query without a where clause', () => {
    expect(
      keysetArgs({ sortField: 'createdAt', direction: 'desc', limit: 10 }),
    ).toEqual({
      take: 11,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      where: undefined,
    });
  });

  it('builds a tie-breaking where clause from the cursor', () => {
    const at = new Date('2026-01-01T00:00:00.000Z');
    const args = keysetArgs({
      sortField: 'createdAt',
      direction: 'desc',
      limit: 10,
      cursor: encodeCursor({ value: at, id: 'row-9' }),
    });
    expect(args.where).toEqual({
      OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: 'row-9' } }],
    });
  });

  it('returns nextCursor only when more rows exist', () => {
    const rows = [1, 2, 3].map((n) => ({ id: `r${n}`, name: `n${n}` }));
    const full = toPage(rows, 2, (row) => row.name);
    expect(full.items).toHaveLength(2);
    expect(decodeCursor(full.nextCursor ?? '')).toEqual({ value: 'n2', id: 'r2' });

    const last = toPage(rows.slice(0, 2), 2, (row) => row.name);
    expect(last.nextCursor).toBeNull();
  });
});
