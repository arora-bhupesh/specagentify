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

/** An AI agent calling with an API key (S10). */
export type ApiKeyPrincipal = {
  kind: 'apiKey';
  keyId: string;
  publicId: string;
  name: string;
  workspaceId: string;
  /** The person who created the key (still a member with key rights). */
  createdById: string;
  /**
   * Live (not deleted) projects the key may reach, each optionally pinned to
   * an environment and limited to toolsets (S20; `null` = every tool).
   */
  projects: Array<{
    projectId: string;
    environmentId: string | null;
    toolsetIds: string[] | null;
  }>;
  capabilities: string[];
  expiresAt: Date | null;
};

/**
 * An MCP client a person signed in to with OAuth (S19). The token names the
 * person and client; the grant they approved on our consent screen decides
 * what it reaches, in the same shape as an API key's scope.
 */
export type OAuthPrincipal = {
  kind: 'oauth';
  grantId: string;
  userId: string;
  clientId: string;
  clientName: string;
  workspaceId: string;
  /** Exactly one project; `environmentId` is never pinned. */
  projects: ApiKeyPrincipal['projects'];
  capabilities: string[];
  /** When the access token expires. */
  expiresAt: Date;
};

/** An AI agent on the MCP endpoint, by either way in. */
export type AgentPrincipal = ApiKeyPrincipal | OAuthPrincipal;

/** Every authenticated actor. */
export type Principal = UserPrincipal | SystemPrincipal | AgentPrincipal;

export function isAgent(principal: Principal): principal is AgentPrincipal {
  return principal.kind === 'apiKey' || principal.kind === 'oauth';
}

/** Stable per-agent key for rate limits and concurrency slots. */
export function agentKey(principal: AgentPrincipal): string {
  return principal.kind === 'apiKey'
    ? `key:${principal.keyId}`
    : `grant:${principal.grantId}`;
}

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
    case 'apiKey':
      return { actorType: 'apiKey', actorId: principal.keyId };
    case 'oauth':
      return { actorType: 'oauthClient', actorId: principal.grantId };
  }
}
