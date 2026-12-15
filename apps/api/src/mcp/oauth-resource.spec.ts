import {
  bearerChallenge,
  isMcpSlug,
  mcpResourceUrl,
  resourceMetadataUrl,
} from './oauth-resource';

describe('MCP OAuth resource helpers (S19)', () => {
  it('builds the canonical resource and its RFC 9728 metadata URL', () => {
    const resource = mcpResourceUrl('https://api.example.com', 'pets', 'readers');
    expect(resource).toBe('https://api.example.com/mcp/pets/readers');
    expect(resourceMetadataUrl(resource)).toBe(
      'https://api.example.com/.well-known/oauth-protected-resource/mcp/pets/readers',
    );
  });

  it('inserts the well-known segment before a path prefix', () => {
    const resource = mcpResourceUrl('https://example.com/agents', 'pets');
    expect(resourceMetadataUrl(resource)).toBe(
      'https://example.com/.well-known/oauth-protected-resource/agents/mcp/pets',
    );
  });

  it('accepts only project-style slugs', () => {
    expect(isMcpSlug('pets-2')).toBe(true);
    for (const bad of [
      'P',
      'a',
      '-pets',
      'pets-',
      'a/b',
      '"x"',
      undefined,
      'x'.repeat(41),
    ]) {
      expect(isMcpSlug(bad)).toBe(false);
    }
  });

  it('formats the challenge with and without metadata', () => {
    expect(bearerChallenge(undefined)).toBe('Bearer realm="specagentify"');
    expect(bearerChallenge('https://m', 'invalid_token')).toBe(
      'Bearer realm="specagentify", error="invalid_token", resource_metadata="https://m"',
    );
  });
});
