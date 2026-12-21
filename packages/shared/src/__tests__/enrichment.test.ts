import { describe, expect, it } from 'vitest';
import {
  decideProposalsSchema,
  MAX_ENRICHMENT_TOOLS,
  proposalArgument,
  runEnrichmentSchema,
  updateWorkspaceSchema,
  workspaceSettingsSchema,
} from '../index';

const ID = '11111111-1111-4111-8111-111111111111';

describe('AI suggestions (S15)', () => {
  it('reads the argument from a field', () => {
    expect(proposalArgument('argDescriptions.filter.status')).toBe('filter.status');
    expect(proposalArgument('description')).toBeNull();
  });

  it('bounds a run and a decision', () => {
    expect(runEnrichmentSchema.parse({})).toEqual({ quality: false });
    const toolIds = Array<string>(MAX_ENRICHMENT_TOOLS + 1).fill(ID);
    expect(runEnrichmentSchema.safeParse({ toolIds }).success).toBe(false);
    expect(runEnrichmentSchema.safeParse({ model: 'x' }).success).toBe(false);
    expect(
      decideProposalsSchema.safeParse({ ids: [], decision: 'accept' }).success,
    ).toBe(false);
  });

  it('is off by default, and a settings patch carries only what was sent', () => {
    expect(workspaceSettingsSchema.parse({})).toEqual({
      requireMfa: false,
      aiEnrichment: false,
      aiLiveEvals: false,
    });
    expect(
      updateWorkspaceSchema.parse({ version: 1, settings: { aiEnrichment: true } })
        .settings,
    ).toEqual({ aiEnrichment: true });
  });
});
