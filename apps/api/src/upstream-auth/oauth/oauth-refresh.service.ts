import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { OAuthTokenService } from './oauth-token.service';

/** Refresh tokens that expire within this window. */
export const PROACTIVE_WINDOW_MS = 10 * 60_000;
const BATCH = 200;
const TICK_BUDGET_MS = 4 * 60_000;

export type RefreshResult = { candidates: number; refreshed: number; failed: number };

/**
 * Proactive refresh (S08), run by the worker's scheduler under its advisory
 * lock: connected authorization-code tokens that expire soon are refreshed
 * through the same single flight as calls, oldest expiry first, with jitter.
 * Client-credentials tokens are fetched on demand instead.
 */
@Injectable()
export class OAuthRefreshService {
  private readonly logger = new Logger(OAuthRefreshService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: OAuthTokenService,
  ) {}

  async refreshExpiring(
    options: { jitterMs?: number; budgetMs?: number } = {},
  ): Promise<RefreshResult> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        workspaceId: string;
        name: string;
        config: unknown;
        secretSealed: string | null;
      }[]
    >`
      SELECT p."id", p."workspaceId", p."name", p."config", p."secretSealed"
      FROM "UpstreamOAuthState" s
      JOIN "UpstreamAuthProfile" p ON p."id" = s."profileId" AND p."workspaceId" = s."workspaceId"
      JOIN "Project" pr ON pr."id" = p."projectId" AND pr."workspaceId" = p."workspaceId"
      JOIN "Workspace" w ON w."id" = p."workspaceId"
      WHERE s."status" = 'CONNECTED'
        AND s."refreshTokenSealed" IS NOT NULL
        AND s."expiresAt" IS NOT NULL
        AND s."expiresAt" < timezone('UTC', now()) + make_interval(secs => ${PROACTIVE_WINDOW_MS / 1000})
        AND (s."retryAfter" IS NULL OR s."retryAfter" < timezone('UTC', now()))
        AND p."isActive" = true
        AND p."type" = 'OAUTH2'
        AND pr."deletedAt" IS NULL
        AND w."deletedAt" IS NULL
      ORDER BY s."expiresAt" ASC
      LIMIT ${BATCH}`;
    const jitterMs = options.jitterMs ?? 2_000;
    const deadline = Date.now() + (options.budgetMs ?? TICK_BUDGET_MS);
    const result: RefreshResult = { candidates: rows.length, refreshed: 0, failed: 0 };
    for (const [index, row] of rows.entries()) {
      if (Date.now() > deadline) break;
      if (index > 0 && jitterMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, Math.random() * jitterMs));
      }
      try {
        await this.tokens.getAccessToken(row, { minValidityMs: PROACTIVE_WINDOW_MS });
        result.refreshed += 1;
      } catch (error) {
        // Recorded on the state row (and audited when definitive).
        result.failed += 1;
        this.logger.warn(
          { profileId: row.id, code: (error as { code?: string }).code },
          'OAuth proactive refresh failed',
        );
      }
    }
    return result;
  }
}
