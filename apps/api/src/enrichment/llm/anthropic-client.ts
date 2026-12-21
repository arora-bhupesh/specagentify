import Anthropic, { APIConnectionTimeoutError, APIError } from '@anthropic-ai/sdk';
import {
  LLM_SDK_RETRIES,
  LLM_TIMEOUT_MS,
  type LlmClient,
  type LlmConversation,
  type LlmMessage,
  LlmOutputError,
  type LlmRequest,
  type LlmResult,
  type LlmTurn,
  type LlmUsage,
  MAX_OUTPUT_TOKENS,
  parseJsonOutput,
  providerError,
  timeoutError,
  toolsRejected,
} from './llm-client';

/** Claude through the Messages API. */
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
    const { message, usage } = await this.create(request, {
      model: request.model,
      system: request.system,
      messages: [{ role: 'user', content: request.user }],
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: request.schema },
      },
    });
    if (message.stop_reason !== 'end_turn') {
      throw new LlmOutputError('truncated', usage);
    }
    return parseJsonOutput(textOf(message), usage);
  }

  async converse(conversation: LlmConversation): Promise<LlmTurn> {
    const { message, usage } = await this.create(conversation, {
      model: conversation.model,
      // Tools come before the system prompt, so this caches both.
      system: [
        {
          type: 'text',
          text: conversation.system,
          cache_control: { type: 'ephemeral' },
        },
      ],
      tools: conversation.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema as Anthropic.Tool.InputSchema,
      })),
      messages: conversation.messages.map(toMessage),
      output_config: { effort: 'low' },
    });
    if (message.stop_reason !== 'end_turn' && message.stop_reason !== 'tool_use') {
      throw new LlmOutputError('truncated', usage);
    }
    return {
      text: textOf(message),
      calls: message.content.flatMap((block) =>
        block.type === 'tool_use'
          ? [{ id: block.id, name: block.name, args: block.input }]
          : [],
      ),
      raw: message.content,
      ...usage,
    };
  }

  /** No sampling parameters and no forced tool: current models reject both. */
  private async create(
    request: LlmRequest | LlmConversation,
    params: Omit<Anthropic.MessageCreateParamsNonStreaming, 'max_tokens'>,
  ): Promise<{ message: Anthropic.Message; usage: LlmUsage }> {
    let message: Anthropic.Message;
    try {
      message = await this.client.messages.create({
        ...params,
        max_tokens: MAX_OUTPUT_TOKENS,
      });
    } catch (error) {
      if (error instanceof APIConnectionTimeoutError) throw timeoutError(request);
      if (error instanceof APIError) {
        if (error.status === 400 && 'tools' in request) throw toolsRejected();
        throw providerError(error.status, error.headers?.get('retry-after'));
      }
      throw error;
    }
    const cacheReadTokens = message.usage.cache_read_input_tokens ?? 0;
    const cacheWriteTokens = message.usage.cache_creation_input_tokens ?? 0;
    const usage = {
      promptTokens: message.usage.input_tokens + cacheReadTokens + cacheWriteTokens,
      completionTokens: message.usage.output_tokens,
      cacheReadTokens,
      cacheWriteTokens,
    };
    if (message.stop_reason === 'refusal') throw new LlmOutputError('refused', usage);
    return { message, usage };
  }
}

function textOf(message: Anthropic.Message): string {
  return message.content
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('');
}

function toMessage(message: LlmMessage): Anthropic.MessageParam {
  switch (message.role) {
    case 'user':
      return { role: 'user', content: message.text };
    case 'assistant':
      return {
        role: 'assistant',
        content: message.raw as Anthropic.ContentBlockParam[],
      };
    case 'tools':
      return {
        role: 'user',
        content: message.results.map((result) => ({
          type: 'tool_result' as const,
          tool_use_id: result.id,
          content: result.text,
          is_error: result.isError,
        })),
      };
  }
}
