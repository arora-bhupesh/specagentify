import type { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../../config/env';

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

/** USD per million tokens (input, output), for the cost shown in Operations. */
const PRICES = new Map<string, [input: number, output: number]>([
  ['claude-haiku-5-5', [0.1, 0.5]],
  ['claude-sonnet-5-5', [2, 10]],
  ['claude-opus-5-5', [4, 20]],
]);

/** Millionths of a dollar, or null when the model's price isn't known. */
export function costMicroUsd(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number | null {
  const price = PRICES.get(model);
  if (!price) return null;
  return Math.ceil(promptTokens * price[0] + completionTokens * price[1]);
}
