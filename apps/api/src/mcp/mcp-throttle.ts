import type { ExecutionContext } from '@nestjs/common';
import type { ThrottlerOptions } from '@nestjs/throttler';
import { createHash } from 'node:crypto';
import { parseKey } from '../api-keys/key-format';

const MCP_PATH = /^\/mcp(\/|$)/;

export function isMcpRequest(context: ExecutionContext): boolean {
  if (context.getType() !== 'http') return false;
  const request = context.switchToHttp().getRequest<{ path?: string }>();
  return MCP_PATH.test(request.path ?? '');
}

/**
 * Per-key bucket for `/mcp` (S11). The bucket is a hash of the whole key, not
 * its public id: anyone can build a well-formed key around a known public id,
 * and must not be able to drain that key's budget. Requests without a
 * well-formed key share their IP's bucket.
 */
export function mcpTracker(request: Record<string, unknown>): string {
  const headers = request.headers as Record<string, string | undefined> | undefined;
  const raw = /^Bearer\s+(\S+)$/i.exec(headers?.authorization ?? '')?.[1];
  if (raw && parseKey(raw)) {
    return `key:${createHash('sha256').update(raw).digest('base64url')}`;
  }
  return `ip:${String(request.ip ?? 'unknown')}`;
}

/**
 * Throttlers: `default` (per IP, every route; `/mcp` raises it to a coarse
 * flood ceiling) and `mcp` (per key, `/mcp` only).
 */
export function throttlers(mcpPerMinute: number): ThrottlerOptions[] {
  return [
    { name: 'default', ttl: 60_000, limit: 120 },
    {
      name: 'mcp',
      ttl: 60_000,
      limit: mcpPerMinute,
      skipIf: (context) => !isMcpRequest(context),
      getTracker: mcpTracker,
    },
  ];
}

/** Per-IP ceiling on `/mcp`: generous, since hosted agents share egress IPs. */
export const MCP_IP_LIMIT_PER_MINUTE = 6_000;
