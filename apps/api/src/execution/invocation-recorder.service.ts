import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@specagentify/database';
import { PrismaService } from '../prisma/prisma.service';

const MAX_PAYLOAD_BYTES = 16 * 1024;

/** A JSON value capped at 16 KB; larger ones become `{ truncated, preview }`. */
export function capPayload(value: unknown): {
  json: Prisma.InputJsonValue;
  truncated: boolean;
} {
  const text = JSON.stringify(value ?? null);
  if (Buffer.byteLength(text, 'utf8') <= MAX_PAYLOAD_BYTES) {
    return { json: (value ?? null) as Prisma.InputJsonValue, truncated: false };
  }
  const preview = Array.from(text)
    .slice(0, MAX_PAYLOAD_BYTES / 2)
    .join('');
  return { json: { truncated: true, preview }, truncated: true };
}

/**
 * Writes one `ToolInvocation` per call (S09 minimal ledger; S12 adds views,
 * retention and batching if volume needs it). Awaited, but a failure is only
 * logged: recording never fails the call.
 */
@Injectable()
export class InvocationRecorder {
  private readonly logger = new Logger(InvocationRecorder.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(row: Prisma.ToolInvocationUncheckedCreateInput): Promise<void> {
    try {
      await this.prisma.toolInvocation.create({ data: row });
    } catch (error) {
      this.logger.warn(`Could not record tool invocation: ${(error as Error).message}`);
    }
  }
}
