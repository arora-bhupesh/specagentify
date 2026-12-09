import { z } from 'zod';

/** Largest spec accepted from an upload or URL. */
export const SPEC_MAX_BYTES = 10 * 1024 * 1024;
/** Pasted text travels in the JSON body (1 MB limit). */
export const SPEC_PASTE_MAX_CHARS = 900_000;
export const IMPORT_PREVIEW_TTL_MINUTES = 30;
/** Above this many enabled tools agents pick worse (tool-engine lint). */
export const MAX_RECOMMENDED_ENABLED_TOOLS = 40;
/** Largest number of refs a commit can exclude (tool-engine caps a spec at 2,000 operations). */
export const MAX_EXCLUDED_REFS = 2_000;

export const importSourceKinds = ['upload', 'url', 'paste'] as const;
export type ImportSourceKind = (typeof importSourceKinds)[number];

export const importSourceSchema = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('upload'), objectKey: z.string().min(1).max(512) })
    .strict(),
  z
    .object({
      kind: z.literal('url'),
      url: z.url({ protocol: /^https?$/, error: 'Enter an http(s) URL' }).max(2048),
    })
    .strict(),
  z
    .object({
      kind: z.literal('paste'),
      text: z
        .string()
        .min(1, 'Paste a spec')
        .max(SPEC_PASTE_MAX_CHARS, 'Too long to paste; upload the file instead'),
    })
    .strict(),
]);

export type ImportSource = z.infer<typeof importSourceSchema>;

export const previewImportSchema = z.object({ source: importSourceSchema }).strict();
export type PreviewImportInput = z.input<typeof previewImportSchema>;

export const importDiffItemSchema = z.object({
  ref: z.string(),
  canonicalName: z.string(),
  wireName: z.string(),
  method: z.string(),
  path: z.string(),
  tags: z.array(z.string()),
  summary: z.string().nullable(),
  deprecated: z.boolean(),
  /** tool-engine suggestion (e.g. read-only operations). */
  suggestEnabled: z.boolean(),
  qualityScore: z.number().int().nullable(),
  /** A critical lint finding: the tool will be (or stay) disabled until reviewed. */
  reviewRequired: z.boolean(),
  /** For changed tools: which parts of the definition differ. */
  changedFields: z.array(z.string()),
  /** For changed/removed/reappeared tools: enabled right now. */
  currentlyEnabled: z.boolean().nullable(),
});

export type ImportDiffItem = z.infer<typeof importDiffItemSchema>;

export const importDiagnosticSchema = z.object({
  code: z.string(),
  severity: z.enum(['info', 'warning', 'error']),
  message: z.string(),
  sourceOperationRef: z.string().optional(),
});

export type ImportDiagnostic = z.infer<typeof importDiagnosticSchema>;

export const importServerSchema = z.object({
  url: z.string(),
  description: z.string().nullable(),
});

export type ImportServer = z.infer<typeof importServerSchema>;

export const importCountsSchema = z.object({
  added: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  reappeared: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
});

export type ImportCounts = z.infer<typeof importCountsSchema>;

export const importPreviewSchema = z.object({
  previewId: z.uuid(),
  expiresAt: z.iso.datetime(),
  sourceKind: z.enum(importSourceKinds),
  title: z.string().nullable(),
  specVersion: z.string().nullable(),
  counts: importCountsSchema,
  added: z.array(importDiffItemSchema),
  changed: z.array(importDiffItemSchema),
  removed: z.array(importDiffItemSchema),
  reappeared: z.array(importDiffItemSchema),
  diagnostics: z.array(importDiagnosticSchema),
  /** From the spec's `servers[]`, variables filled with their defaults. */
  servers: z.array(importServerSchema),
  /** Tools can't be called until the project has an environment. */
  hasEnvironment: z.boolean(),
  /** Enabled tools after a commit with the default choices. */
  enabledAfterImport: z.number().int().nonnegative(),
});

export type ImportPreview = z.infer<typeof importPreviewSchema>;

export const commitImportSchema = z
  .object({
    /** False: create new tools disabled. Default: follow suggestions. */
    enableNewTools: z.boolean().optional(),
    /** Refs from this preview to leave out (see the plan for each bucket). */
    excludeRefs: z.array(z.string().min(1).max(600)).max(MAX_EXCLUDED_REFS).optional(),
  })
  .strict();

export type CommitImportInput = z.input<typeof commitImportSchema>;

export const importStatsSchema = importCountsSchema.extend({
  excluded: z.number().int().nonnegative(),
});

export type ImportStats = z.infer<typeof importStatsSchema>;

export const specImportSchema = z.object({
  id: z.uuid(),
  title: z.string().nullable(),
  version: z.string().nullable(),
  sourceKind: z.enum(importSourceKinds),
  sourceUrl: z.string().nullable(),
  stats: importStatsSchema,
  operationId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
});

export type SpecImport = z.infer<typeof specImportSchema>;
