import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { KEY_PROVIDER, type KeyProvider } from './key-provider';

const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const AAD_PART = /^[A-Za-z0-9_-]{1,128}$/;

export type SecretBoxFailure =
  'NOT_CONFIGURED' | 'MALFORMED' | 'UNKNOWN_KEY' | 'DECRYPT_FAILED';

/** Never carries plaintext, keys or ciphertext in its message. */
export class SecretBoxError extends Error {
  constructor(readonly reason: SecretBoxFailure) {
    super(`SecretBox: ${reason}`);
    this.name = 'SecretBoxError';
  }
}

/**
 * AAD for a stored secret: `<model>:<rowId>:<field>`. Binding ciphertext to
 * its row and column means a value copied to another row/field won't open.
 */
export function secretAad(model: string, rowId: string, field: string): string {
  for (const part of [model, rowId, field]) {
    if (!AAD_PART.test(part)) {
      throw new Error(`Invalid AAD part "${part}"`);
    }
  }
  return `${model}:${rowId}:${field}`;
}

/**
 * AES-256-GCM envelope for secrets at rest.
 *
 * Format: `v1.<kid>.<iv>.<tag>.<ciphertext>` (base64url parts). The version
 * and key id are also authenticated (part of the GCM AAD), so they can't be
 * swapped either.
 */
@Injectable()
export class SecretBoxService {
  constructor(@Inject(KEY_PROVIDER) private readonly keys: KeyProvider) {}

  get isConfigured(): boolean {
    return this.keys.activeKid !== null;
  }

  /** Key id new ciphertext is sealed with (null when no keys are set). */
  get activeKid(): string | null {
    return this.keys.activeKid;
  }

  seal(plaintext: string, aad: string): string {
    const kid = this.keys.activeKid;
    if (kid === null) {
      throw new SecretBoxError('NOT_CONFIGURED');
    }
    const key = this.requireKey(kid);
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(this.fullAad(kid, aad));
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return [VERSION, kid, iv, tag, ciphertext]
      .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
      .join('.');
  }

  open(sealed: string, aad: string): string {
    const { kid, iv, tag, ciphertext } = this.parse(sealed);
    const key = this.requireKey(kid);
    try {
      const decipher = createDecipheriv(ALGORITHM, key, iv, {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(this.fullAad(kid, aad));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(
        'utf8',
      );
    } catch {
      throw new SecretBoxError('DECRYPT_FAILED');
    }
  }

  /** True when the value was sealed with a key other than the active one. */
  needsRotation(sealed: string): boolean {
    return this.parse(sealed).kid !== this.keys.activeKid;
  }

  /** Display hint for write-only secrets: last 4 chars, only if long enough. */
  hint(plaintext: string): string {
    return plaintext.length >= 12 ? `••••${plaintext.slice(-4)}` : '••••';
  }

  private fullAad(kid: string, aad: string): Buffer {
    if (aad.length === 0) {
      throw new Error('SecretBox AAD must not be empty');
    }
    return Buffer.from(`${VERSION}|${kid}|${aad}`, 'utf8');
  }

  private requireKey(kid: string): Buffer {
    const key = this.keys.getKey(kid);
    if (!key) {
      throw new SecretBoxError('UNKNOWN_KEY');
    }
    return key;
  }

  private parse(sealed: string): {
    kid: string;
    iv: Buffer;
    tag: Buffer;
    ciphertext: Buffer;
  } {
    const parts = sealed.split('.');
    if (parts.length !== 5 || parts[0] !== VERSION) {
      throw new SecretBoxError('MALFORMED');
    }
    const [, kid, ivPart, tagPart, ctPart] = parts as [
      string,
      string,
      string,
      string,
      string,
    ];
    const iv = Buffer.from(ivPart, 'base64url');
    const tag = Buffer.from(tagPart, 'base64url');
    if (!kid || iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw new SecretBoxError('MALFORMED');
    }
    return { kid, iv, tag, ciphertext: Buffer.from(ctPart, 'base64url') };
  }
}
