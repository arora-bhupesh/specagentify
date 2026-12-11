import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@specagentify/database';
import {
  type ExecutionErrorCode,
  executionErrorCatalogue,
  type ExecutionResult,
  projectSettingsSchema,
  type ToolOverrides,
} from '@specagentify/shared';
import {
  buildHttpRequest,
  type HttpRequestPlan,
  shapeOutput,
  ToolArgumentError,
} from '@specagentify/tool-engine';
import type { Principal } from '../auth/principal';
import { AppException } from '../common/errors/app-exception';
import { findOutboundError } from '../common/net/outbound-error';
import { FixedWindowLimiter } from '../common/rate-limiter';
import { SafeHttpClient, type SafeResponse } from '../common/net/safe-http-client';
import { scrubSecrets, SENSITIVE_KEY } from '../common/redaction';
import { policyRecordSelect } from '../policies/policy-records';
import { blockedMessage, evaluateGuardrails } from '../policies/policy-resolver';
import { PrismaService } from '../prisma/prisma.service';
import { effectiveTool } from '../tools/effective';
import {
  AuthResolver,
  type ResolvedCredential,
} from '../upstream-auth/auth-resolver.service';
import { applyCredential, redactedRequest } from './credential-merge';
import { chooseEnvironment, type EnvironmentChoice } from './environment';
import { InvocationRecorder } from './invocation-recorder.service';
import {
  Bulkhead,
  CircuitBreaker,
  isRetryableStatus,
  MAX_RETRIES,
  parseRetryAfter,
  RETRYABLE_METHODS,
  retryDelay,
} from './resilience';
import {
  DecompressedTooLargeError,
  MAX_RESPONSE_BYTES,
  outputOf,
  type ParsedBody,
  parseBody,
  previewOf,
} from './response-parser';
import { SchemaValidator } from './schema-validator';

/** In-flight calls one API key may have across all its projects. */
const MAX_CONCURRENT_CALLS_PER_KEY = 10;

/** Methods treated as read-only (the rule the UI shows, not an overridable hint). */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export type ExecutionCall = {
  caller: 'console' | 'mcp';
  principal: Principal;
  workspaceId: string;
  projectId: string;
  toolId: string;
  /** The toolset endpoint the call came through (MCP only; guardrail targeting). */
  toolsetId?: string;
  args: unknown;
  environmentId?: string;
  /** Console: the person confirmed a call that changes data. */
  confirmed?: boolean;
  requestId?: string;
};

type Failure = {
  code: ExecutionErrorCode;
  message?: string;
  details?: Record<string, unknown>;
};

type Outcome = {
  failure?: Failure;
  output?: unknown;
  structuredContent?: Record<string, unknown>;
  httpStatus?: number;
  upstreamMs?: number;
  request?: ExecutionResult['request'];
  environment?: EnvironmentChoice;
};

const fail = (
  code: ExecutionErrorCode,
  extra: Omit<Failure, 'code'> = {},
): Outcome => ({
  failure: { code, ...extra },
});

const toolSelect = {
  id: true,
  canonicalName: true,
  wireName: true,
  method: true,
  enabled: true,
  removedFromSpecAt: true,
  version: true,
  base: true,
  enrichment: true,
  overrides: true,
} satisfies Prisma.ToolSelect;

/**
 * Runs one tool call end to end (S09): validate → environment → request →
 * credentials → send (bounded, retried when safe) → parse → shape → record.
 * Every tool-level outcome is a RESULT; only "can't address this tool"
 * throws.
 */
@Injectable()
export class ExecutionService {
  private readonly logger = new Logger(ExecutionService.name);
  private readonly validator = new SchemaValidator();
  private readonly breaker = new CircuitBreaker();
  private readonly bulkhead = new Bulkhead();
  /** `max_calls_per_minute` guardrails (S13), per API instance. */
  private readonly policyLimiter = new FixedWindowLimiter();

  constructor(
    private readonly prisma: PrismaService,
    private readonly http: SafeHttpClient,
    private readonly auth: AuthResolver,
    private readonly recorder: InvocationRecorder,
  ) {}

  async execute(call: ExecutionCall): Promise<ExecutionResult> {
    const started = Date.now();
    const invocationId = randomUUID();
    this.assertCallerScope(call);

    const project = await this.prisma.project.findFirst({
      where: { id: call.projectId, workspaceId: call.workspaceId, deletedAt: null },
      select: {
        id: true,
        settings: true,
        environments: {
          select: { id: true, name: true, baseUrl: true, isDefault: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    const tool = project
      ? await this.prisma.tool.findFirst({
          where: {
            id: call.toolId,
            workspaceId: call.workspaceId,
            projectId: project.id,
          },
          select: toolSelect,
        })
      : null;
    if (!project || !tool)
      throw new AppException('NOT_FOUND', { message: 'Tool not found' });
    const settings = projectSettingsSchema.safeParse(project.settings ?? {});
    const projectSettings = settings.success
      ? settings.data
      : projectSettingsSchema.parse({});
    const { requestTimeoutMs, maxConcurrentCalls } = projectSettings;

    let credential: ResolvedCredential | null = null;
    let outcome: Outcome;
    const release = this.acquire(call.principal, project.id, maxConcurrentCalls);
    if (!release) {
      outcome = fail('RATE_LIMITED', { details: { retryAfterMs: 1_000 } });
    } else {
      try {
        outcome = await this.run(
          call,
          tool,
          project.environments,
          requestTimeoutMs,
          (c) => {
            credential = c;
          },
        );
      } finally {
        release();
      }
    }

    const secrets: string[] = (credential as ResolvedCredential | null)?.secrets ?? [];
    const scrub = <T>(value: T): T =>
      secrets.length === 0 || value === undefined
        ? value
        : (JSON.parse(scrubSecrets(JSON.stringify(value), secrets)) as T);
    const output = scrub(outcome.output);
    const failure = outcome.failure ? scrub(outcome.failure) : undefined;
    const durationMs = Date.now() - started;
    const result: ExecutionResult = {
      ok: !failure,
      invocationId,
      durationMs,
      ...(output !== undefined ? { output } : {}),
      ...(outcome.structuredContent && !failure
        ? { structuredContent: scrub(outcome.structuredContent) }
        : {}),
      ...(failure
        ? {
            error: {
              code: failure.code,
              message: failure.message ?? executionErrorCatalogue[failure.code].message,
              ...(failure.details ? { details: failure.details } : {}),
            },
          }
        : {}),
      ...(outcome.httpStatus !== undefined
        ? {
            http: {
              status: outcome.httpStatus,
              durationMs: outcome.upstreamMs ?? durationMs,
            },
          }
        : {}),
      ...(outcome.request ? { request: scrub(outcome.request) } : {}),
      ...(outcome.environment
        ? {
            environment: { id: outcome.environment.id, name: outcome.environment.name },
          }
        : {}),
    };

    await this.recorder.record(
      {
        id: invocationId,
        workspaceId: call.workspaceId,
        projectId: project.id,
        toolId: tool.id,
        toolNameSnapshot: tool.wireName,
        caller: call.caller === 'mcp' ? 'MCP' : 'CONSOLE',
        apiKeyId: call.principal.kind === 'apiKey' ? call.principal.keyId : null,
        userId: call.principal.kind === 'user' ? call.principal.userId : null,
        environmentId: outcome.environment?.id ?? null,
        environmentName: outcome.environment?.name ?? null,
        ok: result.ok,
        errorCode: failure?.code ?? null,
        errorMessage: result.error?.message ?? null,
        httpStatus: outcome.httpStatus ?? null,
        durationMs,
        upstreamMs: outcome.upstreamMs ?? null,
        requestId: call.requestId ?? null,
      },
      {
        settings: projectSettings,
        args: call.args,
        output: failure ? (failure.details ?? null) : (output ?? null),
        secrets,
        credentialNames: credentialNames(credential as ResolvedCredential | null),
      },
    );
    this.logger.log(
      `tool call ${tool.wireName}: ${result.ok ? 'ok' : failure?.code} ` +
        `(${outcome.httpStatus ?? '-'}, ${durationMs} ms)`,
    );
    return result;
  }

  /** Project slot, plus (for API keys) a per-key slot (S11); undefined when full. */
  private acquire(
    principal: Principal,
    projectId: string,
    maxConcurrentCalls: number,
  ): (() => void) | undefined {
    const releaseProject = this.bulkhead.tryAcquire(
      `project:${projectId}`,
      maxConcurrentCalls,
    );
    if (!releaseProject || principal.kind !== 'apiKey') return releaseProject;
    const releaseKey = this.bulkhead.tryAcquire(
      `key:${principal.keyId}`,
      MAX_CONCURRENT_CALLS_PER_KEY,
    );
    if (!releaseKey) {
      releaseProject();
      return undefined;
    }
    return () => {
      releaseKey();
      releaseProject();
    };
  }

  /**
   * Loads the guardrails that can apply (no cache: a change applies at once)
   * and evaluates them. A query error throws, so nothing is sent (fail closed).
   */
  private async checkGuardrails(
    call: ExecutionCall,
    tool: { id: string; canonicalName: string; tags: string[]; readOnly: boolean },
  ): Promise<Outcome | undefined> {
    const policies = await this.prisma.policy.findMany({
      where: {
        workspaceId: call.workspaceId,
        kind: 'GUARDRAIL',
        enabled: true,
        OR: [
          { scope: 'ACCOUNT' },
          { scope: 'PROJECT', projectId: call.projectId },
          { scope: 'TOOL', projectId: call.projectId, toolId: tool.id },
        ],
      },
      select: policyRecordSelect,
    });
    if (policies.length === 0) return undefined;
    const evaluation = evaluateGuardrails(policies, {
      projectId: call.projectId,
      tool,
      apiKeyId: call.principal.kind === 'apiKey' ? call.principal.keyId : undefined,
      toolsetId: call.toolsetId,
    });
    if (evaluation.blockedBy) {
      const { policy, rule } = evaluation.blockedBy;
      if (rule === 'unreadable') {
        this.logger.warn(`policy ${policy.id} has an unreadable guardrail; blocking`);
      }
      return fail('POLICY_BLOCKED', {
        message: blockedMessage(policy),
        details: { policyId: policy.id, policy: policy.name, rule },
      });
    }
    for (const limit of evaluation.limits) {
      const retryAfterMs = this.policyLimiter.hit(
        `policy:${limit.policyId}:${tool.id}`,
        limit.limit,
      );
      if (retryAfterMs !== undefined) {
        return fail('POLICY_BLOCKED', {
          message: `Blocked by policy "${limit.name}": at most ${limit.limit} calls of this tool per minute`,
          details: {
            policyId: limit.policyId,
            policy: limit.name,
            rule: 'max_calls_per_minute',
            retryAfterMs,
          },
        });
      }
    }
    return undefined;
  }

  /** API keys only reach their own workspace and projects; system never calls tools. */
  private assertCallerScope(call: ExecutionCall): void {
    const { principal } = call;
    if (principal.kind === 'system') throw new AppException('FORBIDDEN');
    if (
      principal.kind === 'apiKey' &&
      (principal.workspaceId !== call.workspaceId ||
        !principal.projects.some((p) => p.projectId === call.projectId))
    ) {
      throw new AppException('NOT_FOUND', { message: 'Tool not found' });
    }
  }

  private async run(
    call: ExecutionCall,
    row: Prisma.ToolGetPayload<{ select: typeof toolSelect }>,
    environments: EnvironmentChoice[],
    timeoutMs: number,
    onCredential: (credential: ResolvedCredential | null) => void,
  ): Promise<Outcome> {
    if (!row.enabled || row.removedFromSpecAt) return fail('TOOL_DISABLED');
    const tool = effectiveTool(row, (row.overrides as ToolOverrides | null) ?? null);
    const method = tool.method.toUpperCase();
    const mutating = !READ_METHODS.has(method);

    // Who may run this tool.
    const { principal } = call;
    if (principal.kind === 'apiKey') {
      const needed = mutating ? 'mcp:tools:call:write' : 'mcp:tools:call:read';
      if (!principal.capabilities.includes(needed)) {
        return fail('SCOPE_INSUFFICIENT', { details: { required: needed } });
      }
    } else if ((mutating || tool.safety.requiresConfirmation) && !call.confirmed) {
      return fail('CONFIRMATION_REQUIRED', { details: { method } });
    }

    // Guardrails (S13): every call except a person's console call.
    if (!(call.caller === 'console' && principal.kind === 'user')) {
      const blocked = await this.checkGuardrails(call, {
        id: row.id,
        canonicalName: row.canonicalName,
        tags: [...(tool.tags ?? [])],
        readOnly: !mutating,
      });
      if (blocked) return blocked;
    }

    // Arguments.
    const validation = this.validator.validate(
      `${row.id}:${row.version}`,
      tool.mcpInputSchema,
      call.args,
    );
    if (!validation.ok) {
      return validation.reason === 'schema'
        ? fail('TOOL_SCHEMA_INVALID')
        : fail('ARGS_INVALID', { details: { issues: validation.issues } });
    }
    const args = call.args as Record<string, unknown>;

    // Environment.
    const pinned =
      principal.kind === 'apiKey'
        ? principal.projects.find((p) => p.projectId === call.projectId)?.environmentId
        : undefined;
    const decision = chooseEnvironment(environments, call.environmentId, pinned);
    if (!decision.ok) return fail(decision.code);
    const environment = decision.environment;

    // Request.
    let plan: HttpRequestPlan;
    try {
      plan = buildHttpRequest(tool, args, environment.baseUrl);
    } catch (error) {
      if (error instanceof ToolArgumentError) {
        return error.code === 'missing_required_arg' || error.code === 'invalid_arg'
          ? {
              environment,
              ...fail('ARGS_INVALID', {
                details: {
                  issues: [
                    { path: error.arg ? `/${error.arg}` : '/', message: error.message },
                  ],
                },
              }),
            }
          : {
              environment,
              ...fail('TOOL_MISCONFIGURED', { details: { reason: error.code } }),
            };
      }
      throw error;
    }

    // Credentials (fail closed).
    let credential: ResolvedCredential | null;
    try {
      credential = await this.auth.resolve({
        workspaceId: call.workspaceId,
        projectId: call.projectId,
        toolId: row.id,
        environmentId: environment.id,
      });
    } catch (error) {
      if (error instanceof AppException && error.code === 'CREDENTIAL_UNAVAILABLE') {
        return { environment, ...fail('CREDENTIAL_UNAVAILABLE') };
      }
      throw error;
    }
    onCredential(credential);
    const { url, headers } = applyCredential(plan, credential);
    let body: string | undefined;
    if (plan.body?.contentType === 'application/json') {
      body = JSON.stringify(plan.body.json);
      headers.set('content-type', 'application/json');
    } else if (plan.body) {
      body = plan.body.form;
      headers.set('content-type', 'application/x-www-form-urlencoded');
    }
    if (!headers.has('accept')) headers.set('accept', 'application/json, */*;q=0.8');
    headers.set('accept-encoding', 'gzip');
    const request = {
      ...redactedRequest(method, url, headers, credential, (name) =>
        SENSITIVE_KEY.test(name),
      ),
      ...(body !== undefined
        ? { body: body.length > 4096 ? `${body.slice(0, 4096)}…` : body }
        : {}),
    };

    // Send.
    let origin: string;
    try {
      origin = new URL(url).origin;
    } catch {
      return {
        environment,
        request,
        ...fail('TOOL_MISCONFIGURED', { details: { reason: 'invalid_url' } }),
      };
    }
    const breakerKey = `${call.projectId}|${origin}`;
    const openFor = this.breaker.check(breakerKey);
    if (openFor !== undefined) {
      return {
        environment,
        request,
        ...fail('UPSTREAM_UNAVAILABLE', { details: { retryAfterMs: openFor } }),
      };
    }
    const sent = await this.send(
      method,
      url,
      Object.fromEntries(headers),
      body,
      Object.keys(credential?.headers ?? {}),
      { workspaceId: call.workspaceId, projectId: call.projectId },
      timeoutMs,
    );
    if ('failure' in sent) {
      this.breaker.record(breakerKey, sent.tripsBreaker);
      return {
        environment,
        request,
        upstreamMs: sent.upstreamMs,
        ...fail(sent.failure),
      };
    }
    const { response, upstreamMs } = sent;
    this.breaker.record(breakerKey, [502, 503, 504].includes(response.status));

    // Parse and shape.
    let parsed: ParsedBody;
    try {
      parsed = parseBody(method, response.status, response.headers, response.body);
    } catch (error) {
      if (error instanceof DecompressedTooLargeError) {
        return {
          environment,
          request,
          httpStatus: response.status,
          upstreamMs,
          ...fail('RESPONSE_TOO_LARGE'),
        };
      }
      throw error;
    }
    const base = { environment, request, httpStatus: response.status, upstreamMs };
    if (response.status < 200 || response.status >= 300) {
      const preview = previewOf(parsed);
      return {
        ...base,
        ...fail('UPSTREAM_HTTP_ERROR', {
          message: `The API returned HTTP ${response.status}`,
          details: {
            status: response.status,
            ...(preview !== undefined ? { bodyPreview: preview } : {}),
          },
        }),
      };
    }
    const output = outputOf(parsed);
    const shaped =
      parsed.kind === 'json' ? shapeOutput(tool.outputWrap, parsed.value) : {};
    return {
      ...base,
      output,
      ...(shaped.structured ? { structuredContent: shaped.structured } : {}),
    };
  }

  /** One logical call: retried (safe methods only) within the overall deadline. */
  private async send(
    method: string,
    url: string,
    headers: Record<string, string>,
    body: string | undefined,
    sensitiveHeaders: string[],
    scope: { workspaceId: string; projectId: string },
    timeoutMs: number,
  ): Promise<
    | { response: SafeResponse; upstreamMs: number }
    | { failure: ExecutionErrorCode; tripsBreaker: boolean; upstreamMs: number }
  > {
    const started = Date.now();
    const deadline = started + timeoutMs;
    const retryable = RETRYABLE_METHODS.has(method);
    for (let attempt = 0; ; attempt++) {
      const remaining = deadline - Date.now();
      try {
        const response = await this.http.request({
          url,
          method: method as never,
          headers,
          ...(body !== undefined ? { body } : {}),
          egress: { purpose: 'tool.call', ...scope },
          sensitiveHeaders,
          timeoutMs: Math.max(1, remaining),
          maxResponseBytes: MAX_RESPONSE_BYTES,
        });
        if (retryable && attempt < MAX_RETRIES && isRetryableStatus(response.status)) {
          const wait = retryDelay(
            attempt + 1,
            parseRetryAfter(response.headers['retry-after']),
            deadline - Date.now(),
          );
          if (wait !== undefined) {
            await sleep(wait);
            continue;
          }
        }
        return { response, upstreamMs: Date.now() - started };
      } catch (error) {
        const outbound = findOutboundError(error);
        if (!outbound) throw error;
        const upstreamMs = Date.now() - started;
        switch (outbound.reason) {
          case 'TIMEOUT':
            return { failure: 'UPSTREAM_TIMEOUT', tripsBreaker: true, upstreamMs };
          case 'RESPONSE_TOO_LARGE':
            return { failure: 'RESPONSE_TOO_LARGE', tripsBreaker: false, upstreamMs };
          case 'NETWORK_ERROR': {
            if (retryable && attempt < MAX_RETRIES) {
              const wait = retryDelay(attempt + 1, undefined, deadline - Date.now());
              if (wait !== undefined) {
                await sleep(wait);
                continue;
              }
            }
            return { failure: 'UPSTREAM_UNREACHABLE', tripsBreaker: true, upstreamMs };
          }
          case 'TOO_MANY_REDIRECTS':
            return { failure: 'UPSTREAM_UNREACHABLE', tripsBreaker: false, upstreamMs };
          default:
            return { failure: 'OUTBOUND_BLOCKED', tripsBreaker: false, upstreamMs };
        }
      }
    }
  }
}

/** Header/query names the credential used: masked in stored payloads. */
function credentialNames(credential: ResolvedCredential | null): string[] {
  return credential
    ? [...Object.keys(credential.headers), ...Object.keys(credential.query)]
    : [];
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
