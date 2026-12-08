import { Injectable } from '@nestjs/common';
import type { EgressContext, EgressPolicy } from '../common/net/egress-policy';
import { OutboundRequestError } from '../common/net/outbound-error';
import { PrismaService } from '../prisma/prisma.service';

/** Bounded staleness across API instances; local changes invalidate at once. */
const CACHE_TTL_MS = 30_000;
const MAX_CACHE_ENTRIES = 1_000;

function normaliseHost(hostname: string): string {
  return hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
}

/**
 * `api.example.com` matches exactly; `*.example.com` matches any subdomain
 * (`a.example.com`, `a.b.example.com`) but not `example.com` itself.
 */
export function matchesHostPattern(hostname: string, pattern: string): boolean {
  const host = normaliseHost(hostname);
  const rule = normaliseHost(pattern);
  if (rule.startsWith('*.')) {
    const suffix = rule.slice(1); // ".example.com"
    return host.length > suffix.length && host.endsWith(suffix);
  }
  return host === rule;
}

/** Host patterns a project's environments allow: base URL hosts + extras. */
export function allowedHostPatterns(
  environments: Array<{ baseUrl: string; extraAllowedHosts: string[] }>,
): string[] {
  const patterns = new Set<string>();
  for (const env of environments) {
    try {
      patterns.add(normaliseHost(new URL(env.baseUrl).hostname));
    } catch {
      // Stored URLs are validated on write; skip anything unparsable.
    }
    for (const extra of env.extraAllowedHosts) patterns.add(normaliseHost(extra));
  }
  return [...patterns];
}

type CacheEntry = { patterns: string[]; expiresAt: number };

/**
 * Per-project egress allowlist (D17): a request made on behalf of a project
 * may only reach hosts declared by that project's environments. Runs on every
 * hop, after SafeHttpClient's scheme and private-address rules. Requests
 * without a project (e.g. fetching a spec URL at import) get the built-in
 * rules only.
 */
@Injectable()
export class ProjectEgressPolicy implements EgressPolicy {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(private readonly prisma: PrismaService) {}

  async assertAllowed(url: URL, context: EgressContext): Promise<void> {
    if (!context.projectId) return;
    if (!context.workspaceId) {
      // Fail closed: a project id without its tenant is a programming error.
      throw new OutboundRequestError('EGRESS_DENIED', url.hostname);
    }
    const patterns = await this.patternsFor(context.workspaceId, context.projectId);
    if (!patterns.some((pattern) => matchesHostPattern(url.hostname, pattern))) {
      throw new OutboundRequestError('EGRESS_DENIED', url.hostname);
    }
  }

  /** Call after any environment of the project changes. */
  invalidate(projectId: string): void {
    for (const key of this.cache.keys()) {
      if (key.endsWith(`:${projectId}`)) this.cache.delete(key);
    }
  }

  private async patternsFor(workspaceId: string, projectId: string): Promise<string[]> {
    const key = `${workspaceId}:${projectId}`;
    const now = Date.now();
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > now) return cached.patterns;

    const environments = await this.prisma.projectEnvironment.findMany({
      where: { workspaceId, projectId, project: { deletedAt: null } },
      select: { baseUrl: true, extraAllowedHosts: true },
    });
    const patterns = allowedHostPatterns(environments);
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, { patterns, expiresAt: now + CACHE_TTL_MS });
    return patterns;
  }
}
