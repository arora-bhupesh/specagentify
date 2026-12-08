/**
 * Observability bootstrap. MUST be the first import in `main.ts` so
 * OpenTelemetry can patch http/express/nest before they are loaded.
 *
 * Everything is a no-op unless its env var is set:
 * - OTEL_EXPORTER_OTLP_ENDPOINT → traces (HTTP server, Express, Nest, Prisma)
 * - SENTRY_DSN → error reporting
 *
 * Runs before Nest's ConfigModule, so it reads `process.env` directly (the
 * one sanctioned exception to "config only via ConfigService").
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { NestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { PrismaInstrumentation } from '@prisma/instrumentation';
import { initSentry } from './observability/sentry';

// Local dev: make .env visible to this pre-Nest bootstrap too.
const envFile = resolve(process.cwd(), '.env');
if (process.env.NODE_ENV !== 'production' && existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

const blank = (value: string | undefined): string | undefined =>
  value && value.trim() !== '' ? value.trim() : undefined;

let sdk: NodeSDK | undefined;

const otlpEndpoint = blank(process.env.OTEL_EXPORTER_OTLP_ENDPOINT);
if (otlpEndpoint) {
  sdk = new NodeSDK({
    serviceName: blank(process.env.OTEL_SERVICE_NAME) ?? 'specagentify-api',
    traceExporter: new OTLPTraceExporter({
      url: `${otlpEndpoint.replace(/\/+$/, '')}/v1/traces`,
    }),
    instrumentations: [
      new HttpInstrumentation({
        // Health probes are noise.
        ignoreIncomingRequestHook: (request) =>
          request.url?.startsWith('/api/health') ?? false,
        // Outbound calls are traced by SafeHttpClient with host/status only
        // (query strings may hold secrets), so skip auto client spans.
        disableOutgoingRequestInstrumentation: true,
      }),
      new ExpressInstrumentation(),
      new NestInstrumentation(),
      new PrismaInstrumentation(),
    ],
  });
  sdk.start();
}

initSentry({
  dsn: blank(process.env.SENTRY_DSN),
  environment: blank(process.env.SENTRY_ENVIRONMENT) ?? process.env.NODE_ENV,
  release: blank(process.env.APP_VERSION),
});

export async function shutdownTelemetry(): Promise<void> {
  await sdk?.shutdown();
}
