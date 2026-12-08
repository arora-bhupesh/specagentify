import type { HttpMethod, ToolOperation, ToolSafety } from '../types';

/** RPC verbs that change state in ways a user should confirm. */
const DESTRUCTIVE_VERBS = new Set([
  'cancel',
  'refund',
  'revoke',
  'archive',
  'deactivate',
  'disable',
  'terminate',
]);

const READ_METHODS = new Set<HttpMethod>(['GET', 'HEAD', 'OPTIONS']);

function idempotentFor(method: HttpMethod): boolean {
  return READ_METHODS.has(method) || method === 'PUT' || method === 'DELETE';
}

export function deriveToolSafety(
  method: HttpMethod,
  action: ToolOperation,
  opts?: { rpcVerb?: string; maxResults?: number },
): ToolSafety {
  const readOnly = READ_METHODS.has(method);
  const rpcVerb = opts?.rpcVerb;
  const operation: ToolOperation = rpcVerb ? 'invoke' : action;

  const safety: ToolSafety = {
    readOnly,
    operation,
    idempotent: rpcVerb ? false : idempotentFor(method),
    requiresConfirmation: rpcVerb
      ? DESTRUCTIVE_VERBS.has(rpcVerb)
      : operation === 'delete',
  };
  if (readOnly && (operation === 'list' || operation === 'search')) {
    safety.maxResults = opts?.maxResults ?? 100;
  }
  safety.allowedOperations = readOnly ? ['http:read'] : ['http:write'];
  return safety;
}
