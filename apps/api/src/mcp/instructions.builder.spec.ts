import { buildInstructions } from './instructions.builder';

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
    expect(text.length).toBe(4_000);
    expect(text).toContain('read-only tools and tools that change data');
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
