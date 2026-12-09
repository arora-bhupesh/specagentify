import { renderToolDescription } from '../description/render';
import type {
  GeneratedTool,
  JsonSchemaObject,
  StructuredDescription,
  ToolMetadata,
  ToolSafety,
} from '../types';
import { isDangerousKey, isPlainObject } from '../util/json';

/** What the tool engine needs from a stored tool (generated or manual). */
export type GeneratedToolLike = Omit<GeneratedTool, 'contentHash' | 'suggestEnabled'> &
  Partial<Pick<GeneratedTool, 'contentHash' | 'suggestEnabled'>>;

/** Fields an enrichment proposal or a user edit may change. */
export interface EditableLayer {
  description?: string;
  structuredDescription?: StructuredDescription;
  tags?: string[];
  intent?: string;
  deprecated?: boolean;
  enabled?: boolean;
  safety?: Partial<ToolSafety>;
  metadata?: Record<string, unknown>;
  /** MCP argument name → description. */
  argDescriptions?: Record<string, string>;
}

export type EnrichmentLayer = EditableLayer;
export type OverrideLayer = EditableLayer;

export type LayerSource = 'generated' | 'enrichment' | 'override';

export type EffectiveField =
  | 'description'
  | 'structuredDescription'
  | 'tags'
  | 'intent'
  | 'deprecated'
  | 'enabled'
  | 'safety'
  | 'metadata'
  | 'argDescriptions';

export type EffectiveTool = GeneratedToolLike & {
  enabled: boolean;
  /** Which layer produced each field ("why does this description look like this?"). */
  sources: Record<EffectiveField, LayerSource>;
};

function pick<K extends keyof EditableLayer>(
  key: K,
  enrichment: EnrichmentLayer | undefined,
  overrides: OverrideLayer | undefined,
): { value: NonNullable<EditableLayer[K]>; source: LayerSource } | undefined {
  const o = overrides?.[key];
  if (o !== undefined)
    return { value: o as NonNullable<EditableLayer[K]>, source: 'override' };
  const e = enrichment?.[key];
  if (e !== undefined)
    return { value: e as NonNullable<EditableLayer[K]>, source: 'enrichment' };
  return undefined;
}

function applyArgDescriptions(
  schema: JsonSchemaObject,
  layers: Array<Record<string, string> | undefined>,
): JsonSchemaObject {
  if (!isPlainObject(schema.properties)) return schema;
  const props: Record<string, unknown> = { ...schema.properties };
  for (const layer of layers) {
    if (!layer) continue;
    for (const [arg, description] of Object.entries(layer)) {
      if (isDangerousKey(arg)) continue;
      const current = props[arg];
      if (isPlainObject(current) && typeof description === 'string') {
        props[arg] = { ...current, description };
      }
    }
  }
  return { ...schema, properties: props };
}

/**
 * D9: effective tool = generated base ⊕ enrichment ⊕ user overrides.
 * Pure; never mutates its inputs. Overrides win over enrichment, which wins
 * over the generated base. `safety` and `metadata` merge per key.
 */
export function resolveEffectiveTool(
  base: GeneratedToolLike,
  enrichment?: EnrichmentLayer,
  overrides?: OverrideLayer,
): EffectiveTool {
  const sources: Record<EffectiveField, LayerSource> = {
    description: 'generated',
    structuredDescription: 'generated',
    tags: 'generated',
    intent: 'generated',
    deprecated: 'generated',
    enabled: 'generated',
    safety: 'generated',
    metadata: 'generated',
    argDescriptions: 'generated',
  };

  // ---- description / structuredDescription ----
  let structuredDescription = base.structuredDescription;
  let description = base.description;
  let descriptionDone = false;
  let sdDone = false;
  for (const [layer, source] of [
    [overrides, 'override'],
    [enrichment, 'enrichment'],
  ] as const) {
    if (!layer) continue;
    if (!sdDone && layer.structuredDescription) {
      structuredDescription = layer.structuredDescription;
      sources.structuredDescription = source;
      sdDone = true;
    }
    if (!descriptionDone) {
      if (layer.description !== undefined) {
        description = layer.description;
        sources.description = source;
        descriptionDone = true;
      } else if (layer.structuredDescription) {
        description = renderToolDescription(layer.structuredDescription);
        sources.description = source;
        descriptionDone = true;
      }
    }
  }

  const tags = pick('tags', enrichment, overrides);
  const intent = pick('intent', enrichment, overrides);
  const deprecated = pick('deprecated', enrichment, overrides);
  const enabled = pick('enabled', enrichment, overrides);
  if (tags) sources.tags = tags.source;
  if (intent) sources.intent = intent.source;
  if (deprecated) sources.deprecated = deprecated.source;
  if (enabled) sources.enabled = enabled.source;

  // ---- safety / metadata: per-key merge ----
  const safety: ToolSafety = {
    ...base.safety,
    ...enrichment?.safety,
    ...overrides?.safety,
  };
  if (enrichment?.safety) sources.safety = 'enrichment';
  if (overrides?.safety) sources.safety = 'override';

  const metadata: ToolMetadata = {
    ...base.metadata,
    ...enrichment?.metadata,
    ...overrides?.metadata,
  } as ToolMetadata;
  if (enrichment?.metadata) sources.metadata = 'enrichment';
  if (overrides?.metadata) sources.metadata = 'override';

  // ---- argument descriptions ----
  if (enrichment?.argDescriptions) sources.argDescriptions = 'enrichment';
  if (overrides?.argDescriptions) sources.argDescriptions = 'override';
  const mcpInputSchema = applyArgDescriptions(base.mcpInputSchema, [
    enrichment?.argDescriptions,
    overrides?.argDescriptions,
  ]);

  return {
    ...base,
    description,
    structuredDescription,
    tags: tags?.value ?? base.tags,
    intent: intent?.value ?? base.intent,
    deprecated: deprecated?.value ?? base.deprecated,
    enabled: enabled?.value ?? true,
    safety,
    metadata,
    mcpInputSchema,
    sources,
  };
}
