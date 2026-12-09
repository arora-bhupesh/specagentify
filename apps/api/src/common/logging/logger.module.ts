import { ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import type { AppEnv } from '../../config/env';
import { buildLoggerParams } from './logger.config';

/** pino logger shared by the API and the worker. */
export const AppLoggerModule = LoggerModule.forRootAsync({
  inject: [ConfigService],
  useFactory: (config: ConfigService<AppEnv, true>) =>
    buildLoggerParams({
      level: config.get('LOG_LEVEL', { infer: true }),
      pretty: config.get('NODE_ENV', { infer: true }) === 'development',
    }),
});
