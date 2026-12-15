import { RequestMethod } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { Logger as PinoLogger } from 'nestjs-pino';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import type { AppEnv } from './config/env';

export const JSON_BODY_LIMIT = '1mb';

/**
 * HTTP-level setup shared by `main.ts` and the integration tests, so tests
 * exercise the same prefix, filters, body limits, CORS and headers.
 */
export function configureApp(
  app: NestExpressApplication,
  options: { shutdownHooks?: boolean } = {},
): NestExpressApplication {
  const config = app.get(ConfigService<AppEnv, true>);

  app.useLogger(app.get(PinoLogger));
  app.set('trust proxy', config.get('TRUST_PROXY', { infer: true }));
  app.use(helmet());
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  // The MCP endpoint (S11) is `/mcp/:projectSlug`, outside `/api`, and so is
  // its RFC 9728 metadata (S19), which clients derive from the MCP URL.
  app.setGlobalPrefix('api', {
    exclude: [
      { path: 'mcp/*path', method: RequestMethod.ALL },
      { path: '.well-known/oauth-protected-resource/*path', method: RequestMethod.GET },
    ],
  });
  app.useGlobalFilters(new HttpExceptionFilter());
  app.enableCors({
    origin: config.get('CORS_ORIGIN', { infer: true }),
    credentials: true,
    exposedHeaders: [
      'X-Request-Id',
      'Idempotent-Replayed',
      'Retry-After',
      // MCP clients in a browser read the OAuth challenge (S19).
      'WWW-Authenticate',
    ],
    maxAge: 600,
  });
  if (options.shutdownHooks ?? true) {
    app.enableShutdownHooks();
  }
  return app;
}
