import type { JsonSchemaObject } from '@specagentify/tool-engine';
import type { RegisteredTool } from '../mcp/tool-registry.cache';

/** What the runner and the scorer need to know about a served tool. */
export interface EvalTool {
  id: string;
  name: string;
  description: string;
  inputSchema: JsonSchemaObject;
  outputSchema?: JsonSchemaObject;
  /** The read-only hint agents see, which the project can correct. */
  changesData: boolean;
  /** Deletes, and tools the project marked as needing confirmation. */
  destructive: boolean;
  /** GET, HEAD or OPTIONS without confirmation: all a live run may call. */
  mayRunLive: boolean;
  /** A list or search whose filters are all optional. */
  filterable: boolean;
}

export function toEvalTool(tool: RegisteredTool): EvalTool {
  const { name, description, inputSchema, outputSchema, annotations } = tool.wire;
  const { safety } = tool.wire._meta.specagentify as {
    safety?: { operation?: string; requiresConfirmation?: boolean };
  };
  const schema = inputSchema as { properties?: object; required?: string[] };
  const isList = safety?.operation === 'list' || safety?.operation === 'search';
  return {
    id: tool.id,
    name,
    description,
    inputSchema,
    ...(outputSchema ? { outputSchema } : {}),
    changesData: !annotations.readOnlyHint,
    destructive: annotations.destructiveHint === true,
    mayRunLive: tool.readOnly && safety?.requiresConfirmation !== true,
    filterable:
      isList &&
      Object.keys(schema.properties ?? {}).length > 0 &&
      (schema.required ?? []).length === 0,
  };
}
