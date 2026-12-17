import OpenAI, { APIConnectionTimeoutError, APIError } from 'openai';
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

/** OpenAI, or any server with the same chat completions API (`baseUrl`). */
export class OpenAiLlmClient implements LlmClient {
  private readonly client: OpenAI;

  constructor(
    private readonly options: {
      apiKey: string;
      baseUrl?: string;
      /** Other servers still use `max_tokens`. */
      compatible: boolean;
      fetch?: typeof fetch;
    },
  ) {
    this.client = new OpenAI({
      apiKey: options.apiKey,
      organization: null,
      project: null,
      baseURL: options.baseUrl ?? 'https://api.openai.com/v1',
      timeout: LLM_TIMEOUT_MS,
      maxRetries: LLM_SDK_RETRIES,
      logLevel: 'off',
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  async generate(request: LlmRequest): Promise<LlmResult> {
    let completion: OpenAI.Chat.Completions.ChatCompletion;
    try {
      completion = await this.client.chat.completions.create({
        model: request.model,
        ...(this.options.compatible
          ? { max_tokens: MAX_OUTPUT_TOKENS }
          : { max_completion_tokens: MAX_OUTPUT_TOKENS }),
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'suggestions', strict: true, schema: request.schema },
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
      promptTokens: completion.usage?.prompt_tokens ?? 0,
      completionTokens: completion.usage?.completion_tokens ?? 0,
    };
    const choice = completion.choices[0];
    if (choice?.message.refusal || choice?.finish_reason === 'content_filter') {
      throw new LlmOutputError('refused', usage);
    }
    if (choice?.finish_reason === 'length')
      throw new LlmOutputError('truncated', usage);
    return parseJsonOutput(choice?.message.content ?? '', usage);
  }
}
