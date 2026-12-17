import Anthropic, { APIConnectionTimeoutError, APIError } from '@anthropic-ai/sdk';
import {
  LLM_SDK_RETRIES,
  LLM_TIMEOUT_MS,
  type LlmClient,
  LlmOutputError,
  type LlmRequest,
  type LlmResult,
  MAX_OUTPUT_TOKENS,
  parseJsonOutput,
  providerError,
  timeoutError,
} from './llm-client';

/** Claude through the Messages API with structured outputs. */
export class AnthropicLlmClient implements LlmClient {
  private readonly client: Anthropic;

  constructor(options: { apiKey: string; baseUrl?: string; fetch?: typeof fetch }) {
    this.client = new Anthropic({
      apiKey: options.apiKey,
      authToken: null,
      baseURL: options.baseUrl ?? 'https://api.anthropic.com',
      timeout: LLM_TIMEOUT_MS,
      maxRetries: LLM_SDK_RETRIES,
      logLevel: 'off',
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  async generate(request: LlmRequest): Promise<LlmResult> {
    let message: Anthropic.Message;
    try {
      // No sampling parameters and no forced tool: current models reject both.
      message = await this.client.messages.create({
        model: request.model,
        max_tokens: MAX_OUTPUT_TOKENS,
        system: request.system,
        messages: [{ role: 'user', content: request.user }],
        output_config: {
          effort: 'low',
          format: { type: 'json_schema', schema: request.schema },
        },
      });
    } catch (error) {
      if (error instanceof APIConnectionTimeoutError) throw timeoutError(request);
      if (error instanceof APIError) {
        throw providerError(error.status, error.headers?.get('retry-after'));
      }
      throw error;
    }
    const usage = {
      promptTokens:
        message.usage.input_tokens +
        (message.usage.cache_creation_input_tokens ?? 0) +
        (message.usage.cache_read_input_tokens ?? 0),
      completionTokens: message.usage.output_tokens,
    };
    if (message.stop_reason === 'refusal') throw new LlmOutputError('refused', usage);
    if (message.stop_reason !== 'end_turn')
      throw new LlmOutputError('truncated', usage);
    const text = message.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('');
    return parseJsonOutput(text, usage);
  }
}
