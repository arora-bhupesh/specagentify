import type { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../../config/env';
import type { LlmUsage } from './llm-client';

export interface LlmSettings {
  provider: AppEnv['LLM_PROVIDER'];
  apiKey: string;
  baseUrl?: string;
  fastModel: string;
  qualityModel: string;
}

/** The configured AI provider, or null: everything else works without one. */
export function llmSettings(config: ConfigService<AppEnv, true>): LlmSettings | null {
  const apiKey = config.get('LLM_API_KEY', { infer: true });
  if (!apiKey) return null;
  const provider = config.get('LLM_PROVIDER', { infer: true });
  const anthropic = provider === 'anthropic';
  const fastModel =
    config.get('LLM_MODEL', { infer: true }) ?? (anthropic ? 'claude-haiku-5-5' : '');
  return {
    provider,
    apiKey,
    baseUrl: config.get('LLM_BASE_URL', { infer: true }),
    fastModel,
    qualityModel:
      config.get('LLM_MODEL_QUALITY', { infer: true }) ??
      (anthropic ? 'claude-sonnet-5-5' : fastModel),
  };
}

interface Price {
  /** USD per million tokens. */
  input: number;
  output: number;
  /** Share of the input price paid for tokens read from the prompt cache. */
  cacheRead: number;
  /** Prompts longer than this cost `times` as much. */
  long?: { above: number; times: number };
}

/** For the cost shown in Operations. */
const PRICES = new Map<string, Price>([
  [
    'claude-haiku-5-5',
    {
      input: 0.1,
      output: 0.5,
      cacheRead: 0.1,
      long: { above: 100_000, times: 5 },
    },
  ],
  ['claude-sonnet-5-5', { input: 2, output: 10, cacheRead: 0.05 }],
  ['claude-opus-5-5', { input: 4, output: 20, cacheRead: 0.05 }],
]);
const CACHE_WRITE = 1.25;

/**
 * Input tokens as they count towards the monthly budget. Cached ones cost a
 * tenth or less: in full, a second run over the same tools wouldn't fit.
 */
export function budgetedPromptTokens(usage: LlmUsage): number {
  return usage.promptTokens - Math.floor((usage.cacheReadTokens ?? 0) * 0.9);
}

/** Millionths of a dollar for one call, or null when the price isn't known. */
export function costMicroUsd(model: string, usage: LlmUsage): number | null {
  const price = PRICES.get(model);
  if (!price) return null;
  const { promptTokens, completionTokens, cacheReadTokens = 0 } = usage;
  const { cacheWriteTokens = 0 } = usage;
  const input =
    promptTokens -
    cacheReadTokens -
    cacheWriteTokens +
    cacheReadTokens * price.cacheRead +
    cacheWriteTokens * CACHE_WRITE;
  const times = price.long && promptTokens > price.long.above ? price.long.times : 1;
  return Math.ceil(times * (input * price.input + completionTokens * price.output));
}
