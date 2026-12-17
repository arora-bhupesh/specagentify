import { NonRetryableJobError, RetryableJobError } from '../../jobs/errors';
import { AnthropicLlmClient } from './anthropic-client';
import { LlmOutputError } from './llm-client';
import { OpenAiLlmClient } from './openai-client';

const request = {
  model: 'test-model',
  system: 'Describe the tool.',
  user: '<tool_definition>{}</tool_definition>',
  schema: { type: 'object' },
};

/** The SDKs run for real; only the network is replaced. */
function stub(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fake = (async (url: unknown, init?: { body?: unknown }) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  }) as unknown as typeof fetch;
  return { fake, calls };
}

const message = (stop_reason: string, text: string) => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'test-model',
  stop_reason,
  content: [
    { type: 'thinking', thinking: '', signature: 's' },
    { type: 'text', text },
  ],
  usage: { input_tokens: 100, output_tokens: 20 },
});

const completion = (
  finish_reason: string,
  content: string | null,
  refusal?: string,
) => ({
  id: 'c1',
  object: 'chat.completion',
  choices: [
    { index: 0, finish_reason, message: { role: 'assistant', content, refusal } },
  ],
  usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
});

const providers = [
  {
    name: 'anthropic',
    client: (f: typeof fetch) => new AnthropicLlmClient({ apiKey: 'k', fetch: f }),
    ok: message('end_turn', '{"a":1}'),
    refused: message('refusal', ''),
    truncated: message('max_tokens', '{"a":'),
    invalid: message('end_turn', 'not json'),
  },
  {
    name: 'openai',
    client: (f: typeof fetch) =>
      new OpenAiLlmClient({ apiKey: 'k', compatible: false, fetch: f }),
    ok: completion('stop', '{"a":1}'),
    refused: completion('stop', null, 'no'),
    truncated: completion('length', '{"a":'),
    invalid: completion('stop', 'not json'),
  },
];

describe.each(providers)('$name client', (provider) => {
  const run = (status: number, body: unknown, headers?: Record<string, string>) =>
    provider.client(stub(status, body, headers).fake).generate(request);

  it('returns the parsed answer and its usage', async () => {
    await expect(run(200, provider.ok)).resolves.toMatchObject({
      output: { a: 1 },
      promptTokens: 100,
      completionTokens: 20,
    });
  });

  it.each(['refused', 'truncated', 'invalid'] as const)(
    'reports a %s answer with its usage',
    async (problem) => {
      const error = await run(200, provider[problem]).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(LlmOutputError);
      expect(error).toMatchObject({
        problem,
        usage: { promptTokens: 100, completionTokens: 20 },
      });
    },
  );

  it('retries the job later when rate limited, honouring Retry-After', async () => {
    const error = await run(
      429,
      { error: { message: 'slow down' } },
      { 'retry-after': '7', 'retry-after-ms': '1' },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RetryableJobError);
    expect(error).toMatchObject({ code: 'LLM_UNAVAILABLE', retryAfterMs: 7_000 });
  });

  it('fails for good on a bad key, without the provider’s text', async () => {
    const error = await run(401, { error: { message: 'bad key k-123' } }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(NonRetryableJobError);
    expect((error as Error).message).not.toContain('k-123');
  });
});

describe('what is sent', () => {
  it('asks Claude for structured output without sampling or a forced tool', async () => {
    const { fake, calls } = stub(200, message('end_turn', '{}'));
    await new AnthropicLlmClient({ apiKey: 'k', fetch: fake }).generate(request);
    expect(calls[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(calls[0]!.body).toMatchObject({
      output_config: { effort: 'low', format: { type: 'json_schema' } },
    });
    for (const key of ['temperature', 'top_p', 'tool_choice', 'thinking']) {
      expect(calls[0]!.body).not.toHaveProperty(key);
    }
  });

  it('uses the base URL and max_tokens for compatible servers', async () => {
    const { fake, calls } = stub(200, completion('stop', '{}'));
    await new OpenAiLlmClient({
      apiKey: 'k',
      baseUrl: 'http://localhost:11434/v1',
      compatible: true,
      fetch: fake,
    }).generate(request);
    expect(calls[0]!.url).toBe('http://localhost:11434/v1/chat/completions');
    expect(calls[0]!.body).toHaveProperty('max_tokens');
    expect(calls[0]!.body).not.toHaveProperty('max_completion_tokens');
  });
});

describe('agent turns', () => {
  const conversation = {
    model: 'test-model',
    system: 'Help the user.',
    tools: [
      { name: 'get_order', description: 'Gets one.', inputSchema: { type: 'object' } },
    ],
    messages: [{ role: 'user' as const, text: 'Show order 7' }],
  };
  const followUp = (raw: unknown, id: string) => ({
    ...conversation,
    messages: [
      ...conversation.messages,
      { role: 'assistant' as const, raw },
      {
        role: 'tools' as const,
        results: [{ id, text: 'ARGS_INVALID', isError: true }],
      },
    ],
  });

  it('Claude: returns calls, caches the prefix and sends the turn back as it came', async () => {
    const answer = {
      ...message('tool_use', 'Looking it up.'),
      usage: {
        input_tokens: 10,
        output_tokens: 20,
        cache_creation_input_tokens: 30,
        cache_read_input_tokens: 60,
      },
    };
    answer.content.push({
      type: 'tool_use',
      id: 'tu_1',
      name: 'get_order',
      input: { id: 7 },
    } as never);
    const { fake, calls } = stub(200, answer);
    const client = new AnthropicLlmClient({ apiKey: 'k', fetch: fake });
    const turn = await client.converse(conversation);
    expect(turn).toMatchObject({
      text: 'Looking it up.',
      calls: [{ id: 'tu_1', name: 'get_order', args: { id: 7 } }],
      promptTokens: 100,
      cacheReadTokens: 60,
      cacheWriteTokens: 30,
    });
    await client.converse(followUp(turn.raw, 'tu_1'));
    expect(calls[0]!.body).not.toHaveProperty('tool_choice');
    expect(calls[0]!.body.system).toMatchObject([
      { cache_control: { type: 'ephemeral' } },
    ]);
    expect(calls[1]!.body.messages).toEqual([
      { role: 'user', content: 'Show order 7' },
      { role: 'assistant', content: answer.content },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tu_1',
            content: 'ARGS_INVALID',
            is_error: true,
          },
        ],
      },
    ]);
  });

  it('OpenAI: reads function calls, and broken arguments are not a crash', async () => {
    const answer = completion('tool_calls', null);
    const call = (id: string, args: string) => ({
      id,
      type: 'function',
      function: { name: 'get_order', arguments: args },
    });
    Object.assign(answer.choices[0]!.message, {
      tool_calls: [call('a', '{"id":7}'), call('b', '{"id":'), call('c', '')],
    });
    const { fake, calls } = stub(200, answer);
    const client = new OpenAiLlmClient({ apiKey: 'k', compatible: false, fetch: fake });
    const turn = await client.converse(conversation);
    expect(turn.calls.map((c) => c.args)).toEqual([{ id: 7 }, null, {}]);
    await client.converse(followUp(turn.raw, 'a'));
    expect((calls[1]!.body.messages as unknown[]).slice(2)).toEqual([
      answer.choices[0]!.message,
      { role: 'tool', tool_call_id: 'a', content: 'ARGS_INVALID' },
    ]);
  });
});
