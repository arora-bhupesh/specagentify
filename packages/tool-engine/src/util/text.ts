import { LIMITS } from '../constants';

/** Zero-width, bidi-control and Unicode tag characters (tool-poisoning vectors). */
export const INVISIBLE_CHARS = new RegExp(
  '[\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\u2066-\\u2069\\uFEFF]|\\uDB40[\\uDC00-\\uDC7F]',
  'g',
);

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

export interface SanitizedText {
  text: string;
  /** True when invisible/bidi characters were removed. */
  strippedInvisible: boolean;
}

/**
 * Sanitises spec-derived text (untrusted LLM input, D18): NFC, control and
 * invisible characters removed, whitespace collapsed, length capped.
 */
export function sanitizeText(
  input: string,
  max: number = LIMITS.maxTextLength,
): SanitizedText {
  const normalized = input.normalize('NFC');
  const withoutInvisible = normalized.replace(INVISIBLE_CHARS, '');
  const strippedInvisible = withoutInvisible.length !== normalized.length;
  const collapsed = withoutInvisible
    .replace(CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { text: collapsed.slice(0, max), strippedInvisible };
}

/** Convenience: sanitised text only. */
export function clean(input: unknown, max?: number): string {
  return typeof input === 'string' ? sanitizeText(input, max).text : '';
}

/** Strips leading and trailing occurrences of `char` in O(n) without regex backtracking. */
export function trimChar(input: string, char: string): string {
  let start = 0;
  let end = input.length;
  while (start < end && input[start] === char) start += 1;
  while (end > start && input[end - 1] === char) end -= 1;
  return input.slice(start, end);
}

/** Strips trailing occurrences of `char` in O(n) without regex backtracking. */
export function trimCharEnd(input: string, char: string): string {
  let end = input.length;
  while (end > 0 && input[end - 1] === char) end -= 1;
  return input.slice(0, end);
}
