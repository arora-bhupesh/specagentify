/**
 * RFC 9728 helpers for the MCP endpoint as an OAuth protected resource (S19).
 * URLs come from `PUBLIC_API_URL`, never from the request's Host header.
 */

const SLUG = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;

export function isMcpSlug(value: unknown): value is string {
  return typeof value === 'string' && SLUG.test(value);
}

/** The canonical MCP URL a client connects to (and a token is meant for). */
export function mcpResourceUrl(
  publicApiUrl: string,
  projectSlug: string,
  toolsetSlug?: string,
): string {
  const path = toolsetSlug ? `${projectSlug}/${toolsetSlug}` : projectSlug;
  return `${publicApiUrl}/mcp/${path}`;
}

/**
 * Where that resource's metadata lives: the well-known segment goes between
 * the origin and the resource's path (RFC 9728 §3.1).
 */
export function resourceMetadataUrl(resource: string): string {
  const url = new URL(resource);
  return `${url.origin}/.well-known/oauth-protected-resource${url.pathname}`;
}

/** The OAuth 2.1 challenge sent with every 401 from `/mcp` while OAuth is on. */
export function bearerChallenge(
  metadataUrl: string | undefined,
  error?: string,
): string {
  const parts = ['realm="specagentify"'];
  if (error) parts.push(`error="${error}"`);
  if (metadataUrl) parts.push(`resource_metadata="${metadataUrl}"`);
  return `Bearer ${parts.join(', ')}`;
}
