import { SetMetadata } from '@nestjs/common';

export const IDEMPOTENT_METADATA = 'specagentify:idempotent';

export type IdempotentOptions = {
  /** Reject requests without an Idempotency-Key (default true). */
  required?: boolean;
};

/**
 * Opt a mutating route into Idempotency-Key handling: the same key + same
 * request replays the stored response; the same key + a different request
 * fails with 409 IDEMPOTENCY_CONFLICT. Keys are scoped per principal and kept
 * for IDEMPOTENCY_TTL_HOURS.
 */
export const Idempotent = (
  options: IdempotentOptions = {},
): MethodDecorator & ClassDecorator =>
  SetMetadata(IDEMPOTENT_METADATA, { required: options.required ?? true });
