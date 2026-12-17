import { type EnrichmentProposalView, proposalArgument } from '@specagentify/shared';

const providers = new Map([
  ['anthropic', 'Anthropic'],
  ['openai', 'OpenAI'],
  ['openai-compatible', 'an OpenAI-compatible server'],
]);

export function providerLabel(provider: string): string {
  return providers.get(provider) ?? provider;
}

const fields = new Map<string, { label: string; why: string }>([
  [
    'description',
    { label: 'Description', why: 'The API spec doesn’t say what it does' },
  ],
  ['examples', { label: 'Example calls', why: 'There is no example call' }],
  [
    'confidenceHints',
    { label: 'When to use it', why: 'Helps agents pick the right tool' },
  ],
  [
    'avoidWhen',
    { label: 'When not to use it', why: 'Helps agents avoid the wrong tool' },
  ],
  [
    'disambiguation',
    { label: 'Compared with similar tools', why: 'Similar tools are easy to mix up' },
  ],
]);

export function fieldLabel(field: string): string {
  const argument = proposalArgument(field);
  return argument === null
    ? (fields.get(field)?.label ?? field)
    : `Argument “${argument}”`;
}

const order = [...fields.keys()];

/** Description first, then arguments by name, then examples and hints. */
export function byField(a: EnrichmentProposalView, b: EnrichmentProposalView): number {
  const rank = (field: string) =>
    field === 'description' ? -2 : proposalArgument(field) ? -1 : order.indexOf(field);
  return rank(a.field) - rank(b.field) || a.field.localeCompare(b.field);
}

/** Why this is suggested: the gap it fills. */
export function whyLabel(proposal: EnrichmentProposalView): string {
  if (proposal.before !== null && proposal.field !== 'description') {
    return 'A better version of an earlier suggestion';
  }
  return proposalArgument(proposal.field) === null
    ? (fields.get(proposal.field)?.why ?? '')
    : 'The argument has no description';
}

/** Fills a missing argument description: nothing is replaced. */
export function isSafe(proposal: EnrichmentProposalView): boolean {
  return proposalArgument(proposal.field) !== null && proposal.before === null;
}
