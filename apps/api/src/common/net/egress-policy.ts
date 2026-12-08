import { Injectable } from '@nestjs/common';

export const EGRESS_POLICY = Symbol('EGRESS_POLICY');

/** Who an outbound request is made for. Used by allowlists and audit. */
export type EgressContext = {
  /** Why we are calling out: `spec.fetch`, `tool.call`, `oauth.token`, … */
  purpose: string;
  workspaceId?: string;
  projectId?: string;
};

/**
 * Hook for tenant-specific egress rules, checked on every hop (including
 * redirects) after the built-in scheme and IP rules. The app registers
 * `ProjectEgressPolicy` (per-project environment-host allowlist, D17).
 */
export interface EgressPolicy {
  /** Throw `OutboundRequestError('EGRESS_DENIED')` to refuse. */
  assertAllowed(url: URL, context: EgressContext): void | Promise<void>;
}

/** Only the built-in network rules apply (tests, tools without projects). */
@Injectable()
export class NoAdditionalEgressPolicy implements EgressPolicy {
  assertAllowed(): void {}
}
