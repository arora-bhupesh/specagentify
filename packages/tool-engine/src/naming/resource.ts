import { trimChar } from '../util/text';
import { toPlural } from './inflect';

const PATH_PREFIX_SKIP = new Set(['api', 'graphql', 'internal', 'public', 'private']);

/**
 * Domain verbs recognised as the trailing static segment of an RPC-style
 * operation (`POST /orders/{id}/cancel`). Anything else falls back to the
 * canonical actions.
 */
export const RPC_VERBS: ReadonlySet<string> = new Set([
  'activate',
  'approve',
  'archive',
  'assign',
  'cancel',
  'clone',
  'close',
  'complete',
  'confirm',
  'deactivate',
  'disable',
  'duplicate',
  'enable',
  'export',
  'import',
  'lock',
  'merge',
  'pause',
  'publish',
  'refund',
  'reject',
  'reopen',
  'restore',
  'resend',
  'resume',
  'retry',
  'revoke',
  'send',
  'start',
  'stop',
  'submit',
  'sync',
  'terminate',
  'transfer',
  'unarchive',
  'unassign',
  'unlock',
  'unpublish',
  'validate',
  'verify',
]);

/** Segments that name an action or singleton rather than a collection. */
const NO_PLURAL = new Set([
  'search',
  'count',
  'login',
  'logout',
  'signin',
  'signout',
  'signup',
  'me',
  'whoami',
  'health',
  'healthz',
  'ping',
  'version',
  'upload',
  'download',
  'status',
  'stats',
  'summary',
]);

export function dotSlugify(s: string): string {
  return trimChar(
    s
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '.'),
    '.',
  );
}

function isTemplate(seg: string): boolean {
  return /\{[^}]*\}/.test(seg);
}

function isVersionSegment(seg: string): boolean {
  return /^v\d+$/i.test(seg);
}

export interface PathAnalysis {
  /** Dot-separated, pluralised resource path, e.g. `users.orders`. */
  resource: string;
  /** Present for RPC-style operations. */
  rpcVerb?: string;
}

/**
 * Derives the resource (and RPC verb, when present) from an OpenAPI path.
 * `/api/v1/authors/{id}/books` → `authors.books`.
 */
export function analyzePath(canonicalPath: string, methodUpper: string): PathAnalysis {
  const segments = canonicalPath.split('/').filter(Boolean);

  let rpcVerb: string | undefined;
  let working = segments;
  const last = segments[segments.length - 1];
  if (
    last !== undefined &&
    segments.length >= 2 &&
    !isTemplate(last) &&
    ['POST', 'PUT', 'PATCH'].includes(methodUpper) &&
    segments.slice(0, -1).some(isTemplate)
  ) {
    const verb = dotSlugify(last);
    if (RPC_VERBS.has(verb)) {
      rpcVerb = verb;
      working = segments.slice(0, -1);
    }
  }

  const parts: string[] = [];
  for (const seg of working) {
    if (isTemplate(seg)) continue;
    const lower = seg.toLowerCase();
    if (PATH_PREFIX_SKIP.has(lower) || isVersionSegment(seg)) continue;
    const id = dotSlugify(seg.replace(/\./g, ' '));
    if (!id) continue;
    // Pluralise each dotted piece independently (`foo.bar` stays two pieces).
    // camelCase segments (`findByStatus`) and action/singleton words stay as written.
    const keep = /[a-z][A-Z]/.test(seg);
    parts.push(
      ...id.split('.').map((w) => (keep || NO_PLURAL.has(w) ? w : toPlural(w))),
    );
  }

  const resource = parts.length > 0 ? parts.join('.') : 'root';
  return rpcVerb ? { resource, rpcVerb } : { resource };
}
