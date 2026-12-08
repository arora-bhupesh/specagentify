import type { HttpMethod, ToolOperation } from '../types';

function idTokens(operationId: string): string[] {
  return operationId
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Semantic action for tool naming (never the raw HTTP verb).
 * RPC verbs are handled by the caller (see `analyzePath`).
 */
export function deriveAction(
  method: HttpMethod,
  canonicalPath: string,
  operationId?: string,
): ToolOperation {
  if (method === 'GET' && operationId) {
    const tokens = idTokens(operationId);
    if (tokens.includes('search') || tokens.includes('find')) return 'search';
  }
  // A single resource is addressed when the path ends in a template;
  // `/users/{id}/orders` is a collection (v1 mislabelled it `get`).
  const addressesOne = /\}\/?$/.test(canonicalPath);
  switch (method) {
    case 'GET':
    case 'HEAD':
    case 'OPTIONS':
      return addressesOne ? 'get' : 'list';
    case 'POST':
      // POST /pets creates; POST /pets/{id} updates (form-style update).
      return addressesOne ? 'update' : 'create';
    case 'PUT':
    case 'PATCH':
      return 'update';
    case 'DELETE':
      return 'delete';
  }
}
