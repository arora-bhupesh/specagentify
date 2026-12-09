import { isDangerousKey, isPlainObject } from '../util/json';

export function escapePointerToken(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

export function unescapePointerToken(token: string): string {
  return token.replace(/~1/g, '/').replace(/~0/g, '~');
}

/** Parses an RFC 6901 pointer (`""` → `[]`). Throws on malformed input. */
export function parsePointer(pointer: string): string[] {
  if (pointer === '') return [];
  if (!pointer.startsWith('/')) throw new Error(`Invalid JSON pointer: ${pointer}`);
  return pointer.slice(1).split('/').map(unescapePointerToken);
}

/**
 * Sets `value` at `pointer` inside `root`, creating objects as needed.
 * Refuses prototype-polluting tokens.
 */
export function setByPointer(
  root: Record<string, unknown>,
  pointer: string,
  value: unknown,
): void {
  const tokens = parsePointer(pointer);
  if (tokens.length === 0) throw new Error('Cannot set the root via setByPointer');
  let cursor: Record<string, unknown> = root;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] as string;
    if (isDangerousKey(token))
      throw new Error(`Refusing unsafe pointer token "${token}"`);
    if (i === tokens.length - 1) {
      cursor[token] = value;
      return;
    }
    const next = cursor[token];
    if (isPlainObject(next)) {
      cursor = next;
    } else {
      const created: Record<string, unknown> = {};
      cursor[token] = created;
      cursor = created;
    }
  }
}
