// Must stay the first import: instruments http/express/nest before they load.
import './telemetry';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AppEnv } from './config/env';

async function bootstrap(): Promise<void> {
  // Imported lazily: env validation runs while AppModule loads, and its error
  // must reach the handler below instead of crashing at require time.
  const { AppModule } = await import('./app.module');
  const { configureApp } = await import('./configure-app');
  const app = configureApp(
    await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true }),
  );
  const port = app.get(ConfigService<AppEnv, true>).get('PORT', { infer: true });
  await app.listen(port);
  Logger.log(`API listening on port ${port} (prefix /api)`, 'Bootstrap');
}

bootstrap().catch((error: unknown) => {
  // Env validation errors list every problem; print them without a stack.
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
