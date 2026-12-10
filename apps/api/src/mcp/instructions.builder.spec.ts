import {
  MAX_POLICY_INSTRUCTIONS,
  MAX_TOOLSET_INSTRUCTIONS,
} from '@specagentify/shared';
import { buildInstructions, MAX_INSTRUCTIONS } from './instructions.builder';

describe('buildInstructions', () => {
  it('describes the project and what the key may do, without stub text (W19)', () => {
    const text = buildInstructions({
      projectName: 'Pets',
      projectDescription: 'The pet store API.',
      capabilities: ['mcp:tools:list', 'mcp:tools:call:read'],
    });
    expect(text).toContain('Tools for the "Pets" API.');
    expect(text).toContain('The pet store API.');
    expect(text).toContain('can only call read-only tools');
    expect(text.toLowerCase()).not.toContain('stub');
  });

  it('adds policies and caps the length', () => {
    const text = buildInstructions({
      projectName: 'P',
      projectDescription: null,
      capabilities: ['mcp:tools:call:read', 'mcp:tools:call:write'],
      policies: 'p'.repeat(10_000),
    });
    expect(text).toContain('--- Policies ---');
    expect(text.length).toBe(MAX_INSTRUCTIONS);
    expect(text).toContain('read-only tools and tools that change data');
  });

  it('fits the worst case whole: description, toolset instructions and full policies (S13)', () => {
    const policies = 'p'.repeat(MAX_POLICY_INSTRUCTIONS);
    const text = buildInstructions({
      projectName: 'n'.repeat(80),
      projectDescription: 'd'.repeat(500),
      capabilities: ['mcp:tools:call:read', 'mcp:tools:call:write'],
      toolset: {
        name: 't'.repeat(80),
        instructions: 'i'.repeat(MAX_TOOLSET_INSTRUCTIONS),
      },
      policies,
    });
    expect(text.length).toBeLessThan(MAX_INSTRUCTIONS);
    expect(text.endsWith(`--- Policies ---\n${policies}`)).toBe(true);
  });

  it('names the toolset and appends its instructions (S20)', () => {
    const text = buildInstructions({
      projectName: 'Shop',
      projectDescription: null,
      capabilities: ['mcp:tools:call:read'],
      toolset: { name: 'Support bot', instructions: 'Handle refunds under $50 only.' },
    });
    expect(text).toContain('the "Support bot" toolset');
    expect(text).toContain(
      '--- Toolset: Support bot ---\nHandle refunds under $50 only.',
    );
    expect(
      buildInstructions({
        projectName: 'Shop',
        projectDescription: null,
        capabilities: [],
        toolset: { name: 'Plain', instructions: null },
      }),
    ).not.toContain('--- Toolset');
  });
});
