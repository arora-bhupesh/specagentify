import type { FactoryProvider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../../config/env';
import { AnthropicLlmClient } from './anthropic-client';
import { LLM_CLIENT, type LlmClient } from './llm-client';
import { llmSettings } from './llm-config';
import { OpenAiLlmClient } from './openai-client';

export const llmClientProvider: FactoryProvider<LlmClient | null> = {
  provide: LLM_CLIENT,
  inject: [ConfigService],
  useFactory: (config: ConfigService<AppEnv, true>) => {
    const settings = llmSettings(config);
    if (!settings) return null;
    const { provider, apiKey, baseUrl } = settings;
    return provider === 'anthropic'
      ? new AnthropicLlmClient({ apiKey, baseUrl })
      : new OpenAiLlmClient({
          apiKey,
          baseUrl,
          compatible: provider === 'openai-compatible',
        });
  },
};
