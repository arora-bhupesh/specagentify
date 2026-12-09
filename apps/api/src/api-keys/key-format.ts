/**
 * Agent API key format (S10), pure:
 *   sa_<live|test>_<publicId:12>_<secret:43>_<check:6>   (base62 throughout)
 * The secret carries ~256 bits; the check catches typos before any lookup.
 * Only HMAC(pepper, secret) is ever stored.
 */
import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const PUBLIC_ID_LENGTH = 12;
const SECRET_LENGTH = 43;
const CHECK_LENGTH = 6;
const KEY_PATTERN = new RegExp(
  `^sa_(live|test)_([0-9A-Za-z]{${PUBLIC_ID_LENGTH}})_([0-9A-Za-z]{${SECRET_LENGTH}})_([0-9A-Za-z]{${CHECK_LENGTH}})$`,
);

export type KeyMode = 'live' | 'test';

export interface ParsedKey {
  mode: KeyMode;
  publicId: string;
  secret: string;
}

function randomBase62(length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += BASE62[randomInt(62)];
  return out;
}

function check(body: string): string {
  const digest = createHash('sha256').update(`sa-key-check:${body}`).digest();
  let out = '';
  for (let i = 0; i < CHECK_LENGTH; i++) out += BASE62[digest[i]! % 62];
  return out;
}

export function generateKey(mode: KeyMode): {
  key: string;
  publicId: string;
  secret: string;
} {
  const publicId = randomBase62(PUBLIC_ID_LENGTH);
  const secret = randomBase62(SECRET_LENGTH);
  const body = `sa_${mode}_${publicId}_${secret}`;
  return { key: `${body}_${check(body)}`, publicId, secret };
}

/** Null for anything that isn't a well-formed key with a valid check. */
export function parseKey(raw: string): ParsedKey | null {
  const match = KEY_PATTERN.exec(raw);
  if (!match) return null;
  const [, mode, publicId, secret, checksum] = match as unknown as [
    string,
    KeyMode,
    string,
    string,
    string,
  ];
  if (check(`sa_${mode}_${publicId}_${secret}`) !== checksum) return null;
  return { mode, publicId, secret };
}

/** What the UI shows: identifies the key, can't be used. */
export function displayKey(mode: KeyMode, publicId: string): string {
  return `sa_${mode}_${publicId}_…`;
}

export function hashSecret(pepper: Buffer, secret: string): string {
  return createHmac('sha256', pepper).update(secret, 'utf8').digest('hex');
}

/** Constant-time compare of two hex HMACs. */
export function hashesEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return (
    left.length === right.length && left.length > 0 && timingSafeEqual(left, right)
  );
}
