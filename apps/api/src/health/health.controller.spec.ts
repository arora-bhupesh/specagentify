import type { Response } from 'express';
import type { PrismaService } from '../prisma/prisma.service';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

function setup(queryRaw: jest.Mock) {
  const service = new HealthService({
    $queryRaw: queryRaw,
  } as unknown as PrismaService);
  const controller = new HealthController(service);
  const res = { status: jest.fn() } as unknown as Response;
  return { service, controller, res };
}

describe('HealthController', () => {
  it('live never touches dependencies', () => {
    const queryRaw = jest.fn();
    const { controller } = setup(queryRaw);
    expect(controller.live().status).toBe('ok');
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('ready reports ok when the database answers', async () => {
    const { controller, res } = setup(jest.fn().mockResolvedValue([{ '?column?': 1 }]));
    const result = await controller.ready(res);
    expect(result.status).toBe('ok');
    expect(result.checks.db?.status).toBe('up');
    expect(res.status).not.toHaveBeenCalled();
  });

  it('ready returns 503 degraded when a dependency is down', async () => {
    const { controller, res } = setup(jest.fn().mockRejectedValue(new Error('down')));
    const result = await controller.ready(res);
    expect(result.status).toBe('degraded');
    expect(result.checks.db?.status).toBe('down');
    expect(res.status).toHaveBeenCalledWith(503);
  });

  it('includes checks registered by other modules', async () => {
    const { service, controller, res } = setup(jest.fn().mockResolvedValue([]));
    service.register('broker', () => Promise.reject(new Error('unreachable')));
    const result = await controller.ready(res);
    expect(result.checks.broker?.status).toBe('down');
    expect(result.status).toBe('degraded');
  });
});
