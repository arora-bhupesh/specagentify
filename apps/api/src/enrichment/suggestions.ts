/**
 * Turns one model answer into suggestions (S15). The model is untrusted: a
 * value survives only if it fills a requested gap, is well-formed and passes
 * the same poisoning checks as spec text. Pure.
 */
import {
  ARG_DESCRIPTION_FIELD,
  type AutoAcceptMode,
  type EnrichmentExample,
  MAX_EXAMPLE_BYTES,
  type ProposalValue,
} from '@specagentify/shared';
import {
  type GeneratedToolLike,
  sanitizeText,
  textSecurityFindings,
} from '@specagentify/tool-engine';
import type { SchemaValidator } from '../execution/schema-validator';
import { type EnrichableTool, type Gap, sameValue } from './layer';
import type { ModelOutput } from './prompt';

const MAX_EXAMPLES = 3;
const MAX_HINTS = 3;
const EXAMPLE_HOSTS = ['example.com', '*.example.com', 'example.org', '*.example.org'];

export interface Suggestion extends Gap {
  after: ProposalValue;
}

export interface SuggestionResult {
  suggestions: Suggestion[];
  /** Values the model gave that failed a check. */
  dropped: number;
}

function isSafe(text: string, allowedHosts: string[] = []): boolean {
  return textSecurityFindings(text, '', { allowedHosts }).length === 0;
}

export function buildSuggestions(
  row: EnrichableTool,
  gaps: readonly Gap[],
  output: ModelOutput,
  validator: SchemaValidator,
): SuggestionResult {
  const byField = new Map(gaps.map((gap) => [gap.field, gap]));
  const suggestions: Suggestion[] = [];
  let dropped = 0;

  /** Cleaned text, undefined when empty; counts unsafe or overlong text. */
  const text = (raw: string, max: number, min = 1): string | undefined => {
    const cleaned = sanitizeText(raw, max + 1).text;
    if (cleaned.length === 0) return undefined;
    if (cleaned.length < min || cleaned.length > max || !isSafe(cleaned)) {
      dropped += 1;
      return undefined;
    }
    return cleaned;
  };
  const suggest = (field: string, after: ProposalValue | undefined) => {
    if (after === undefined || after.length === 0) return;
    const gap = byField.get(field);
    if (!gap) {
      dropped += 1;
      return;
    }
    byField.delete(field); // One suggestion per field.
    if (sameValue(gap.before, after)) return;
    suggestions.push({ ...gap, after });
  };

  const description = text(output.description, 160, 20);
  suggest(
    'description',
    description && /[.!?…]$/.test(description)
      ? description
      : description && `${description}.`,
  );
  for (const argument of output.arguments) {
    suggest(
      `${ARG_DESCRIPTION_FIELD}${argument.name}`,
      text(argument.description, 250),
    );
  }
  const hints = (values: string[]) =>
    values
      .slice(0, MAX_HINTS)
      .map((value) => text(value, 200))
      .filter((value): value is string => value !== undefined);
  suggest('confidenceHints', hints(output.confidenceHints));
  suggest('avoidWhen', hints(output.avoidWhen));
  suggest('disambiguation', text(output.disambiguation, 400));

  const schema = (row.base as unknown as GeneratedToolLike).mcpInputSchema;
  const examples: EnrichmentExample[] = [];
  for (const raw of output.examples.slice(0, MAX_EXAMPLES)) {
    const input = parseObject(raw.inputJson);
    const about = text(raw.description, 200);
    const valid =
      about !== undefined &&
      input !== null &&
      Buffer.byteLength(raw.inputJson) <= MAX_EXAMPLE_BYTES &&
      isSafe(JSON.stringify(input), EXAMPLE_HOSTS) &&
      validator.validate(`${row.id}:${row.contentHash}`, schema, input).ok;
    if (valid) examples.push({ description: about, input });
    // Unsafe `about` text was already counted.
    else if (about !== undefined) dropped += 1;
  }
  suggest('examples', examples);
  return { suggestions, dropped };
}

function parseObject(json: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Whether a suggestion is applied without a person (the project's choice). */
export function isAutoAccepted(
  suggestion: Suggestion,
  mode: AutoAcceptMode,
  rejectedFields: ReadonlySet<string>,
): boolean {
  if (suggestion.refill || rejectedFields.has(suggestion.field)) return false;
  return (
    mode === 'all' ||
    (mode === 'descriptions' && suggestion.field.startsWith(ARG_DESCRIPTION_FIELD))
  );
}
