import type { Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';

/**
 * Boots the real AppModule (plus optional test-only controllers) with the
 * same HTTP configuration as production. Imported lazily so a test file can
 * adjust process.env first.
 */
export async function createTestApp(
  controllers: Type<unknown>[] = [],
): Promise<NestExpressApplication> {
  const { AppModule } = await import('../../src/app.module');
  const { configureApp } = await import('../../src/configure-app');
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
    controllers,
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    bufferLogs: true,
  });
  configureApp(app, { shutdownHooks: false });
  await app.init();
  return app;
}
