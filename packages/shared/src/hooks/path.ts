/**
 * Hook paths (S14): `a.b[*].c`, `items[0].id`, `[*].name`. Parsed by hand
 * (no regex over user input, so no ReDoS), capped, and applied without
 * mutating the input. Arrays stay arrays (W12).
 */

export const MAX_HOOK_PATH = 200;
export const MAX_HOOK_PATH_SEGMENTS = 16;

export type PathSegment =
  { kind: 'key'; key: string } | { kind: 'index'; index: number } | { kind: 'all' };

/** Keys that would reach object prototypes if a consumer ever wrote them. */
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export type ParsedPath =
  { ok: true; segments: PathSegment[] } | { ok: false; error: string };

/** `''` is the root. */
export function parsePath(text: string): ParsedPath {
  if (text.length > MAX_HOOK_PATH) {
    return { ok: false, error: `Paths are at most ${MAX_HOOK_PATH} characters` };
  }
  const segments: PathSegment[] = [];
  let i = 0;
  let expectKey = true; // at the start or right after a '.'
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '[') {
      const close = text.indexOf(']', i);
      if (close === -1) return { ok: false, error: 'Unclosed "["' };
      const inner = text.slice(i + 1, close);
      if (inner === '*') segments.push({ kind: 'all' });
      else if (/^(0|[1-9][0-9]{0,5})$/.test(inner)) {
        segments.push({ kind: 'index', index: Number(inner) });
      } else return { ok: false, error: 'Use [*] or a number inside [ ]' };
      i = close + 1;
      expectKey = false;
      if (i < text.length && text[i] !== '.' && text[i] !== '[') {
        return { ok: false, error: 'Expected "." or "[" after "]"' };
      }
      if (text[i] === '.') {
        i++;
        expectKey = true;
        if (i === text.length) return { ok: false, error: 'A path can’t end with "."' };
      }
    } else {
      if (!expectKey) return { ok: false, error: 'Expected "." between names' };
      let end = i;
      while (end < text.length && text[end] !== '.' && text[end] !== '[') {
        if (text[end] === ']') return { ok: false, error: 'Unexpected "]"' };
        end++;
      }
      const key = text.slice(i, end);
      if (!key) return { ok: false, error: 'Empty name in path' };
      if (FORBIDDEN_KEYS.has(key))
        return { ok: false, error: `"${key}" can’t be used` };
      segments.push({ kind: 'key', key });
      i = end;
      expectKey = false;
      if (text[i] === '.') {
        i++;
        expectKey = true;
        if (i === text.length) return { ok: false, error: 'A path can’t end with "."' };
      }
    }
    if (segments.length > MAX_HOOK_PATH_SEGMENTS) {
      return { ok: false, error: `Paths have at most ${MAX_HOOK_PATH_SEGMENTS} parts` };
    }
  }
  return { ok: true, segments };
}

/** Zod-friendly check: `null` when valid, else the message. */
export function pathError(text: string): string | null {
  const parsed = parsePath(text);
  return parsed.ok ? null : parsed.error;
}

export const MISSING: unique symbol = Symbol('missing');
export type Missing = typeof MISSING;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const own = (value: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

/**
 * The value at `segments`. `[*]` maps over an array (its result is an array,
 * with missing items dropped); anything not found is `MISSING`.
 */
export function getAt(value: unknown, segments: readonly PathSegment[]): unknown {
  if (segments.length === 0) return value;
  const [head, ...rest] = segments;
  if (head!.kind === 'all') {
    if (!Array.isArray(value)) return MISSING;
    return value.map((item) => getAt(item, rest)).filter((item) => item !== MISSING);
  }
  if (head!.kind === 'index') {
    if (!Array.isArray(value) || head!.index >= value.length) return MISSING;
    return getAt(value[head!.index], rest);
  }
  if (!isRecord(value) || !own(value, head!.key)) return MISSING;
  return getAt(value[head!.key], rest);
}

/** Return value of an `updateAt` callback that deletes the slot. */
export const DELETE: unique symbol = Symbol('delete');

/**
 * A copy of `value` with the slot at `segments` replaced by `fn(current)`
 * (`DELETE` removes it; for a missing slot `fn` gets `MISSING`, and returning
 * `MISSING` leaves it absent). Containers on the way are copied, never
 * converted: an array stays an array. `touched` counts slots visited.
 */
export function updateAt(
  value: unknown,
  segments: readonly PathSegment[],
  fn: (current: unknown) => unknown,
  touched: { count: number } = { count: 0 },
): unknown {
  if (segments.length === 0) {
    touched.count++;
    return fn(value);
  }
  const [head, ...rest] = segments;
  if (head!.kind === 'all') {
    if (!Array.isArray(value)) return value;
    const out: unknown[] = [];
    for (const item of value) {
      const next =
        rest.length === 0
          ? (touched.count++, fn(item))
          : updateAt(item, rest, fn, touched);
      if (next !== DELETE && next !== MISSING) out.push(next);
    }
    return out;
  }
  if (head!.kind === 'index') {
    if (!Array.isArray(value) || head!.index >= value.length) return value;
    const next = updateAt(value[head!.index], rest, fn, touched);
    const out = value.slice();
    if (next === DELETE || next === MISSING) out.splice(head!.index, 1);
    else out[head!.index] = next;
    return out;
  }
  if (!isRecord(value)) return value;
  const present = own(value, head!.key);
  if (!present && rest.length > 0) return value;
  const next =
    rest.length === 0
      ? (touched.count++, fn(present ? value[head!.key] : MISSING))
      : updateAt(value[head!.key], rest, fn, touched);
  const entries = Object.entries(value).filter(([key]) => key !== head!.key);
  if (next === DELETE || next === MISSING) {
    return present ? Object.fromEntries(entries) : value;
  }
  // Keep key order: replace in place, or append when new.
  return Object.fromEntries(
    present
      ? Object.entries(value).map(([key, v]) => [key, key === head!.key ? next : v])
      : [...Object.entries(value), [head!.key, next]],
  );
}
