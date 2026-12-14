import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { Agent, request as undiciRequest } from 'undici';
import {
  type AddressPolicy,
  defaultAddressPolicy,
  stripBrackets,
} from './address-policy';
import type { EgressContext, EgressPolicy } from './egress-policy';
import { findOutboundError, OutboundRequestError } from './outbound-error';

export type HttpMethod =
  'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS';

export type SafeHttpClientOptions = {
  /** Local dev only: allow private/loopback targets (never link-local). */
  allowPrivate: boolean;
  /** Allow plain `http:` (dev only); `https:` is always allowed. */
  allowHttp: boolean;
  timeoutMs: number;
  maxResponseBytes: number;
  maxRedirects: number;
  userAgent: string;
  /** Override the IP rule (tests). Defaults from `allowPrivate`. */
  addressPolicy?: AddressPolicy;
  /** Override DNS resolution (tests). Defaults to `dns.lookup`. */
  lookup?: typeof dnsLookup;
};

export type SafeRequest = {
  url: string | URL;
  method?: HttpMethod;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  egress: EgressContext;
  /**
   * Extra header names that carry credentials (e.g. `x-api-key`). Dropped on
   * cross-origin redirects, like `Authorization` and `Cookie`.
   */
  sensitiveHeaders?: readonly string[];
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxRedirects?: number;
};

export type SafeResponse = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  /** Final URL after redirects. */
  url: string;
  redirects: number;
  text(): string;
  json(): unknown;
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const CREDENTIAL_HEADERS = ['authorization', 'cookie', 'proxy-authorization'];
const FORBIDDEN_REQUEST_HEADERS = new Set(['host', 'connection', 'transfer-encoding']);

const tracer = trace.getTracer('specagentify.outbound');

/**
 * The only way the API talks to the outside world (D10).
 *
 * - `https:` only (plus `http:` in dev); no credentials in URLs.
 * - Every hop (incl. redirects) checked: scheme, literal IPs, the egress
 *   policy, and every DNS answer at connect time — so a hostname that
 *   resolves (or re-resolves) to a private address is refused.
 * - Credentials are dropped on cross-origin redirects.
 * - Overall timeout, redirect limit and response byte cap.
 * - Traced with method/host/status only (no paths or query strings).
 */
export class SafeHttpClient {
  private readonly agent: Agent;
  private closing: Promise<void> | undefined;
  private readonly isAddressAllowed: AddressPolicy;
  private readonly resolve: typeof dnsLookup;

  constructor(
    private readonly options: SafeHttpClientOptions,
    private readonly egressPolicy: EgressPolicy,
  ) {
    this.isAddressAllowed =
      options.addressPolicy ?? defaultAddressPolicy(options.allowPrivate);
    this.resolve = options.lookup ?? dnsLookup;
    this.agent = new Agent({
      connect: { lookup: this.guardedLookup },
      connections: 64,
      keepAliveTimeout: 10_000,
    });
  }

  async request(input: SafeRequest): Promise<SafeResponse> {
    const url = this.parseUrl(input.url);
    const method = input.method ?? 'GET';
    return tracer.startActiveSpan(
      `HTTP ${method}`,
      {
        kind: SpanKind.CLIENT,
        attributes: {
          'http.request.method': method,
          'server.address': stripBrackets(url.hostname),
          'specagentify.egress.purpose': input.egress.purpose,
        },
      },
      async (span) => {
        try {
          const response = await this.execute(url, method, input);
          span.setAttribute('http.response.status_code', response.status);
          span.setAttribute('specagentify.redirects', response.redirects);
          return response;
        } catch (error) {
          const outbound = findOutboundError(error);
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message: outbound?.reason ?? 'error',
          });
          throw error;
        } finally {
          span.end();
        }
      },
    );
  }

  /** Safe to call more than once (an app closed twice must not throw). */
  async close(): Promise<void> {
    this.closing ??= this.agent.close();
    await this.closing;
  }

  private async execute(
    initialUrl: URL,
    initialMethod: HttpMethod,
    input: SafeRequest,
  ): Promise<SafeResponse> {
    const timeoutMs = input.timeoutMs ?? this.options.timeoutMs;
    const maxBytes = input.maxResponseBytes ?? this.options.maxResponseBytes;
    const maxRedirects = input.maxRedirects ?? this.options.maxRedirects;
    const signal = AbortSignal.timeout(timeoutMs);

    let url = initialUrl;
    let method = initialMethod;
    let body = input.body;
    const headers = this.buildHeaders(input.headers);

    for (let redirects = 0; ; redirects++) {
      await this.assertUrlAllowed(url, input.egress);

      let response: Awaited<ReturnType<typeof undiciRequest>>;
      try {
        response = await undiciRequest(url, {
          dispatcher: this.agent,
          method,
          headers,
          body,
          signal,
          headersTimeout: timeoutMs,
          bodyTimeout: timeoutMs,
        });
      } catch (error) {
        throw this.mapError(error, url, signal);
      }

      const location = response.headers.location;
      if (REDIRECT_STATUSES.has(response.statusCode) && typeof location === 'string') {
        await response.body.dump().catch(() => undefined);
        if (redirects >= maxRedirects) {
          throw new OutboundRequestError('TOO_MANY_REDIRECTS', url.host);
        }
        const next = this.parseUrl(location, url);
        const switchToGet =
          response.statusCode === 303 ||
          ((response.statusCode === 301 || response.statusCode === 302) &&
            method === 'POST');
        if (switchToGet) {
          method = 'GET';
          body = undefined;
          delete headers['content-type'];
          delete headers['content-length'];
        }
        if (next.origin !== url.origin) {
          for (const name of CREDENTIAL_HEADERS) delete headers[name];
          for (const name of input.sensitiveHeaders ?? []) {
            delete headers[name.toLowerCase()];
          }
        }
        url = next;
        continue;
      }

      const buffer = await this.readCapped(response, maxBytes, url, signal);
      return {
        status: response.statusCode,
        headers: response.headers,
        body: buffer,
        url: url.toString(),
        redirects,
        text: () => buffer.toString('utf8'),
        json: () => JSON.parse(buffer.toString('utf8')) as unknown,
      };
    }
  }

  private parseUrl(raw: string | URL, base?: URL): URL {
    let url: URL;
    try {
      url = new URL(raw, base);
    } catch {
      throw new OutboundRequestError('INVALID_URL');
    }
    if (url.username || url.password) {
      throw new OutboundRequestError('INVALID_URL', url.host);
    }
    return url;
  }

  private async assertUrlAllowed(url: URL, egress: EgressContext): Promise<void> {
    const allowedScheme =
      url.protocol === 'https:' || (url.protocol === 'http:' && this.options.allowHttp);
    if (!allowedScheme) {
      throw new OutboundRequestError('SCHEME_NOT_ALLOWED', url.host);
    }
    // Literal IPs never hit DNS, so check them here. Hostnames are checked
    // against every resolved address at connect time (guardedLookup).
    const host = stripBrackets(url.hostname);
    if (isIP(host) && !this.isAddressAllowed(host)) {
      throw new OutboundRequestError('BLOCKED_DESTINATION', url.host);
    }
    await this.egressPolicy.assertAllowed(url, egress);
  }

  private readonly guardedLookup: LookupFunction = (hostname, options, callback) => {
    this.resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) {
        callback(error, '', 0);
        return;
      }
      const list = addresses as LookupAddress[];
      const first = list[0];
      if (!first) {
        callback(new OutboundRequestError('NETWORK_ERROR', hostname), '', 0);
        return;
      }
      // Refuse if ANY answer is internal: defeats mixed/rebinding answers.
      if (list.some((entry) => !this.isAddressAllowed(entry.address))) {
        callback(new OutboundRequestError('BLOCKED_DESTINATION', hostname), '', 0);
        return;
      }
      if (options.all) {
        callback(null, list);
      } else {
        callback(null, first.address, first.family);
      }
    });
  };

  private buildHeaders(
    input: Record<string, string> | undefined,
  ): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(input ?? {})) {
      const key = name.toLowerCase();
      if (!FORBIDDEN_REQUEST_HEADERS.has(key)) headers[key] = value;
    }
    headers['user-agent'] ??= this.options.userAgent;
    return headers;
  }

  private async readCapped(
    response: Awaited<ReturnType<typeof undiciRequest>>,
    maxBytes: number,
    url: URL,
    signal: AbortSignal,
  ): Promise<Buffer> {
    const declared = Number(response.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      // Abort the transfer; swallow the resulting stream error event.
      response.body.on('error', () => undefined);
      response.body.destroy();
      throw new OutboundRequestError('RESPONSE_TOO_LARGE', url.host);
    }
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for await (const chunk of response.body) {
        const buffer = chunk as Buffer;
        total += buffer.length;
        if (total > maxBytes) {
          // Leaving the for-await loop destroys the stream.
          throw new OutboundRequestError('RESPONSE_TOO_LARGE', url.host);
        }
        chunks.push(buffer);
      }
    } catch (error) {
      throw this.mapError(error, url, signal);
    }
    return Buffer.concat(chunks);
  }

  private mapError(
    error: unknown,
    url: URL,
    signal: AbortSignal,
  ): OutboundRequestError {
    const outbound = findOutboundError(error);
    if (outbound) return outbound;
    const name = (error as { name?: string; code?: string })?.name;
    const code = (error as { code?: string })?.code;
    if (
      signal.aborted ||
      name === 'TimeoutError' ||
      code === 'UND_ERR_HEADERS_TIMEOUT' ||
      code === 'UND_ERR_BODY_TIMEOUT' ||
      code === 'UND_ERR_CONNECT_TIMEOUT'
    ) {
      return new OutboundRequestError('TIMEOUT', url.host, { cause: error });
    }
    return new OutboundRequestError('NETWORK_ERROR', url.host, { cause: error });
  }
}
