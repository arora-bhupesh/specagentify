import { cutText } from './call-result.mapper';

/** Fits the worst case: description, toolset instructions and the policies block (S13). */
export const MAX_INSTRUCTIONS = 8_000;

export interface InstructionsInput {
  projectName: string;
  projectDescription: string | null;
  capabilities: readonly string[];
  /** Workspace/project guidance, already capped by the policy resolver (S13). */
  policies?: string;
  /** The toolset this endpoint serves (S20). */
  toolset?: { name: string; instructions: string | null };
}

/** The MCP `instructions` sent on `initialize`: what this server is for. */
export function buildInstructions(input: InstructionsInput): string {
  const read = input.capabilities.includes('mcp:tools:call:read');
  const write = input.capabilities.includes('mcp:tools:call:write');
  const access =
    read && write
      ? 'This API key can call read-only tools and tools that change data.'
      : read
        ? 'This API key can only call read-only tools; tools that change data are not listed.'
        : write
          ? 'This API key can only call tools that change data; read-only tools are not listed.'
          : 'This API key cannot call tools.';
  const toolset = input.toolset;
  const parts = [
    toolset
      ? `Tools for the "${input.projectName}" API: the "${toolset.name}" toolset, a curated subset.`
      : `Tools for the "${input.projectName}" API.`,
    input.projectDescription?.trim(),
    'Each tool calls one API operation. Read-only tools are annotated readOnlyHint; ' +
      'tools that change data carry destructiveHint/idempotentHint and a safety note ' +
      'at the start of their description. Check a tool’s description and argument ' +
      'descriptions before calling it, and prefer filters or pagination arguments ' +
      'over fetching everything.',
    access,
    'Failed calls return isError with a code, a message and a hint on how to fix the call.',
    toolset?.instructions?.trim()
      ? `--- Toolset: ${toolset.name} ---\n${toolset.instructions.trim()}`
      : undefined,
    input.policies?.trim() ? `--- Policies ---\n${input.policies.trim()}` : undefined,
  ].filter((part): part is string => !!part);
  const text = parts.join('\n\n');
  return text.length > MAX_INSTRUCTIONS
    ? `${cutText(text, MAX_INSTRUCTIONS - 1)}…`
    : text;
}
