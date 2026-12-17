import OpenAI, { APIConnectionTimeoutError, APIError } from 'openai';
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
    const { message, usage } = await this.create(request, {
      model: request.model,
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: request.user },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'answer', strict: true, schema: request.schema },
      },
    });
    return parseJsonOutput(message?.content ?? '', usage);
  }

  async converse(conversation: LlmConversation): Promise<LlmTurn> {
    const { message, usage } = await this.create(conversation, {
      model: conversation.model,
      messages: [
        { role: 'system', content: conversation.system },
        ...conversation.messages.flatMap(toMessages),
      ],
      tools: conversation.tools.map((tool) => ({
        type: 'function' as const,
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      })),
    });
    return {
      text: message?.content ?? '',
      calls: (message?.tool_calls ?? []).flatMap((call) =>
        call.type === 'function'
          ? [
              {
                id: call.id,
                name: call.function.name,
                args: parseArguments(call.function.arguments),
              },
            ]
          : [],
      ),
      raw: message,
      ...usage,
    };
  }

  private async create(
    request: LlmRequest | LlmConversation,
    params: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
  ): Promise<{
    message: OpenAI.Chat.Completions.ChatCompletionMessage | undefined;
    usage: LlmUsage;
  }> {
    let completion: OpenAI.Chat.Completions.ChatCompletion;
    try {
      completion = await this.client.chat.completions.create({
        ...params,
        ...(this.options.compatible
          ? { max_tokens: MAX_OUTPUT_TOKENS }
          : { max_completion_tokens: MAX_OUTPUT_TOKENS }),
      });
    } catch (error) {
      if (error instanceof APIConnectionTimeoutError) throw timeoutError(request);
      if (error instanceof APIError) {
        if (error.status === 400 && 'tools' in request) throw toolsRejected();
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
    if (choice?.finish_reason === 'length') {
      throw new LlmOutputError('truncated', usage);
    }
    return { message: choice?.message, usage };
  }
}

/** A tool without arguments may come with an empty string. */
function parseArguments(text: string): unknown {
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function toMessages(
  message: LlmMessage,
): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  switch (message.role) {
    case 'user':
      return [{ role: 'user', content: message.text }];
    case 'assistant':
      return [message.raw as OpenAI.Chat.Completions.ChatCompletionMessageParam];
    case 'tools':
      return message.results.map((result) => ({
        role: 'tool',
        tool_call_id: result.id,
        content: result.text,
      }));
  }
}
