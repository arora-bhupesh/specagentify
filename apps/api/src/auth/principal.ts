import type { AuthUser, AuditActorType } from '@specagentify/shared';
import type { Request } from 'express';

/** A signed-in human (Supabase session). S02 adds workspace + permissions. */
export type UserPrincipal = {
  kind: 'user';
  userId: string;
  email: string;
  /** Supabase authenticator assurance level; `aal2` = MFA completed. */
  aal: 'aal1' | 'aal2' | null;
  /** Authentication methods used for this session (password, otp, totp, …). */
  amr: string[];
  sessionId: string | null;
  /** True only when DISABLE_AUTH (local dev) produced this principal. */
  isDevBypass: boolean;
};

/** Worker, scheduler or other internal actor (no HTTP surface). */
export type SystemPrincipal = {
  kind: 'system';
  name: string;
};

/** Every authenticated actor. S10 adds `apiKey`, S19 adds `oauth`. */
export type Principal = UserPrincipal | SystemPrincipal;

export type AuthenticatedRequest = Request & {
  id?: string;
  user?: AuthUser;
  principal?: Principal;
};

export function systemPrincipal(name: string): SystemPrincipal {
  return { kind: 'system', name };
}

/** Stable identity used for audit actors and idempotency scoping. */
export function principalActor(principal: Principal): {
  actorType: AuditActorType;
  actorId: string;
} {
  switch (principal.kind) {
    case 'user':
      return { actorType: 'user', actorId: principal.userId };
    case 'system':
      return { actorType: 'system', actorId: principal.name };
  }
}
