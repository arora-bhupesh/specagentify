import { createHash, randomBytes } from 'node:crypto';
import { secretAad } from '../common/crypto/secret-box.service';

/** 32 random bytes, base64url (43 characters). */
export function newInviteToken(): string {
  return randomBytes(32).toString('base64url');
}

/** A 256-bit random secret needs no pepper: a plain SHA-256 is enough. */
export function hashInviteToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function inviteTokenAad(inviteId: string): string {
  return secretAad('WorkspaceInvite', inviteId, 'token');
}

export function inviteUrl(webUrl: string, token: string): string {
  // Fragment, not query: never sent to servers, proxies or in Referer.
  return `${webUrl}/invite#token=${token}`;
}
