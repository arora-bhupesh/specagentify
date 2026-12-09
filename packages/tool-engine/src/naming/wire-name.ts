import { MCP_TOOL_NAME_MAX_LEN } from '../constants';
import { sha256Hex } from '../util/json';
import { trimChar } from '../util/text';

/**
 * MCP hosts require `[A-Za-z0-9_]{1,64}`. Derives the wire name from the
 * canonical dot name; collisions append a 6-char hash of `seed`.
 * Adds the result to `taken`.
 */
export function toWireName(
  canonical: string,
  taken: Set<string>,
  seed: string,
): string {
  let base = trimChar(
    canonical.replace(/[^A-Za-z0-9_]+/g, '_').replace(/_+/g, '_'),
    '_',
  );
  if (!base) base = 'tool';
  base = base.slice(0, MCP_TOOL_NAME_MAX_LEN);

  let name = base;
  let hash = seed;
  while (taken.has(name)) {
    hash = sha256Hex(hash);
    name = `${base.slice(0, MCP_TOOL_NAME_MAX_LEN - 7)}_${hash.slice(0, 6)}`;
  }
  taken.add(name);
  return name;
}
