import { Injectable } from '@nestjs/common';
import type { ReadinessResponse } from '@specagentify/shared';
import { PrismaService } from '../prisma/prisma.service';

export type DependencyCheck = () => Promise<void>;

const CHECK_TIMEOUT_MS = 2_000;

async function withTimeout(check: DependencyCheck, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      check(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Readiness checks. Modules register their dependency here (S04 adds the
 * RabbitMQ broker); liveness never calls them.
 */
@Injectable()
export class HealthService {
  private readonly checks = new Map<string, DependencyCheck>();

  constructor(prisma: PrismaService) {
    this.register('db', async () => {
      await prisma.$queryRaw`SELECT 1`;
    });
  }

  register(name: string, check: DependencyCheck): void {
    this.checks.set(name, check);
  }

  async readiness(): Promise<ReadinessResponse> {
    const entries = await Promise.all(
      [...this.checks].map(async ([name, check]) => {
        const started = performance.now();
        try {
          await withTimeout(check, CHECK_TIMEOUT_MS);
          return [
            name,
            {
              status: 'up' as const,
              latencyMs: Math.round(performance.now() - started),
            },
          ] as const;
        } catch {
          return [
            name,
            {
              status: 'down' as const,
              latencyMs: Math.round(performance.now() - started),
            },
          ] as const;
        }
      }),
    );
    const checks = Object.fromEntries(entries);
    return {
      status: entries.every(([, result]) => result.status === 'up') ? 'ok' : 'degraded',
      checks,
      timestamp: new Date().toISOString(),
    };
  }
}
