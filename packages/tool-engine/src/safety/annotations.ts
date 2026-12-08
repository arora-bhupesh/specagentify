import type { ToolSafety } from '../types';

export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint: boolean;
}

/**
 * Maps `safety` to MCP tool annotations (client hints, not a security
 * boundary — authorization is enforced server-side).
 */
export function toMcpAnnotations(safety: ToolSafety): McpToolAnnotations {
  const annotations: McpToolAnnotations = {
    readOnlyHint: safety.readOnly,
    openWorldHint: true,
  };
  if (!safety.readOnly) {
    annotations.destructiveHint =
      safety.operation === 'delete' || safety.requiresConfirmation === true;
  }
  if (typeof safety.idempotent === 'boolean')
    annotations.idempotentHint = safety.idempotent;
  return annotations;
}

/** `[Read-only; max ~N results] ` / `[Read-only] ` / `[Mutating] `. */
export function formatSafetyPrefix(safety: ToolSafety): string {
  if (safety.readOnly) {
    return typeof safety.maxResults === 'number'
      ? `[Read-only; max ~${safety.maxResults} results] `
      : '[Read-only] ';
  }
  return '[Mutating] ';
}
