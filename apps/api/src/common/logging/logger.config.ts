import { trace } from '@opentelemetry/api';
import type { Params } from 'nestjs-pino';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolveRequestId } from '../request-context/request-id';

/**
 * Never log credentials. Paths cover request headers plus common secret field
 * names one or two levels deep in logged objects.
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'req.headers["proxy-authorization"]',
  'req.headers["idempotency-key"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.secret',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.apiKey',
  '*.clientSecret',
  '*.*.password',
  '*.*.secret',
  '*.*.token',
  '*.*.apiKey',
];

/** Path without query string: query values may carry secrets. */
function pathOnly(url: string | undefined): string | undefined {
  return url?.split('?')[0];
}

export function buildLoggerParams(options: { level: string }): Params {
  return {
    pinoHttp: {
      level: options.level,
      redact: { paths: REDACT_PATHS, censor: '[redacted]' },
      genReqId: (req: IncomingMessage, res: ServerResponse) =>
        resolveRequestId(req, res),
      // Correlate every log line with the active trace (no-op without OTel).
      mixin: () => {
        const span = trace.getActiveSpan();
        return span ? { traceId: span.spanContext().traceId } : {};
      },
      serializers: {
        req: (req: {
          id?: unknown;
          method?: string;
          url?: string;
          headers?: Record<string, unknown>;
        }) => ({
          id: req.id,
          method: req.method,
          url: pathOnly(req.url),
          userAgent: req.headers?.['user-agent'],
        }),
      },
      autoLogging: {
        ignore: (req: IncomingMessage) => req.url?.startsWith('/api/health') ?? false,
      },
    },
  };
}
