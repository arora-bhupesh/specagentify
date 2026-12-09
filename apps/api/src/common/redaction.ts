/** Keys whose values are credentials (whole subtree is masked when redacting). */
export const SENSITIVE_KEY =
  /(secret|token|passw(or)?d|authori[sz]ation|cookie|api[-_]?key|private[-_]?key|credential|signature)/i;

/** Values that look like credentials wherever they appear. */
export const SENSITIVE_VALUE: readonly RegExp[] = [
  /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\./, // JWT
  /\bBearer\s+\S+/i,
  /\bsa_(live|test)_[A-Za-z0-9_]+/, // our agent API keys
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
  /\b(sk|rk)_(live|test)_[A-Za-z0-9]{8,}/, // Stripe-style secret keys
  /\bgh[pousr]_[A-Za-z0-9]{20,}/, // GitHub tokens
  /\bv1\.[A-Za-z0-9_-]{1,32}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\./, // SecretBox ciphertext
];

export const MASK = '•••';
const MAX_DEPTH = 20;

const globalPatterns = SENSITIVE_VALUE.map(
  (pattern) =>
    new RegExp(
      pattern.source,
      pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`,
    ),
);

function maskString(value: string): string {
  return globalPatterns.reduce((text, pattern) => text.replace(pattern, MASK), value);
}

/**
 * A copy of `value` safe to store or show: every value under a sensitive key
 * becomes `•••` (whole subtree), credential-looking substrings are masked,
 * and anything nested deeper than 20 levels is cut. Objects are rebuilt with
 * `Object.fromEntries` (no dynamic property writes).
 */
export function redactSensitive(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return MASK;
  if (typeof value === 'string') return maskString(value);
  if (Array.isArray(value))
    return value.map((item) => redactSensitive(item, depth + 1));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        key,
        SENSITIVE_KEY.test(key) ? MASK : redactSensitive(child, depth + 1),
      ]),
    );
  }
  return value;
}

/**
 * Replaces every exact occurrence of the given secrets (and their common
 * encodings) in `text`. Used for upstream output that may echo a credential.
 */
export function scrubSecrets(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secretForms(secrets)) {
    result = result.split(secret).join(MASK);
  }
  return result;
}

/** Each secret plus its percent-encoded and JSON-escaped forms, longest first. */
export function secretForms(secrets: readonly string[]): string[] {
  const forms = new Set<string>();
  for (const secret of secrets) {
    // Very short values would mask ordinary text; credentials are longer.
    if (secret.length < 4) continue;
    forms.add(secret);
    forms.add(encodeURIComponent(secret));
    forms.add(JSON.stringify(secret).slice(1, -1));
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

/**
 * String values found under sensitive keys (e.g. a `password` argument), so
 * they can be scrubbed where key-based masking can't see them, such as an
 * upstream response that echoes the request body as text.
 */
export function sensitiveValues(value: unknown, depth = 0): string[] {
  if (depth > MAX_DEPTH || typeof value !== 'object' || value === null) return [];
  const found: string[] = [];
  for (const [key, child] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key) && typeof child === 'string') found.push(child);
    else found.push(...sensitiveValues(child, depth + 1));
  }
  return found;
}
