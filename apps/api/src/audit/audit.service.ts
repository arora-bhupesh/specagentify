import { Injectable } from '@nestjs/common';
import { type Prisma } from '@specagentify/database';
import type { AuditAction } from '@specagentify/shared';
import { type Principal, principalActor } from '../auth/principal';
import { RequestContext } from '../common/request-context/request-context';
import { PrismaService } from '../prisma/prisma.service';
import { assertSafeAuditMetadata } from './audit-metadata';

export type AuditTarget = { type: string; id: string };

export type AuditRecordInput = {
  action: AuditAction;
  /** Default to the principal / active workspace of the current request. */
  principal?: Principal | null;
  workspaceId?: string | null;
  target?: AuditTarget;
  /** Summary only (ids, counts, before/after of non-secret fields). */
  metadata?: Record<string, unknown>;
};

type AuditWriter = Pick<Prisma.TransactionClient, 'auditEvent'>;

/**
 * Writes `AuditEvent` rows. Pass the caller's transaction client so the audit
 * row commits (or rolls back) together with the change it describes.
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(input: AuditRecordInput, tx?: AuditWriter): Promise<void> {
    if (input.metadata) {
      assertSafeAuditMetadata(input.metadata);
    }
    const context = RequestContext.get();
    const principal = input.principal ?? context?.principal ?? null;
    const actor = principal
      ? principalActor(principal)
      : { actorType: 'system' as const, actorId: 'unknown' };

    await (tx ?? this.prisma).auditEvent.create({
      data: {
        workspaceId:
          input.workspaceId === undefined
            ? (context?.workspaceId ?? null)
            : input.workspaceId,
        actorType: actor.actorType,
        actorId: actor.actorId,
        action: input.action,
        targetType: input.target?.type ?? null,
        targetId: input.target?.id ?? null,
        ip: context?.ip ?? null,
        userAgent: context?.userAgent ?? null,
        requestId: context?.requestId ?? null,
        metadata: (input.metadata as Prisma.InputJsonValue | undefined) ?? undefined,
      },
    });
  }
}
