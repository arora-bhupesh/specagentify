import type { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../config/env';

/** Where invite links point: PUBLIC_WEB_URL, else the first CORS origin (dev). */
export function publicWebUrl(config: ConfigService<AppEnv, true>): string {
  return (
    config.get('PUBLIC_WEB_URL', { infer: true }) ??
    config.get('CORS_ORIGIN', { infer: true })[0]!
  );
}
