export type OutboundFailure =
  | 'INVALID_URL'
  | 'SCHEME_NOT_ALLOWED'
  | 'BLOCKED_DESTINATION'
  | 'EGRESS_DENIED'
  | 'TOO_MANY_REDIRECTS'
  | 'TIMEOUT'
  | 'RESPONSE_TOO_LARGE'
  | 'NETWORK_ERROR';

/**
 * Typed failure of an outbound request. Message carries the host only, never
 * the full URL (query strings may contain secrets).
 */
export class OutboundRequestError extends Error {
  constructor(
    readonly reason: OutboundFailure,
    readonly host?: string,
    options?: { cause?: unknown },
  ) {
    super(host ? `${reason} (${host})` : reason, options);
    this.name = 'OutboundRequestError';
  }
}

export function findOutboundError(error: unknown): OutboundRequestError | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (current instanceof OutboundRequestError) return current;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}
