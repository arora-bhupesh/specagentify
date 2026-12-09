import { sha256Hex, stableStringify } from '../util/json';

/**
 * D18: hash of the client-visible tool definition (name, description,
 * schemas, annotations). Clients can detect changed definitions.
 */
export function definitionHash(def: {
  name: string;
  description: string;
  inputSchema: unknown;
  outputSchema?: unknown;
  annotations?: unknown;
}): string {
  return sha256Hex(
    stableStringify({
      name: def.name,
      description: def.description,
      inputSchema: def.inputSchema,
      outputSchema: def.outputSchema ?? null,
      annotations: def.annotations ?? null,
    }),
  );
}
