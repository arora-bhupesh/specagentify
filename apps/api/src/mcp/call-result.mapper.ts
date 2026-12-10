import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  type ExecutionErrorCode,
  executionErrorCatalogue,
  type ExecutionResult,
} from '@specagentify/shared';

/** Codes only the MCP layer produces (the executor succeeded). */
export type McpResultCode = 'OUTPUT_SCHEMA_MISMATCH' | 'RESULT_TOO_LARGE';

const mcpCatalogue: Record<McpResultCode, { message: string; hint: string }> = {
  OUTPUT_SCHEMA_MISMATCH: {
    message:
      'The call succeeded, but the API’s response doesn’t match this tool’s output schema',
    hint:
      'The call was made: don’t repeat it if it changes data. The response is ' +
      'included below as text. Ask the project owner to fix the tool’s output schema.',
  },
  RESULT_TOO_LARGE: {
    message: 'The call succeeded, but the result is too large to return',
    hint: 'Narrow the request with this tool’s filter or pagination arguments.',
  },
};

const BODY_PREVIEW_CHARS = 2_000;

/** Cuts at a code-point boundary (never half a surrogate pair). */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

export function truncateWithNotice(
  text: string,
  max: number,
): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  return {
    text:
      `${cutText(text, max)}\n\n[Truncated: showing the first ${max} of ${text.length} ` +
      'characters. Narrow the request with this tool’s filter or pagination arguments.]',
    truncated: true,
  };
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value ?? null, null, 2);
}

function meta(
  invocationId: string | undefined,
  code?: string,
): CallToolResult['_meta'] {
  const specagentify = {
    ...(invocationId ? { invocationId } : {}),
    ...(code ? { errorCode: code } : {}),
  };
  return Object.keys(specagentify).length > 0 ? { specagentify } : undefined;
}

export interface ErrorResultInput {
  code: ExecutionErrorCode | McpResultCode;
  message?: string;
  details?: Record<string, unknown>;
  invocationId?: string;
  /** Extra text after the hint (a response preview). */
  body?: string;
}

/** `isError` result: "CODE: message", the hint, then specifics. */
export function errorResult(input: ErrorResultInput, maxChars: number): CallToolResult {
  const entry =
    input.code in mcpCatalogue
      ? mcpCatalogue[input.code as McpResultCode]
      : executionErrorCatalogue[input.code as ExecutionErrorCode];
  const lines = [
    `${input.code}: ${input.message ?? entry.message}`,
    `Hint: ${entry.hint}`,
  ];
  const details = input.details ?? {};
  const issues = details.issues;
  if (Array.isArray(issues)) {
    for (const issue of issues as Array<{ path?: unknown; message?: unknown }>) {
      lines.push(
        `- ${String(issue.path ?? '/')}: ${String(issue.message ?? 'invalid')}`,
      );
    }
  }
  if (typeof details.required === 'string') {
    lines.push(`Required capability: ${details.required}`);
  }
  if (typeof details.retryAfterMs === 'number') {
    lines.push(`Retry after ${Math.max(1, Math.ceil(details.retryAfterMs / 1000))} s.`);
  }
  if (details.bodyPreview !== undefined) {
    lines.push(
      `Response body: ${cutText(textOf(details.bodyPreview), BODY_PREVIEW_CHARS)}`,
    );
  }
  if (input.body !== undefined) lines.push('', input.body);
  const _meta = meta(input.invocationId, input.code);
  return {
    isError: true,
    content: [
      { type: 'text', text: truncateWithNotice(lines.join('\n'), maxChars).text },
    ],
    ...(_meta ? { _meta } : {}),
  };
}

export interface MapOptions {
  maxChars: number;
  /**
   * Set when the tool advertises an output schema: validates
   * `structuredContent` with the same validator MCP clients use.
   */
  validateOutput?: (value: unknown) => boolean;
}

/** Executor result → MCP `tools/call` result (D5, W7). */
export function toCallToolResult(
  result: ExecutionResult,
  options: MapOptions,
): CallToolResult {
  const { maxChars, validateOutput } = options;
  if (!result.ok || result.error) {
    const error = result.error ?? {
      code: 'UPSTREAM_HTTP_ERROR' as const,
      message: 'The call failed',
    };
    return errorResult(
      {
        code: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
        invocationId: result.invocationId,
      },
      maxChars,
    );
  }

  const status = result.http?.status;
  const _meta = meta(result.invocationId);
  if (validateOutput) {
    const structured = result.structuredContent;
    const asText = textOf(structured ?? result.output);
    if (structured === undefined || !validateOutput(structured)) {
      return errorResult(
        {
          code: 'OUTPUT_SCHEMA_MISMATCH',
          ...(status !== undefined
            ? {
                message:
                  `The call succeeded (HTTP ${status}), but the API’s response ` +
                  'doesn’t match this tool’s output schema',
              }
            : {}),
          invocationId: result.invocationId,
          body: textOf(result.output),
        },
        maxChars,
      );
    }
    if (asText.length > maxChars) {
      return errorResult(
        {
          code: 'RESULT_TOO_LARGE',
          invocationId: result.invocationId,
          body: cutText(asText, Math.max(0, maxChars - 1_000)),
        },
        maxChars,
      );
    }
    return {
      content: [{ type: 'text', text: asText }],
      structuredContent: structured,
      ...(_meta ? { _meta } : {}),
    };
  }

  const text =
    result.output === undefined || result.output === null
      ? `The call succeeded${status !== undefined ? ` (HTTP ${status})` : ''} with no content.`
      : textOf(result.output);
  return {
    content: [{ type: 'text', text: truncateWithNotice(text, maxChars).text }],
    ...(_meta ? { _meta } : {}),
  };
}
