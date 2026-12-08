import * as Sentry from '@sentry/node';

const SENSITIVE_HEADER =
  /^(authorization|cookie|set-cookie|x-api-key|proxy-authorization)$/i;

export type SentryInitOptions = {
  dsn?: string;
  environment?: string;
  release?: string;
};

/**
 * Error reporting only (no Sentry tracing: OpenTelemetry owns traces). Data
 * collection is off, and `beforeSend` scrubs headers, cookies, bodies and
 * query strings again as defence in depth.
 * No-op when `dsn` is unset.
 */
export function initSentry(options: SentryInitOptions): boolean {
  if (!options.dsn || Sentry.isInitialized()) {
    return false;
  }
  Sentry.init({
    dsn: options.dsn,
    environment: options.environment,
    release: options.release,
    // Collect no user info, cookies, headers, bodies or query params.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
    },
    enableOpenTelemetrySetup: false,
    enableRuntimeChannelInjection: false,
    beforeSend(event) {
      return scrubEvent(event);
    },
  });
  return true;
}

export function scrubEvent<T extends Sentry.ErrorEvent>(event: T): T {
  const request = event.request;
  if (request) {
    delete request.cookies;
    delete request.data;
    if (request.url) {
      request.url = request.url.split('?')[0];
    }
    delete request.query_string;
    if (request.headers) {
      for (const name of Object.keys(request.headers)) {
        if (SENSITIVE_HEADER.test(name)) {
          request.headers[name] = '[redacted]';
        }
      }
    }
  }
  if (event.user) {
    event.user = event.user.id ? { id: event.user.id } : {};
  }
  return event;
}

export function captureException(
  error: unknown,
  context: { requestId?: string } = {},
): void {
  if (!Sentry.isInitialized()) {
    return;
  }
  Sentry.captureException(error, { tags: { requestId: context.requestId } });
}
