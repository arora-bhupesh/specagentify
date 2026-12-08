import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IdempotencyState, type Prisma } from '@specagentify/database';
import type { AppEnv } from '../../config/env';
import { PrismaService } from '../../prisma/prisma.service';
import { isUniqueViolation } from '../prisma-errors';

/** An IN_PROGRESS record older than this is treated as abandoned (crash). */
const STALE_LOCK_MS = 60_000;

export type BeginInput = {
  principalKey: string;
  key: string;
  method: string;
  path: string;
  requestHash: string;
};

export type BeginResult =
  | { kind: 'started'; recordId: string }
  | { kind: 'replay'; status: number; body: unknown }
  | { kind: 'conflict' }
  | { kind: 'in_progress' };

@Injectable()
export class IdempotencyService {
  private readonly ttlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<AppEnv, true>,
  ) {
    this.ttlMs = config.get('IDEMPOTENCY_TTL_HOURS', { infer: true }) * 3_600_000;
  }

  async begin(input: BeginInput, attempt = 0): Promise<BeginResult> {
    const now = new Date();
    try {
      const record = await this.prisma.idempotencyRecord.create({
        data: {
          ...input,
          state: IdempotencyState.IN_PROGRESS,
          expiresAt: new Date(now.getTime() + this.ttlMs),
        },
        select: { id: true },
      });
      return { kind: 'started', recordId: record.id };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }

    const existing = await this.prisma.idempotencyRecord.findUnique({
      where: { principalKey_key: { principalKey: input.principalKey, key: input.key } },
    });
    const isExpired = existing && existing.expiresAt <= now;
    const isStaleLock =
      existing?.state === IdempotencyState.IN_PROGRESS &&
      now.getTime() - existing.createdAt.getTime() > STALE_LOCK_MS;

    if (!existing || isExpired || isStaleLock) {
      if (attempt >= 2) return { kind: 'in_progress' };
      if (existing) {
        await this.prisma.idempotencyRecord.deleteMany({
          where: {
            id: existing.id,
            state: existing.state,
            createdAt: existing.createdAt,
          },
        });
      }
      return this.begin(input, attempt + 1);
    }
    if (existing.requestHash !== input.requestHash) {
      return { kind: 'conflict' };
    }
    if (existing.state === IdempotencyState.IN_PROGRESS) {
      return { kind: 'in_progress' };
    }
    return {
      kind: 'replay',
      status: existing.responseStatus ?? 200,
      body: existing.responseBody ?? null,
    };
  }

  async complete(recordId: string, status: number, body: unknown): Promise<void> {
    await this.prisma.idempotencyRecord.update({
      where: { id: recordId },
      data: {
        state: IdempotencyState.COMPLETED,
        responseStatus: status,
        responseBody: (body ?? null) as Prisma.InputJsonValue,
      },
    });
  }

  /** The request failed: forget the key so the client can retry it. */
  async abandon(recordId: string): Promise<void> {
    await this.prisma.idempotencyRecord.deleteMany({ where: { id: recordId } });
  }

  /** Deletes expired records; S04's scheduler calls this periodically. */
  async purgeExpired(now = new Date()): Promise<number> {
    const { count } = await this.prisma.idempotencyRecord.deleteMany({
      where: { expiresAt: { lte: now } },
    });
    return count;
  }
}
