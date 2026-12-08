import type { ArgStyle } from '../types';
import { isDangerousKey, isPlainObject } from '../util/json';

function scalar(value: unknown): string {
  if (typeof value === 'string') return value;
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  if (value === null || value === undefined) return '';
  return JSON.stringify(value);
}

const enc = encodeURIComponent;

const DELIMITER: Record<string, string> = {
  form: ',',
  simple: ',',
  spaceDelimited: ' ',
  pipeDelimited: '|',
};

/** Serialises one query/form parameter into zero or more `k=v` pairs. */
export function serializeQueryParam(
  name: string,
  value: unknown,
  style: ArgStyle,
  explode: boolean,
): string[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) {
    const items = value.filter((v) => v !== undefined && v !== null);
    if (items.length === 0) return [];
    if (explode && style !== 'spaceDelimited' && style !== 'pipeDelimited') {
      return items.map((v) => `${enc(name)}=${enc(scalar(v))}`);
    }
    const sep = DELIMITER[style] ?? ',';
    return [`${enc(name)}=${items.map((v) => enc(scalar(v))).join(enc(sep))}`];
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value).filter(
      ([k, v]) => v !== undefined && v !== null && !isDangerousKey(k),
    );
    if (style === 'deepObject') {
      return entries.map(([k, v]) => `${enc(`${name}[${k}]`)}=${enc(scalar(v))}`);
    }
    if (explode) {
      return entries.map(([k, v]) => `${enc(k)}=${enc(scalar(v))}`);
    }
    const flat = entries.flatMap(([k, v]) => [k, scalar(v)]);
    return flat.length === 0 ? [] : [`${enc(name)}=${flat.map(enc).join(enc(','))}`];
  }
  return [`${enc(name)}=${enc(scalar(value))}`];
}

/** Serialises a path or header value (`simple` style). */
export function serializeSimple(
  value: unknown,
  explode: boolean,
  encode: boolean,
): string {
  const e = encode ? enc : (s: string) => s;
  if (Array.isArray(value)) {
    return value
      .filter((v) => v !== undefined && v !== null)
      .map((v) => e(scalar(v)))
      .join(',');
  }
  if (isPlainObject(value)) {
    const sep = explode ? '=' : ',';
    return Object.entries(value)
      .filter(([k, v]) => v !== undefined && v !== null && !isDangerousKey(k))
      .map(([k, v]) => `${e(k)}${sep}${e(scalar(v))}`)
      .join(',');
  }
  return e(scalar(value));
}
