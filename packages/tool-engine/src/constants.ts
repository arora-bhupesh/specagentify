/** Version of the MCP Tool Definition Specification this package implements. */
export const TOOL_DEFINITION_SPEC_VERSION = '2.0.0';

/** Max MCP tool name length (host/client limits). */
export const MCP_TOOL_NAME_MAX_LEN = 64;

/** Max stored description length (before wire prefixes/suffixes). */
export const MAX_DESCRIPTION = 1024;

/** Max wire description body (before safety/deprecated/policy affixes). */
export const MCP_WIRE_DESCRIPTION_BODY_MAX = 200;

/** Max policy block appended to a wire description. */
export const MAX_POLICY_BLOCK_PER_TOOL = 1000;

/** Hard limits: exceeding them yields diagnostics, never crashes. */
export const LIMITS = {
  maxOperations: 2000,
  maxSchemaDepth: 32,
  /**
   * Nodes visited per schema walk. Dereferenced documents share objects, so a
   * schema whose branches keep converging on the same `$ref` targets
   * explodes exponentially; the walk truncates instead.
   */
  maxSchemaNodes: 20_000,
  maxPropertiesPerObject: 500,
  maxArgNameLength: 64,
  maxTextLength: 2000,
  maxTitleLength: 200,
} as const;

/** Keys that must never be copied from untrusted documents. */
export const DANGEROUS_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export const HTTP_METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
] as const;

/** Sort order for methods within one path (deterministic output). */
export const METHOD_ORDER: Readonly<Record<string, number>> = {
  GET: 0,
  HEAD: 1,
  OPTIONS: 2,
  POST: 3,
  PUT: 4,
  PATCH: 5,
  DELETE: 6,
};

export const SYSTEM_GENERATED_FIELDS: ReadonlySet<string> = new Set([
  'id',
  'createdAt',
  'created_at',
  'createdDate',
  'updatedAt',
  'updated_at',
  'updatedDate',
  'modifiedAt',
  'modified_at',
  'modifiedDate',
  'deletedAt',
  'deleted_at',
]);
