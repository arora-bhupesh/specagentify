/**
 * Reading and writing single suggestion fields on a tool's AI layer
 * (`Tool.enrichment`), and deciding which fields have a gap. Pure.
 *
 * Objects keyed by argument names are built from Maps: those names come from
 * the spec and never become dynamic property writes.
 */
import type { Tool } from '@specagentify/database';
import {
  ARG_DESCRIPTION_FIELD,
  proposalArgument,
  type ProposalValue,
  type ToolOverrides,
} from '@specagentify/shared';
import {
  descriptionSentence,
  type EnrichmentLayer,
  type GeneratedToolLike,
  hasWeakDescription,
  LINT_PENALTY,
  stableStringify,
  withDescriptionSentence,
} from '@specagentify/tool-engine';
import { effectiveTool } from '../tools/effective';

/** Hints stored under `metadata`; people can't override these. */
export const HINT_FIELDS = ['confidenceHints', 'avoidWhen', 'disambiguation'] as const;

export type EnrichableTool = Pick<
  Tool,
  | 'id'
  | 'source'
  | 'canonicalName'
  | 'wireName'
  | 'enabled'
  | 'contentHash'
  | 'base'
  | 'enrichment'
  | 'overrides'
>;

export interface Gap {
  field: string;
  /** What agents see now: weak text, an earlier AI value, or nothing. */
  before: ProposalValue | null;
  scoreGain: number;
  /** An AI value is already there; replacing it always needs a person. */
  refill: boolean;
}

type Json = Record<string, unknown>;

const baseOf = (row: Pick<EnrichableTool, 'base'>) =>
  row.base as unknown as GeneratedToolLike;

const layerOf = (row: Pick<EnrichableTool, 'enrichment'>) =>
  (row.enrichment as EnrichmentLayer | null) ?? {};

function properties(
  tool: Pick<GeneratedToolLike, 'mcpInputSchema'>,
): Map<string, Json> {
  const props = (tool.mcpInputSchema as { properties?: Record<string, Json> })
    .properties;
  return new Map(Object.entries(props ?? {}));
}

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

export function getValue(layer: EnrichmentLayer, field: string): ProposalValue | null {
  const arg = proposalArgument(field);
  if (arg !== null) {
    return new Map(Object.entries(layer.argDescriptions ?? {})).get(arg) ?? null;
  }
  if (field === 'description') {
    return layer.structuredDescription
      ? descriptionSentence(layer.structuredDescription)
      : null;
  }
  const value = new Map(Object.entries(layer.metadata ?? {})).get(field);
  return (value as ProposalValue | undefined) ?? null;
}

/** A copy of the layer with one field set, or removed when `value` is null. */
export function setValue(
  layer: EnrichmentLayer,
  field: string,
  value: ProposalValue | null,
  base: GeneratedToolLike,
): EnrichmentLayer {
  const next = new Map<string, unknown>(Object.entries(layer));
  const put = (key: string, entry: unknown) =>
    entry === undefined ? next.delete(key) : next.set(key, entry);
  const putIn = (key: 'argDescriptions' | 'metadata', name: string) => {
    const inner = new Map<string, unknown>(Object.entries(layer[key] ?? {}));
    if (value === null) inner.delete(name);
    else inner.set(name, value);
    put(key, inner.size > 0 ? Object.fromEntries(inner) : undefined);
  };
  const arg = proposalArgument(field);
  if (arg !== null) putIn('argDescriptions', arg);
  else if (field === 'description') {
    // Built on the API's own description: its endpoint and warnings stay.
    put(
      'structuredDescription',
      typeof value === 'string'
        ? withDescriptionSentence(base.structuredDescription, value)
        : undefined,
    );
  } else putIn('metadata', field);
  return Object.fromEntries(next) as EnrichmentLayer;
}

export const sameValue = (a: unknown, b: unknown): boolean =>
  stableStringify(a ?? null) === stableStringify(b ?? null);

/**
 * Fields the API documented poorly and nobody filled in: what the model is
 * asked for, and the only fields a suggestion may touch. With `refill`,
 * fields that already have an AI value count too.
 */
export function findGaps(row: EnrichableTool, refill: boolean): Gap[] {
  const base = baseOf(row);
  const overrides = (row.overrides as ToolOverrides | null) ?? null;
  const layer = layerOf(row);
  const withoutAi = effectiveTool({ ...row, enrichment: null }, overrides);
  const gaps: Gap[] = [];
  const add = (
    field: string,
    scoreGain: number,
    current: ProposalValue | null = null,
  ) => {
    const ai = getValue(layer, field);
    if (ai !== null && !refill) return;
    gaps.push({
      field,
      before: ai ?? current,
      scoreGain: ai === null ? scoreGain : 0,
      refill: ai !== null,
    });
  };

  // A manual tool's text was written by a person, however short.
  if (
    row.source !== 'MANUAL' &&
    overrides?.description === undefined &&
    hasWeakDescription(base.structuredDescription)
  ) {
    add('description', 0, descriptionSentence(base.structuredDescription));
  }
  const required = new Set(
    (withoutAi.mcpInputSchema as { required?: string[] }).required ?? [],
  );
  for (const [name, schema] of properties(withoutAi)) {
    if (hasText(schema.description)) continue;
    add(
      `${ARG_DESCRIPTION_FIELD}${name}`,
      required.has(name) ? LINT_PENALTY.error : LINT_PENALTY.info,
    );
  }
  const metadata = new Map(Object.entries(withoutAi.metadata));
  const examples = metadata.get('examples');
  if (!Array.isArray(examples) || examples.length === 0) {
    add('examples', LINT_PENALTY.info);
  }
  for (const hint of HINT_FIELDS) if (!metadata.get(hint)) add(hint, 0);
  return gaps;
}

/**
 * The AI layer after the definition changed: better API text wins over older
 * AI text. Run this BEFORE any safety check on the new definition, so AI text
 * can't hide what the API now says.
 */
export function pruneEnrichment(
  previous: unknown,
  next: GeneratedToolLike,
  enrichment: unknown,
): { layer: EnrichmentLayer | null; dropped: string[] } {
  if (!enrichment) return { layer: null, dropped: [] };
  let layer = enrichment as EnrichmentLayer;
  const dropped: string[] = [];
  const drop = (field: string) => {
    layer = setValue(layer, field, null, next);
    dropped.push(field);
  };
  const args = properties(next);
  for (const arg of Object.keys(layer.argDescriptions ?? {})) {
    const schema = args.get(arg);
    if (!schema || hasText(schema.description)) drop(`${ARG_DESCRIPTION_FIELD}${arg}`);
  }
  const sentence = getValue(layer, 'description');
  if (sentence !== null) {
    if (hasWeakDescription(next.structuredDescription)) {
      layer = setValue(layer, 'description', sentence, next);
    } else drop('description');
  }
  const before = (previous as GeneratedToolLike | null)?.mcpInputSchema;
  if (getValue(layer, 'examples') !== null && !sameValue(before, next.mcpInputSchema)) {
    drop('examples');
  }
  return { layer: Object.keys(layer).length > 0 ? layer : null, dropped };
}
