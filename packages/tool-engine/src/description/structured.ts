import { toSingular } from '../naming/inflect';
import type { HttpMethod, StructuredDescription, ToolOperation } from '../types';
import { clean } from '../util/text';

export interface StructuredInput {
  operation: Record<string, unknown>;
  method: HttpMethod;
  canonicalPath: string;
  /** Dot resource, e.g. `users.orders`. */
  resource: string;
  action: ToolOperation;
  rpcVerb?: string;
  queryParamNames: string[];
  hasBody: boolean;
}

const CONTEXT_MAX = 900;
const HUMAN_MAX = 700;

function capitalize(s: string): string {
  return s.length > 0 ? `${s[0]?.toUpperCase()}${s.slice(1)}` : s;
}

function humanTemplate(
  action: ToolOperation,
  resourcePhrase: string,
  verb?: string,
): string {
  const r = resourcePhrase || 'resources';
  if (verb) return `${capitalize(verb)} ${toSingular(r.split(' ').pop() ?? r)}.`;
  switch (action) {
    case 'list':
      return `List ${r}.`;
    case 'search':
      return `Search ${r}.`;
    case 'get':
      return `Get ${toSingular(r)} using path parameter values.`;
    case 'create':
      return `Create ${r}.`;
    case 'update':
      return `Update ${r}.`;
    case 'delete':
      return `Delete ${r}.`;
    default:
      return `Invoke this operation for ${r}.`;
  }
}

const ENDPOINT = ' Endpoint: ';

/** The human sentence of a structured description, without the endpoint. */
export function descriptionSentence(sd: StructuredDescription): string {
  const end = sd.context.lastIndexOf(ENDPOINT);
  return (end === -1 ? sd.context : sd.context.slice(0, end)).trim();
}

/**
 * Whether the API documented nothing useful about the operation: the sentence
 * is our own template, or too short to choose a tool by.
 */
export function hasWeakDescription(sd: StructuredDescription): boolean {
  const sentence = descriptionSentence(sd);
  return (
    sentence.length < 20 || sentence === humanTemplate(sd.action, sd.resource, sd.verb)
  );
}

/** The same description with another sentence; endpoint and constraints stay. */
export function withDescriptionSentence(
  sd: StructuredDescription,
  sentence: string,
): StructuredDescription {
  const end = sd.context.lastIndexOf(ENDPOINT);
  const endpoint = end === -1 ? '' : sd.context.slice(end);
  return { ...sd, context: `${sentence}${endpoint}`.slice(0, CONTEXT_MAX) };
}

function capText(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/**
 * Operation `description` (≥ 20 chars) → `summary` → deterministic template.
 * Tags are intentionally not part of the prose (they live on `tool.tags`).
 */
export function buildStructuredDescription(
  input: StructuredInput,
): StructuredDescription {
  const resourcePhrase = (input.resource.replace(/\./g, ' ') || 'resources').slice(
    0,
    200,
  );
  const description = clean(input.operation.description, 4000);
  const summary = clean(input.operation.summary, 1000);
  const human =
    description.length >= 20
      ? description
      : summary.length > 0
        ? summary
        : humanTemplate(input.action, resourcePhrase, input.rpcVerb);

  const lead = capText(human, HUMAN_MAX);
  const sentence = /[.!?…]$/.test(lead) ? lead : `${lead}.`;
  const context = `${sentence}${ENDPOINT}${input.method} ${input.canonicalPath}.`
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, CONTEXT_MAX);

  const constraints: string[] = [];
  const names = input.queryParamNames;
  if (names.length > 0) {
    const shown = names.slice(0, 8);
    const more =
      names.length > shown.length ? ` (+${names.length - shown.length} more)` : '';
    constraints.push(`Query parameters: ${shown.join(', ')}${more}.`);
  }
  if (input.action === 'delete') {
    constraints.push('This deletion is permanent and cannot be undone.');
  }
  if ((input.method === 'PATCH' || input.method === 'PUT') && input.hasBody) {
    constraints.push('Only fields included in the request body are applied.');
  }

  return {
    action: input.action,
    resource: resourcePhrase,
    context,
    constraints,
    ...(input.rpcVerb ? { verb: input.rpcVerb } : {}),
  };
}
