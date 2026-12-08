import type { OutputWrap } from '../types';
import { isPlainObject } from '../util/json';

export interface ShapedOutput {
  structured?: Record<string, unknown>;
  wrappedKey?: OutputWrap;
}

/**
 * Applies the same root wrapping at runtime that generation applied to
 * `mcpOutputSchema`, so `structuredContent` always validates. Returns no
 * `structured` value when the body cannot match the schema (callers then
 * fall back to text content).
 */
export function shapeOutput(
  outputWrap: OutputWrap | undefined,
  body: unknown,
): ShapedOutput {
  if (outputWrap === undefined) {
    return isPlainObject(body) ? { structured: body } : {};
  }
  if (outputWrap === 'items') {
    return Array.isArray(body)
      ? { structured: { items: body }, wrappedKey: 'items' }
      : {};
  }
  return body === undefined
    ? {}
    : { structured: { result: body }, wrappedKey: 'result' };
}
