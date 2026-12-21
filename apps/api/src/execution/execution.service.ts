import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@specagentify/database';
import {
  type ExecutionErrorCode,
  executionErrorCatalogue,
  type ExecutionResult,
  type ProjectSettings,
  projectSettingsSchema,
  type ToolOverrides,
} from '@specagentify/shared';
import {
  buildHttpRequest,
  type HttpRequestPlan,
  shapeOutput,
  ToolArgumentError,
} from '@specagentify/tool-engine';
import { agentKey, isAgent, type Principal } from '../auth/principal';
import { AppException } from '../common/errors/app-exception';
import { findOutboundError } from '../common/net/outbound-error';
import { FixedWindowLimiter } from '../common/rate-limiter';
import { SafeHttpClient, type SafeResponse } from '../common/net/safe-http-client';
import { redactPayload, scrubSecrets, SENSITIVE_KEY } from '../common/redaction';
import {
  HookClock,
  HookFailure,
  mapErrorMessage,
  type ReadyHook,
  type RetryPolicy,
  retryPolicy,
  runArgHooks,
  runRequestHooks,
  runResponseHooks,
  selectHooks,
  wrapHookedOutput,
} from '../hooks/engine/engine';
import {
  blockedMessage,
  evaluateGuardrails,
  type PolicyRecord,
} from '../policies/policy-resolver';
import { PrismaService } from '../prisma/prisma.service';
import { effectiveTool } from '../tools/effective';
import {
  AuthResolver,
  type ResolvedCredential,
} from '../upstream-auth/auth-resolver.service';
import { CallRulesCache } from './call-rules.cache';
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

const INVOCATION_CALLERS = { console: 'CONSOLE', mcp: 'MCP', eval: 'EVAL' } as const;

export type ExecutionCall = {
  /** `eval`: a live evaluation (S17); guardrails apply as they do to agents. */
  caller: 'console' | 'mcp' | 'eval';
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
  /** For the activity log when `message` holds upstream body values (S14). */
  storedMessage?: string;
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
    private readonly rules: CallRulesCache,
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
        policyVersion: true,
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
    const { maxConcurrentCalls } = projectSettings;

    let credential: ResolvedCredential | null = null;
    let outcome: Outcome;
    const appliedHooks: string[] = [];
    const release = this.acquire(call.principal, project.id, maxConcurrentCalls);
    if (!release) {
      outcome = fail('RATE_LIMITED', { details: { retryAfterMs: 1_000 } });
    } else {
      try {
        outcome = await this.run(
          call,
          tool,
          project.environments,
          project.policyVersion,
          projectSettings,
          (c) => {
            credential = c;
          },
          appliedHooks,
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
      ...(appliedHooks.length ? { appliedHooks } : {}),
    };

    await this.recorder.record(
      {
        id: invocationId,
        workspaceId: call.workspaceId,
        projectId: project.id,
        toolId: tool.id,
        toolNameSnapshot: tool.wireName,
        caller: INVOCATION_CALLERS[call.caller],
        apiKeyId: call.principal.kind === 'apiKey' ? call.principal.keyId : null,
        mcpGrantId: call.principal.kind === 'oauth' ? call.principal.grantId : null,
        // A person's console call, or the person an OAuth client acts for (S19).
        userId:
          call.principal.kind === 'user' || call.principal.kind === 'oauth'
            ? call.principal.userId
            : null,
        environmentId: outcome.environment?.id ?? null,
        environmentName: outcome.environment?.name ?? null,
        ok: result.ok,
        errorCode: failure?.code ?? null,
        errorMessage: failure?.storedMessage ?? result.error?.message ?? null,
        httpStatus: outcome.httpStatus ?? null,
        durationMs,
        upstreamMs: outcome.upstreamMs ?? null,
        requestId: call.requestId ?? null,
        appliedHooks,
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

  /** Project slot, plus (for agents) a per-key or per-grant slot (S11); undefined when full. */
  private acquire(
    principal: Principal,
    projectId: string,
    maxConcurrentCalls: number,
  ): (() => void) | undefined {
    const releaseProject = this.bulkhead.tryAcquire(
      `project:${projectId}`,
      maxConcurrentCalls,
    );
    if (!releaseProject || !isAgent(principal)) return releaseProject;
    const releaseKey = this.bulkhead.tryAcquire(
      agentKey(principal),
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
   * Evaluates the guardrails that can apply. The rows come from
   * `CallRulesCache` at the project's current `policyVersion`, so a change
   * applies from the next call; a load error throws before this, so nothing
   * is sent (fail closed).
   */
  private checkGuardrails(
    call: ExecutionCall,
    tool: { id: string; canonicalName: string; tags: string[]; readOnly: boolean },
    policies: readonly PolicyRecord[],
  ): Outcome | undefined {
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

  /** Agents only reach their own workspace and projects; system never calls tools. */
  private assertCallerScope(call: ExecutionCall): void {
    const { principal } = call;
    if (principal.kind === 'system') throw new AppException('FORBIDDEN');
    if (
      isAgent(principal) &&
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
    policyVersion: number,
    settings: ProjectSettings,
    onCredential: (credential: ResolvedCredential | null) => void,
    applied: string[],
  ): Promise<Outcome> {
    const timeoutMs = settings.requestTimeoutMs;
    if (!row.enabled || row.removedFromSpecAt) return fail('TOOL_DISABLED');
    const tool = effectiveTool(row, (row.overrides as ToolOverrides | null) ?? null);
    const method = tool.method.toUpperCase();
    const mutating = !READ_METHODS.has(method);

    // Who may run this tool.
    const { principal } = call;
    if (isAgent(principal)) {
      const needed = mutating ? 'mcp:tools:call:write' : 'mcp:tools:call:read';
      if (!principal.capabilities.includes(needed)) {
        return fail('SCOPE_INSUFFICIENT', { details: { required: needed } });
      }
    } else if ((mutating || tool.safety.requiresConfirmation) && !call.confirmed) {
      return fail('CONFIRMATION_REQUIRED', { details: { method } });
    }

    // Guardrails (S13) and hooks (S14) that can apply to this tool. A load
    // error propagates: nothing is sent (fail closed).
    const rules = await this.rules.forTool(
      call.workspaceId,
      call.projectId,
      policyVersion,
      row.id,
    );

    // Guardrails: every call except a person's console call.
    if (!(call.caller === 'console' && principal.kind === 'user')) {
      const blocked = this.checkGuardrails(
        call,
        {
          id: row.id,
          canonicalName: row.canonicalName,
          tags: [...(tool.tags ?? [])],
          readOnly: !mutating,
        },
        rules.guardrails,
      );
      if (blocked) return blocked;
    }

    // Hooks (S14): every caller. Selected (and checked) before anything is
    // sent, so an unreadable hook never lets a half-hooked request out.
    const facts = {
      id: row.id,
      canonicalName: row.canonicalName,
      tags: [...(tool.tags ?? [])],
      readOnly: !mutating,
    };
    const clock = new HookClock();
    let hooks: { pre: ReadyHook[]; post: ReadyHook[]; error: ReadyHook[] };
    try {
      const records = rules.hooks;
      hooks = {
        pre: selectHooks(records, 'PRE', call.projectId, facts),
        post: selectHooks(records, 'POST', call.projectId, facts),
        error: selectHooks(records, 'ERROR', call.projectId, facts),
      };
    } catch (error) {
      if (error instanceof HookFailure) return hookFailure(error);
      throw error;
    }
    const markApplied = (list: ReadyHook[]) => {
      for (const hook of list)
        if (!applied.includes(hook.name)) applied.push(hook.name);
    };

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
    let args = call.args as Record<string, unknown>;
    let touched = new Set<string>();
    try {
      ({ args, touched } = runArgHooks(hooks.pre, args, clock));
    } catch (error) {
      if (error instanceof HookFailure) return hookFailure(error);
      throw error;
    }

    // Environment.
    const pinned = isAgent(principal)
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
      if (error instanceof ToolArgumentError && error.arg && touched.has(error.arg)) {
        // A hook removed or reshaped this argument: not the agent's fault.
        return {
          environment,
          ...fail('TOOL_MISCONFIGURED', {
            details: { reason: 'hook_args', arg: error.arg },
          }),
        };
      }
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

    // Header and query hooks, before credentials (which always win).
    try {
      plan = { ...plan, ...runRequestHooks(hooks.pre, plan, clock) };
    } catch (error) {
      if (error instanceof HookFailure) return { environment, ...hookFailure(error) };
      throw error;
    }
    markApplied(hooks.pre);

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
      // OAuth2 (S08): never send the call without its token (W13).
      if (
        error instanceof AppException &&
        (error.code === 'UPSTREAM_AUTH_NOT_CONNECTED' ||
          error.code === 'UPSTREAM_AUTH_UNAVAILABLE')
      ) {
        return {
          environment,
          ...fail(error.code, {
            message: error.message,
            details: error.details as Record<string, unknown> | undefined,
          }),
        };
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
    const retry = retryPolicy(hooks.error, tool.safety.idempotent === true);
    const sent = await this.send(
      method,
      url,
      Object.fromEntries(headers),
      body,
      Object.keys(credential?.headers ?? {}),
      { workspaceId: call.workspaceId, projectId: call.projectId },
      timeoutMs,
      retry,
    );
    // Error hooks: the agent gets the rewritten message, the log a body-free one.
    const mapped = (
      failure: Failure,
      status?: number,
      upstreamBody?: unknown,
    ): Failure => {
      if (hooks.error.length === 0) return failure;
      markApplied(hooks.error);
      const redacted =
        upstreamBody === undefined
          ? undefined
          : redactPayload(upstreamBody, {
              keys: credentialNames(credential),
              paths: settings.redactPaths,
              scrub: credential?.secrets ?? [],
            }).value;
      const message = mapErrorMessage(
        hooks.error,
        {
          code: failure.code,
          ...(status !== undefined ? { status } : {}),
          ...(redacted !== undefined ? { body: redacted } : {}),
        },
        clock,
      );
      return message
        ? { ...failure, message: message.message, storedMessage: message.stored }
        : failure;
    };
    if ('failure' in sent) {
      this.breaker.record(breakerKey, sent.tripsBreaker);
      return {
        environment,
        request,
        upstreamMs: sent.upstreamMs,
        failure: mapped({ code: sent.failure }),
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
        failure: mapped(
          {
            code: 'UPSTREAM_HTTP_ERROR',
            message: `The API returned HTTP ${response.status}`,
            details: {
              status: response.status,
              ...(preview !== undefined ? { bodyPreview: preview } : {}),
            },
          },
          response.status,
          parsed.kind === 'json' ? parsed.value : undefined,
        ),
      };
    }
    if (parsed.kind === 'json' && hooks.post.length > 0) {
      let hooked: unknown;
      try {
        hooked = runResponseHooks(hooks.post, parsed.value, clock);
      } catch (error) {
        if (!(error instanceof HookFailure)) throw error;
        // The call was made: say so, and don't hand back the unhooked body
        // (an `omit` may be keeping data from agents).
        return {
          ...base,
          ...fail(error.code, {
            message:
              error.code === 'HOOK_TIMEOUT'
                ? `The call was made (HTTP ${response.status}), but its response hooks took too long`
                : undefined,
            details: { hook: error.hook ?? null, reason: error.reason },
          }),
        };
      }
      markApplied(hooks.post);
      return { ...base, output: hooked, structuredContent: wrapHookedOutput(hooked) };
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
    hookRetry?: RetryPolicy,
  ): Promise<
    | { response: SafeResponse; upstreamMs: number }
    | { failure: ExecutionErrorCode; tripsBreaker: boolean; upstreamMs: number }
  > {
    const started = Date.now();
    const deadline = started + timeoutMs;
    // Safe methods always retry; a retry hook (S14, idempotent tools only)
    // adds other methods and statuses.
    const safe = RETRYABLE_METHODS.has(method);
    const retryable = safe || hookRetry !== undefined;
    const maxRetries = safe ? MAX_RETRIES : (hookRetry?.maxRetries ?? 0);
    const retryStatus = (status: number) =>
      isRetryableStatus(status) || (hookRetry?.statuses.includes(status) ?? false);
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
        if (retryable && attempt < maxRetries && retryStatus(response.status)) {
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
            if (retryable && attempt < maxRetries) {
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

/** A hook problem as a call result (fails closed). */
function hookFailure(error: HookFailure): Outcome {
  return fail(error.code, {
    details: { hook: error.hook ?? null, reason: error.reason },
  });
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
