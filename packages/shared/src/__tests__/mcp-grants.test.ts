import { describe, expect, it } from 'vitest';
import { accessOf, capabilitiesFor, createMcpGrantSchema } from '../index';

const base = {
  clientId: 'claude-client',
  clientName: 'Claude',
  projectId: '6f1c1a52-6d3b-4f5e-9a51-1f8f2f0c9b11',
  access: 'read',
};

describe('MCP grants (S19)', () => {
  it('maps access levels to API key capabilities and back', () => {
    expect(capabilitiesFor('read')).toEqual(['mcp:tools:list', 'mcp:tools:call:read']);
    expect(accessOf(capabilitiesFor('write'))).toBe('write');
    expect(accessOf(capabilitiesFor('read'))).toBe('read');
  });

  it('cleans and caps client names from registration', () => {
    const parsed = createMcpGrantSchema.parse({
      ...base,
      clientName: `  Evil‮\u0007 ${'x'.repeat(300)}`,
    });
    expect(parsed.clientName.startsWith('Evil x')).toBe(true);
    expect([...parsed.clientName]).toHaveLength(200);
  });

  it('refuses odd client ids, empty names and unknown fields', () => {
    expect(createMcpGrantSchema.safeParse({ ...base, clientId: 'a b' }).success).toBe(
      false,
    );
    expect(
      createMcpGrantSchema.safeParse({ ...base, clientName: '\u0007' }).success,
    ).toBe(false);
    expect(createMcpGrantSchema.safeParse({ ...base, scopes: ['x'] }).success).toBe(
      false,
    );
  });
});
