import { NonRetryableJobError, RetryableJobError } from '../../jobs/errors';

/** Injection token: an `LlmClient`, or null when no provider is configured. */
export const LLM_CLIENT = Symbol('LLM_CLIENT');

/** Room for the model's own reasoning plus the answer. */
export const MAX_OUTPUT_TOKENS = 8_000;
export const LLM_TIMEOUT_MS = 120_000;
export const LLM_SDK_RETRIES = 1;

export interface LlmRequest {
  model: string;
  system: string;
  user: string;
  /** JSON Schema of the answer. */
  schema: Record<string, unknown>;
}

export interface LlmUsage {
  promptTokens: number;
  completionTokens: number;
}

export interface LlmResult extends LlmUsage {
  /** Parsed JSON, not yet validated. */
  output: unknown;
}

export interface LlmClient {
  generate(request: LlmRequest): Promise<LlmResult>;
}

export type LlmOutputProblem = 'refused' | 'truncated' | 'invalid' | 'timeout';

/** The call gave nothing usable. Only this tool fails; the tokens still count. */
export class LlmOutputError extends Error {
  constructor(
    readonly problem: LlmOutputProblem,
    readonly usage: LlmUsage,
  ) {
    super(`The model gave no usable answer (${problem})`);
    this.name = 'LlmOutputError';
  }
}

/** A timed-out call reports no usage; assume the most it can have cost. */
export function timeoutError(request: LlmRequest): LlmOutputError {
  return new LlmOutputError('timeout', {
    promptTokens: Math.ceil((request.system.length + request.user.length) / 4),
    completionTokens: MAX_OUTPUT_TOKENS,
  });
}

export function parseJsonOutput(text: string, usage: LlmUsage): LlmResult {
  try {
    return { output: JSON.parse(text) as unknown, ...usage };
  } catch {
    throw new LlmOutputError('invalid', usage);
  }
}

/**
 * A provider's HTTP failure as a job error. The provider's own text is never
 * kept: it can echo the request.
 */
export function providerError(
  status: number | undefined,
  retryAfter: string | null | undefined,
): Error {
  if (status === undefined || status === 429 || status === 408 || status >= 500) {
    const seconds = Number(retryAfter);
    return new RetryableJobError(
      'LLM_UNAVAILABLE',
      'The AI provider is busy or unreachable.',
      Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined,
    );
  }
  return new NonRetryableJobError(
    'LLM_MISCONFIGURED',
    `The AI provider rejected the request (HTTP ${status}). Check the server’s LLM settings.`,
  );
}
