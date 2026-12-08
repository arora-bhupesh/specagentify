import { randomBytes } from 'node:crypto';
import { StaticKeyProvider } from './key-provider';
import { SecretBoxError, SecretBoxService, secretAad } from './secret-box.service';

const k1 = randomBytes(32).toString('base64');
const k2 = randomBytes(32).toString('base64');

const box = (active: string | null, keys: Record<string, string> = { k1, k2 }) =>
  new SecretBoxService(new StaticKeyProvider(keys, active));

const ROW_ID = '3b6f0d1e-6a1c-4a59-9b55-2d1f6c1d2e3f';
const aad = secretAad('UpstreamCredential', ROW_ID, 'apiKey');

function failure(fn: () => unknown): SecretBoxError['reason'] | 'none' {
  try {
    fn();
    return 'none';
  } catch (error) {
    if (error instanceof SecretBoxError) return error.reason;
    throw error;
  }
}

describe('SecretBoxService', () => {
  it('round-trips unicode plaintext', () => {
    const sb = box('k1');
    const sealed = sb.seal('pässwörd 🔐', aad);
    expect(sealed.startsWith('v1.k1.')).toBe(true);
    expect(sealed).not.toContain('pässwörd');
    expect(sb.open(sealed, aad)).toBe('pässwörd 🔐');
  });

  it('uses a fresh IV per seal', () => {
    const sb = box('k1');
    expect(sb.seal('same', aad)).not.toBe(sb.seal('same', aad));
  });

  it('fails to open ciphertext copied to another row or field (AAD)', () => {
    const sb = box('k1');
    const sealed = sb.seal('secret', aad);
    const otherRow = secretAad(
      'UpstreamCredential',
      'a1a1a1a1-0000-4000-8000-000000000000',
      'apiKey',
    );
    const otherField = secretAad('UpstreamCredential', ROW_ID, 'password');
    expect(failure(() => sb.open(sealed, otherRow))).toBe('DECRYPT_FAILED');
    expect(failure(() => sb.open(sealed, otherField))).toBe('DECRYPT_FAILED');
  });

  it('detects tampering with ciphertext, tag or iv', () => {
    const sb = box('k1');
    const parts = sb.seal('secret-value', aad).split('.');
    const flip = (index: number): string => {
      const copy = [...parts];
      const bytes = Buffer.from(copy[index] ?? '', 'base64url');
      bytes[0] = (bytes[0] ?? 0) ^ 0xff;
      copy[index] = bytes.toString('base64url');
      return copy.join('.');
    };
    expect(failure(() => sb.open(flip(4), aad))).toBe('DECRYPT_FAILED');
    expect(failure(() => sb.open(flip(3), aad))).toBe('DECRYPT_FAILED');
    expect(failure(() => sb.open(flip(2), aad))).toBe('DECRYPT_FAILED');
  });

  it('rejects a swapped key id even when that key exists', () => {
    const sb = box('k1');
    const swapped = sb.seal('secret', aad).replace(/^v1\.k1\./, 'v1.k2.');
    expect(failure(() => sb.open(swapped, aad))).toBe('DECRYPT_FAILED');
  });

  it('reports unknown key ids and malformed input', () => {
    const sb = box('k1');
    const sealed = sb.seal('secret', aad).replace(/^v1\.k1\./, 'v1.k9.');
    expect(failure(() => sb.open(sealed, aad))).toBe('UNKNOWN_KEY');
    expect(failure(() => sb.open('not-a-box', aad))).toBe('MALFORMED');
    expect(failure(() => sb.open('v2.k1.a.b.c', aad))).toBe('MALFORMED');
  });

  it('opens old ciphertext after rotation and flags it for re-encryption', () => {
    const before = box('k1').seal('secret', aad);
    const after = box('k2');
    expect(after.open(before, aad)).toBe('secret');
    expect(after.needsRotation(before)).toBe(true);
    expect(after.needsRotation(after.seal('secret', aad))).toBe(false);
  });

  it('refuses to seal when no keys are configured', () => {
    const sb = box(null, {});
    expect(sb.isConfigured).toBe(false);
    expect(failure(() => sb.seal('secret', aad))).toBe('NOT_CONFIGURED');
  });

  it('never puts sensitive material in error messages', () => {
    const sb = box('k1');
    try {
      sb.open(sb.seal('top-secret', aad), 'Other:row:field');
    } catch (error) {
      expect(String(error)).not.toMatch(/top-secret|k1:|[A-Za-z0-9+/]{40}/);
    }
  });

  it('hints only the last 4 chars of long secrets', () => {
    const sb = box('k1');
    expect(sb.hint('abcdefghijklmnop')).toBe('••••mnop');
    expect(sb.hint('short')).toBe('••••');
  });

  it('validates AAD parts', () => {
    expect(() => secretAad('Model', 'row:1', 'field')).toThrow();
    expect(() => secretAad('', 'row', 'field')).toThrow();
  });
});
