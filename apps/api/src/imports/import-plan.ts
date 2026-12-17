/**
 * Pure import planning (S05): spec bytes → candidate tools → diff against the
 * project's current tools. Runs identically in the API (preview) and the
 * worker (commit), so both see the same names and buckets.
 */
import {
  type EditableLayer,
  type GeneratedTool,
  generateTools,
  lintTool,
  resolveEffectiveTool,
  stableStringify,
  TOOL_DEFINITION_SPEC_VERSION,
  toWireName,
  uniqueCanonicalName,
} from '@specagentify/tool-engine';
import type {
  ImportDiagnostic,
  ImportDiffItem,
  ToolOverrides,
} from '@specagentify/shared';
import { pruneEnrichment } from '../enrichment/layer';
import { overridesToLayer, qualityScoreOf } from '../tools/effective';
import {
  dereferenceInternal,
  extractServers,
  type SpecDocument,
  specMeta,
} from './spec-parse';

/** A tool definition larger than this is skipped (diagnostic), never stored. */
export const MAX_TOOL_BASE_BYTES = 1024 * 1024;
const MAX_DIAGNOSTICS = 200;

export interface GenerateOptions {
  projectSlug: string;
  includeProjectPrefix: boolean;
  engineVersion: string;
}

export interface Candidate {
  tool: GeneratedTool;
  qualityScore: number;
  /** Critical lint finding (e.g. poisoning): never auto-enabled. */
  reviewRequired: boolean;
}

export interface SpecAnalysis {
  title: string | null;
  version: string | null;
  servers: Array<{ url: string; description: string | null }>;
  candidates: Candidate[];
  diagnostics: ImportDiagnostic[];
}

export function generateOptionsFor(project: {
  slug: string;
  toolNamePrefix: boolean;
}): GenerateOptions {
  return {
    projectSlug: project.slug,
    includeProjectPrefix: project.toolNamePrefix,
    engineVersion: TOOL_DEFINITION_SPEC_VERSION,
  };
}

/** `bytes` are the normalised JSON stored in object storage. */
export function analyzeSpec(bytes: Buffer, options: GenerateOptions): SpecAnalysis {
  const parsed = JSON.parse(bytes.toString('utf8')) as SpecDocument;
  const meta = specMeta(parsed);
  const servers = extractServers(parsed);
  const document = dereferenceInternal(parsed);
  const result = generateTools(document, {
    projectSlug: options.projectSlug,
    includeProjectPrefix: options.includeProjectPrefix,
  });
  const diagnostics: ImportDiagnostic[] = result.diagnostics.map((d) => ({
    code: d.code,
    severity: d.severity,
    message: d.message,
    ...(d.sourceOperationRef ? { sourceOperationRef: d.sourceOperationRef } : {}),
  }));
  const candidates: Candidate[] = [];
  for (const tool of result.tools) {
    if (Buffer.byteLength(JSON.stringify(tool)) > MAX_TOOL_BASE_BYTES) {
      diagnostics.push({
        code: 'tool_too_large',
        severity: 'error',
        message: 'This operation’s definition is larger than 1 MB; it was skipped.',
        sourceOperationRef: tool.sourceOperationRef,
      });
      continue;
    }
    const lint = lintTool(tool);
    candidates.push({
      tool,
      qualityScore: Math.max(0, Math.min(100, Math.round(lint.score))),
      reviewRequired: lint.recommendDisabled,
    });
  }
  return {
    ...meta,
    servers,
    candidates,
    diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
  };
}

/** The slice of a stored tool the plan needs. */
export interface ExistingTool {
  id: string;
  source: 'OPENAPI' | 'MANUAL';
  sourceOperationRef: string | null;
  canonicalName: string;
  wireName: string;
  contentHash: string | null;
  enabled: boolean;
  removedFromSpecAt: Date | null;
  enabledBeforeRemoval: boolean | null;
  reviewRequired: boolean;
  base: unknown;
  enrichment?: unknown;
  overrides?: unknown;
}

export interface PlannedTool {
  candidate: Candidate;
  canonicalName: string;
  wireName: string;
}

export interface PlannedUpdate extends PlannedTool {
  existing: ExistingTool;
  changedFields: string[];
}

export interface ImportPlan {
  added: PlannedTool[];
  changed: PlannedUpdate[];
  removed: ExistingTool[];
  reappeared: PlannedUpdate[];
  unchanged: number;
}

/** Parts of a definition compared for "what changed". */
const COMPARED_FIELDS = [
  'description',
  'structuredDescription',
  'inputSchema',
  'outputSchema',
  'argMap',
  'safety',
  'tags',
  'intent',
  'deprecated',
  'metadata',
  'method',
  'canonicalPath',
  'operationId',
  'outputWrap',
] as const;

/**
 * Diff keyed on `sourceOperationRef` (D8). Existing tools keep their names
 * forever; only new tools take generated names, suffixed past every name
 * already used in the project (removed and manual tools included).
 */
export function computeImportPlan(
  existing: ExistingTool[],
  candidates: Candidate[],
): ImportPlan {
  const byRef = new Map<string, ExistingTool>();
  const takenCanonical = new Set<string>();
  const takenWire = new Set<string>();
  for (const tool of existing) {
    takenCanonical.add(tool.canonicalName);
    takenWire.add(tool.wireName);
    if (tool.source === 'OPENAPI' && tool.sourceOperationRef) {
      byRef.set(tool.sourceOperationRef, tool);
    }
  }

  const plan: ImportPlan = {
    added: [],
    changed: [],
    removed: [],
    reappeared: [],
    unchanged: 0,
  };
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const ref = candidate.tool.sourceOperationRef;
    seen.add(ref);
    const current = byRef.get(ref);
    if (!current) {
      const canonicalName = uniqueCanonicalName(
        candidate.tool.canonicalName,
        ref,
        takenCanonical,
      );
      const wireName = toWireName(canonicalName, takenWire, ref);
      plan.added.push({ candidate, canonicalName, wireName });
      continue;
    }
    const update: PlannedUpdate = {
      candidate,
      existing: current,
      canonicalName: current.canonicalName,
      wireName: current.wireName,
      changedFields:
        current.contentHash === candidate.tool.contentHash
          ? []
          : changedFields(current.base, candidate.tool),
    };
    // Reappearance first: an op that comes back unchanged must still be restored.
    if (current.removedFromSpecAt) plan.reappeared.push(update);
    else if (current.contentHash === candidate.tool.contentHash) plan.unchanged += 1;
    else plan.changed.push(update);
  }
  for (const [ref, tool] of byRef) {
    if (!seen.has(ref) && !tool.removedFromSpecAt) plan.removed.push(tool);
  }
  return plan;
}

function changedFields(previous: unknown, next: GeneratedTool): string[] {
  const before = (previous ?? {}) as Record<string, unknown>;
  const after = next as unknown as Record<string, unknown>;
  return COMPARED_FIELDS.filter(
    (field) =>
      stableStringify(before[field] ?? null) !== stableStringify(after[field] ?? null),
  );
}

export interface CommitChoices {
  enableNewTools?: boolean;
  excludeRefs?: string[];
}

/** Whether a newly added tool starts enabled. */
export function enabledOnAdd(candidate: Candidate, choices: CommitChoices): boolean {
  return (
    choices.enableNewTools !== false &&
    candidate.tool.suggestEnabled &&
    !candidate.reviewRequired
  );
}

/**
 * An updated tool as agents will see it: new base ⊕ what is left of the AI
 * layer ⊕ the user's overrides. A tool a user already fixed isn't flagged on
 * every re-import, and AI text never hides new spec text from the lint: the
 * layer is pruned first.
 */
export function afterUpdate(update: PlannedUpdate): {
  layer: EditableLayer | null;
  /** AI fields the new definition replaced. */
  dropped: string[];
  reviewRequired: boolean;
  qualityScore: number;
} {
  const { base, enrichment, overrides } = update.existing;
  const { layer, dropped } = pruneEnrichment(base, update.candidate.tool, enrichment);
  if (!layer && !overrides) {
    const { reviewRequired, qualityScore } = update.candidate;
    return { layer, dropped, reviewRequired, qualityScore };
  }
  const lint = lintTool(
    resolveEffectiveTool(
      update.candidate.tool,
      layer ?? undefined,
      overridesToLayer(overrides as ToolOverrides | null),
    ),
  );
  return {
    layer,
    dropped,
    reviewRequired: lint.recommendDisabled,
    qualityScore: qualityScoreOf(lint),
  };
}

export function reviewRequiredAfterUpdate(update: PlannedUpdate): boolean {
  return afterUpdate(update).reviewRequired;
}

/** Enabled state after a changed tool is updated (poisoning disables it). */
export function enabledOnChange(update: PlannedUpdate): boolean {
  return reviewRequiredAfterUpdate(update) ? false : update.existing.enabled;
}

/** Enabled state when a removed operation comes back. */
export function enabledOnReappear(update: PlannedUpdate): boolean {
  return reviewRequiredAfterUpdate(update)
    ? false
    : (update.existing.enabledBeforeRemoval ?? false);
}

function summaryOf(tool: GeneratedTool): string | null {
  const text = tool.description;
  return typeof text === 'string' && text ? text.split('\n')[0]!.slice(0, 200) : null;
}

export function toDiffItem(
  planned: PlannedTool & { changedFields?: string[]; existing?: ExistingTool },
): ImportDiffItem {
  const tool = planned.candidate.tool;
  return {
    ref: tool.sourceOperationRef,
    canonicalName: planned.canonicalName,
    wireName: planned.wireName,
    method: tool.method,
    path: tool.canonicalPath,
    tags: tool.tags.slice(0, 10),
    summary: summaryOf(tool),
    deprecated: tool.deprecated,
    suggestEnabled: tool.suggestEnabled,
    qualityScore: planned.candidate.qualityScore,
    reviewRequired: planned.candidate.reviewRequired,
    changedFields: planned.changedFields ?? [],
    currentlyEnabled: planned.existing ? planned.existing.enabled : null,
  };
}

export function removedDiffItem(tool: ExistingTool): ImportDiffItem {
  const base = (tool.base ?? {}) as Partial<GeneratedTool>;
  return {
    ref: tool.sourceOperationRef!,
    canonicalName: tool.canonicalName,
    wireName: tool.wireName,
    method: typeof base.method === 'string' ? base.method : '',
    path: typeof base.canonicalPath === 'string' ? base.canonicalPath : '',
    tags: Array.isArray(base.tags) ? base.tags.slice(0, 10) : [],
    summary: base.method ? summaryOf(base as GeneratedTool) : null,
    deprecated: true,
    suggestEnabled: false,
    qualityScore: null,
    reviewRequired: tool.reviewRequired,
    changedFields: [],
    currentlyEnabled: tool.enabled,
  };
}
