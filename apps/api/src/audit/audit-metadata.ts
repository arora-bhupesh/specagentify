const MAX_METADATA_BYTES = 4096;
const MAX_DEPTH = 5;

/** Keys whose string values must never be stored. */
const SENSITIVE_KEY =
  /(secret|token|passw(or)?d|authori[sz]ation|cookie|api[-_]?key|private[-_]?key|credential|signature)/i;

/** Values that look like credentials wherever they appear. */
const SENSITIVE_VALUE: RegExp[] = [
  /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\./, // JWT
  /\bBearer\s+\S+/i,
  /\bsa_(live|test)_[A-Za-z0-9_]+/, // our agent API keys
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
  /\b(sk|rk)_(live|test)_[A-Za-z0-9]{8,}/, // Stripe-style secret keys
  /\bgh[pousr]_[A-Za-z0-9]{20,}/, // GitHub tokens
  /\bv1\.[A-Za-z0-9_-]{1,32}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\./, // SecretBox ciphertext
];

/** A `…Hint` field holding a masked value such as `••••abcd` is fine. */
const MASKED_HINT = /^•+.{0,4}$/;

export class UnsafeAuditMetadataError extends Error {
  constructor(readonly path: string) {
    super(`Audit metadata rejected at "${path}": looks like a secret or is too large`);
    this.name = 'UnsafeAuditMetadataError';
  }
}

/**
 * Audit metadata is a summary, never a payload. Throws (a programming error,
 * surfaced as 500) when metadata contains secret-looking keys/values or is
 * larger than 4 KiB.
 */
export function assertSafeAuditMetadata(metadata: Record<string, unknown>): void {
  visit(metadata, '', 0);
  if (Buffer.byteLength(JSON.stringify(metadata), 'utf8') > MAX_METADATA_BYTES) {
    throw new UnsafeAuditMetadataError('(size)');
  }
}

function visit(value: unknown, path: string, depth: number): void {
  if (depth > MAX_DEPTH) {
    throw new UnsafeAuditMetadataError(path || '(root)');
  }
  if (typeof value === 'string') {
    if (SENSITIVE_VALUE.some((pattern) => pattern.test(value))) {
      throw new UnsafeAuditMetadataError(path || '(root)');
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => visit(item, `${path}[${index}]`, depth + 1));
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;
      const isMaskedHint =
        /hint$/i.test(key) && typeof child === 'string' && MASKED_HINT.test(child);
      if (SENSITIVE_KEY.test(key) && typeof child === 'string' && !isMaskedHint) {
        throw new UnsafeAuditMetadataError(childPath);
      }
      visit(child, childPath, depth + 1);
    }
  }
}
