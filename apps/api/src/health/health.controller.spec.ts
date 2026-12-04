import { HealthController } from './health.controller';
import type { PrismaService } from '../prisma/prisma.service';

describe('HealthController', () => {
  it('returns ok when db is up', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    } as unknown as PrismaService;
    const controller = new HealthController(prisma);
    const result = await controller.getHealth();
    expect(result.status).toBe('ok');
    expect(result.db).toBe('up');
  });

  it('returns degraded when db is down', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockRejectedValue(new Error('down')),
    } as unknown as PrismaService;
    const controller = new HealthController(prisma);
    const result = await controller.getHealth();
    expect(result.status).toBe('degraded');
    expect(result.db).toBe('down');
  });
});
