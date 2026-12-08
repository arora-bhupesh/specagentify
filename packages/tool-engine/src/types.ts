export type JsonObject = Record<string, unknown>;

/** JSON Schema node (any draft used by OAS 3.0 / 3.1 / Swagger 2). */
export type JsonSchemaObject = Record<string, unknown>;

/**
 * Minimal structural view of an already-dereferenced OpenAPI 3.x / Swagger 2
 * document. The engine tolerates anything else and reports diagnostics.
 */
export interface OpenApiDocument {
  openapi?: string;
  swagger?: string;
  info?: JsonObject;
  /** Swagger 2 global media types. */
  consumes?: string[];
  produces?: string[];
  paths?: Record<string, unknown>;
  [key: string]: unknown;
}

export type HttpMethod =
  'GET' | 'PUT' | 'POST' | 'DELETE' | 'OPTIONS' | 'HEAD' | 'PATCH';

/** Canonical semantic operation (tool name action + safety). */
export type ToolOperation =
  'list' | 'get' | 'create' | 'update' | 'delete' | 'search' | 'invoke';

export interface ToolSafety {
  readOnly: boolean;
  operation?: ToolOperation;
  idempotent?: boolean;
  maxResults?: number;
  allowedOperations?: string[];
  requiresConfirmation?: boolean;
}

export interface StructuredDescription {
  action: ToolOperation;
  resource: string;
  context: string;
  constraints: string[];
  /** Domain verb for RPC-style operations (`cancel`, `refund`, …). */
  verb?: string;
}

export type ArgStyle =
  'form' | 'simple' | 'spaceDelimited' | 'pipeDelimited' | 'deepObject';

export type BodyContentType =
  'application/json' | 'application/x-www-form-urlencoded' | 'multipart/form-data';

/** How one MCP argument maps back into the HTTP request (D6). */
export type ArgBinding =
  | {
      arg: string;
      in: 'path' | 'query' | 'header';
      /** Original parameter name on the wire. */
      name: string;
      style?: ArgStyle;
      explode?: boolean;
      required?: boolean;
    }
  | {
      arg: string;
      in: 'body';
      /** RFC 6901 pointer into the body; "" means the whole body. */
      pointer: string;
      contentType: BodyContentType;
      required?: boolean;
      /** Set when the operation's request body itself is required (an empty `{}` is sent if no field is given). */
      bodyRequired?: true;
    };

export type DiagnosticSeverity = 'info' | 'warning' | 'error';

export interface Diagnostic {
  code: string;
  severity: DiagnosticSeverity;
  message: string;
  sourceOperationRef?: string;
  path?: string;
}

export interface PaginationHint {
  style: 'offset' | 'cursor' | 'page' | 'unknown';
  limitParam?: string;
  offsetParam?: string;
  pageParam?: string;
  cursorParam?: string;
  defaultLimit?: number;
  maxLimit?: number;
  guidance?: string;
}

/** OpenAPI `x-*` extensions plus platform metadata. */
export interface ToolMetadata {
  examples: Array<{ input?: JsonObject; output?: JsonObject; description?: string }>;
  pagination?: PaginationHint;
  [key: string]: unknown;
}

export type OutputWrap = 'items' | 'result';

export interface GeneratedTool {
  /** Stable match key, e.g. `GET /pets/{petId}`. */
  sourceOperationRef: string;
  operationId?: string;
  /** Dot notation, e.g. `petstore.pets.get`. */
  canonicalName: string;
  /** MCP host-safe name `[A-Za-z0-9_]{1,64}`, unique within the project. */
  wireName: string;
  method: HttpMethod;
  canonicalPath: string;
  inputSchema: JsonSchemaObject;
  mcpInputSchema: JsonSchemaObject;
  outputSchema?: JsonSchemaObject;
  mcpOutputSchema?: JsonSchemaObject;
  /** Set when `mcpOutputSchema` wraps a non-object root. */
  outputWrap?: OutputWrap;
  argMap: ArgBinding[];
  structuredDescription: StructuredDescription;
  description: string;
  safety: ToolSafety;
  intent: string;
  tags: string[];
  deprecated: boolean;
  metadata: ToolMetadata;
  /** False when the tool cannot be executed as specified (e.g. multipart). */
  suggestEnabled: boolean;
  /** sha256 of the normalised operation (S05 diff, S15 skip). */
  contentHash: string;
}

export interface GenerateToolsOptions {
  projectSlug: string;
  includeProjectPrefix: boolean;
  /** Collapse `oneOf`/`anyOf` of object branches into one object (LLM mode). */
  simplifyUnions?: boolean;
}

export interface GenerateToolsResult {
  tools: GeneratedTool[];
  diagnostics: Diagnostic[];
}

export interface HttpRequestPlan {
  method: HttpMethod;
  url: string;
  headers: Record<string, string>;
  body?:
    | { contentType: 'application/json'; json: unknown }
    | { contentType: 'application/x-www-form-urlencoded'; form: string };
}

/** The slice of a tool needed to build an HTTP request. */
export interface RequestableTool {
  method: HttpMethod;
  canonicalPath: string;
  argMap: ArgBinding[];
}
