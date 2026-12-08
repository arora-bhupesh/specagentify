export const KEY_PROVIDER = Symbol('KEY_PROVIDER');

/**
 * Source of data-encryption keys. Today: env (`SECRETS_ENCRYPTION_KEYS`).
 * Later: an AWS KMS-backed provider that unwraps data keys at boot.
 */
export interface KeyProvider {
  /** Key id used for new ciphertext, or null when no keys are configured. */
  readonly activeKid: string | null;
  /** 32-byte key for `kid`, or undefined if unknown. */
  getKey(kid: string): Buffer | undefined;
}

export class StaticKeyProvider implements KeyProvider {
  private readonly keys: ReadonlyMap<string, Buffer>;

  constructor(
    keys: Record<string, string> | undefined,
    readonly activeKid: string | null,
  ) {
    this.keys = new Map(
      Object.entries(keys ?? {}).map(([kid, base64]) => [
        kid,
        Buffer.from(base64, 'base64'),
      ]),
    );
    if (activeKid !== null && !this.keys.has(activeKid)) {
      throw new Error(`Active key id "${activeKid}" is not configured`);
    }
    for (const [kid, key] of this.keys) {
      if (key.length !== 32) {
        throw new Error(`Key "${kid}" must be 32 bytes`);
      }
    }
  }

  getKey(kid: string): Buffer | undefined {
    return this.keys.get(kid);
  }
}
