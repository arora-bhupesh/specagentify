import type { Page } from '@specagentify/shared';
import { AppException } from '../errors/app-exception';

export type SortValue = string | number | Date;
export type SortDirection = 'asc' | 'desc';

export type KeysetCursor = { value: SortValue; id: string };

type EncodedValue = { s: string } | { n: number } | { d: string };

function invalidCursor(): AppException {
  return new AppException('VALIDATION_FAILED', {
    message: 'Invalid pagination cursor',
    details: { fieldErrors: { cursor: ['Invalid or expired cursor'] }, formErrors: [] },
  });
}

/** Opaque, URL-safe cursor: base64url JSON of the last row's sort value + id. */
export function encodeCursor(cursor: KeysetCursor): string {
  const value: EncodedValue =
    cursor.value instanceof Date
      ? { d: cursor.value.toISOString() }
      : typeof cursor.value === 'number'
        ? { n: cursor.value }
        : { s: cursor.value };
  return Buffer.from(JSON.stringify({ v: value, id: cursor.id }), 'utf8').toString(
    'base64url',
  );
}

export function decodeCursor(raw: string): KeysetCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  if (typeof parsed !== 'object' || parsed === null) throw invalidCursor();
  const { v, id } = parsed as { v?: Record<string, unknown>; id?: unknown };
  if (typeof id !== 'string' || id.length === 0 || id.length > 64 || !v)
    throw invalidCursor();
  if (typeof v.s === 'string') return { value: v.s, id };
  if (typeof v.n === 'number' && Number.isFinite(v.n)) return { value: v.n, id };
  if (typeof v.d === 'string') {
    const date = new Date(v.d);
    if (!Number.isNaN(date.getTime())) return { value: date, id };
  }
  throw invalidCursor();
}

/**
 * Prisma `findMany` arguments for keyset pagination on `(sortField, id)`.
 * Fetches `limit + 1` rows so `toPage` can tell whether a next page exists.
 * Combine `where` with the caller's filters via `AND`.
 */
export function keysetArgs<F extends string>(params: {
  sortField: F;
  direction: SortDirection;
  limit: number;
  cursor?: string;
}): {
  take: number;
  orderBy: Array<Record<string, SortDirection>>;
  where: Record<string, unknown> | undefined;
} {
  const { sortField, direction, limit } = params;
  const op = direction === 'desc' ? 'lt' : 'gt';
  let where: Record<string, unknown> | undefined;
  if (params.cursor) {
    const cursor = decodeCursor(params.cursor);
    where = {
      OR: [
        { [sortField]: { [op]: cursor.value } },
        { [sortField]: cursor.value, id: { [op]: cursor.id } },
      ],
    };
  }
  return {
    take: limit + 1,
    orderBy: [{ [sortField]: direction }, { id: direction }],
    where,
  };
}

export function toPage<T extends { id: string }>(
  rows: T[],
  limit: number,
  sortValue: (row: T) => SortValue,
): Page<T> {
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  const hasMore = rows.length > limit;
  return {
    items,
    nextCursor:
      hasMore && last ? encodeCursor({ value: sortValue(last), id: last.id }) : null,
  };
}
