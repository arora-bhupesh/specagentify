import { MCP_WIRE_DESCRIPTION_BODY_MAX } from '../constants';
import type { StructuredDescription } from '../types';
import { renderToolDescription } from './render';

export interface CompactedDescription {
  text: string;
  /** Constraint text moved out of the description (surfaced on `_meta`). */
  selectionConstraints?: string[];
}

/**
 * Shortens a description to ~200 chars for the MCP wire (before safety and
 * policy affixes). Constraints dropped by shortening are returned so they can
 * be surfaced on `_meta.specagentify.selectionConstraints`.
 */
export function compactDescription(
  description: string,
  sd?: StructuredDescription,
): CompactedDescription {
  const full = description.trim();
  if (full.length <= MCP_WIRE_DESCRIPTION_BODY_MAX) return { text: full };

  const constraints = sd && sd.constraints.length > 0 ? sd.constraints : undefined;
  if (sd && constraints) {
    const withoutConstraints = renderToolDescription({ ...sd, constraints: [] }).trim();
    if (withoutConstraints.length <= MCP_WIRE_DESCRIPTION_BODY_MAX) {
      return { text: withoutConstraints, selectionConstraints: constraints };
    }
  }
  const truncated = `${full.slice(0, MCP_WIRE_DESCRIPTION_BODY_MAX - 1).trimEnd()}…`;
  return constraints
    ? { text: truncated, selectionConstraints: constraints }
    : { text: truncated };
}
