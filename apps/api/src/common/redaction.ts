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

/* ------------------------------------------------------------ payloads (S12) */

/** Personal-data keys, matched on the lower-cased name without `-`, `_`, spaces. */
const PII_KEYS = new Set([
  'ssn',
  'socialsecuritynumber',
  'cvv',
  'cvc',
  'cardnumber',
  'creditcardnumber',
]);

const normaliseKey = (key: string): string => key.toLowerCase().replace(/[-_\s]/g, '');

export interface PayloadRedaction {
  /** Extra key names to mask (e.g. the call's credential header/query names). */
  keys?: Iterable<string>;
  /** Dot paths to mask; `*` matches any key or array index. */
  paths?: readonly string[];
  /** Exact values to scrub wherever they appear (secrets, echoed arguments). */
  scrub?: readonly string[];
}

/** Strings under masked keys/paths, collected so their echoes can be scrubbed. */
function collectStrings(value: unknown, out: string[], depth = 0): void {
  if (depth > MAX_DEPTH) return;
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value))
    value.forEach((item) => collectStrings(item, out, depth + 1));
  else if (typeof value === 'object' && value !== null)
    Object.values(value).forEach((item) => collectStrings(item, out, depth + 1));
}

/**
 * Redacts a stored activity payload (S12): masks values under credential and
 * personal-data keys, the given extra keys and paths, header-style
 * `{ name, value }` pairs, and credential-looking strings; then scrubs every
 * masked value (and `scrub`) wherever else it appears. A string that is JSON
 * is redacted in parsed form. Returns the masked values for further scrubbing.
 */
export function redactPayload(
  value: unknown,
  options: PayloadRedaction = {},
): { value: unknown; found: string[] } {
  const extraKeys = new Set([...(options.keys ?? [])].map((key) => key.toLowerCase()));
  const paths = (options.paths ?? []).map((path) => path.split('.'));
  const found: string[] = [];
  const sensitive = (key: string): boolean =>
    SENSITIVE_KEY.test(key) ||
    PII_KEYS.has(normaliseKey(key)) ||
    extraKeys.has(key.toLowerCase());
  const pathMatches = (at: string[]): boolean =>
    paths.some(
      (path) =>
        path.length === at.length &&
        path.every((segment, i) => segment === '*' || segment === at[i]),
    );
  const mask = (child: unknown): string => {
    collectStrings(child, found);
    return MASK;
  };

  const walk = (node: unknown, at: string[], depth: number): unknown => {
    if (depth > MAX_DEPTH) return MASK;
    if (typeof node === 'string') return maskString(node);
    if (Array.isArray(node)) {
      return node.map((item, index) => {
        const here = [...at, String(index)];
        return pathMatches(here) ? mask(item) : walk(item, here, depth + 1);
      });
    }
    if (typeof node === 'object' && node !== null) {
      const record = node as Record<string, unknown>;
      const label = record.name ?? record.key;
      const headerPair =
        typeof label === 'string' && 'value' in record && sensitive(label);
      return Object.fromEntries(
        Object.entries(record).map(([key, child]) => {
          const here = [...at, key];
          if (sensitive(key) || pathMatches(here) || (headerPair && key === 'value')) {
            return [key, mask(child)];
          }
          return [key, walk(child, here, depth + 1)];
        }),
      );
    }
    return node;
  };

  let redacted: unknown;
  const parsed = typeof value === 'string' ? parseJsonContainer(value) : undefined;
  if (parsed !== undefined) {
    redacted = JSON.stringify(walk(parsed, [], 0));
  } else {
    redacted = walk(value, [], 0);
  }
  const scrub = [...found, ...(options.scrub ?? [])];
  return { value: scrub.length > 0 ? scrubStrings(redacted, scrub) : redacted, found };
}

/**
 * `scrubSecrets` applied to every string inside a value (never to the JSON
 * text, where replacing inside a number or key could corrupt it).
 */
export function scrubStrings(
  value: unknown,
  secrets: readonly string[],
  depth = 0,
): unknown {
  if (depth > MAX_DEPTH) return MASK;
  if (typeof value === 'string') return scrubSecrets(value, secrets);
  if (Array.isArray(value))
    return value.map((item) => scrubStrings(item, secrets, depth + 1));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        key,
        scrubStrings(child, secrets, depth + 1),
      ]),
    );
  }
  return value;
}

/** The value of a string that holds a JSON object or array, else undefined. */
function parseJsonContainer(text: string): unknown {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}
