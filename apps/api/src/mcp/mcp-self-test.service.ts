import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import type {
  McpConnectionTestFailure,
  McpConnectionTestResult,
} from '@specagentify/shared';
import {
  type ApiKeyFailure,
  ApiKeyAuthService,
  ApiKeyRejected,
} from '../api-keys/api-key-auth.service';
import type { WorkspaceContext } from '../authz/workspace-context';
import { type AppEnv, resolvePublicApiUrl } from '../config/env';
import { AppException } from '../common/errors/app-exception';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';

const TIMEOUT_MS = 10_000;
const MAX_PAGES = 10;

const KEY_FAILURES: Record<ApiKeyFailure, McpConnectionTestFailure> = {
  MISSING: 'KEY_INVALID',
  MALFORMED: 'KEY_INVALID',
  WRONG_MODE: 'KEY_INVALID',
  UNKNOWN: 'KEY_INVALID',
  PEPPER_VERSION: 'KEY_INVALID',
  WRONG_SECRET: 'KEY_INVALID',
  REVOKED: 'KEY_REVOKED',
  EXPIRED: 'KEY_EXPIRED',
  CREATOR_LOST_ACCESS: 'KEY_UNUSABLE',
  NO_LIVE_PROJECTS: 'KEY_UNUSABLE',
};

export const FAILURE_MESSAGES: Record<McpConnectionTestFailure, string> = {
  KEY_INVALID: 'This isn’t a valid API key. Check that you copied all of it.',
  KEY_REVOKED: 'This key was revoked. Create a new one.',
  KEY_EXPIRED: 'This key has expired. Create a new one.',
  KEY_UNUSABLE:
    'This key no longer works: its creator lost access, or all of its projects were deleted.',
  KEY_NOT_FOR_PROJECT: 'This key can’t reach this project. Edit the key to add it.',
  KEY_NOT_FOR_TOOLSET:
    'This key is limited to other toolsets of this project. Pick its toolset or edit the key.',
  MISSING_CAPABILITY: 'This key can’t list tools. Edit the key to allow it.',
  UNREACHABLE:
    'The MCP endpoint didn’t answer. Check that PUBLIC_API_URL points at this server.',
  PROTOCOL_ERROR: 'The MCP endpoint answered, but not as expected.',
};

const fail = (
  code: McpConnectionTestFailure,
  detail?: string,
): McpConnectionTestResult => ({
  ok: false,
  code,
  message: detail ? `${FAILURE_MESSAGES[code]} (${detail})` : FAILURE_MESSAGES[code],
});

/**
 * "Test connection" on the Connect page (S16): checks the key against the
 * project with readable reasons, then runs `initialize` + `tools/list`
 * against this server's own public MCP URL, exactly like a client would. The
 * target comes from configuration only, never from the request.
 */
@Injectable()
export class McpSelfTestService {
  private readonly logger = new Logger(McpSelfTestService.name);

  constructor(
    private readonly access: ProjectAccessService,
    private readonly apiKeys: ApiKeyAuthService,
    private readonly config: ConfigService<AppEnv, true>,
    private readonly prisma: PrismaService,
  ) {}

  async test(
    context: WorkspaceContext,
    slug: string,
    apiKey: string,
    toolsetSlug?: string,
  ): Promise<McpConnectionTestResult> {
    const project = await this.access.requireProject(context, slug);
    const toolset = toolsetSlug
      ? await this.prisma.toolset.findFirst({
          where: {
            workspaceId: context.workspaceId,
            projectId: project.id,
            slug: toolsetSlug,
          },
          select: { id: true, slug: true },
        })
      : null;
    if (toolsetSlug && !toolset) {
      throw new AppException('NOT_FOUND', { message: 'Toolset not found' });
    }
    let principal;
    try {
      principal = await this.apiKeys.authenticate(`Bearer ${apiKey}`, null);
    } catch (error) {
      if (error instanceof ApiKeyRejected) return fail(KEY_FAILURES[error.reason]);
      throw error;
    }
    // Same answer for another workspace's key: don't reveal that it exists.
    const scope =
      principal.workspaceId === context.workspaceId
        ? principal.projects.find((p) => p.projectId === project.id)
        : undefined;
    if (!scope) return fail('KEY_NOT_FOR_PROJECT');
    // Mirrors McpGuard: a key limited to toolsets reaches only those.
    if (
      scope.toolsetIds !== null &&
      (!toolset || !scope.toolsetIds.includes(toolset.id))
    ) {
      return fail('KEY_NOT_FOR_TOOLSET');
    }
    if (!principal.capabilities.includes('mcp:tools:list')) {
      return fail('MISSING_CAPABILITY');
    }
    return this.roundTrip(
      toolset
        ? `${encodeURIComponent(project.slug)}/${encodeURIComponent(toolset.slug)}`
        : encodeURIComponent(project.slug),
      apiKey,
    );
  }

  /** `path`: the URI-encoded `/mcp/` suffix (project, or project/toolset). */
  private async roundTrip(
    path: string,
    apiKey: string,
  ): Promise<McpConnectionTestResult> {
    const base = resolvePublicApiUrl({
      PUBLIC_API_URL: this.config.get('PUBLIC_API_URL', { infer: true }),
      PORT: this.config.get('PORT', { infer: true }),
    });
    const url = new URL(`${base}/mcp/${path}`);
    const started = performance.now();
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const transport = new StreamableHTTPClientTransport(url, {
      // Never replay the key to a redirect target.
      requestInit: {
        headers: { Authorization: `Bearer ${apiKey}` },
        redirect: 'error',
        signal,
      },
    });
    const client = new Client({
      name: 'specagentify-connection-test',
      version: '1.0.0',
    });
    try {
      await client.connect(transport, { signal, timeout: TIMEOUT_MS });
      let toolCount = 0;
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const result = await client.listTools(cursor ? { cursor } : {}, {
          signal,
          timeout: TIMEOUT_MS,
        });
        toolCount += result.tools.length;
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      return {
        ok: true,
        toolCount,
        serverName: client.getServerVersion()?.name ?? 'unknown',
        protocolVersion: transport.protocolVersion ?? 'unknown',
        durationMs: Math.round(performance.now() - started),
      };
    } catch (error) {
      return this.classify(error);
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  private classify(error: unknown): McpConnectionTestResult {
    if (error instanceof McpError && error.code !== ErrorCode.RequestTimeout) {
      return fail('PROTOCOL_ERROR', error.message.slice(0, 200));
    }
    if (error instanceof StreamableHTTPError && error.code !== undefined) {
      return fail('PROTOCOL_ERROR', `HTTP ${error.code}`);
    }
    // Network errors, DNS failures and timeouts: the URL is wrong or down.
    this.logger.warn(
      `MCP connection test could not reach the endpoint: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return fail('UNREACHABLE');
  }
}
