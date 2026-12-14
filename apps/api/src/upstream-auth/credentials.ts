/**
 * Pure credential logic (S07): which profile applies to a call, and what it
 * puts on the request. No I/O, no secrets at rest.
 */
import type { CredentialRef } from '@specagentify/shared';

export type CredentialScope = CredentialRef['scope'];

export interface ProfileCandidate {
  id: string;
  toolId: string | null;
  environmentId: string | null;
  isActive: boolean;
  hasSecret: boolean;
  createdAt: Date;
}

/**
 * Most specific wins: tool+environment → tool → project+environment →
 * project. Only active, usable profiles count: static ones need a secret;
 * OAuth ones always count (an unconnected one fails the call rather than
 * falling back to a broader credential). The database allows one
 * active profile per scope; should two exist anyway, the newest is used.
 */
export function pickProfile<T extends ProfileCandidate>(
  candidates: T[],
  target: { toolId: string | null; environmentId: string | null },
): { profile: T; scope: CredentialScope } | null {
  const usable = candidates
    .filter((c) => c.isActive && c.hasSecret)
    .sort(
      (a, b) =>
        b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id),
    );
  const levels: Array<[CredentialScope, (c: T) => boolean]> = [
    [
      'tool+environment',
      (c) =>
        target.toolId !== null &&
        c.toolId === target.toolId &&
        target.environmentId !== null &&
        c.environmentId === target.environmentId,
    ],
    [
      'tool',
      (c) =>
        target.toolId !== null &&
        c.toolId === target.toolId &&
        c.environmentId === null,
    ],
    [
      'project+environment',
      (c) =>
        c.toolId === null &&
        target.environmentId !== null &&
        c.environmentId === target.environmentId,
    ],
    ['project', (c) => c.toolId === null && c.environmentId === null],
  ];
  for (const [scope, matches] of levels) {
    const profile = usable.find(matches);
    if (profile) return { profile, scope };
  }
  return null;
}

export interface CredentialValues {
  /** Lower-case header names. Callers SET these (never append) and drop
   *  any tool argument with the same name: the credential always wins. */
  headers: Record<string, string>;
  /** Query parameters, same rule as headers. */
  query: Record<string, string>;
}

export type AuthConfig =
  | { type: 'HEADER'; config: { headerName: string } }
  | { type: 'API_KEY'; config: { in: 'header' | 'query'; name: string } }
  | { type: 'BEARER'; config: { prefix?: string } }
  | { type: 'BASIC'; config: { username: string } }
  | { type: 'OAUTH2'; config: { prefix?: string } };

/** What a credential adds to an upstream request. */
export function credentialValues(auth: AuthConfig, secret: string): CredentialValues {
  const header = (name: string, value: string): CredentialValues => ({
    headers: Object.fromEntries([[name.toLowerCase(), value]]),
    query: {},
  });
  switch (auth.type) {
    case 'HEADER':
      return header(auth.config.headerName, secret);
    case 'API_KEY':
      return auth.config.in === 'query'
        ? { headers: {}, query: Object.fromEntries([[auth.config.name, secret]]) }
        : header(auth.config.name, secret);
    case 'BEARER':
    case 'OAUTH2':
      // For OAuth2 the "secret" is the current access token.
      return header('authorization', `${auth.config.prefix ?? 'Bearer'} ${secret}`);
    case 'BASIC':
      return header(
        'authorization',
        `Basic ${Buffer.from(`${auth.config.username}:${secret}`, 'utf8').toString('base64')}`,
      );
  }
}
