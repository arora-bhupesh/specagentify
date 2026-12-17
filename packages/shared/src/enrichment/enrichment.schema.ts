import { z } from 'zod';
import { paginationQuerySchema } from '../common/pagination';

/** Most tools one AI run works through (S15). */
export const MAX_ENRICHMENT_TOOLS = 300;
export const MAX_PROPOSAL_DECISIONS = 200;

/** What a project accepts without a person looking (S15). */
export const autoAcceptModes = ['none', 'descriptions', 'all'] as const;
export type AutoAcceptMode = (typeof autoAcceptModes)[number];

export const proposalStatuses = ['PENDING', 'ACCEPTED', 'REJECTED', 'STALE'] as const;
export type ProposalStatus = (typeof proposalStatuses)[number];

/** Prefix of per-argument fields: `argDescriptions.<argument>`. */
export const ARG_DESCRIPTION_FIELD = 'argDescriptions.';

/** The argument a field describes, or null for tool-level fields. */
export function proposalArgument(field: string): string | null {
  return field.startsWith(ARG_DESCRIPTION_FIELD)
    ? field.slice(ARG_DESCRIPTION_FIELD.length)
    : null;
}

export const enrichmentExampleSchema = z.object({
  description: z.string(),
  input: z.record(z.string(), z.unknown()),
});

export type EnrichmentExample = z.infer<typeof enrichmentExampleSchema>;

/** Text, a list of hints, or examples, depending on the field. */
export const proposalValueSchema = z.union([
  z.string(),
  z.array(z.string()),
  z.array(enrichmentExampleSchema),
]);

export type ProposalValue = z.infer<typeof proposalValueSchema>;

export const enrichmentProposalSchema = z.object({
  id: z.uuid(),
  toolId: z.uuid(),
  toolName: z.string(),
  field: z.string(),
  before: proposalValueSchema.nullable(),
  after: proposalValueSchema,
  status: z.enum(proposalStatuses),
  /** Lint points the tool gains. */
  scoreGain: z.number().int().min(0),
  model: z.string(),
  createdAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().nullable(),
});

export type EnrichmentProposalView = z.infer<typeof enrichmentProposalSchema>;

export const proposalListQuerySchema = paginationQuerySchema.extend({
  status: z.enum(proposalStatuses).default('PENDING'),
  toolId: z.uuid().optional(),
});

export type ProposalListQuery = z.input<typeof proposalListQuerySchema>;

export const runEnrichmentSchema = z
  .object({
    /** Omit to cover every tool that needs it. */
    toolIds: z.array(z.uuid()).min(1).max(MAX_ENRICHMENT_TOOLS).optional(),
    /** Use the slower, better model. */
    quality: z.boolean().default(false),
  })
  .strict();

export type RunEnrichmentInput = z.input<typeof runEnrichmentSchema>;

export const enrichmentRunSchema = z.object({
  operationId: z.uuid(),
  tools: z.number().int().positive(),
});

export type EnrichmentRun = z.infer<typeof enrichmentRunSchema>;

export const decideProposalsSchema = z
  .object({
    ids: z.array(z.uuid()).min(1).max(MAX_PROPOSAL_DECISIONS),
    decision: z.enum(['accept', 'reject']),
  })
  .strict();

export type DecideProposalsInput = z.input<typeof decideProposalsSchema>;

export const proposalDecisionSchema = z.object({
  accepted: z.number().int(),
  rejected: z.number().int(),
  /** No longer applied: the tool or the field changed in the meantime. */
  stale: z.number().int(),
});

export type ProposalDecision = z.infer<typeof proposalDecisionSchema>;

const modelEstimateSchema = z.object({
  model: z.string(),
  /** Tools this model would work on now. */
  tools: z.number().int(),
  /** Typical cost per tool; null when the model's price isn't known. */
  costPerToolMicroUsd: z.number().int().nullable(),
});

export const enrichmentStatusSchema = z.object({
  /** The server has an AI provider. */
  configured: z.boolean(),
  /** The workspace allowed it. */
  enabled: z.boolean(),
  provider: z.string().nullable(),
  fast: modelEstimateSchema.nullable(),
  quality: modelEstimateSchema.nullable(),
  budget: z.object({ used: z.number().int(), limit: z.number().int() }),
  pending: z.number().int(),
});

export type EnrichmentStatus = z.infer<typeof enrichmentStatusSchema>;
