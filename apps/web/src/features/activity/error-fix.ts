import type { ExecutionErrorCode } from '@specagentify/shared';

/** Where in the app a failed call can be fixed, by error code. */
export function fixLinkFor(
  code: string | null,
  projectSlug: string,
  toolId: string | null,
): { to: string; label: string } | null {
  const project = `/projects/${projectSlug}`;
  switch (code as ExecutionErrorCode | null) {
    case 'CREDENTIAL_UNAVAILABLE':
    case 'UPSTREAM_AUTH_NOT_CONNECTED':
    case 'UPSTREAM_AUTH_UNAVAILABLE':
      return { to: `${project}/credentials`, label: 'Open credentials' };
    case 'NO_ENVIRONMENT':
    case 'ENVIRONMENT_NOT_ALLOWED':
    case 'OUTBOUND_BLOCKED':
    case 'UPSTREAM_UNREACHABLE':
      return { to: `${project}/settings#environments`, label: 'Open environments' };
    case 'SCOPE_INSUFFICIENT':
      return { to: '/api-keys', label: 'Open API keys' };
    case 'TOOL_DISABLED':
    case 'TOOL_SCHEMA_INVALID':
    case 'TOOL_MISCONFIGURED':
    case 'ARGS_INVALID':
      return toolId
        ? { to: `${project}/tools/${toolId}`, label: 'Open the tool' }
        : null;
    case 'UPSTREAM_TIMEOUT':
    case 'RATE_LIMITED':
      return { to: `${project}/settings`, label: 'Open project settings' };
    default:
      return null;
  }
}
