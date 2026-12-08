import { MAX_DESCRIPTION } from '../constants';
import type { StructuredDescription, ToolOperation } from '../types';

const ACTION_VERB: Record<ToolOperation, string> = {
  list: 'List',
  get: 'Get',
  create: 'Create',
  update: 'Update',
  delete: 'Delete',
  search: 'Search',
  invoke: 'Invoke',
};

const squeeze = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * Deterministic description string rendered from structured parts only:
 * `context` (already leads with a human sentence — either the operation's own
 * text or a generated "Verb resource." template) followed by the constraints.
 */
export function renderToolDescription(sd: StructuredDescription): string {
  const ctx = sd.context.trim();
  const tail = sd.constraints
    .map((c) => c.trim())
    .filter(Boolean)
    .join(' ');
  const lead = ctx.length > 0 ? ctx : `${verbFor(sd)} ${sd.resource.trim()}.`;
  return squeeze([lead, tail].filter(Boolean).join(' ')).slice(0, MAX_DESCRIPTION);
}

function verbFor(sd: StructuredDescription): string {
  return sd.verb
    ? `${sd.verb[0]?.toUpperCase()}${sd.verb.slice(1)}`
    : ACTION_VERB[sd.action];
}
