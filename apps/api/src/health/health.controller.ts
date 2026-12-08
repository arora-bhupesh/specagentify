import { Controller, Get, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { LivenessResponse, ReadinessResponse } from '@specagentify/shared';
import type { Response } from 'express';
import { Public } from '../auth/public.decorator';
import { HealthService } from './health.service';

@Public()
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  /** Process is up. For container/orchestrator liveness probes. */
  @Get('live')
  live(): LivenessResponse {
    return { status: 'ok', timestamp: new Date().toISOString() };
  }

  /** Dependencies reachable. 503 when degraded, so load balancers drain us. */
  @Get('ready')
  async ready(@Res({ passthrough: true }) res: Response): Promise<ReadinessResponse> {
    const result = await this.health.readiness();
    if (result.status !== 'ok') {
      res.status(503);
    }
    return result;
  }
}
